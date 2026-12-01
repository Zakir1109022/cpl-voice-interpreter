"""Room/session lifecycle: one translation session per source participant.

Routing invariants enforced here:
- A session only ever hears its linked source participant (RoomIO filter).
- Each session publishes speech translated into the *target* language under the
  track name ``translated-<lang>-<source_identity>``. The source identity is
  part of the name because the receiver is unsubscribed from that participant's
  raw microphone, so the translated track is the only signal left that tells the
  receiver who is talking.
- The agent's translated tracks are restricted, at the SFU level, to
  participants whose selected language is the target language.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Literal

from livekit import rtc
from livekit.agents import JobContext, room_io, utils

from .config import Config
from .routing import (
    DEFAULT_PAIR,
    LanguagePair,
    UnsupportedLanguageError,
    source_identity_from_track_name,
    target_language_from_track_name,
    track_name_for_source,
    validate_language,
)
from .translation import InterpreterPipeline, build_pipeline

logger = logging.getLogger("interpreter")

STATUS_TOPIC = "interpreter-status"
_MAX_STATUS_MESSAGE = 400

# How long to watch a published translated track for a subscriber before
# reporting that the translation is produced but never becomes audible.
_AUDIO_OUTPUT_WATCH_SECONDS = 30.0
_AUDIO_OUTPUT_POLL_SECONDS = 5.0


def safe_error_message(exc: object, secret_values: tuple[str, ...] = ()) -> str:
    """Render an error for the frontend without leaking credentials."""
    text = f"{type(exc).__name__}: {exc}"
    for secret in secret_values:
        if secret and secret in text:
            text = text.replace(secret, "***")
    lowered = text.lower()
    for marker in ("api_key", "api_secret", "api secret", "authorization", "password", "token="):
        if marker in lowered:
            return f"{type(exc).__name__}: (error details redacted)"
    return text[:_MAX_STATUS_MESSAGE]


def _grants_by_identity(
    permissions: list[rtc.ParticipantTrackPermission],
) -> dict[str, list[str]]:
    """Map participant identity to the track sids it may subscribe to."""
    return {p.participant_identity: list(p.allowed_track_sids) for p in permissions}


class InterpreterManager:
    """Owns per-participant translation sessions for one room."""

    def __init__(self, ctx: JobContext, config: Config, pair: LanguagePair = DEFAULT_PAIR) -> None:
        self._ctx = ctx
        self._config = config
        self._pair = pair
        self._sessions: dict[str, InterpreterPipeline] = {}
        self._tasks: set[asyncio.Task[object]] = set()
        self._translated_tracks: dict[str, str] = {}  # track sid -> target language
        self._track_sources: dict[str, str] = {}  # track sid -> source participant identity
        self._published_track_names: set[str] = set()
        self._subscribed_tracks: set[str] = set()
        self._closed = False

    # ---------------------------------------------------------------- lifecycle

    def start(self) -> None:
        room = self._ctx.room
        room.on("participant_connected", self.on_participant_connected)
        room.on("participant_disconnected", self.on_participant_disconnected)
        room.on("participant_attributes_changed", self.on_attributes_changed)
        room.on("local_track_published", self.on_local_track_published)
        room.on("local_track_unpublished", self.on_local_track_unpublished)

    async def aclose(self) -> None:
        self._closed = True
        room = self._ctx.room
        room.off("participant_connected", self.on_participant_connected)
        room.off("participant_disconnected", self.on_participant_disconnected)
        room.off("participant_attributes_changed", self.on_attributes_changed)
        room.off("local_track_published", self.on_local_track_published)
        room.off("local_track_unpublished", self.on_local_track_unpublished)

        await utils.aio.cancel_and_wait(*self._tasks)
        self._tasks.clear()

        # Drain every speaker's backlog at once so the room-wide cap is
        # drain_timeout_s overall, not per session.
        sessions = list(self._sessions.values())
        self._sessions.clear()
        await asyncio.gather(
            *(self._close_session(pipeline, mode="drain") for pipeline in sessions)
        )

    # ------------------------------------------------------------------ events

    def on_participant_connected(self, participant: rtc.Participant) -> None:
        if participant.kind == rtc.ParticipantKind.PARTICIPANT_KIND_AGENT:
            return
        if participant.attributes.get("lk.publish_on_behalf"):
            return
        # The permission list is allow-list semantics: a participant that is not
        # in it is denied every translated track. A participant joining after the
        # agent already published its tracks would otherwise stay denied until
        # their own session publishes one, so grant them right away.
        self._recompute_permissions()
        self._spawn(self._ensure_session(participant.identity))

    def on_participant_disconnected(self, participant: rtc.Participant) -> None:
        session = self._sessions.pop(participant.identity, None)
        if session is not None:
            logger.info(
                "closing translation session for departed participant %s",
                participant.identity,
            )
            # The listeners still hear the speaker's last sentences.
            self._spawn(self._close_session(session, mode="drain"))
        self._recompute_permissions()

    def on_attributes_changed(
        self, changed_attributes: dict[str, str], participant: rtc.Participant
    ) -> None:
        if "language" not in changed_attributes:
            return
        # The grant a participant holds depends on their language, so the
        # permission list has to be rebuilt as soon as that language changes.
        # Without this the old grant stays in place and the participant never
        # receives the track they are now entitled to.
        self._recompute_permissions()
        existing = self._sessions.pop(participant.identity, None)
        if existing is not None:
            logger.info(
                "language changed for %s; restarting translation session", participant.identity
            )
            # The old-language backlog is stale after a deliberate switch.
            self._spawn(self._close_session(existing, mode="discard"))
        self._spawn(self._ensure_session(participant.identity))

    def on_local_track_published(
        self, publication: rtc.LocalTrackPublication, track: rtc.LocalTrack
    ) -> None:
        if publication.kind != rtc.TrackKind.KIND_AUDIO:
            return
        target = target_language_from_track_name(publication.name)
        if target is None:
            return
        self._translated_tracks[publication.sid] = target
        self._published_track_names.add(publication.name)
        # Remember which source participant this translation came from. The
        # receiver does not hear that participant's own audio, so it has no
        # other way to tell who is talking.
        source = source_identity_from_track_name(publication.name)
        if source is not None:
            self._track_sources[publication.sid] = source
        self._recompute_permissions()

    def on_local_track_unpublished(self, publication: rtc.LocalTrackPublication) -> None:
        self._track_sources.pop(publication.sid, None)
        if self._translated_tracks.pop(publication.sid, None) is not None:
            self._recompute_permissions()

    # ---------------------------------------------------------------- sessions

    def _spawn(self, coro: object) -> None:
        task = asyncio.ensure_future(coro)  # type: ignore[arg-type]
        self._tasks.add(task)  # type: ignore[arg-type]
        task.add_done_callback(self._on_task_done)

    def _on_task_done(self, task: asyncio.Task[object]) -> None:
        self._tasks.discard(task)
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            logger.error("translation session task failed: %s", exc, exc_info=exc)

    async def _ensure_session(self, identity: str) -> None:
        if self._closed or identity in self._sessions:
            return

        participant = self._ctx.room.remote_participants.get(identity)
        if participant is None:
            return

        try:
            source_language = validate_language(participant.attributes.get("language"))
            target = self._pair.partner(source_language)
        except UnsupportedLanguageError as exc:
            logger.warning("participant %s has no usable language: %s", identity, exc)
            await self._send_status(
                identity, {"type": "language_error", "message": str(exc)}
            )
            return

        room_options = room_io.RoomOptions(
            audio_input=True,
            # The interpreter stays audio-only: it must never subscribe to the
            # participants' camera tracks. `video_input` defaults to disabled,
            # so it is left unset on purpose.
            text_output=True,
            text_input=False,  # multi-session text input is not supported; UI uses status data
            participant_identity=identity,
            close_on_disconnect=False,
            delete_room_on_close=False,
            audio_output=room_io.AudioOutputOptions(
                track_name=track_name_for_source(target, identity),
            ),
        )

        pipeline: InterpreterPipeline | None = None
        try:
            pipeline = build_pipeline(
                source_language,
                self._pair,
                self._config,
                identity,
                on_error=lambda exc, ident=identity: self._on_session_error(ident, exc),
            )
            pipeline.session.on(
                "error", lambda ev, ident=identity: self._on_session_error(ident, ev)
            )
            await pipeline.session.start(
                agent=pipeline.agent, room=self._ctx.room, room_options=room_options
            )
            pipeline.attach()
            self._spawn(self._watch_audio_output(identity, target))
        except Exception as exc:  # noqa: BLE001 - contain any startup failure per participant
            logger.error("failed to start session for %s: %s", identity, exc, exc_info=True)
            await self._send_status(
                identity,
                {
                    "type": "session_start_error",
                    "message": safe_error_message(
                        exc, (self._config.livekit_api_secret, self._config.livekit_api_key)
                    ),
                },
            )
            if pipeline is not None:
                await self._close_session(pipeline, mode="discard")
            # The session never published a track, so the permission list was
            # never rebuilt for it. Recompute anyway: this participant may
            # still be entitled to the tracks of the other participants.
            self._recompute_permissions()
            return

        self._sessions[identity] = pipeline
        self._recompute_permissions()
        await self._send_status(
            identity,
            {
                "type": "session_ready",
                "pair": self._pair.code,
                "source_language": source_language,
                "target_language": target,
            },
        )
        logger.info(
            "translation session ready for %s (%s -> %s, pair=%s)",
            identity,
            source_language,
            target,
            self._pair.code,
        )

    async def _watch_audio_output(self, identity: str, target: str) -> None:
        """Report and unstick a translated track that nobody subscribes to.

        The audio output only pushes frames into the published track once a
        participant has subscribed to it. When the intended receiver is denied
        the track by the subscription permissions, the translation is produced
        but never becomes audible -- the session looks healthy in the log while
        the participant hears nothing. This watch re-applies the permissions
        and reports the stall so it is visible instead of silent.

        Two different situations produce the same silence and must be told
        apart: nobody in the room is entitled to the track (the speaker is
        alone, or every other participant speaks the same language), or a
        participant is entitled but their client failed to subscribe.
        """
        track_name = track_name_for_source(target, identity)
        subscribed = asyncio.Event()
        self._subscribed_tracks.add(track_name)
        room = self._ctx.room

        def on_subscribed(track: object) -> None:
            name = getattr(track, "name", None)
            if name == track_name:
                subscribed.set()

        room.on("local_track_subscribed", on_subscribed)
        try:
            deadline = time.monotonic() + _AUDIO_OUTPUT_WATCH_SECONDS
            while not self._closed and time.monotonic() < deadline:
                await asyncio.sleep(_AUDIO_OUTPUT_POLL_SECONDS)
                if subscribed.is_set():
                    return  # somebody is listening
                if track_name not in self._published_track_names:
                    return  # the track is not up yet; nothing to watch
                # Nobody yet. Re-apply the permissions: the receiver may have
                # been denied before the grant was in place.
                self._recompute_permissions()
        finally:
            room.off("local_track_subscribed", on_subscribed)
            self._subscribed_tracks.discard(track_name)

        if self._closed or subscribed.is_set():
            return

        entitled = self._entitled_identities(target)
        if not entitled:
            logger.warning(
                "translated track %s for %s has no subscriber, and no participant in the "
                "room is entitled to it (target language %s). The translation is produced "
                "but nobody can hear it until a participant speaking %s joins.",
                track_name,
                identity,
                target,
                target,
            )
            message = (
                f"The translation is produced but no participant is listening: nobody in "
                f"the room speaks {target}. A participant speaking {target} needs to join "
                f"before the translation can be heard."
            )
        else:
            logger.warning(
                "translated track %s for %s has no subscriber although %s are entitled to "
                "it. Their client failed to subscribe; check the browser console for "
                "'trackSubscriptionFailed'.",
                track_name,
                identity,
                ", ".join(sorted(entitled)),
            )
            message = (
                "The translation is produced but the audio is not reaching the other "
                "participants. Their browser failed to subscribe to the translated track."
            )

        await self._send_status(
            identity,
            {
                "type": "audio_not_audible",
                "message": message,
                "target_language": target,
            },
        )

    def _entitled_identities(self, target: str) -> set[str]:
        """Participants whose language matches the track target."""
        entitled: set[str] = set()
        for identity, participant in self._ctx.room.remote_participants.items():
            try:
                their_language = validate_language(participant.attributes.get("language"))
            except UnsupportedLanguageError:
                continue
            if their_language == target:
                entitled.add(identity)
        return entitled

    async def _close_session(
        self, pipeline: InterpreterPipeline, *, mode: Literal["drain", "discard"]
    ) -> None:
        """Close one speaker's pipeline; ``drain`` speaks the backlog first (capped)."""
        try:
            if mode == "drain":
                await pipeline.drain(self._config.drain_timeout_s)
            else:
                await pipeline.discard()
        except Exception:  # noqa: BLE001 - teardown must not raise
            logger.warning("translation backlog %s failed", mode, exc_info=True)
        try:
            await pipeline.aclose()
        except Exception:  # noqa: BLE001
            logger.warning("session close failed", exc_info=True)

    def _on_session_error(self, identity: str, ev: object) -> None:
        error = getattr(ev, "error", ev)
        source = getattr(ev, "source", None)
        stage = type(source).__name__ if source is not None else "unknown"
        # Log full detail server-side (never forwarded verbatim to clients).
        logger.error("pipeline error for %s [stage=%s]: %s", identity, stage, error, exc_info=error)
        self._spawn(
            self._send_status(
                identity,
                {
                    "type": "pipeline_error",
                    "stage": stage,
                    "message": safe_error_message(
                        error, (self._config.livekit_api_secret, self._config.livekit_api_key)
                    ),
                },
            )
        )

    # ------------------------------------------------------------- routing/SFU

    def _recompute_permissions(self) -> None:
        """Restrict every translated track to participants of its target language.

        LiveKit evaluates this list with allow-list semantics: with
        ``allow_all_participants=False`` a participant that is *absent* from the
        list is denied every track this participant publishes. A participant
        whose ``language`` attribute is missing or invalid is therefore denied
        all translations until the attribute becomes readable; the grant is
        applied by ``on_attributes_changed`` as soon as it does.
        """
        permissions: list[rtc.ParticipantTrackPermission] = []
        denied_without_language: list[str] = []
        for identity, participant in self._ctx.room.remote_participants.items():
            try:
                their_language = validate_language(participant.attributes.get("language"))
            except UnsupportedLanguageError:
                denied_without_language.append(identity)
                continue
            allowed_sids = [
                sid
                for sid, target in self._translated_tracks.items()
                if target == their_language
            ]
            permissions.append(
                rtc.ParticipantTrackPermission(
                    participant_identity=identity,
                    allow_all=False,
                    allowed_track_sids=allowed_sids,
                )
            )
        try:
            self._ctx.room.local_participant.set_track_subscription_permissions(
                allow_all_participants=False,
                participant_permissions=permissions,
            )
        except Exception:  # noqa: BLE001 - permissions are best-effort, never fatal
            logger.warning("failed to update track subscription permissions", exc_info=True)
            return

        if denied_without_language:
            logger.warning(
                "no language attribute for %s; they are denied every translated track "
                "until the attribute arrives",
                ", ".join(sorted(denied_without_language)),
            )
        # Log the granted mapping: when a participant hears no voice but the
        # translation was produced, this line shows whether their track was
        # actually permitted.
        granted = _grants_by_identity(permissions)
        logger.info(
            "translated track permissions: %d track(s), grants=%s",
            len(self._translated_tracks),
            {identity: len(sids) for identity, sids in granted.items()} or "{}",
        )

    # ------------------------------------------------------------------ status

    async def _send_status(self, identity: str, payload: dict[str, str]) -> None:
        try:
            await self._ctx.room.local_participant.publish_data(
                json.dumps(payload),
                topic=STATUS_TOPIC,
                destination_identities=[identity],
            )
        except Exception:  # noqa: BLE001 - status delivery must never break the pipeline
            logger.warning("could not deliver interpreter status to %s", identity, exc_info=True)


__all__ = ["InterpreterManager", "STATUS_TOPIC", "safe_error_message"]

"""Subscription-permission tests for the translation session manager.

LiveKit evaluates ``set_track_subscription_permissions`` with allow-list
semantics: with ``allow_all_participants=False`` a participant that is absent
from the list is denied every track the agent publishes, and a participant that
is present but whose list is empty is denied all of them too.

That makes the permission list the place where "the interpreter translated but
nobody heard it" is decided, so the rules below are pinned down here.
"""

from __future__ import annotations

import asyncio
from typing import Any

from livekit import rtc

from agent.routing import parse_pair
from agent.session import InterpreterManager


class FakePublication:
    def __init__(self, sid: str, name: str) -> None:
        self.sid = sid
        self.name = name
        self.kind = rtc.TrackKind.KIND_AUDIO


class FakeLocalParticipant:
    def __init__(self) -> None:
        self.calls: list[tuple[bool, dict[str, list[str]]]] = []
        self.published: list[FakePublication] = []

    def set_track_subscription_permissions(
        self, *, allow_all_participants: bool, participant_permissions: list[Any]
    ) -> None:
        self.calls.append(
            (
                allow_all_participants,
                {
                    p.participant_identity: list(p.allowed_track_sids)
                    for p in participant_permissions
                },
            )
        )

    def track_publications(self) -> dict[str, FakePublication]:
        return {p.sid: p for p in self.published}


class FakeParticipant:
    def __init__(self, identity: str, language: str | None) -> None:
        self.identity = identity
        self.kind = rtc.ParticipantKind.PARTICIPANT_KIND_STANDARD
        self.attributes: dict[str, str] = {}
        if language is not None:
            self.attributes["language"] = language


class FakeRoom:
    def __init__(self) -> None:
        self.remote_participants: dict[str, FakeParticipant] = {}
        self.local_participant = FakeLocalParticipant()

    def add(self, identity: str, language: str | None) -> FakeParticipant:
        participant = FakeParticipant(identity, language)
        self.remote_participants[identity] = participant
        return participant


class FakeContext:
    def __init__(self) -> None:
        self.room = FakeRoom()


def make_manager() -> InterpreterManager:
    from agent.config import load_config

    config = load_config(
        {
            "LIVEKIT_URL": "wss://example.livekit.cloud",
            "LIVEKIT_API_KEY": "key",
            "LIVEKIT_API_SECRET": "secret",
        }
    )
    return InterpreterManager(FakeContext(), config, parse_pair("bn-en"))  # type: ignore[arg-type]


def grants(manager: InterpreterManager) -> dict[str, list[str]]:
    allow_all, mapping = manager._ctx.room.local_participant.calls[-1]
    assert allow_all is False
    return mapping


async def cancel_spawned(manager: InterpreterManager) -> None:
    """Cancel the session-start tasks a handler spawned; these tests only check grants."""
    tasks = list(manager._tasks)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


class TestPermissionGrants:
    def test_participant_is_granted_the_track_of_their_own_language(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._ctx.room.add("bob", "en")

        # alice speaks Bengali -> the agent publishes the English translation
        manager._translated_tracks["TR_bn"] = "en"
        manager._recompute_permissions()

        mapping = grants(manager)
        assert mapping["bob"] == ["TR_bn"]
        assert mapping["alice"] == []

    def test_participant_without_a_language_is_denied_everything(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._ctx.room.add("late", None)

        manager._translated_tracks["TR_bn"] = "en"
        manager._recompute_permissions()

        mapping = grants(manager)
        assert "late" not in mapping
        assert mapping["alice"] == []

    async def test_language_change_reapplies_the_permissions(self) -> None:
        """A late language attribute must grant the track the participant is due."""
        manager = make_manager()
        participant = manager._ctx.room.add("bob", None)

        manager._translated_tracks["TR_bn"] = "en"
        manager._recompute_permissions()
        assert "bob" not in grants(manager)

        # The attribute arrives after the track was published.
        participant.attributes["language"] = "en"
        manager.on_attributes_changed({"language": "en"}, participant)  # type: ignore[arg-type]

        assert grants(manager)["bob"] == ["TR_bn"]
        await cancel_spawned(manager)

    async def test_joining_participant_is_granted_the_tracks_already_published(self) -> None:
        """A participant that joins after the agent published its tracks is granted."""
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._translated_tracks["TR_bn"] = "en"
        manager._recompute_permissions()

        bob = manager._ctx.room.add("bob", "en")
        manager.on_participant_connected(bob)  # type: ignore[arg-type]

        assert grants(manager)["bob"] == ["TR_bn"]
        await cancel_spawned(manager)

    def test_leaving_participant_is_removed_from_the_grants(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._ctx.room.add("bob", "en")
        manager._translated_tracks["TR_bn"] = "en"
        manager._recompute_permissions()

        bob = manager._ctx.room.remote_participants["bob"]
        del manager._ctx.room.remote_participants["bob"]
        manager.on_participant_disconnected(bob)  # type: ignore[arg-type]

        assert "bob" not in grants(manager)


class TestTrackRegistration:
    def test_translated_track_is_registered_with_its_target_language(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")

        publication = FakePublication("TR_1", "translated-en")
        manager.on_local_track_published(publication, None)  # type: ignore[arg-type]

        assert manager._translated_tracks == {"TR_1": "en"}
        assert manager._published_track_names == {"translated-en"}
        assert grants(manager)["alice"] == []

    def test_source_aware_track_keeps_the_same_target_language(self) -> None:
        """The source-aware name (``translated-en-alice``) grants the same people."""
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._ctx.room.add("bob", "en")

        publication = FakePublication("TR_1", "translated-en-alice")
        manager.on_local_track_published(publication, None)  # type: ignore[arg-type]

        assert manager._translated_tracks == {"TR_1": "en"}
        assert manager._track_sources == {"TR_1": "alice"}
        mapping = grants(manager)
        assert mapping["bob"] == ["TR_1"]
        assert mapping["alice"] == []

    def test_unrelated_track_is_not_registered(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")

        publication = FakePublication("TR_2", "roomio_audio")
        manager.on_local_track_published(publication, None)  # type: ignore[arg-type]

        assert manager._translated_tracks == {}


class TestEntitledIdentities:
    def test_only_participants_of_the_target_language_are_entitled(self) -> None:
        manager = make_manager()
        manager._ctx.room.add("alice", "bn")
        manager._ctx.room.add("bob", "en")
        manager._ctx.room.add("carol", None)

        assert manager._entitled_identities("en") == {"bob"}
        assert manager._entitled_identities("bn") == {"alice"}

    def test_nobody_is_entitled_when_only_the_speaker_is_present(self) -> None:
        """The speaker alone cannot hear their own translation."""
        manager = make_manager()
        manager._ctx.room.add("asif", "bn")

        assert manager._entitled_identities("en") == set()

"""Translation pipeline wiring: one simultaneous interpreter per source speaker.

The ``AgentSession`` is kept only for what it does well: hearing the speaker
(RoomIO + STT) and publishing synthesized audio under the translated track
name (TTS + RoomIO). Its conversational loop is switched off:

- ``turn_detection="manual"``: the session never decides a user turn ended,
  so it never runs an automatic LLM reply. Chosen over raising
  ``StopResponse`` from ``on_user_turn_completed`` because manual mode also
  skips VAD/turn-detector inference (no native model needed, which removes
  the old no-AVX2 fallback path) and skips the barge-in hook that fires on
  every final transcript. The session's user-turn transcript buffer keeps
  appending finals; it is deliberately not cleared (see ``_on_transcribed``).
- Interruptions are disabled and ``discard_audio_if_uninterruptible`` is
  False, so the speaker talking over their own translation neither cuts the
  translation off nor throws away the speaker's audio.

Final STT fragments go to a ``SegmentWorker``, which translates each segment
with a direct LLM call and queues the audio with ``session.say``.

LiveKit-model construction lives here so routing/prompts stay pure.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from livekit.agents import Agent, AgentSession, inference
from livekit.agents import llm as lk_llm

from .config import Config
from .prompts import ContextPair, segment_user_message, translation_instructions
from .routing import DEFAULT_PAIR, LanguagePair, track_name_for_source
from .segment_worker import Playout, SegmentWorker, Translate
from .segmenter import Segmenter


class TranslatorAgent(Agent):
    """Agent that only translates; it never answers or explains."""

    def __init__(self, *, source_language: str, target_language: str) -> None:
        super().__init__(
            instructions=translation_instructions(source_language, target_language)
        )
        self.source_language = source_language
        self.target_language = target_language


@dataclass(frozen=True)
class Direction:
    source_language: str
    target_language: str
    audio_track_name: str


def direction_for(
    source_language: str,
    pair: LanguagePair = DEFAULT_PAIR,
    config: Config | None = None,
    source_identity: str = "",
) -> Direction:
    target = pair.partner(source_language)
    return Direction(
        source_language=source_language,
        target_language=target,
        audio_track_name=track_name_for_source(target, source_identity),
    )


def turn_handling_options() -> dict[str, Any]:
    """Session turn handling for an interpreter: no auto-reply, no barge-in."""
    return {
        "turn_detection": "manual",
        "interruption": {"enabled": False, "discard_audio_if_uninterruptible": False},
        "preemptive_generation": {"enabled": False},
    }


def stt_extra_kwargs(config: Config) -> dict[str, Any]:
    """Deepgram options: punctuation drives the segmenter; endpointing is tunable."""
    extra: dict[str, Any] = {"punctuate": True}
    if config.stt_endpointing_ms is not None:
        extra["endpointing"] = config.stt_endpointing_ms
    return extra


def make_translate(model: lk_llm.LLM, source_language: str, target_language: str) -> Translate:
    """Build the per-segment translate call: system prompt + context + segment."""
    instructions = translation_instructions(source_language, target_language)

    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        chat_ctx = lk_llm.ChatContext.empty()
        chat_ctx.add_message(role="system", content=instructions)
        chat_ctx.add_message(role="user", content=segment_user_message(segment, context))
        parts: list[str] = []
        async with model.chat(chat_ctx=chat_ctx) as stream:
            async for chunk in stream:
                if chunk.delta is not None and chunk.delta.content:
                    parts.append(chunk.delta.content)
        return "".join(parts).strip()

    return translate


class InterpreterPipeline:
    """One speaker's session plus the worker that feeds it translations."""

    def __init__(self, *, session: AgentSession, agent: TranslatorAgent, worker: SegmentWorker):
        self.session = session
        self.agent = agent
        self.worker = worker

    def attach(self) -> None:
        """Start feeding final transcripts to the worker. Call after ``session.start``."""
        self.session.on("user_input_transcribed", self._on_transcribed)
        self.worker.start()

    def _on_transcribed(self, ev: Any) -> None:
        if not ev.is_final:
            return
        self.worker.on_final_transcript(ev.transcript)
        # Never call session.clear_user_turn() here: it tears down and reopens
        # the STT stream, dropping speech not yet finalised. The session's
        # user-turn transcript buffer grows by one string per final instead,
        # which stays small even over a long meeting.

    async def drain(self, timeout_s: float) -> int:
        return await self.worker.drain(timeout_s)

    async def discard(self) -> int:
        return await self.worker.discard()

    async def aclose(self) -> None:
        await self.worker.aclose()
        await self.session.aclose()


def build_pipeline(
    source_language: str,
    pair: LanguagePair,
    config: Config,
    source_identity: str,
    on_error: Callable[[Exception], None],
) -> InterpreterPipeline:
    """Create the session and worker that hear ``source_language`` and speak the partner."""
    direction = direction_for(source_language, pair, config, source_identity)

    session = AgentSession(
        stt=inference.STT(
            model=config.stt_model,
            language=direction.source_language,
            extra_kwargs=stt_extra_kwargs(config),
        ),
        llm=None,  # translation runs outside the session's reply loop
        tts=inference.TTS(
            model=config.tts_model,
            voice=config.voice_for(direction.target_language),
            language=direction.target_language,
        ),
        vad=None,  # manual turns need no VAD
        turn_handling=turn_handling_options(),
        # No echo to cancel: SFU permissions keep the speaker from hearing
        # their own translation. The default warmup would silence the
        # speaker's audio to STT while their first translation plays.
        aec_warmup_duration=None,
    )
    agent = TranslatorAgent(
        source_language=direction.source_language,
        target_language=direction.target_language,
    )

    def speak(text: str) -> Playout:
        return session.say(text, allow_interruptions=False, add_to_chat_ctx=False)

    worker = SegmentWorker(
        segmenter=Segmenter(
            language=direction.source_language,
            idle_ms=config.segment_idle_ms,
            max_chars=config.segment_max_chars,
        ),
        translate=make_translate(
            inference.LLM(model=config.llm_model),
            direction.source_language,
            direction.target_language,
        ),
        speak=speak,
        on_error=on_error,
        context_segments=config.context_segments,
        identity=source_identity,
    )
    return InterpreterPipeline(session=session, agent=agent, worker=worker)

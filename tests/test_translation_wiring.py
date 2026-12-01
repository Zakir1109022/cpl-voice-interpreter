"""Wiring tests: AgentSession runs as a simultaneous interpreter, not a chatbot."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from livekit.agents import llm as lk_llm

from agent.config import load_config
from agent.translation import (
    InterpreterPipeline,
    make_translate,
    stt_extra_kwargs,
    turn_handling_options,
)


def cfg(**overrides: str):  # noqa: ANN201 - test helper
    env = {
        "LIVEKIT_URL": "wss://example.livekit.cloud",
        "LIVEKIT_API_KEY": "key",
        "LIVEKIT_API_SECRET": "secret",
        **overrides,
    }
    return load_config(env)


def test_turn_handling_keeps_audio_and_disables_interruptions() -> None:
    th = turn_handling_options()
    assert th["interruption"]["enabled"] is False
    assert th["interruption"]["discard_audio_if_uninterruptible"] is False


def test_turn_handling_never_auto_replies() -> None:
    th = turn_handling_options()
    assert th["turn_detection"] == "manual"
    assert th["preemptive_generation"]["enabled"] is False


def test_stt_extra_kwargs() -> None:
    assert stt_extra_kwargs(cfg()) == {"punctuate": True}
    assert stt_extra_kwargs(cfg(STT_ENDPOINTING_MS="300")) == {
        "punctuate": True,
        "endpointing": 300,
    }


class FakeEvent:
    def __init__(self, transcript: str, is_final: bool) -> None:
        self.transcript = transcript
        self.is_final = is_final


class FakeSession:
    def __init__(self) -> None:
        self.handlers: dict[str, list[Callable[[Any], None]]] = {}
        self.cleared = 0

    def on(self, event: str, cb: Callable[[Any], None]) -> None:
        self.handlers.setdefault(event, []).append(cb)

    def emit(self, event: str, payload: Any) -> None:
        for cb in self.handlers.get(event, []):
            cb(payload)

    def clear_user_turn(self) -> None:
        self.cleared += 1


class FakeWorker:
    def __init__(self) -> None:
        self.finals: list[str] = []
        self.started = False

    def on_final_transcript(self, text: str) -> None:
        self.finals.append(text)

    def start(self) -> None:
        self.started = True


def test_only_final_transcripts_reach_worker() -> None:
    session = FakeSession()
    worker = FakeWorker()
    pipeline = InterpreterPipeline(session=session, agent=None, worker=worker)  # type: ignore[arg-type]
    pipeline.attach()
    assert worker.started
    session.emit("user_input_transcribed", FakeEvent("hello wor", is_final=False))
    session.emit("user_input_transcribed", FakeEvent("hello world.", is_final=True))
    assert worker.finals == ["hello world."]


def test_finals_never_reset_the_stt_stream() -> None:
    # session.clear_user_turn() tears down and reopens the STT stream
    # (AudioRecognition._clear_user_turn -> _update_stt(None); _update_stt(stt)),
    # dropping speech Deepgram has not finalised yet. It must never run per final.
    session = FakeSession()
    pipeline = InterpreterPipeline(session=session, agent=None, worker=FakeWorker())  # type: ignore[arg-type]
    pipeline.attach()
    session.emit("user_input_transcribed", FakeEvent("one.", is_final=True))
    session.emit("user_input_transcribed", FakeEvent("two.", is_final=True))
    assert session.cleared == 0


async def test_session_has_no_aec_warmup(monkeypatch) -> None:  # noqa: ANN001
    # The speaker never hears their own translation (SFU permissions), so there
    # is no echo to cancel; the default 3 s warmup would replace the speaker's
    # audio with silence while their first translation plays.
    from agent.routing import parse_pair
    from agent.translation import build_pipeline

    for name, value in (
        ("LIVEKIT_URL", "wss://example.livekit.cloud"),
        ("LIVEKIT_API_KEY", "key"),
        ("LIVEKIT_API_SECRET", "secret-secret-secret-secret-secret"),
    ):
        monkeypatch.setenv(name, value)
    pipeline = build_pipeline("bn", parse_pair("bn-en"), cfg(), "alice", on_error=print)
    assert pipeline.session.options.aec_warmup_duration is None
    assert pipeline.session._aec_warmup_duration_explicit is True


class FakeStream:
    def __init__(self, parts: list[str | None]) -> None:
        self._parts = parts

    async def __aenter__(self) -> FakeStream:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    def __aiter__(self):  # noqa: ANN204
        async def gen():  # noqa: ANN202
            for part in self._parts:
                delta = None if part is None else lk_llm.ChoiceDelta(content=part)
                yield lk_llm.ChatChunk(id="x", delta=delta)

        return gen()


class FakeLLM:
    def __init__(self, parts: list[str | None]) -> None:
        self.parts = parts
        self.contexts: list[lk_llm.ChatContext] = []

    def chat(self, *, chat_ctx: lk_llm.ChatContext) -> FakeStream:
        self.contexts.append(chat_ctx)
        return FakeStream(self.parts)


async def test_translate_sends_system_prompt_and_segment_and_joins_stream() -> None:
    fake = FakeLLM([" আমরা", None, " শুরু করি। "])
    translate = make_translate(fake, "en", "bn")  # type: ignore[arg-type]
    out = await translate("Let us begin.", [("Hello.", "হ্যালো।")])
    assert out == "আমরা শুরু করি।"
    messages = [m for m in fake.contexts[0].items if m.type == "message"]
    assert [m.role for m in messages] == ["system", "user"]
    assert "from English into Bengali" in messages[0].text_content
    assert messages[1].text_content.endswith("<segment>Let us begin.</segment>")
    assert "<source>Hello.</source>" in messages[1].text_content

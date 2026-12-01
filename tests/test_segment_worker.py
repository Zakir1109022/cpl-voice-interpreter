"""SegmentWorker tests: ordered, never-cut-off translation of speech segments."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence

import pytest

from agent.prompts import ContextPair
from agent.segment_worker import SegmentWorker
from agent.segmenter import Segmenter

S1 = "first segment here."
S2 = "second segment here."
S3 = "third segment here."
S4 = "fourth segment here."


class FakePlayout:
    def __init__(self, done: bool = True) -> None:
        self.event = asyncio.Event()
        if done:
            self.event.set()

    async def wait_for_playout(self) -> None:
        await self.event.wait()


class Speaker:
    def __init__(self, auto_done: bool = True) -> None:
        self.spoken: list[str] = []
        self.playouts: list[FakePlayout] = []
        self.auto_done = auto_done

    def __call__(self, text: str) -> FakePlayout:
        self.spoken.append(text)
        playout = FakePlayout(done=self.auto_done)
        self.playouts.append(playout)
        return playout


def make_worker(
    translate,  # noqa: ANN001 - test helper
    speaker: Speaker,
    errors: list[Exception] | None = None,
    *,
    idle_ms: int = 60_000,
    context_segments: int = 3,
    llm_timeout_s: float = 1.0,
) -> SegmentWorker:
    sink = errors if errors is not None else []
    worker = SegmentWorker(
        segmenter=Segmenter(language="en", idle_ms=idle_ms, max_chars=200),
        translate=translate,
        speak=speaker,
        on_error=sink.append,
        context_segments=context_segments,
        llm_timeout_s=llm_timeout_s,
        retry_backoff_s=0.0,
        identity="alice",
    )
    worker.start()
    return worker


async def echo(segment: str, context: Sequence[ContextPair]) -> str:
    return f"T:{segment}"


async def settle(worker: SegmentWorker, timeout: float = 1.0) -> int:
    return await worker.drain(timeout)


async def test_segments_spoken_in_order_even_if_translation_speeds_vary() -> None:
    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        await asyncio.sleep(0.05 if segment == S1 else 0.0)
        return f"T:{segment}"

    speaker = Speaker()
    worker = make_worker(translate, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    assert await settle(worker) == 0
    assert speaker.spoken == [f"T:{S1}", f"T:{S2}"]
    await worker.aclose()


async def test_translation_overlaps_previous_playout() -> None:
    translated: list[str] = []

    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        translated.append(segment)
        return f"T:{segment}"

    speaker = Speaker(auto_done=False)
    worker = make_worker(translate, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    await asyncio.sleep(0.05)
    # First playout is still playing, yet the second segment is already translated.
    assert translated == [S1, S2]
    assert not speaker.playouts[0].event.is_set()
    await worker.aclose()


async def test_retry_once_then_success() -> None:
    calls = 0

    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("transient")
        return f"T:{segment}"

    speaker = Speaker()
    errors: list[Exception] = []
    worker = make_worker(translate, speaker, errors)
    worker.on_final_transcript(S1)
    assert await settle(worker) == 0
    assert speaker.spoken == [f"T:{S1}"]
    assert errors == []
    await worker.aclose()


async def test_failure_after_retry_skips_and_continues(caplog: pytest.LogCaptureFixture) -> None:
    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        if segment == S1:
            raise RuntimeError("429 quota exceeded")
        return f"T:{segment}"

    speaker = Speaker()
    errors: list[Exception] = []
    worker = make_worker(translate, speaker, errors)
    with caplog.at_level(logging.WARNING, logger="interpreter"):
        worker.on_final_transcript(S1)
        worker.on_final_transcript(S2)
        assert await settle(worker) == 0
    assert speaker.spoken == [f"T:{S2}"]
    assert len(errors) == 1
    assert any("quota" in r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING)
    await worker.aclose()


async def test_timeout_counts_as_failure() -> None:
    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        if segment == S1:
            await asyncio.sleep(1)
        return f"T:{segment}"

    speaker = Speaker()
    errors: list[Exception] = []
    worker = make_worker(translate, speaker, errors, llm_timeout_s=0.01)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    assert await settle(worker) == 0
    assert len(errors) == 1
    assert speaker.spoken == [f"T:{S2}"]
    await worker.aclose()


async def test_blank_translation_skipped() -> None:
    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        return "   " if segment == S1 else f"T:{segment}"

    speaker = Speaker()
    worker = make_worker(translate, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    assert await settle(worker) == 0
    assert speaker.spoken == [f"T:{S2}"]
    await worker.aclose()


async def test_context_window_bounded() -> None:
    seen: list[list[ContextPair]] = []

    async def translate(segment: str, context: Sequence[ContextPair]) -> str:
        seen.append(list(context))
        return f"T:{segment}"

    speaker = Speaker()
    worker = make_worker(translate, speaker, context_segments=2)
    for s in (S1, S2, S3, S4):
        worker.on_final_transcript(s)
    assert await settle(worker) == 0
    assert seen[0] == []
    assert seen[3] == [(S2, f"T:{S2}"), (S3, f"T:{S3}")]
    await worker.aclose()


async def test_idle_timer_flushes_without_new_input() -> None:
    speaker = Speaker()
    worker = make_worker(echo, speaker, idle_ms=50)
    worker.on_final_transcript("no punctuation here")
    await asyncio.sleep(0.2)
    assert speaker.spoken == ["T:no punctuation here"]
    await worker.aclose()


async def test_drain_flushes_buffer_and_waits_for_playout() -> None:
    speaker = Speaker(auto_done=False)
    worker = make_worker(echo, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    worker.on_final_transcript("an unfinished thought")

    async def release_later() -> None:
        while len(speaker.playouts) < 3:
            await asyncio.sleep(0.01)
        for playout in speaker.playouts:
            playout.event.set()

    releaser = asyncio.create_task(release_later())
    assert await worker.drain(1.0) == 0
    assert speaker.spoken == [f"T:{S1}", f"T:{S2}", "T:an unfinished thought"]
    assert all(p.event.is_set() for p in speaker.playouts)
    await releaser
    await worker.aclose()


async def test_drain_timeout_reports_unspoken(caplog: pytest.LogCaptureFixture) -> None:
    async def slow(segment: str, context: Sequence[ContextPair]) -> str:
        await asyncio.sleep(0.5)
        return f"T:{segment}"

    speaker = Speaker()
    worker = make_worker(slow, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    with caplog.at_level(logging.WARNING, logger="interpreter"):
        unspoken = await worker.drain(0.05)
    assert unspoken == 2
    assert any(r.levelno == logging.WARNING for r in caplog.records)
    await worker.aclose()


async def test_discard_drops_queue_and_returns_count() -> None:
    async def slow(segment: str, context: Sequence[ContextPair]) -> str:
        await asyncio.sleep(0.5)
        return f"T:{segment}"

    speaker = Speaker()
    worker = make_worker(slow, speaker)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    worker.on_final_transcript("buffered words")
    await asyncio.sleep(0.01)
    assert await worker.discard() == 3
    await asyncio.sleep(0.6)
    assert speaker.spoken == []


async def test_no_transcript_text_logged_at_info(caplog: pytest.LogCaptureFixture) -> None:
    speaker = Speaker()
    worker = make_worker(echo, speaker)
    with caplog.at_level(logging.INFO, logger="interpreter"):
        worker.on_final_transcript(S1)
        assert await settle(worker) == 0
    info = [r.getMessage() for r in caplog.records if r.levelno >= logging.INFO]
    assert info, "expected a per-segment INFO line"
    assert not any("segment here" in m for m in info)
    await worker.aclose()


async def test_speak_failure_reports_and_continues() -> None:
    class FlakySpeaker(Speaker):
        def __call__(self, text: str) -> FakePlayout:
            if text == f"T:{S1}":
                raise RuntimeError("AgentSession isn't running")
            return super().__call__(text)

    speaker = FlakySpeaker()
    errors: list[Exception] = []
    worker = make_worker(echo, speaker, errors)
    worker.on_final_transcript(S1)
    worker.on_final_transcript(S2)
    assert await settle(worker) == 0
    assert speaker.spoken == [f"T:{S2}"]
    assert len(errors) == 1
    await worker.aclose()

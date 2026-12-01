"""Per-speaker worker: translate segments in order and queue them for playback.

One worker per source participant. Final STT fragments go into a
``Segmenter``; every segment it flushes is queued here and translated by a
single sequential consumer, so the audio is always spoken in the order the
speaker said it. The consumer never waits for playback: while segment *n* is
playing, segment *n+1* is already being translated, which hides the LLM
latency behind the audio.

A queued segment is never dropped to catch up. The only ways a segment is not
spoken are: its translation fails twice (reported via ``on_error``), the
backlog is discarded (``discard``), or ``drain`` runs out of time. Each is
logged.

No LiveKit imports: ``translate`` and ``speak`` are injected, which keeps this
testable with fakes.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from .prompts import ContextPair
from .segmenter import Segmenter

logger = logging.getLogger("interpreter")

LLM_TIMEOUT_S = 5.0
RETRY_BACKOFF_S = 0.3
MAX_ATTEMPTS = 2

_QUOTA_MARKERS = ("quota", "429")


class Playout(Protocol):
    async def wait_for_playout(self) -> None: ...


Translate = Callable[[str, Sequence[ContextPair]], Awaitable[str]]
# Queues the audio and returns a handle; must not wait for playback.
Speak = Callable[[str], Playout]
OnError = Callable[[Exception], None]


@dataclass
class _Item:
    index: int
    text: str
    enqueued_at: float


class SegmentWorker:
    """Ordered translation queue for one speaker."""

    def __init__(
        self,
        *,
        segmenter: Segmenter,
        translate: Translate,
        speak: Speak,
        on_error: OnError,
        context_segments: int,
        llm_timeout_s: float = LLM_TIMEOUT_S,
        retry_backoff_s: float = RETRY_BACKOFF_S,
        identity: str = "",
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._segmenter = segmenter
        self._translate = translate
        self._speak = speak
        self._on_error = on_error
        self._llm_timeout_s = llm_timeout_s
        self._retry_backoff_s = retry_backoff_s
        self._identity = identity
        self._clock = clock
        self._context: deque[ContextPair] = deque(maxlen=context_segments)
        self._queue: asyncio.Queue[_Item] = asyncio.Queue()
        self._wake = asyncio.Event()
        self._tasks: list[asyncio.Task[None]] = []
        self._next_index = 0
        self._in_flight = False
        self._last_playout: Playout | None = None

    # -------------------------------------------------------------- lifecycle

    def start(self) -> None:
        self._tasks = [
            asyncio.create_task(self._run_queue(), name=f"segments-{self._identity}"),
            asyncio.create_task(self._run_idle_timer(), name=f"segment-idle-{self._identity}"),
        ]

    async def aclose(self) -> None:
        """Stop without draining."""
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tasks = []

    async def drain(self, timeout_s: float) -> int:
        """Speak everything buffered and queued; return how many segments were not spoken."""
        for segment in self._segmenter.drain():
            self._enqueue(segment)
        try:
            await asyncio.wait_for(self._wait_until_spoken(), timeout_s)
            return 0
        except (asyncio.TimeoutError, TimeoutError):
            unspoken = self._queue.qsize() + int(self._in_flight)
            logger.warning(
                "drain timed out after %.1fs for %s: %d segment(s) not spoken",
                timeout_s,
                self._identity,
                unspoken,
            )
            return unspoken

    async def discard(self) -> int:
        """Drop the buffer and the queue, stop the worker; return the dropped segment count."""
        dropped = int(self._segmenter.discard() > 0) + self._queue.qsize() + int(self._in_flight)
        while not self._queue.empty():
            self._queue.get_nowait()
            self._queue.task_done()
        await self.aclose()
        logger.info("discarded %d pending segment(s) for %s", dropped, self._identity)
        return dropped

    @property
    def queue_depth(self) -> int:
        return self._queue.qsize()

    # ------------------------------------------------------------------ input

    def on_final_transcript(self, text: str) -> None:
        for segment in self._segmenter.push(text, self._clock()):
            self._enqueue(segment)
        self._wake.set()  # the idle deadline moved

    def _enqueue(self, segment: str) -> None:
        self._queue.put_nowait(_Item(self._next_index, segment, self._clock()))
        self._next_index += 1

    # ---------------------------------------------------------------- workers

    async def _run_idle_timer(self) -> None:
        while True:
            deadline = self._segmenter.next_deadline()
            self._wake.clear()
            if deadline is None:
                await self._wake.wait()
                continue
            delay = deadline - self._clock()
            if delay > 0:
                try:
                    await asyncio.wait_for(self._wake.wait(), delay)
                    continue  # new input; recompute the deadline
                except (asyncio.TimeoutError, TimeoutError):
                    pass
            for segment in self._segmenter.poll(self._clock()):
                self._enqueue(segment)

    async def _run_queue(self) -> None:
        while True:
            item = await self._queue.get()
            self._in_flight = True
            try:
                await self._process(item)
            finally:
                self._in_flight = False
                self._queue.task_done()

    async def _process(self, item: _Item) -> None:
        started = self._clock()
        context = list(self._context)
        translation = await self._translate_with_retry(item, context)
        llm_done = self._clock()
        if translation is None:
            return
        if not translation.strip():
            logger.debug(
                "empty translation for segment %d of %s; skipped", item.index, self._identity
            )
            return
        text = translation.strip()
        try:
            self._last_playout = self._speak(text)
        except Exception as exc:  # noqa: BLE001 - a closed session must not kill the worker
            logger.warning(
                "segment %d of %s not spoken: %s", item.index, self._identity, type(exc).__name__
            )
            self._on_error(exc)
            return
        self._context.append((item.text, text))
        logger.debug("segment %d of %s: %r -> %r", item.index, self._identity, item.text, text)
        logger.info(
            "segment identity=%s idx=%d chars=%d queue=%d wait_ms=%d llm_ms=%d",
            self._identity,
            item.index,
            len(item.text),
            self._queue.qsize(),
            round((started - item.enqueued_at) * 1000),
            round((llm_done - started) * 1000),
        )

    async def _translate_with_retry(self, item: _Item, context: list[ContextPair]) -> str | None:
        last_exc: Exception | None = None
        for attempt in range(MAX_ATTEMPTS):
            try:
                return await asyncio.wait_for(
                    self._translate(item.text, context), self._llm_timeout_s
                )
            except Exception as exc:  # noqa: BLE001 - one segment must never stop the worker
                last_exc = exc
                if attempt < MAX_ATTEMPTS - 1:
                    await asyncio.sleep(self._retry_backoff_s)
        assert last_exc is not None
        detail = str(last_exc).lower()
        quota = " (quota / rate limit)" if any(m in detail for m in _QUOTA_MARKERS) else ""
        logger.warning(
            "segment %d of %s skipped: translation failed after %d attempts%s: %s",
            item.index,
            self._identity,
            MAX_ATTEMPTS,
            quota,
            type(last_exc).__name__,
        )
        self._on_error(last_exc)
        return None

    async def _wait_until_spoken(self) -> None:
        await self._queue.join()
        if self._last_playout is not None:
            await self._last_playout.wait_for_playout()


__all__ = [
    "LLM_TIMEOUT_S",
    "MAX_ATTEMPTS",
    "RETRY_BACKOFF_S",
    "OnError",
    "Playout",
    "SegmentWorker",
    "Speak",
    "Translate",
]

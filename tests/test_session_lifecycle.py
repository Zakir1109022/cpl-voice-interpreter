"""Close-path tests: what happens to a speaker's unspoken translations.

- Speaker leaves: the queued backlog is still spoken, up to DRAIN_TIMEOUT_S.
- Speaker changes language: the old backlog is stale and is discarded.
- Room shuts down: every session drains at once, within one shared cap.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import pytest
from livekit import rtc

from agent import session as session_module
from agent.config import load_config
from agent.routing import parse_pair
from agent.session import InterpreterManager


class FakePipeline:
    def __init__(self, drain_delay: float = 0.0, drain_error: Exception | None = None) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.drain_delay = drain_delay
        self.drain_error = drain_error
        self.session = self
        self.agent = object()

    # session surface used by InterpreterManager._ensure_session
    def on(self, event: str, cb: Any) -> None:
        pass

    async def start(self, **kwargs: Any) -> None:
        self.calls.append(("start",))

    def attach(self) -> None:
        self.calls.append(("attach",))

    async def drain(self, timeout_s: float) -> int:
        self.calls.append(("drain", timeout_s))
        if self.drain_error is not None:
            raise self.drain_error
        await asyncio.sleep(self.drain_delay)
        return 0

    async def discard(self) -> int:
        self.calls.append(("discard",))
        return 0

    async def aclose(self) -> None:
        self.calls.append(("aclose",))


class FakeLocalParticipant:
    def set_track_subscription_permissions(self, **kwargs: Any) -> None:
        pass

    async def publish_data(self, *args: Any, **kwargs: Any) -> None:
        pass


class FakeParticipant:
    def __init__(self, identity: str, language: str) -> None:
        self.identity = identity
        self.kind = rtc.ParticipantKind.PARTICIPANT_KIND_STANDARD
        self.attributes = {"language": language}


class FakeRoom:
    def __init__(self) -> None:
        self.remote_participants: dict[str, FakeParticipant] = {}
        self.local_participant = FakeLocalParticipant()

    def on(self, *args: Any) -> None:
        pass

    def off(self, *args: Any) -> None:
        pass


class FakeContext:
    def __init__(self) -> None:
        self.room = FakeRoom()


def make_manager(**env: str) -> InterpreterManager:
    config = load_config(
        {
            "LIVEKIT_URL": "wss://example.livekit.cloud",
            "LIVEKIT_API_KEY": "key",
            "LIVEKIT_API_SECRET": "secret",
            **env,
        }
    )
    return InterpreterManager(FakeContext(), config, parse_pair("bn-en"))  # type: ignore[arg-type]


async def wait_for(predicate: Any, timeout: float = 1.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.005)


async def cancel_spawned(manager: InterpreterManager) -> None:
    tasks = list(manager._tasks)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def test_disconnect_drains_with_config_timeout() -> None:
    manager = make_manager()
    old = FakePipeline()
    manager._sessions["alice"] = old  # type: ignore[assignment]
    manager.on_participant_disconnected(FakeParticipant("alice", "bn"))  # type: ignore[arg-type]
    await wait_for(lambda: ("aclose",) in old.calls)
    assert old.calls == [("drain", 15.0), ("aclose",)]
    await cancel_spawned(manager)


async def test_disconnect_uses_configured_drain_timeout() -> None:
    manager = make_manager(DRAIN_TIMEOUT_S="7")
    old = FakePipeline()
    manager._sessions["alice"] = old  # type: ignore[assignment]
    manager.on_participant_disconnected(FakeParticipant("alice", "bn"))  # type: ignore[arg-type]
    await wait_for(lambda: ("aclose",) in old.calls)
    assert old.calls[0] == ("drain", 7.0)
    await cancel_spawned(manager)


async def test_language_change_discards_old_pipeline(monkeypatch: pytest.MonkeyPatch) -> None:
    manager = make_manager()
    old = FakePipeline()
    new = FakePipeline()
    monkeypatch.setattr(session_module, "build_pipeline", lambda *a, **k: new)
    alice = FakeParticipant("alice", "en")
    manager._ctx.room.remote_participants["alice"] = alice  # type: ignore[assignment]
    manager._sessions["alice"] = old  # type: ignore[assignment]

    manager.on_attributes_changed({"language": "en"}, alice)  # type: ignore[arg-type]

    await wait_for(lambda: ("aclose",) in old.calls and ("attach",) in new.calls)
    assert old.calls == [("discard",), ("aclose",)]
    assert new.calls == [("start",), ("attach",)]
    assert manager._sessions["alice"] is new
    await cancel_spawned(manager)


async def test_shutdown_drains_all_concurrently() -> None:
    manager = make_manager()
    a = FakePipeline(drain_delay=0.1)
    b = FakePipeline(drain_delay=0.1)
    manager._sessions.update({"alice": a, "bob": b})  # type: ignore[arg-type]
    started = time.monotonic()
    await manager.aclose()
    elapsed = time.monotonic() - started
    assert elapsed < 0.19, f"drains ran sequentially ({elapsed:.2f}s)"
    for p in (a, b):
        assert p.calls == [("drain", 15.0), ("aclose",)]


async def test_teardown_errors_are_swallowed(caplog: pytest.LogCaptureFixture) -> None:
    manager = make_manager()
    broken = FakePipeline(drain_error=RuntimeError("boom"))
    manager._sessions["alice"] = broken  # type: ignore[assignment]
    with caplog.at_level(logging.WARNING, logger="interpreter"):
        await manager.aclose()
    assert broken.calls == [("drain", 15.0), ("aclose",)]
    assert any(r.levelno == logging.WARNING for r in caplog.records)

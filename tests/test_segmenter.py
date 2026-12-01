"""Segmenter tests: how final STT fragments become translatable segments."""

from __future__ import annotations

import pytest

from agent.segmenter import Segmenter


def seg(lang: str = "en", idle: int = 600, max_chars: int = 200) -> Segmenter:
    return Segmenter(language=lang, idle_ms=idle, max_chars=max_chars)


def test_flush_on_sentence_end() -> None:
    s = seg()
    out = s.push("Hello everyone, welcome to the meeting.", 0.0)
    assert out == ["Hello everyone, welcome to the meeting."]


def test_accumulates_until_sentence_end() -> None:
    s = seg()
    assert s.push("We will review", 0.0) == []
    assert s.push("the budget today.", 0.2) == ["We will review the budget today."]


def test_short_punctuated_fragment_held_then_merged() -> None:
    s = seg()
    assert s.push("Yes.", 0.0) == []
    assert s.push("I agree with the plan.", 0.3) == ["Yes. I agree with the plan."]


def test_flushes_completed_sentence_and_keeps_the_rest() -> None:
    s = seg()
    out = s.push("We reviewed the budget today. Next we will", 0.0)
    assert out == ["We reviewed the budget today."]
    assert s.drain() == ["Next we will"]


def test_decimal_point_is_not_a_sentence_end() -> None:
    s = seg()
    assert s.push("revenue grew by 3.5 percent", 0.0) == []


def test_idle_flush() -> None:
    s = seg()
    s.push("so the next step is", 0.0)
    assert s.poll(0.5) == []
    assert s.next_deadline() == pytest.approx(0.6)
    assert s.poll(0.6) == ["so the next step is"]
    assert s.next_deadline() is None


def test_idle_flush_ignores_min_length() -> None:
    s = seg()
    s.push("Yes.", 0.0)
    assert s.poll(0.7) == ["Yes."]


def test_bn_without_punctuation_flushes_on_idle() -> None:
    s = seg("bn")
    s.push("আমরা আজকে বাজেট নিয়ে কথা বলব", 0.0)
    assert s.poll(0.61) == ["আমরা আজকে বাজেট নিয়ে কথা বলব"]


def test_bn_danda_flushes() -> None:
    s = seg("bn")
    out = s.push("আমরা আজকে বাজেট নিয়ে কথা বলব।", 0.0)
    assert out == ["আমরা আজকে বাজেট নিয়ে কথা বলব।"]


def test_ja_joins_without_space_and_flushes_on_maru() -> None:
    s = seg("ja")
    s.push("本日は予算について", 0.0)
    assert s.push("話し合います。", 0.2) == ["本日は予算について話し合います。"]


def test_blank_fragments_ignored() -> None:
    s = seg()
    s.push("   ", 0.0)
    assert s.next_deadline() is None
    s.push("hello there friend", 1.0)
    s.push("", 1.5)
    assert s.next_deadline() == pytest.approx(1.6)


def test_max_chars_splits_at_last_boundary() -> None:
    s = seg(max_chars=30)
    out = s.push("first part of the thought, second part keeps going on", 0.0)
    assert out == ["first part of the thought,"]
    assert s.drain() == ["second part keeps going on"]


def test_ja_max_chars_splits_at_touten() -> None:
    s = seg("ja", max_chars=12)
    assert s.push("本日の会議では、予算と人員について", 0.0) == ["本日の会議では、"]


def test_max_chars_without_boundary_hard_cuts() -> None:
    s = seg("ja", max_chars=5)
    assert s.push("あいうえおかきくけこさ", 0.0) == ["あいうえお", "かきくけこ"]
    assert s.drain() == ["さ"]


def test_drain_and_discard() -> None:
    s = seg()
    s.push("unfinished thought", 0.0)
    assert s.drain() == ["unfinished thought"]
    assert s.drain() == []
    s.push("another one", 0.0)
    assert s.discard() == len("another one")
    assert s.drain() == []


def test_rejects_unknown_language() -> None:
    with pytest.raises(ValueError):
        Segmenter(language="xx", idle_ms=600, max_chars=200)

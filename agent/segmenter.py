"""Turn a stream of final STT fragments into translatable segments.

Simultaneous interpretation translates each sentence (or long clause) as soon
as the STT finalises it, instead of waiting for the speaker's whole turn. This
module decides where those segment boundaries fall. It is pure (no LiveKit
imports) and clock-free: callers pass monotonic timestamps in seconds.

A segment is flushed when:
1. the buffer holds a completed sentence (sentence-ending punctuation);
2. no new final fragment arrived for ``idle_ms`` (``poll``);
3. the buffer grows past ``max_chars`` -- split at the last clause boundary,
   else whitespace, else a hard cut.

Very short punctuated sentences ("Yes.") are held and merged with what comes
next so the listener does not hear choppy one-word utterances; the idle timer
still flushes them if the speaker stops.
"""

from __future__ import annotations

from .routing import validate_language

# Enders valid anywhere (Bengali danda, CJK full-width punctuation).
_WIDE_SENTENCE_ENDERS = frozenset("।。？！")
# ASCII enders count only when followed by whitespace or the buffer end, so a
# decimal point ("3.5") does not end a sentence.
_ASCII_SENTENCE_ENDERS = frozenset(".?!")
SENTENCE_ENDERS = _WIDE_SENTENCE_ENDERS | _ASCII_SENTENCE_ENDERS
CLAUSE_BOUNDARIES = frozenset(",、，")

MIN_SEGMENT_WORDS = 3
MIN_SEGMENT_CHARS_CJK = 6

# Languages written without spaces between words.
_UNSPACED_LANGUAGES = frozenset({"ja"})


class Segmenter:
    """Accumulates final STT fragments and emits segments to translate."""

    def __init__(self, *, language: str, idle_ms: int, max_chars: int) -> None:
        self._language = validate_language(language)
        self._idle_s = idle_ms / 1000.0
        self._max_chars = max_chars
        self._unspaced = self._language in _UNSPACED_LANGUAGES
        self._buffer = ""
        self._last_push = 0.0

    # ------------------------------------------------------------------ input

    def push(self, fragment: str, now: float) -> list[str]:
        """Add one final fragment; return segments completed by punctuation or length."""
        text = fragment.strip()
        if not text:
            return []
        if self._buffer:
            joiner = "" if self._unspaced else " "
            self._buffer = f"{self._buffer}{joiner}{text}"
        else:
            self._buffer = text
        self._last_push = now

        out: list[str] = []
        sentence = self._take_completed_sentences()
        if sentence:
            out.append(sentence)
        out.extend(self._take_overlong())
        return out

    def poll(self, now: float) -> list[str]:
        """Flush the whole buffer once the speaker has been idle long enough."""
        deadline = self.next_deadline()
        if deadline is None or now < deadline:
            return []
        return self.drain()

    def next_deadline(self) -> float | None:
        """Monotonic time at which ``poll`` will flush, or None if nothing is buffered."""
        if not self._buffer:
            return None
        return self._last_push + self._idle_s

    def drain(self) -> list[str]:
        """Return whatever is buffered as one segment, regardless of length."""
        if not self._buffer:
            return []
        segment, self._buffer = self._buffer, ""
        return [segment]

    def discard(self) -> int:
        """Drop the buffer; return how many characters were dropped."""
        dropped = len(self._buffer)
        self._buffer = ""
        return dropped

    # --------------------------------------------------------------- internals

    def _last_sentence_end(self) -> int:
        """Index just past the last sentence ender in the buffer, or -1."""
        buf = self._buffer
        for i in range(len(buf) - 1, -1, -1):
            ch = buf[i]
            if ch in _WIDE_SENTENCE_ENDERS:
                return i + 1
            if ch in _ASCII_SENTENCE_ENDERS and (i + 1 == len(buf) or buf[i + 1].isspace()):
                return i + 1
        return -1

    def _long_enough(self, text: str) -> bool:
        if self._unspaced:
            return len(text) >= MIN_SEGMENT_CHARS_CJK
        return len(text.split()) >= MIN_SEGMENT_WORDS

    def _take_completed_sentences(self) -> str | None:
        end = self._last_sentence_end()
        if end < 0:
            return None
        head = self._buffer[:end].strip()
        if not self._long_enough(head):
            return None  # hold; merge with the next fragment or flush on idle
        self._buffer = self._buffer[end:].strip()
        return head

    def _split_index(self) -> int:
        """Length of the head to cut from an overlong buffer."""
        window = self._buffer[: self._max_chars]
        for i in range(len(window) - 1, -1, -1):
            if window[i] in CLAUSE_BOUNDARIES:
                return i + 1  # keep the comma with the head
        for i in range(len(window) - 1, 0, -1):
            if window[i].isspace():
                return i
        return self._max_chars

    def _take_overlong(self) -> list[str]:
        out: list[str] = []
        while len(self._buffer) > self._max_chars:
            cut = self._split_index()
            head = self._buffer[:cut].strip()
            self._buffer = self._buffer[cut:].strip()
            if head:
                out.append(head)
        return out


__all__ = [
    "CLAUSE_BOUNDARIES",
    "MIN_SEGMENT_CHARS_CJK",
    "MIN_SEGMENT_WORDS",
    "SENTENCE_ENDERS",
    "Segmenter",
]

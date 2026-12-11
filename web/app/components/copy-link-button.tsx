"use client";

import { useEffect, useState } from "react";

const COPIED_FEEDBACK_MS = 2000;

/**
 * Copies a link to the clipboard. When the clipboard is unavailable (an
 * insecure origin, or permission denied) the link is shown as selectable text
 * so it can still be copied by hand.
 */
export function CopyLinkButton({ text, label = "Copy meeting link" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch (err) {
      console.warn("Clipboard write failed; showing the link instead", err);
      setState("failed");
    }
  };

  return (
    <div className="copy-link">
      <button type="button" className="btn" onClick={() => void copy()} disabled={!text}>
        <span aria-live="polite">{state === "copied" ? "Copied" : label}</span>
      </button>
      {state === "failed" && (
        <input className="input copy-link-text" readOnly value={text} aria-label="Meeting link" onFocus={(e) => e.currentTarget.select()} />
      )}
    </div>
  );
}

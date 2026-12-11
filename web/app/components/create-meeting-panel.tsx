"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, PointerEvent } from "react";
import type { PairCode } from "@/lib/pairs";
import { isBackdropClick } from "@/lib/backdrop-click";
import { createMeeting, type CreatedMeeting } from "@/lib/create-meeting";
import { CopyLinkButton } from "./copy-link-button";
import { IconSpark } from "./meeting-room";
import { DEFAULT_PAIR, PAIR_INFO, PAIR_ORDER } from "./language-info";

/**
 * Slide-over panel holding the staff create-meeting form. A native <dialog>
 * opened with showModal() gives the focus trap, Esc to close and an inert
 * page behind it without extra code.
 */
export function CreateMeetingPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const passcodeRef = useRef<HTMLInputElement>(null);
  // Bumped on every submit and every close, so a response that arrives after
  // the panel was closed (or resubmitted) is dropped instead of shown later.
  const requestId = useRef(0);
  const pressTarget = useRef<EventTarget | null>(null);
  const [passcode, setPasscode] = useState("");
  const [pair, setPair] = useState<PairCode>(DEFAULT_PAIR);
  const [created, setCreated] = useState<CreatedMeeting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // React does not render autoFocus as an attribute, so showModal() would
      // focus the close button; start on the passcode instead.
      passcodeRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // The pair is kept between opens; the passcode and any result are not.
  const reset = () => {
    requestId.current += 1;
    setPasscode("");
    setCreated(null);
    setError(null);
    setLoading(false);
  };

  // Fires for the × button, Esc and backdrop clicks alike, since all of them
  // end in dialog.close().
  const handleClose = () => {
    reset();
    onClose();
  };

  // .create-panel-body fills the dialog, so only the backdrop targets the
  // dialog itself; the press target rules out drags that end there.
  const handlePointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    pressTarget.current = event.target;
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    const backdrop = isBackdropClick(pressTarget.current, event.target, event.currentTarget);
    pressTarget.current = null;
    if (backdrop) dialogRef.current?.close();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const id = ++requestId.current;
    setError(null);
    setCreated(null);
    setLoading(true);
    const result = await createMeeting({ passcode, pair });
    if (id !== requestId.current) return;
    setLoading(false);
    if (result.ok) setCreated(result.meeting);
    else setError(result.error);
  };

  const fullUrl = created ? `${window.location.origin}${created.url}` : "";

  return (
    <dialog
      ref={dialogRef}
      className="create-panel"
      aria-labelledby="create-panel-title"
      onClose={handleClose}
      onPointerDown={handlePointerDown}
      onClick={handleBackdropClick}
    >
      <div className="create-panel-body">
        <div className="create-panel-head">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <div className="brand-copy">
            <h2 id="create-panel-title" className="brand-title">
              New meeting
            </h2>
            <p className="brand-sub">Create a link to share with your clients</p>
          </div>
          <button
            type="button"
            className="btn create-panel-close"
            aria-label="Close"
            onClick={() => dialogRef.current?.close()}
          >
            ×
          </button>
        </div>

        <form onSubmit={submit} className="create-panel-form">
          <label className="field">
            <span className="section-label">Staff passcode</span>
            <input
              type="password"
              autoComplete="current-password"
              ref={passcodeRef}
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              className="input"
              required
            />
          </label>

          <label className="field">
            <span className="section-label">Language pair</span>
            <select value={pair} onChange={(e) => setPair(e.target.value as PairCode)} className="input">
              {PAIR_ORDER.map((option) => (
                <option key={option} value={option}>
                  {PAIR_INFO[option].label}
                </option>
              ))}
            </select>
          </label>

          <button type="submit" className="btn btn--primary join-submit" disabled={loading}>
            {loading ? "Creating…" : "Create meeting"}
          </button>
          {error && (
            <p className="error-text join-error" role="alert">
              {error}
            </p>
          )}
        </form>

        {created && (
          <div className="result-panel" role="status" aria-live="polite">
            <label className="field">
              <span className="section-label">Meeting link</span>
              <input className="input" readOnly value={fullUrl} onFocus={(e) => e.currentTarget.select()} />
            </label>
            <p className="brand-sub">Expires {new Date(created.exp * 1000).toLocaleDateString()}</p>
            <div className="meeting-actions">
              <CopyLinkButton text={fullUrl} label="Copy link" />
              <a className="btn btn--primary" href={created.url}>
                Join now
              </a>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

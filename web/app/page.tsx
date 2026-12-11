"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { PairCode } from "@/lib/pairs";
import { CopyLinkButton } from "./components/copy-link-button";
import { IconSpark } from "./components/meeting-room";
import { DEFAULT_PAIR, PAIR_INFO, PAIR_ORDER } from "./components/language-info";

type CreatedMeeting = { url: string; exp: number };

/** Staff page: create a meeting and share its link with clients. */
export default function Home() {
  const [passcode, setPasscode] = useState("");
  const [pair, setPair] = useState<PairCode>(DEFAULT_PAIR);
  const [created, setCreated] = useState<CreatedMeeting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setCreated(null);
    setLoading(true);
    try {
      const res = await fetch("/api/meetings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode, pair }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Could not create the meeting (${res.status})`);
      setCreated({ url: data.url, exp: data.exp });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the meeting");
    } finally {
      setLoading(false);
    }
  };

  const fullUrl = created ? `${window.location.origin}${created.url}` : "";

  return (
    <main>
      <form onSubmit={create} className="join">
        <div className="join-head">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <div className="brand-copy">
            <h1 className="brand-title">New meeting</h1>
            <p className="brand-sub">Create a link to share with your clients</p>
          </div>
        </div>

        <label className="field">
          <span className="section-label">Staff passcode</span>
          <input
            type="password"
            autoComplete="current-password"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className="input"
            required
          />
        </label>

        <label className="field">
          <span className="section-label">Language pair</span>
          <select
            value={pair}
            onChange={(e) => setPair(e.target.value as PairCode)}
            className="input"
          >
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

        {created && (
          <div className="result-panel" role="status" aria-live="polite">
            <label className="field">
              <span className="section-label">Meeting link</span>
              <input
                className="input"
                readOnly
                value={fullUrl}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <p className="brand-sub">
              Expires {new Date(created.exp * 1000).toLocaleDateString()}
            </p>
            <div className="meeting-actions">
              <CopyLinkButton text={fullUrl} label="Copy link" />
              <a className="btn btn--primary" href={created.url}>
                Join now
              </a>
            </div>
          </div>
        )}
      </form>
    </main>
  );
}

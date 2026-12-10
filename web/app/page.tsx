"use client";

import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Language, PairCode } from "@/lib/pairs";
import { IconSpark, MeetingRoom } from "./components/meeting-room";
import {
  DEFAULT_PAIR,
  LANGUAGE_INFO,
  PAIR_INFO,
  PAIR_ORDER,
  languagesOf,
  targetOf,
} from "./components/language-info";

export default function Home() {
  const [identity, setIdentity] = useState("");
  const [pair, setPair] = useState<PairCode>(DEFAULT_PAIR);
  const [language, setLanguage] = useState<Language>(languagesOf(DEFAULT_PAIR)[0]);
  const [token, setToken] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const identityInput = useRef<HTMLInputElement>(null);

  const livekitUrl = useMemo(() => {
    if (url) return url;
    return process.env.NEXT_PUBLIC_LIVEKIT_URL || "";
  }, [url]);

  const changePair = (next: PairCode) => {
    setPair(next);
    const options = languagesOf(next);
    if (!options.includes(language)) setLanguage(options[0]);
  };

  const languageOptions = languagesOf(pair);

  const onJoinSubmit = (event: FormEvent) => {
    event.preventDefault();
    void fetchToken();
  };

  const fetchToken = async () => {
    const entered = (identityInput.current?.value ?? identity).trim();
    if (!entered) {
      setError("Enter an identity to join.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: entered, language, pair }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Token request failed (${res.status})`);
      }
      const data = await res.json();
      setToken(data.token);
      if (data.url) setUrl(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch token");
    } finally {
      setLoading(false);
    }
  };

  if (token && livekitUrl) {
    return (
      <main>
        <MeetingRoom token={token} serverUrl={livekitUrl} />
      </main>
    );
  }

  return (
    <main>
      <form onSubmit={onJoinSubmit} className="join">
        <div className="join-head">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <div className="brand-copy">
            <h1 className="brand-title">Join Meeting</h1>
            <p className="brand-sub">Live interpretation for the room</p>
          </div>
        </div>

        <label className="field">
          <span className="section-label">Identity</span>
          <input
            ref={identityInput}
            value={identity}
            onChange={(e) => setIdentity(e.target.value)}
            placeholder="e.g. alice"
            className="input"
          />
        </label>

        <label className="field">
          <span className="section-label">Language pair</span>
          <select
            value={pair}
            onChange={(e) => changePair(e.target.value as PairCode)}
            className="input"
          >
            {PAIR_ORDER.map((option) => (
              <option key={option} value={option}>
                {PAIR_INFO[option].label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="section-label">Your language</span>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
            className="input"
          >
            {languageOptions.map((option) => (
              <option key={option} value={option}>
                {LANGUAGE_INFO[option].name} (will receive{" "}
                {LANGUAGE_INFO[targetOf(option, pair)].name} translation)
              </option>
            ))}
          </select>
        </label>

        <button type="submit" className="btn btn--primary join-submit" disabled={loading}>
          {loading ? "Joining…" : "Join Room"}
        </button>
        {error && <p className="error-text join-error">{error}</p>}
      </form>
    </main>
  );
}

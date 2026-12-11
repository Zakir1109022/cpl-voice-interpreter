"use client";

import { Suspense, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useParams, useSearchParams } from "next/navigation";
import type { Language } from "@/lib/pairs";
import { parseMeetingParams, type MeetingParams } from "@/lib/meeting-params";
import { IconSpark, MeetingRoom } from "../../components/meeting-room";
import { LANGUAGE_INFO, PAIR_INFO, languagesOf, targetOf } from "../../components/language-info";

function CardHead({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="join-head">
      <span className="brand-mark" aria-hidden="true">
        <IconSpark />
      </span>
      <div className="brand-copy">
        <h1 className="brand-title">{title}</h1>
        <p className="brand-sub">{subtitle}</p>
      </div>
    </div>
  );
}

function JoinMeeting({ meeting }: { meeting: MeetingParams }) {
  const [identity, setIdentity] = useState("");
  const [language, setLanguage] = useState<Language>(languagesOf(meeting.pair)[0]);
  const [token, setToken] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const serverUrl = url || process.env.NEXT_PUBLIC_LIVEKIT_URL || "";

  const join = async (event: FormEvent) => {
    event.preventDefault();
    const entered = identity.trim();
    if (!entered) {
      setError("Enter your name to join.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: entered, language, ...meeting }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Token request failed (${res.status})`);
      setToken(data.token);
      if (data.url) setUrl(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join the meeting");
    } finally {
      setLoading(false);
    }
  };

  if (token && serverUrl) {
    return <MeetingRoom token={token} serverUrl={serverUrl} />;
  }

  return (
    <form onSubmit={join} className="join">
      <CardHead title="Join Meeting" subtitle={`Live ${PAIR_INFO[meeting.pair].label} interpretation`} />

      <label className="field">
        <span className="section-label">Your name</span>
        <input
          value={identity}
          onChange={(e) => setIdentity(e.target.value)}
          placeholder="e.g. Rahim Uddin"
          autoComplete="name"
          maxLength={64}
          required
          className="input"
        />
      </label>

      <label className="field">
        <span className="section-label">Your language</span>
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value as Language)}
          className="input"
        >
          {languagesOf(meeting.pair).map((option) => (
            <option key={option} value={option}>
              {LANGUAGE_INFO[option].name} (will receive{" "}
              {LANGUAGE_INFO[targetOf(option, meeting.pair)].name} translation)
            </option>
          ))}
        </select>
      </label>

      <button type="submit" className="btn btn--primary join-submit" disabled={loading}>
        {loading ? "Joining…" : "Join Room"}
      </button>
      {error && (
        <p className="error-text join-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function MeetingLinkPage() {
  const params = useParams<{ room: string }>();
  const search = useSearchParams();
  const meeting = useMemo(
    () => parseMeetingParams(decodeURIComponent(params.room ?? ""), search),
    [params.room, search],
  );

  if (!meeting) {
    return (
      <div className="join">
        <CardHead title="Meeting link incomplete" subtitle="Live interpretation for the room" />
        <p className="error-text" role="alert">
          This meeting link is incomplete. Ask the organiser to send it again.
        </p>
      </div>
    );
  }
  return <JoinMeeting meeting={meeting} />;
}

export default function Page() {
  return (
    <main>
      {/* useSearchParams needs a Suspense boundary for `next build` */}
      <Suspense fallback={null}>
        <MeetingLinkPage />
      </Suspense>
    </main>
  );
}

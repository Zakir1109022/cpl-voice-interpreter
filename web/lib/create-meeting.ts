import type { PairCode } from "./pairs";

export type CreatedMeeting = { url: string; exp: number };
export type CreateMeetingResult = { ok: true; meeting: CreatedMeeting } | { ok: false; error: string };

const GENERIC_ERROR = "Could not create the meeting";

/**
 * Asks /api/meetings for a new meeting link. Never throws: every failure
 * comes back as `ok: false` with a message the staff page can show as is.
 */
export async function createMeeting(
  input: { passcode: string; pair: PairCode },
  fetchImpl: typeof fetch = fetch,
): Promise<CreateMeetingResult> {
  let res: Response;
  try {
    res = await fetchImpl("/api/meetings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: input.passcode, pair: input.pair }),
    });
  } catch (err) {
    console.warn("[createMeeting] request failed", err);
    return { ok: false, error: GENERIC_ERROR };
  }

  // A proxy error page is HTML, not JSON; fall back to the status code.
  const raw: unknown = await res.json().catch(() => ({}));
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!res.ok) {
    const message = typeof data.error === "string" && data.error ? data.error : `${GENERIC_ERROR} (${res.status})`;
    return { ok: false, error: message };
  }
  if (typeof data.url !== "string" || typeof data.exp !== "number") {
    return { ok: false, error: GENERIC_ERROR };
  }
  return { ok: true, meeting: { url: data.url, exp: data.exp } };
}

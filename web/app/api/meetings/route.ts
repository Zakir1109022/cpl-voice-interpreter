import { NextResponse } from "next/server";
import { readMeetingConfig } from "@/lib/meeting-config";
import { meetingPath, newRoomId, signMeeting } from "@/lib/meeting-link";
import { LANGUAGE_PAIRS, normalizePair } from "@/lib/pairs";
import { clientIp, createFailureLimiter, passcodeMatches } from "@/lib/staff-auth";

const SECONDS_PER_DAY = 86_400;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

// In-process only: adequate for a single Next.js server; see the design doc's risks.
const failures = createFailureLimiter({ maxFailures: MAX_FAILURES, windowMs: FAILURE_WINDOW_MS });

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Creates a meeting for staff: a fresh room and a signed, expiring link that
 * clients use to join. The passcode is the only thing that can create rooms,
 * because /api/token only admits joins carrying a valid signature.
 */
export async function POST(request: Request) {
  const settings = readMeetingConfig();
  if (!settings.ok) {
    console.error(`[api/meetings] invalid server configuration: ${settings.problems.join(", ")}`);
    return errorResponse("Server is not configured for meetings", 500);
  }
  const { passcode, secret, ttlDays, trustProxy } = settings.config;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("Request body must be valid JSON", 400);
  }
  const payload = (body ?? {}) as Record<string, unknown>;

  const ip = clientIp(request, trustProxy);
  if (ip && failures.isLocked(ip)) {
    return errorResponse("Too many incorrect attempts. Try again later.", 429);
  }

  const given = typeof payload.passcode === "string" ? payload.passcode : "";
  if (!passcodeMatches(given, passcode)) {
    if (ip) failures.recordFailure(ip);
    return errorResponse("Incorrect staff passcode", 401);
  }

  const pair = normalizePair(typeof payload.pair === "string" ? payload.pair : "");
  if (!pair) {
    return errorResponse(`pair must be one of: ${Object.keys(LANGUAGE_PAIRS).join(", ")}`, 400);
  }

  const room = newRoomId();
  const exp = Math.floor(Date.now() / 1000) + ttlDays * SECONDS_PER_DAY;
  const link = { room, pair, exp, sig: signMeeting(room, pair, exp, secret) };
  return NextResponse.json({ ...link, url: meetingPath(link) });
}

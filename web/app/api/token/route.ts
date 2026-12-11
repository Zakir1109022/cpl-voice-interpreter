import {
  AccessToken,
  AgentDispatchClient,
  RoomAgentDispatch,
  RoomConfiguration,
} from "livekit-server-sdk";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { readMeetingConfig } from "@/lib/meeting-config";
import { verifyMeeting } from "@/lib/meeting-link";
import { LANGUAGE_PAIRS, normalizePair } from "@/lib/pairs";

const DEFAULT_AGENT_NAME = "meeting-interpreter";
const DEFAULT_TOKEN_TTL_SECONDS = 3600;

// Room names are user-supplied, so keep them to a conservative character set
// rather than forwarding arbitrary strings.
const ROOM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** The server SDK talks to the Room/Agent APIs over HTTP(S), not websockets. */
function toHttpUrl(livekitUrl: string): string {
  if (livekitUrl.startsWith("wss://")) return `https://${livekitUrl.slice("wss://".length)}`;
  if (livekitUrl.startsWith("ws://")) return `http://${livekitUrl.slice("ws://".length)}`;
  return livekitUrl;
}

function tokenTtlSeconds(): number {
  const parsed = Number.parseInt((process.env.TOKEN_TTL_SECONDS ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TOKEN_TTL_SECONDS;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// Clients type their real name, in any script and with spaces. It is shown as the
// participant name; the LiveKit identity (which also ends up in translated track
// names) is derived from it, ASCII-only and with a random suffix so two people
// with the same name never knock each other out of the room.
const MAX_NAME_LENGTH = 64;
const IDENTITY_SLUG_LENGTH = 32;
const IDENTITY_SUFFIX_BYTES = 3;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function identityFor(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._@-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, IDENTITY_SLUG_LENGTH);
  return `${slug || "guest"}-${randomBytes(IDENTITY_SUFFIX_BYTES).toString("hex")}`;
}

/** Link expiry as integer Unix seconds, from a number or a string of digits; NaN otherwise. */
function parseExp(value: unknown): number {
  if (typeof value === "number") return value;
  const text = asString(value);
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

function pairMetadata(pair: string): string {
  return JSON.stringify({ pair });
}

/** Recover a canonical pair from dispatch/room metadata, or "" when absent. */
function pairFromMetadata(metadata: string | undefined): string {
  if (!metadata) return "";
  const raw = metadata.trim();
  if (!raw) return "";
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && "pair" in parsed) {
        return normalizePair(asString((parsed as { pair?: unknown }).pair));
      }
    } catch {
      return "";
    }
    return "";
  }
  return normalizePair(raw);
}

/**
 * Creates a token for one participant and makes sure the interpreter agent is
 * dispatched to the room.
 *
 * Only joins carrying a meeting link signed by /api/meetings are admitted: the
 * signature covers room, pair and expiry, and is checked before LiveKit is
 * contacted, so a client cannot invent a room (and agent cost) on their own.
 * Expiry is checked only here; a meeting in progress is not cut off.
 *
 * The room's language pair flows to the agent through two channels: the token's
 * `roomConfig.metadata` (applied atomically when LiveKit creates the room) and,
 * for rooms that already exist, the dispatch metadata. Because one room runs one
 * pair, a join that requests a conflicting pair is rejected instead of silently
 * mis-translating.
 *
 * Dispatch is deduplicated two ways: the token carries a `roomConfig.agents`
 * entry and an explicit dispatch is created only when none is recorded for this
 * agent name. Two jobs in one room would each publish translated audio, so a
 * second dispatch must never be created for a room that already has one.
 */
export async function POST(request: Request) {
  const apiKey = asString(process.env.LIVEKIT_API_KEY);
  const apiSecret = asString(process.env.LIVEKIT_API_SECRET);
  const livekitUrl = asString(process.env.LIVEKIT_URL || process.env.NEXT_PUBLIC_LIVEKIT_URL);
  const agentName = asString(process.env.AGENT_NAME) || DEFAULT_AGENT_NAME;

  const missing = [
    ["LIVEKIT_API_KEY", apiKey],
    ["LIVEKIT_API_SECRET", apiSecret],
    ["LIVEKIT_URL", livekitUrl],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    console.error(`[api/token] missing server configuration: ${missing.join(", ")}`);
    return errorResponse("Server is not configured for token generation", 500);
  }
  const settings = readMeetingConfig();
  if (!settings.ok) {
    console.error(`[api/token] invalid server configuration: ${settings.problems.join(", ")}`);
    return errorResponse("Server is not configured for token generation", 500);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("Request body must be valid JSON", 400);
  }

  const payload = (body ?? {}) as Record<string, unknown>;
  const name = asString(payload.identity);
  const language = asString(payload.language).toLowerCase();
  const room = asString(payload.room);
  const pair = normalizePair(asString(payload.pair));

  const check = verifyMeeting(
    { room, pair: asString(payload.pair), exp: parseExp(payload.exp), sig: asString(payload.sig) },
    settings.config.secret,
    Math.floor(Date.now() / 1000),
  );
  if (check === "invalid") return errorResponse("This meeting link is invalid", 403);
  if (check === "expired") return errorResponse("This meeting link has expired", 403);
  if (!pair) {
    return errorResponse(`pair must be one of: ${Object.keys(LANGUAGE_PAIRS).join(", ")}`, 400);
  }
  const pairLanguages = LANGUAGE_PAIRS[pair];

  if (name.length === 0 || name.length > MAX_NAME_LENGTH || CONTROL_CHARS.test(name)) {
    return errorResponse(`Enter a name of 1-${MAX_NAME_LENGTH} characters`, 400);
  }
  if (!(pairLanguages as readonly string[]).includes(language)) {
    return errorResponse(`language must be one of: ${pairLanguages.join(", ")}`, 400);
  }
  if (!ROOM_PATTERN.test(room)) {
    return errorResponse("room must be 1-64 characters using letters, digits, '_' or '-'", 400);
  }

  try {
    const httpUrl = toHttpUrl(livekitUrl);
    const metadata = pairMetadata(pair);

    // listDispatch fails when the room does not exist yet, in which case the
    // token's roomConfig dispatches the agent as the room is created
    const dispatchClient = new AgentDispatchClient(httpUrl, apiKey, apiSecret);
    const dispatches = await dispatchClient.listDispatch(room).catch(() => null);
    const existing = dispatches?.find((d) => d.agentName === agentName);
    if (existing) {
      const existingPair = pairFromMetadata(existing.metadata);
      if (existingPair && existingPair !== pair) {
        return errorResponse(
          `Room '${room}' is already set to language pair '${existingPair}'`,
          409,
        );
      }
    } else if (dispatches !== null) {
      await dispatchClient.createDispatch(room, agentName, { metadata });
    }

    const token = new AccessToken(apiKey, apiSecret, {
      identity: identityFor(name),
      name,
      ttl: tokenTtlSeconds(),
      attributes: { language, pair },
    });
    token.addGrant({
      roomJoin: true,
      room,
      canSubscribe: true,
      canPublish: true,
      canPublishData: true,
    });
    token.roomConfig = new RoomConfiguration({
      metadata,
      agents: [new RoomAgentDispatch({ agentName, metadata })],
    });

    return NextResponse.json({ token: await token.toJwt(), url: livekitUrl });
  } catch (error) {
    // server-side detail stays in the server logs; the client gets a generic message
    console.error(`[api/token] failed to create a token for room '${room}'`, error);
    return errorResponse("Failed to create a join token", 500);
  }
}

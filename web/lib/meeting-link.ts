import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isPairCode, type PairCode } from "./pairs";

export type MeetingLink = { room: string; pair: PairCode; exp: number; sig: string };
export type LinkCheck = "ok" | "invalid" | "expired";

// Bump when the signed fields change so old and new links never verify each other.
const SIGNATURE_VERSION = "v1";
const ROOM_ID_PREFIX = "m-";
const ROOM_ID_BYTES = 12; // 12 bytes -> 16 base64url characters

/** A random, unguessable room name that satisfies the token route's ROOM_PATTERN. */
export function newRoomId(): string {
  return ROOM_ID_PREFIX + randomBytes(ROOM_ID_BYTES).toString("base64url");
}

export function signMeeting(room: string, pair: PairCode, exp: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${SIGNATURE_VERSION}|${room}|${pair}|${exp}`)
    .digest("base64url");
}

/**
 * Checks a link's signature before its expiry, so a tampered link is always
 * reported as invalid rather than leaking whether it would have expired.
 */
export function verifyMeeting(
  link: { room: string; pair: string; exp: number; sig: string },
  secret: string,
  nowSeconds: number,
): LinkCheck {
  if (!isPairCode(link.pair) || !Number.isSafeInteger(link.exp)) return "invalid";
  const expected = Buffer.from(signMeeting(link.room, link.pair, link.exp, secret));
  const given = Buffer.from(link.sig);
  // timingSafeEqual throws on a length mismatch; a wrong length is simply invalid
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";
  return link.exp > nowSeconds ? "ok" : "expired";
}

export function meetingPath(link: MeetingLink): string {
  const query = new URLSearchParams({ pair: link.pair, exp: String(link.exp), sig: link.sig });
  return `/m/${link.room}?${query.toString()}`;
}

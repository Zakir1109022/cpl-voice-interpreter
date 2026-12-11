import { isPairCode, type PairCode } from "./pairs";

export type MeetingParams = { room: string; pair: PairCode; exp: string; sig: string };

/**
 * Reads a meeting link's parts in the browser. The server verifies the
 * signature; this only rejects links that are visibly incomplete, so the join
 * form is never shown for a link that cannot work.
 */
export function parseMeetingParams(room: string, params: URLSearchParams): MeetingParams | null {
  const pair = params.get("pair") ?? "";
  const exp = params.get("exp") ?? "";
  const sig = params.get("sig") ?? "";
  if (!room || !exp || !sig || !isPairCode(pair)) return null;
  return { room, pair, exp, sig };
}

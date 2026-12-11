import { describe, expect, it } from "vitest";
import { meetingPath, signMeeting, verifyMeeting } from "./meeting-link";
import { parseMeetingParams } from "./meeting-params";

const full = "pair=bn-en&exp=123&sig=abc_-d";

describe("parseMeetingParams", () => {
  it("returns all link parts", () => {
    expect(parseMeetingParams("m-room", new URLSearchParams(full))).toEqual({
      room: "m-room",
      pair: "bn-en",
      exp: "123",
      sig: "abc_-d",
    });
  });

  it("returns null when the signature is missing", () => {
    expect(parseMeetingParams("m-room", new URLSearchParams("pair=bn-en&exp=123"))).toBeNull();
  });

  it("returns null when exp is empty", () => {
    expect(parseMeetingParams("m-room", new URLSearchParams("pair=bn-en&exp=&sig=a"))).toBeNull();
  });

  it("returns null when the room is empty", () => {
    expect(parseMeetingParams("", new URLSearchParams(full))).toBeNull();
  });

  it("returns null for non-canonical or unknown pairs", () => {
    expect(parseMeetingParams("m-room", new URLSearchParams("pair=en-bn&exp=1&sig=a"))).toBeNull();
    expect(parseMeetingParams("m-room", new URLSearchParams("pair=xx-yy&exp=1&sig=a"))).toBeNull();
  });

  it("keeps a signed link verifiable after a URL round trip", () => {
    const secret = "s".repeat(32);
    const now = 1_000_000;
    const room = "m-abcdefghijklmnop";
    const exp = now + 60;
    const url = new URL(
      meetingPath({ room, pair: "bn-ja", exp, sig: signMeeting(room, "bn-ja", exp, secret) }),
      "https://x.test",
    );
    const roomFromPath = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    const parsed = parseMeetingParams(roomFromPath, url.searchParams);
    expect(parsed).not.toBeNull();
    expect(verifyMeeting({ ...parsed!, exp: Number(parsed!.exp) }, secret, now)).toBe("ok");
  });
});

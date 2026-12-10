import { describe, expect, it } from "vitest";
import { meetingPath, newRoomId, signMeeting, verifyMeeting } from "./meeting-link";

const secret = "s".repeat(32);
const now = 1_000_000;
const room = "m-abcdefghijklmnop";
const pair = "bn-en" as const;

function validLink(exp = now + 60) {
  return { room, pair, exp, sig: signMeeting(room, pair, exp, secret) };
}

describe("newRoomId", () => {
  it("matches the room pattern and is random", () => {
    const first = newRoomId();
    expect(first).toMatch(/^m-[A-Za-z0-9_-]{16}$/);
    expect(newRoomId()).not.toBe(first);
  });
});

describe("verifyMeeting", () => {
  it("accepts a freshly signed link", () => {
    expect(verifyMeeting(validLink(), secret, now)).toBe("ok");
  });

  it("rejects a changed room", () => {
    expect(verifyMeeting({ ...validLink(), room: "m-other" }, secret, now)).toBe("invalid");
  });

  it("rejects a changed pair", () => {
    expect(verifyMeeting({ ...validLink(), pair: "bn-ja" }, secret, now)).toBe("invalid");
  });

  it("rejects a changed expiry", () => {
    expect(verifyMeeting({ ...validLink(), exp: now + 61 }, secret, now)).toBe("invalid");
  });

  it("rejects a changed signature character", () => {
    const link = validLink();
    const flipped = (link.sig[0] === "A" ? "B" : "A") + link.sig.slice(1);
    expect(verifyMeeting({ ...link, sig: flipped }, secret, now)).toBe("invalid");
  });

  it("rejects a link signed with another secret", () => {
    expect(verifyMeeting(validLink(), "t".repeat(32), now)).toBe("invalid");
  });

  it("treats exp equal to now as expired", () => {
    expect(verifyMeeting(validLink(now), secret, now)).toBe("expired");
  });

  it("treats a past exp as expired", () => {
    expect(verifyMeeting(validLink(now - 1), secret, now)).toBe("expired");
  });

  it("reports a tampered expired link as invalid", () => {
    expect(verifyMeeting({ ...validLink(now - 1), room: "m-other" }, secret, now)).toBe("invalid");
  });

  it("rejects short or malformed signatures without throwing", () => {
    expect(verifyMeeting({ ...validLink(), sig: "abc" }, secret, now)).toBe("invalid");
    expect(verifyMeeting({ ...validLink(), sig: "!!!!" }, secret, now)).toBe("invalid");
  });

  it("rejects non-canonical pairs even when signed", () => {
    const sig = signMeeting(room, "en-bn" as never, now + 60, secret);
    expect(verifyMeeting({ room, pair: "en-bn", exp: now + 60, sig }, secret, now)).toBe("invalid");
  });

  it("rejects a non-integer exp", () => {
    expect(verifyMeeting({ ...validLink(), exp: Number.NaN }, secret, now)).toBe("invalid");
    expect(verifyMeeting({ ...validLink(), exp: 1.5 }, secret, now)).toBe("invalid");
  });
});

describe("meetingPath", () => {
  it("builds the join path with query parameters", () => {
    expect(meetingPath({ room: "m-abc", pair: "bn-en", exp: 5, sig: "x_y-z" })).toBe(
      "/m/m-abc?pair=bn-en&exp=5&sig=x_y-z",
    );
  });
});

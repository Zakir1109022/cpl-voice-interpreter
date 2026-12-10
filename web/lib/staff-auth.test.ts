import { describe, expect, it } from "vitest";
import { clientIp, createFailureLimiter, passcodeMatches } from "./staff-auth";

describe("passcodeMatches", () => {
  const code = "a".repeat(16);

  it("accepts the same passcode", () => {
    expect(passcodeMatches(code, code)).toBe(true);
  });

  it("rejects a different last character", () => {
    expect(passcodeMatches(`${"a".repeat(15)}b`, code)).toBe(false);
  });

  it("rejects a different length", () => {
    expect(passcodeMatches(code + "a", code)).toBe(false);
  });
});

describe("clientIp", () => {
  const withHeader = new Request("http://x.test", {
    headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2" },
  });

  it("uses the rightmost forwarded address behind a trusted proxy", () => {
    expect(clientIp(withHeader, true)).toBe("2.2.2.2");
  });

  it("ignores the header when no proxy is trusted", () => {
    expect(clientIp(withHeader, false)).toBeNull();
  });

  it("returns null when the header is missing", () => {
    expect(clientIp(new Request("http://x.test"), true)).toBeNull();
  });
});

describe("createFailureLimiter", () => {
  function setup() {
    let now = 0;
    const limiter = createFailureLimiter({ maxFailures: 10, windowMs: 900_000, now: () => now });
    return { limiter, advance: (ms: number) => (now += ms) };
  }

  it("locks a key at the tenth failure", () => {
    const { limiter } = setup();
    for (let i = 0; i < 9; i++) limiter.recordFailure("a");
    expect(limiter.isLocked("a")).toBe(false);
    limiter.recordFailure("a");
    expect(limiter.isLocked("a")).toBe(true);
  });

  it("keeps other keys unlocked", () => {
    const { limiter } = setup();
    for (let i = 0; i < 10; i++) limiter.recordFailure("a");
    expect(limiter.isLocked("b")).toBe(false);
  });

  it("unlocks once the failures leave the window", () => {
    const { limiter, advance } = setup();
    for (let i = 0; i < 10; i++) limiter.recordFailure("a");
    advance(900_001);
    expect(limiter.isLocked("a")).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyMeeting } from "@/lib/meeting-link";
import { POST } from "./route";

const passcode = "p".repeat(16);
const secret = "s".repeat(32);
const nowMs = 1_800_000_000_000;
const nowSeconds = nowMs / 1000;
const ROOM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function request(body: unknown, ip?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (ip) headers["x-forwarded-for"] = ip;
  return new Request("http://x.test/api/meetings", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("STAFF_PASSCODE", passcode);
  vi.stubEnv("MEETING_LINK_SECRET", secret);
  vi.stubEnv("TRUST_PROXY", "");
  vi.stubEnv("MEETING_LINK_TTL_DAYS", "");
  vi.useFakeTimers();
  vi.setSystemTime(nowMs);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/meetings", () => {
  it("returns a signed seven-day meeting link", async () => {
    const res = await POST(request({ passcode, pair: "bn-en" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.room).toMatch(ROOM_PATTERN);
    expect(body.pair).toBe("bn-en");
    expect(body.exp).toBe(nowSeconds + 7 * 86400);
    expect(verifyMeeting(body, secret, nowSeconds)).toBe("ok");
    expect(body.url.startsWith(`/m/${body.room}?`)).toBe(true);
  });

  it("canonicalizes the pair", async () => {
    const body = await (await POST(request({ passcode, pair: "JA-BN" }))).json();
    expect(body.pair).toBe("bn-ja");
  });

  it("rejects a wrong passcode with 401", async () => {
    const res = await POST(request({ passcode: "x".repeat(16), pair: "bn-en" }));
    expect(res.status).toBe(401);
  });

  it("rejects a non-string passcode with 401", async () => {
    expect((await POST(request({ passcode: 123, pair: "bn-en" }))).status).toBe(401);
  });

  it("rejects an unknown pair with 400", async () => {
    expect((await POST(request({ passcode, pair: "xx-yy" }))).status).toBe(400);
  });

  it("rejects a non-JSON body with 400", async () => {
    expect((await POST(request("not json"))).status).toBe(400);
  });

  it("reports a short configured passcode as a 500 without its value", async () => {
    vi.stubEnv("STAFF_PASSCODE", "q".repeat(15));
    const res = await POST(request({ passcode: "q".repeat(15), pair: "bn-en" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("q".repeat(15));
  });

  it("locks out an IP after ten failures behind a trusted proxy", async () => {
    vi.stubEnv("TRUST_PROXY", "true");
    for (let i = 0; i < 10; i++) {
      const res = await POST(request({ passcode: "wrong-passcode-xx", pair: "bn-en" }, "9.9.9.9"));
      expect(res.status).toBe(401);
    }
    expect((await POST(request({ passcode, pair: "bn-en" }, "9.9.9.9"))).status).toBe(429);
    expect((await POST(request({ passcode, pair: "bn-en" }, "8.8.8.8"))).status).toBe(200);
  });

  it("does not lock out by a spoofable header without a trusted proxy", async () => {
    for (let i = 0; i < 11; i++) {
      const res = await POST(request({ passcode: "wrong-passcode-xx", pair: "bn-en" }, `7.7.7.${i}`));
      expect(res.status).toBe(401);
    }
    expect((await POST(request({ passcode, pair: "bn-en" }, "7.7.7.1"))).status).toBe(200);
  });
});

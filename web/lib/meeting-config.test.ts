import { describe, expect, it } from "vitest";
import { readMeetingConfig } from "./meeting-config";

const passcode = "p".repeat(16);
const secret = "s".repeat(32);
const base = { STAFF_PASSCODE: passcode, MEETING_LINK_SECRET: secret } as NodeJS.ProcessEnv;

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  const result = readMeetingConfig(env);
  return result.ok ? [] : result.problems;
}

describe("readMeetingConfig", () => {
  it("reads a valid environment with defaults", () => {
    expect(readMeetingConfig(base)).toEqual({
      ok: true,
      config: { passcode, secret, ttlDays: 7, trustProxy: false },
    });
  });

  it("rejects a passcode shorter than 16 characters", () => {
    expect(problemsOf({ ...base, STAFF_PASSCODE: "p".repeat(15) }).join()).toContain(
      "STAFF_PASSCODE",
    );
  });

  it("rejects a missing secret", () => {
    expect(problemsOf({ STAFF_PASSCODE: passcode } as NodeJS.ProcessEnv).join()).toContain(
      "MEETING_LINK_SECRET",
    );
  });

  it("rejects a secret shorter than 32 characters", () => {
    expect(problemsOf({ ...base, MEETING_LINK_SECRET: "s".repeat(31) }).join()).toContain(
      "MEETING_LINK_SECRET",
    );
  });

  it("reads a custom link lifetime", () => {
    const result = readMeetingConfig({ ...base, MEETING_LINK_TTL_DAYS: "3" });
    expect(result.ok && result.config.ttlDays).toBe(3);
  });

  it("falls back to 7 days on an invalid lifetime", () => {
    for (const value of ["0", "x"]) {
      const result = readMeetingConfig({ ...base, MEETING_LINK_TTL_DAYS: value });
      expect(result.ok && result.config.ttlDays).toBe(7);
    }
  });

  it("trusts the proxy only for the string true", () => {
    const on = readMeetingConfig({ ...base, TRUST_PROXY: "true" });
    const off = readMeetingConfig({ ...base, TRUST_PROXY: "1" });
    expect(on.ok && on.config.trustProxy).toBe(true);
    expect(off.ok && off.config.trustProxy).toBe(false);
  });

  it("never reports secret values", () => {
    const shortPass = "shortpass1";
    const shortSecret = "short-secret-value";
    const text = problemsOf({ STAFF_PASSCODE: shortPass, MEETING_LINK_SECRET: shortSecret } as NodeJS.ProcessEnv).join();
    expect(text).not.toContain(shortPass);
    expect(text).not.toContain(shortSecret);
  });
});

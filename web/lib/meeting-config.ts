export type MeetingConfig = {
  passcode: string;
  secret: string;
  ttlDays: number;
  trustProxy: boolean;
};

const MIN_PASSCODE_LENGTH = 16;
const MIN_SECRET_LENGTH = 32;
const DEFAULT_TTL_DAYS = 7;

/** Reads the meeting-link settings; problems name variables only, never values. */
export function readMeetingConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { ok: true; config: MeetingConfig } | { ok: false; problems: string[] } {
  const passcode = (env.STAFF_PASSCODE ?? "").trim();
  const secret = (env.MEETING_LINK_SECRET ?? "").trim();

  const problems: string[] = [];
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    problems.push(`STAFF_PASSCODE (min ${MIN_PASSCODE_LENGTH} chars)`);
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    problems.push(`MEETING_LINK_SECRET (min ${MIN_SECRET_LENGTH} chars)`);
  }
  if (problems.length > 0) return { ok: false, problems };

  const ttl = Number((env.MEETING_LINK_TTL_DAYS ?? "").trim());
  const ttlDays = Number.isSafeInteger(ttl) && ttl > 0 ? ttl : DEFAULT_TTL_DAYS;

  return {
    ok: true,
    config: { passcode, secret, ttlDays, trustProxy: env.TRUST_PROXY?.trim() === "true" },
  };
}

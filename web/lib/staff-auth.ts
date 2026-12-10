import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time passcode check. Hashing both sides first gives equal-length
 * buffers, so neither the content nor the length of the passcode leaks.
 */
export function passcodeMatches(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * The caller's IP, or null when it cannot be trusted. Without a trusted proxy
 * `x-forwarded-for` is whatever the client sent; behind exactly one trusted
 * proxy, the rightmost entry is the address that proxy saw.
 */
export function clientIp(request: Request, trustProxy: boolean): string | null {
  if (!trustProxy) return null;
  const entries = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.at(-1) ?? null;
}

export type FailureLimiter = {
  isLocked(key: string): boolean;
  recordFailure(key: string): void;
};

/** Sliding-window count of failures per key, kept in this process's memory. */
export function createFailureLimiter(opts: {
  maxFailures: number;
  windowMs: number;
  now?: () => number;
}): FailureLimiter {
  const now = opts.now ?? Date.now;
  const failures = new Map<string, number[]>();

  const recent = (key: string): number[] => {
    const cutoff = now() - opts.windowMs;
    const kept = (failures.get(key) ?? []).filter((time) => time > cutoff);
    if (kept.length > 0) failures.set(key, kept);
    else failures.delete(key);
    return kept;
  };

  return {
    isLocked: (key) => recent(key).length >= opts.maxFailures,
    recordFailure: (key) => {
      failures.set(key, [...recent(key), now()]);
    },
  };
}

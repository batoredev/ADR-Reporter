import "server-only";

// In-memory limiter for failed logins. It also stops many guesses sent at the same moment; what must outlast a
// restart, or hold across several servers, is counted in the audit trail (see login.ts).
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
/** For one account from all addresses together: callers can claim any address they like. */
export const MAX_ACCOUNT_FAILURES = 20;

const failures = new Map<string, { count: number; firstAt: number }>();

export function isLoginBlocked(key: string, now = Date.now(), max = MAX_FAILURES): boolean {
  const entry = failures.get(key);
  if (!entry) return false;
  if (now - entry.firstAt > WINDOW_MS) {
    failures.delete(key);
    return false;
  }
  return entry.count >= max;
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  const entry = failures.get(key);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    failures.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(key: string): void {
  failures.delete(key);
}

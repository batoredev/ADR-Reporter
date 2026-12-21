import "server-only";
import { z } from "zod";
import { DEMO_ACCOUNTS, isDemoMode } from "@/lib/demo";
import { writeAudit } from "@/server/audit";
import { db } from "@/server/db";
import { WorkflowError } from "@/server/workflow/errors";
import type { CurrentUser } from "./current-user";
import { verifyPassword } from "./password";
import { clearLoginFailures, isLoginBlocked, MAX_ACCOUNT_FAILURES, recordLoginFailure, WINDOW_MS } from "./rate-limit";
import { createSession, destroySession } from "./session";

const credentials = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

/** Checks the credentials and starts a session. `client` (e.g. the caller's IP) feeds the rate limit. */
export async function login(input: unknown, client: string) {
  const parsed = credentials.safeParse(input);
  if (!parsed.success) throw new WorkflowError("Enter a valid email address and your password.");
  const { email, password } = parsed.data;

  const limiterKey = `${email}|${client}`;
  const blocked = () => new WorkflowError("Too many failed attempts. Wait 15 minutes, then try again.");
  if (isLoginBlocked(limiterKey) || isLoginBlocked(email, Date.now(), MAX_ACCOUNT_FAILURES)) throw blocked();
  // Counted before the password is checked, so that guesses sent all at once cannot overtake the count.
  recordLoginFailure(limiterKey);
  recordLoginFailure(email);

  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, passwordHash: true, isActive: true, institutionId: true, lastLoginAt: true },
  });
  if (user) {
    const since = new Date(Math.max(Date.now() - WINDOW_MS, user.lastLoginAt?.getTime() ?? 0));
    const failures = await db.auditLog.count({
      where: {
        institutionId: user.institutionId,
        actorId: user.id,
        action: "SIGN_IN_FAILED",
        createdAt: { gt: since },
      },
    });
    if (failures >= MAX_ACCOUNT_FAILURES) throw blocked();
  }
  const valid = await verifyPassword(password, user?.passwordHash);
  // The demo password is public, so in real use the demo accounts are closed.
  const closed = !isDemoMode() && DEMO_ACCOUNTS.some((account) => account.email === email);
  if (!user || !valid || !user.isActive || closed) {
    if (user)
      await writeAudit({
        institutionId: user.institutionId,
        actorId: user.id,
        action: "SIGN_IN_FAILED",
        details: { address: client.slice(0, 100) },
      });
    throw new WorkflowError("The email or password is incorrect.", "UNAUTHORIZED");
  }

  clearLoginFailures(limiterKey);
  clearLoginFailures(email);
  const session = await createSession(user.id);
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await writeAudit({ institutionId: user.institutionId, actorId: user.id, action: "USER_SIGNED_IN" });
  return session;
}

export async function logout(user: CurrentUser, token: string) {
  await destroySession(token);
  await writeAudit({ institutionId: user.institutionId, actorId: user.id, action: "USER_SIGNED_OUT" });
}

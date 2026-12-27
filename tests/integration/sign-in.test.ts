import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasTestDb, userFor } from "./helpers";
import { DEMO_PASSWORD } from "@/lib/demo";
import { db } from "@/server/db";

/** A fresh copy of the code: what it remembered is gone, as after a restart or on another copy of the server. */
async function freshServer() {
  vi.resetModules();
  return (await import("@/server/auth/login")).login;
}
const address = () => `10.0.0.${Math.floor(Math.random() * 1e9)}`;
const outcome = (attempt: Promise<unknown>) =>
  attempt.then(
    () => "signed in",
    (e: Error) => e.message,
  );
const WRONG = "The email or password is incorrect.";
const BLOCKED = "Too many failed attempts. Wait 15 minutes, then try again.";

describe.skipIf(!hasTestDb)("wrong passwords", () => {
  let email: string;
  beforeEach(async () => {
    const model = await db.user.findFirstOrThrow({ where: { isActive: true } });
    email = `${randomUUID()}@example.test`;
    await db.user.create({
      data: { institutionId: model.institutionId, email, name: "Test", passwordHash: model.passwordHash, roles: [] },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("are limited for an account even when every guess claims another address", async () => {
    const login = await freshServer();
    const results: string[] = [];
    for (let i = 0; i < 24; i++) results.push(await outcome(login({ email, password: `guess ${i}` }, address())));
    expect(results.slice(0, 20)).toEqual(Array(20).fill(WRONG));
    expect(results.slice(20)).toEqual(Array(4).fill(BLOCKED));
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, address()))).toBe(BLOCKED);
  });

  it("are still counted after the server restarted, and leave a trail", async () => {
    const guess = async (login: Awaited<ReturnType<typeof freshServer>>, n: number) => {
      for (let i = 0; i < n; i++) await outcome(login({ email, password: "guess" }, address()));
    };
    await guess(await freshServer(), 12);
    await guess(await freshServer(), 8);
    expect(await outcome((await freshServer())({ email, password: DEMO_PASSWORD }, address()))).toBe(BLOCKED);
    const { id } = await userFor(email);
    expect(await db.auditLog.count({ where: { actorId: id, action: "SIGN_IN_FAILED" } })).toBe(20);
  });

  it("sent all at once are limited too", async () => {
    const login = await freshServer();
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => outcome(login({ email, password: `guess ${i}` }, address()))),
    );
    expect(results.filter((r) => r === WRONG).length).toBeLessThanOrEqual(20);
  });

  it("are forgotten after the right one and after 15 minutes, and never block a colleague", async () => {
    let login = await freshServer();
    for (let i = 0; i < 9; i++) await outcome(login({ email, password: "typo" }, "10.0.0.1"));
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, "10.0.0.1"))).toBe("signed in");
    for (let i = 0; i < 9; i++) expect(await outcome(login({ email, password: "typo" }, "10.0.0.1"))).toBe(WRONG);
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, "10.0.0.1"))).toBe("signed in");
    for (let i = 0; i < 20; i++) await outcome(login({ email, password: "guess" }, address()));
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, address()))).toBe(BLOCKED);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16 * 60 * 1000 });
    login = await freshServer();
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, address()))).toBe("signed in");
    // Some forty password checks, each slow on purpose; the 15 minutes are a simulated clock.
  }, 20_000);

  it("do not matter for demo accounts once demo mode is off: their password is public", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    const login = await freshServer();
    const demo = { email: "pharmacist@demo.test", password: DEMO_PASSWORD };
    const { token } = await login(demo, address());
    const { userForToken } = await import("@/server/auth/current-user");
    expect(await userForToken(token)).toBeTruthy();
    vi.stubEnv("DEMO_MODE", undefined);
    expect(await userForToken(token)).toBeNull();
    vi.stubEnv("DEMO_MODE", "false");
    expect(await userForToken(token)).toBeNull();
    expect(await outcome(login(demo, address()))).toBe(WRONG);
    expect(await outcome(login({ email, password: DEMO_PASSWORD }, address()))).toBe("signed in");
  });

  it("look the same for an address without an account", async () => {
    const login = await freshServer();
    const unknown = `${randomUUID()}@example.test`;
    const results: string[] = [];
    for (let i = 0; i < 21; i++) results.push(await outcome(login({ email: unknown, password: "guess" }, address())));
    expect([results[19], results[20]]).toEqual([WRONG, BLOCKED]);
  });
});

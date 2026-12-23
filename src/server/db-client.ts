// Prisma client factory. Kept free of "server-only" so the seed script and
// tests can create their own clients; application code imports `db` from ./db.
import { OrderedPrismaPg as PrismaPg } from "./ordered-pg";
import type { PoolConfig } from "pg";
import { PrismaClient } from "@/generated/prisma/client";

/**
 * node-postgres currently treats sslmode=require as verify-full. This applies
 * PostgreSQL's own meaning (encrypted; the certificate is checked only with
 * verify-ca/verify-full), as Prisma Migrate does, so one connection string works
 * for both. Hosts such as Supabase sign their certificates with their own CA.
 */
export function withLibpqSslModes(connectionString: string): string {
  if (!/[?&]sslmode=/.test(connectionString) || /[?&]uselibpqcompat=/.test(connectionString)) return connectionString;
  return `${connectionString}&uselibpqcompat=true`;
}

/**
 * How long a save may wait for another save of the same report, and take in all. Prisma's own defaults (2 s to start,
 * 5 s in all) failed an ordinary save while photos of the same report were being stored. Saves that set their own
 * limits (uploads, readings) keep them.
 */
export const TRANSACTION_LIMITS = { maxWait: 10_000, timeout: 30_000 };

export function createPrismaClient(connectionString = process.env.DATABASE_URL, pool: PoolConfig = {}) {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env and configure it.");
  }
  return new PrismaClient({
    adapter: new PrismaPg({ ...pool, connectionString: withLibpqSslModes(connectionString) }),
    transactionOptions: TRANSACTION_LIMITS,
  });
}

export type Db = ReturnType<typeof createPrismaClient>;

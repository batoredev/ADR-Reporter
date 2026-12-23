import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";

// Independent pool reads can overlap. An interactive transaction has a single
// pg connection. Defer each read, including calls to async helpers, until the
// previous one has finished so the driver never receives concurrent queries.
export async function readGroup<T extends unknown[]>(
  client: Prisma.TransactionClient,
  reads: { [K in keyof T]: () => Promise<T[K]> },
): Promise<T> {
  if (client === db) return Promise.all(reads.map((read) => read())) as Promise<T>;
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as T;
}

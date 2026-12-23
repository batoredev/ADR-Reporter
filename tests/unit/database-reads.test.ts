import { expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { readGroup } from "@/server/workflow/database-reads";

const transaction = {} as Prisma.TransactionClient;
it("sequences interactive transaction reads and lets pool reads run in parallel", async () => {
  for (const client of [transaction, db]) {
    const order: number[] = [];
    const results = await readGroup(client, [
      async () => {
        order.push(1);
        await Promise.resolve();
        order.push(2);
        return "first";
      },
      async () => {
        order.push(3);
        return 42;
      },
    ]);
    expect(results).toEqual(["first", 42]);
    expect(order).toEqual(client === db ? [1, 3, 2] : [1, 2, 3]);
  }
});

it("never starts a later read on a failed transaction", async () => {
  const later = vi.fn(async () => 1);
  await expect(
    readGroup(transaction, [
      async () => {
        throw Error("rolled back");
      },
      later,
    ]),
  ).rejects.toThrow("rolled back");
  expect(later).not.toHaveBeenCalled();
});

import { expect, it } from "vitest";
import { orderedTransaction } from "@/server/ordered-pg";

type Tx = Parameters<typeof orderedTransaction>[0];
const query = { sql: "SELECT 1", args: [], argTypes: [] };
function makeTx(fail = false) {
  const order: string[] = [];
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  class Fake {
    readonly provider = "postgres";
    readonly adapterName = "test";
    readonly options = { usePhantomQuery: false };
    count = 0;
    async queryRaw() {
      const position = ++this.count;
      order.push("start" + position);
      if (position === 1) await wait;
      order.push("end" + position);
      if (position === 1 && fail) throw new Error("first failed");
      return { rows: [], columnNames: [], columnTypes: [] };
    }
    async executeRaw() {
      order.push("execute");
      return 1;
    }
    async rollback() {
      order.push("rollback");
    }
    async commit() {
      order.push("commit");
    }
  }
  const original: Tx = new Fake();
  const tx = orderedTransaction(original);
  return { order, resume, tx };
}
it.each([true, false])("serializes queries and recovers when the first rejects (reject=%s)", async (fail) => {
  const { order, resume, tx } = makeTx(fail);
  const first = tx.queryRaw(query);
  const second = tx.queryRaw(query);
  const third = tx.executeRaw(query);
  await Promise.resolve();
  const started = order.slice();
  resume();
  const results = await Promise.allSettled([first, second, third]);
  expect(started).toEqual(["start1"]);
  expect(order).toEqual(["start1", "end1", "start2", "end2", "execute"]);
  expect(results.map((x) => x.status)).toEqual([fail ? "rejected" : "fulfilled", "fulfilled", "fulfilled"]);
  if (fail) await tx.rollback();
  else await tx.commit();
  expect(order.at(-1)).toBe(fail ? "rollback" : "commit");
  expect(tx.options.usePhantomQuery).toBe(false);
});
it("does not block an unrelated transaction", async () => {
  const a = makeTx(),
    b = makeTx();
  const first = a.tx.queryRaw(query);
  const another = b.tx.queryRaw(query);
  await Promise.resolve();
  const order = b.order.slice();
  a.resume();
  b.resume();
  await Promise.all([first, another]);
  expect(order).toEqual(["start1"]);
});

it.each(["commit", "rollback"] as const)("never starts queued work after %s releases the client", async (close) => {
  const { order, resume, tx } = makeTx();
  const first = tx.queryRaw(query);
  const waiting = tx.executeRaw(query);
  await Promise.resolve();
  await tx[close]();
  resume();
  await first;
  await expect(waiting).rejects.toThrow("Transaction closed");
  await expect(tx.queryRaw(query)).rejects.toThrow("Transaction closed");
  expect(order).toEqual(["start1", close, "end1"]);
});

import { PrismaPg } from "@prisma/adapter-pg";

type Adapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type Transaction = Awaited<ReturnType<Adapter["startTransaction"]>>;

// Prisma may start several relation reads for just one include. Give every
// transaction its own queue. The pool and other reports stay independent.
export function orderedTransaction(tx: Transaction): Transaction {
  let tail = Promise.resolve();
  let closed = false;
  const commit = tx.commit.bind(tx),
    rollback = tx.rollback.bind(tx);
  // Release immediately when Prisma requests cleanup. Queued work must never
  // run on a client returned to the pool, even after a transaction timeout.
  tx.commit = () => {
    closed = true;
    return commit();
  };
  tx.rollback = () => {
    closed = true;
    return rollback();
  };
  function ordered<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
    return (...args: A) => {
      const result = tail.then(() => {
        if (closed) throw new Error("Transaction closed");
        return fn.apply(tx, args);
      });
      // Propagate the original error to the caller but leave rollback usable.
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
  }
  // Keep methods, options and cleanup on the original class instance.
  tx.queryRaw = ordered(tx.queryRaw);
  tx.executeRaw = ordered(tx.executeRaw);
  return tx;
}

export class OrderedPrismaPg extends PrismaPg {
  override async connect() {
    const adapter = await super.connect();
    const start = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (level) => orderedTransaction(await start(level));
    return adapter;
  }
}

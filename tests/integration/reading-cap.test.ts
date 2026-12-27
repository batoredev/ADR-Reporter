import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft } from "@/server/workflow/cases";
import { processChatJob, readsAcrossServers, uploadChatBatch } from "@/server/workflow/chat-documents";
import { chatExtractionSchema } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import * as reportChat from "@/server/workflow/report-chat";
import { hasTestDb, userFor } from "./helpers";

// The hosted API runs as many short-lived copies; one graphics card behind them must not get more pages at once than
// AI_READS_ACROSS_SERVERS, whichever copy asks. Other test files may hold pages at the same time, so these tests only
// check what the limit guarantees: never more than the limit running.

async function photo(name: string) {
  const bytes = await readFile("samples/prescriptions/fictional-prescription-scan.jpg");
  return new File([bytes, name], name, { type: "image/jpeg" });
}
async function reading() {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  return { output, provider: "fixture", model: "test", meta: {}, attempts: [] };
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("readsAcrossServers", () => {
  it("is 2 for the app's own reader, unlimited otherwise, and kept between 1 and 6 when set", () => {
    expect(readsAcrossServers({})).toBe(0);
    expect(readsAcrossServers({ OLLAMA_TEXT_MODEL: "adr-structurer:v2" })).toBe(2);
    expect(readsAcrossServers({ AI_READS_ACROSS_SERVERS: "3" })).toBe(3);
    expect(readsAcrossServers({ AI_READS_ACROSS_SERVERS: "40" })).toBe(6);
    expect(readsAcrossServers({ AI_READS_ACROSS_SERVERS: "0", OLLAMA_TEXT_MODEL: "x" })).toBe(2);
  });
});

describe.skipIf(!hasTestDb)("reading jobs: pages read at once across servers", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("refuses a new page while the limit is reached, and says it was busy", async () => {
    vi.stubEnv("AI_READS_ACROSS_SERVERS", "1");
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await uploadChatBatch(user, id, randomUUID(), [await photo("a.jpg"), await photo("b.jpg")]);
    const [first] = await db.documentExtractionJob.findMany({ where: { caseId: id }, orderBy: { createdAt: "asc" } });
    // Another server is reading this page right now.
    await db.documentExtractionJob.update({
      where: { id: first.id },
      data: { status: "RUNNING", leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) },
    });
    const ai = vi.spyOn(provider, "generateWithFallback").mockResolvedValue((await reading()) as never);
    expect(await processChatJob(id, user)).toEqual({ processed: false, capped: true });
    expect(ai).not.toHaveBeenCalled();
  });

  it("never runs more pages at once than the limit, however many servers ask together", async () => {
    vi.stubEnv("AI_READS_ACROSS_SERVERS", "2");
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await uploadChatBatch(
      user,
      id,
      randomUUID(),
      await Promise.all(["c.jpg", "d.jpg", "e.jpg", "f.jpg", "g.jpg"].map(photo)),
    );
    let mostAtOnce = 0;
    const result = await reading();
    vi.spyOn(provider, "generateWithFallback").mockImplementation(async () => {
      const running = await db.documentExtractionJob.count({ where: { caseId: id, status: "RUNNING" } });
      mostAtOnce = Math.max(mostAtOnce, running);
      await pause(300);
      return result as never;
    });
    const results = await Promise.all(Array.from({ length: 5 }, () => processChatJob(id, user)));
    expect(mostAtOnce).toBeLessThanOrEqual(2);
    expect(results.some((r) => "capped" in r && r.capped)).toBe(true);
  });

  /** A page of another report that a server is reading right now. */
  async function readElsewhere() {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await uploadChatBatch(user, id, randomUUID(), [await photo("elsewhere.jpg")]);
    await db.documentExtractionJob.updateMany({
      where: { caseId: id },
      data: { status: "RUNNING", leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) },
    });
    return () =>
      db.documentExtractionJob.updateMany({
        where: { caseId: id },
        data: { status: "FAILED", leaseUntil: null, leaseToken: null },
      });
  }

  it("a page that was read already goes into the report while the reader is busy", async () => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await uploadChatBatch(user, id, randomUUID(), [await photo("read.jpg")]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockResolvedValue((await reading()) as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(reportChat, "fillAfterReading").mockRejectedValueOnce(new Error("The database was not reachable."));
    await processChatJob(id, user);
    await db.documentExtractionJob.updateMany({
      where: { caseId: id },
      data: { leaseUntil: new Date(Date.now() - 1) },
    });
    const done = await readElsewhere();
    vi.stubEnv("AI_READS_ACROSS_SERVERS", "1");
    expect(await processChatJob(id, user)).toMatchObject({ processed: true });
    expect(ai).toHaveBeenCalledTimes(1);
    expect((await db.documentExtractionJob.findFirstOrThrow({ where: { caseId: id } })).leaseToken).toBeNull();
    await done();
  });

  it("says busy only when a page is waiting", async () => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    const done = await readElsewhere();
    vi.stubEnv("AI_READS_ACROSS_SERVERS", "1");
    expect(await processChatJob(id, user)).toEqual({ processed: false });
    await done();
  });
});

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { pendingExtractions } from "@/server/workflow/extraction";
import * as reportChat from "@/server/workflow/report-chat";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { hasTestDb, userFor } from "./helpers";

// MC-10: reading a page and putting what it says into the report are two steps. A server that stops between them,
// or a reading that ends after its page was given to another server, must neither lose the page nor change the
// report twice.

type User = Awaited<ReturnType<typeof userFor>>;

async function setup() {
  const user = await userFor("pharmacist@demo.test");
  return { user, id: (await createDraft(user)).id };
}
async function photo(name: string) {
  const bytes = await readFile("samples/prescriptions/fictional-prescription-scan.jpg");
  return new File([bytes, name], name, { type: "image/jpeg" });
}
async function reading(change: (output: ChatExtraction) => void = () => undefined) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  change(output);
  return { output, provider: "fixture", model: "test", meta: {}, attempts: [] };
}
const jobsOf = (caseId: string) =>
  db.documentExtractionJob.findMany({ where: { caseId }, orderBy: [{ createdAt: "asc" }, { pageNumber: "asc" }] });
const readMessages = async (user: User, id: string) =>
  (await reportChat.getReportChat(user, id)).messages
    .filter((m) => m.role === "SYSTEM" && m.content.startsWith("Read "))
    .map((m) => m.content);
const runsOf = (caseId: string) =>
  db.extractionRun.findMany({ where: { document: { caseId } }, orderBy: { startedAt: "asc" } });
/** The server holding the page stopped: its claim ran out. */
const claimRunsOut = (caseId: string) =>
  db.documentExtractionJob.updateMany({
    where: { caseId, leaseToken: { not: null } },
    data: { leaseUntil: new Date(Date.now() - 1000), nextAttemptAt: new Date(0) },
  });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await done()) return;
    await pause(20);
  }
  throw new Error("It did not happen in time.");
};

describe.skipIf(!hasTestDb)("reading jobs: a page read is put into the report exactly once", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("a server that stops after reading a page and before filling the report: the next one fills it, without reading again", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockResolvedValue((await reading()) as never);
    let release: (() => void) | null = null;
    vi.spyOn(reportChat, "fillAfterReading").mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(undefined as never))),
    );
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stopped = processChatJob(id, user);
    await until(() => release !== null);
    // Read and saved, not yet in the report.
    let [job] = await jobsOf(id);
    expect(job.status).toBe("SUCCEEDED");
    expect(job.runId).toBeTruthy();
    expect(await readMessages(user, id)).toEqual([]);

    await claimRunsOut(id);
    expect((await processChatJob(id, user)).processed).toBe(true);
    expect(ai).toHaveBeenCalledTimes(1);
    const [message, ...more] = await readMessages(user, id);
    expect(message).toMatch(/^Read box\.jpg/);
    expect(more).toEqual([]);
    [job] = await jobsOf(id);
    expect([job.status, job.leaseToken, job.leaseUntil]).toEqual(["SUCCEEDED", null, null]);
    const filled = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });

    // The stopped server comes back late: it changes nothing.
    release!();
    await stopped;
    expect(await readMessages(user, id)).toEqual([message]);
    expect((await processChatJob(id, user)).processed).toBe(false);
    expect(ai).toHaveBeenCalledTimes(1);
    expect((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state).toEqual(filled.state);
    expect(await runsOf(id)).toHaveLength(1);
  }, 30_000);

  it("filling the report that failed once is tried again, and then done once", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockResolvedValue((await reading()) as never);
    vi.spyOn(reportChat, "fillAfterReading").mockRejectedValueOnce(new Error("The database was not reachable."));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await processChatJob(id, user);
    expect(await readMessages(user, id)).toEqual([]);
    let [job] = await jobsOf(id);
    expect(job.status).toBe("SUCCEEDED");
    expect(job.leaseToken).not.toBeNull();

    await claimRunsOut(id);
    await processChatJob(id, user);
    expect(await readMessages(user, id)).toHaveLength(1);
    [job] = await jobsOf(id);
    expect(job.leaseToken).toBeNull();
    expect((await processChatJob(id, user)).processed).toBe(false);
    expect(ai).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("a filling that keeps failing stops after a few tries; the reading stays in the report's sources", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue((await reading()) as never);
    const fill = vi.spyOn(reportChat, "fillAfterReading").mockRejectedValue(new Error("Always fails."));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (let i = 0; i < 12; i++) {
      await claimRunsOut(id);
      await processChatJob(id, user);
    }
    expect(fill.mock.calls.length).toBeGreaterThan(1);
    expect(fill.mock.calls.length).toBeLessThan(6);
    const [job] = await jobsOf(id);
    expect([job.status, job.leaseToken]).toEqual(["SUCCEEDED", null]);
    expect(job.runId).toBeTruthy();
  }, 30_000);

  it("a reading that ends after its page went to another server is not used anywhere", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    const result = await reading();
    let late: (() => void) | null = null;
    const ai = vi
      .spyOn(provider, "generateWithFallback")
      .mockImplementationOnce(() => new Promise((resolve) => (late = () => resolve(result as never))))
      .mockResolvedValue(result as never);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const first = processChatJob(id, user);
    await until(() => late !== null);
    await claimRunsOut(id);
    await processChatJob(id, user);
    const [job] = await jobsOf(id);
    expect(job.status).toBe("SUCCEEDED");
    const messages = await readMessages(user, id);
    expect(messages).toHaveLength(1);

    late!();
    await first;
    expect(ai).toHaveBeenCalledTimes(2);
    const runs = await runsOf(id);
    expect(runs).toHaveLength(2);
    const used = runs.find((r) => r.id === job.runId)!;
    const stale = runs.find((r) => r.id !== job.runId)!;
    expect(used.status).toBe("SUCCEEDED");
    expect(stale.status).toBe("FAILED");
    expect(stale.errorMessage).toBe("Read again after this reading ran out of time. Not used.");
    // Not offered for review in the form either.
    expect(await pendingExtractions(user, id)).toEqual([]);
    expect((await jobsOf(id))[0].runId).toBe(job.runId);
    expect(await readMessages(user, id)).toEqual(messages);
  }, 30_000);
});

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { handleApiRequest } from "@/server/api/handler";
import { createSession } from "@/server/auth/session";
import { db } from "@/server/db";
import { createDraft, loadCase } from "@/server/workflow/cases";
import {
  pdfNotPrepared,
  processChatJob,
  retryChatJob,
  uploadChatBatch,
  uploadPdfPage,
} from "@/server/workflow/chat-documents";
import { getReportChat, skipChatDocument } from "@/server/workflow/report-chat";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;

async function setup() {
  const user = await userFor("pharmacist@demo.test");
  return { user, id: (await createDraft(user)).id };
}
async function photo(name: string) {
  const bytes = await readFile("samples/prescriptions/fictional-prescription-scan.jpg");
  // The name after the picture makes each file different, so two photos are two documents.
  return new File([bytes, name], name, { type: "image/jpeg" });
}
async function pdf(name: string, pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return new File([new Uint8Array(await doc.save())], name, { type: "application/pdf" });
}
/** What the reading service returns for the fictional prescription, changed as a test needs it. */
async function reading(change: (output: ChatExtraction) => void = () => undefined) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  change(output);
  return { output, provider: "fixture", model: "test", meta: {}, attempts: [] };
}
const failed = (error: string) =>
  new provider.AiUnavailableError(error, [{ provider: "ollama", model: "reader", error }]);
const UNREADABLE = "The document could not be read reliably.";

const jobsOf = (caseId: string) =>
  db.documentExtractionJob.findMany({ where: { caseId }, orderBy: [{ createdAt: "asc" }, { pageNumber: "asc" }] });
const messages = async (user: User, id: string) =>
  (await getReportChat(user, id)).messages.filter((m) => m.role === "SYSTEM").map((m) => m.content);
/** Reads the next page now, without waiting for the pause between two tries. */
async function readNow(user: User, id: string) {
  await db.documentExtractionJob.updateMany({ where: { caseId: id }, data: { nextAttemptAt: new Date(0) } });
  return processChatJob(id, user);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await pause(20);
  }
  throw new Error("It did not happen in time.");
};

describe.skipIf(!hasTestDb)("reading jobs: the reporter always learns what happened to a photo", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("says at once, in the conversation too, that a photo is not clear enough", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("strip.jpg")]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockRejectedValue(failed(UNREADABLE));
    await processChatJob(id, user);
    const [job] = await jobsOf(id);
    expect([job.status, job.attempts]).toEqual(["FAILED", 1]);
    expect(job.errorMessage).toBe("Not clear enough to read. Take a closer photo in good light, or type the details.");
    expect(ai).toHaveBeenCalledTimes(1);
    const view = await getReportChat(user, id);
    expect(view.processing).toBe(false);
    expect(await messages(user, id)).toEqual([
      "strip.jpg is not clear enough to read. Take a closer photo in good light, or type its details here.",
    ]);
    // Nothing is waited for any more: the first question is asked.
    expect(view.question?.field).toBe("patient");
  }, 30_000);

  it("tries a busy service again quietly and tells the reporter once, when the tries are used up", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    vi.spyOn(provider, "generateWithFallback").mockRejectedValue(failed("Ollama returned an error (503)."));
    await processChatJob(id, user);
    let [job] = await jobsOf(id);
    expect([job.status, job.attempts, job.errorMessage]).toEqual(["QUEUED", 1, "Not read yet. Trying again."]);
    expect(job.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 10_000);
    expect(await messages(user, id)).toEqual([]);
    for (let i = 0; i < 4; i++) await readNow(user, id);
    [job] = await jobsOf(id);
    expect([job.status, job.attempts]).toEqual(["FAILED", 5]);
    expect(job.errorMessage).toBe("This page could not be read. Retry it, or type the details.");
    expect(await messages(user, id)).toEqual([
      "box.jpg could not be read. Retry it under Files, or type its details here.",
    ]);
  }, 30_000);

  it("gives a reading that ran out of time one more try, not four", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    vi.spyOn(provider, "generateWithFallback").mockRejectedValue(failed("Service took too long to answer."));
    await processChatJob(id, user);
    expect((await jobsOf(id))[0].status).toBe("QUEUED");
    await readNow(user, id);
    expect((await jobsOf(id)).map((j) => [j.status, j.attempts])).toEqual([["FAILED", 2]]);
  }, 30_000);

  it("says at once that photos cannot be read when no reading service is set up", async () => {
    const { user, id } = await setup();
    vi.stubEnv("AI_PROVIDER", "none");
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    await processChatJob(id, user);
    const [job] = await jobsOf(id);
    expect([job.status, job.attempts, job.errorMessage]).toEqual([
      "FAILED",
      1,
      "Photos cannot be read at the moment. Type the details instead.",
    ]);
    expect(await messages(user, id)).toEqual([
      "Photos cannot be read at the moment. Type the details of box.jpg here instead.",
    ]);
  }, 30_000);

  it("a retried photo that can be read is added as usual", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("strip.jpg")]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockRejectedValueOnce(failed(UNREADABLE));
    await processChatJob(id, user);
    await retryChatJob(user, id, (await jobsOf(id))[0].id);
    ai.mockResolvedValueOnce(await reading());
    await processChatJob(id, user);
    expect((await jobsOf(id))[0].status).toBe("SUCCEEDED");
    expect((await messages(user, id)).at(-1)).toMatch(/^Read strip\.jpg\. Added to the report: /);
  }, 30_000);

  it("completes what was waiting for the last photo when that photo fails", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("first.jpg"), await photo("second.jpg")]);
    vi.spyOn(provider, "generateWithFallback")
      .mockResolvedValueOnce(await reading((o) => o.medications.splice(1)))
      .mockRejectedValueOnce(failed(UNREADABLE));
    await processChatJob(id, user);
    // While another photo is being read, it may show a second medicine.
    expect((await loadCase(user, id)).c.suspectedMedicines).toEqual([]);
    await processChatJob(id, user);
    expect((await loadCase(user, id)).c.suspectedMedicines.map((m) => m.name)).toEqual(["Amoxicillin 500 mg capsule"]);
    expect((await messages(user, id)).at(-1)).toMatch(
      /^second\.jpg is not clear enough to read\..*Suspected medicine: Amoxicillin 500 mg capsule/,
    );
  }, 30_000);

  it("names the pages of a document that could not be read once, after its last page", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("discharge.pdf", 3)]);
    const { documentId } = (await jobsOf(id))[0];
    for (const page of [1, 2, 3]) await uploadPdfPage(user, id, documentId, page, await photo(`p${page}.jpg`));
    vi.spyOn(provider, "generateWithFallback")
      .mockRejectedValueOnce(failed(UNREADABLE))
      .mockRejectedValueOnce(failed(UNREADABLE))
      .mockResolvedValueOnce(await reading());
    await processChatJob(id, user);
    await processChatJob(id, user);
    expect(await messages(user, id)).toEqual([]);
    await processChatJob(id, user);
    expect((await messages(user, id)).filter((m) => /not clear enough/.test(m))).toEqual([
      "Pages 1 and 2 of discharge.pdf are not clear enough to read. Add clear photos of them, or type their details here.",
    ]);
  }, 30_000);

  it("a PDF that cannot be opened stops holding up the questions, and can be prepared again", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("scan.pdf", 2)]);
    const [first] = await jobsOf(id);
    expect((await getReportChat(user, id)).question).toBeNull();
    await pdfNotPrepared(user, id, first.documentId);
    const view = await getReportChat(user, id);
    expect([view.processing, view.question?.field]).toEqual([false, "patient"]);
    expect(view.jobs.map((j) => [j.status, j.error])).toEqual([
      ["FAILED", "This PDF could not be opened. Add clear photos of its pages, or type the details."],
      ["FAILED", "This PDF could not be opened. Add clear photos of its pages, or type the details."],
    ]);
    expect(await messages(user, id)).toEqual([
      "scan.pdf could not be opened. Add clear photos of its pages, or type its details here.",
    ]);
    // A retry prepares the page again; only then can it be read.
    await retryChatJob(user, id, first.id);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["WAITING_PAGES", "FAILED"]);
    await uploadPdfPage(user, id, first.documentId, 1, await photo("p1.jpg"));
    await processChatJob(id, user);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["SUCCEEDED", "FAILED"]);
  }, 30_000);

  it("only pages that still wait are given up when a PDF cannot be prepared any further", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("scan.pdf", 2)]);
    const [first] = await jobsOf(id);
    await uploadPdfPage(user, id, first.documentId, 1, await photo("p1.jpg"));
    await pdfNotPrepared(user, id, first.documentId);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["QUEUED", "FAILED"]);
  }, 30_000);

  it("the chat page can say over the API that a PDF could not be opened", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("scan.pdf", 2)]);
    const [first] = await jobsOf(id);
    const { token } = await createSession(user.id);
    const call = (headers: Record<string, string>) =>
      handleApiRequest(
        new Request(`http://localhost/api/cases/${id}/chat/documents/${first.documentId}/not-prepared`, {
          method: "POST",
          headers,
        }),
      );
    expect((await call({})).status).toBe(401);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["WAITING_PAGES", "WAITING_PAGES"]);
    const response = await call({ authorization: `Bearer ${token}` });
    expect([response.status, await response.json()]).toEqual([200, { pages: 2 }]);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["FAILED", "FAILED"]);
  }, 30_000);

  it("only the report's own reporter can give up its PDF", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("scan.pdf", 1)]);
    const [first] = await jobsOf(id);
    const other = await db.user.findFirstOrThrow({ where: { email: { not: user.email } } });
    await expect(pdfNotPrepared(await userFor(other.email), id, first.documentId)).rejects.toThrow();
    expect((await jobsOf(id))[0].status).toBe("WAITING_PAGES");
  }, 30_000);

  it("a page the reporter skipped is not announced as unreadable", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await pdf("b.pdf", 2)]);
    const { documentId } = (await jobsOf(id))[0];
    await uploadPdfPage(user, id, documentId, 1, await photo("p1.jpg"));
    const result = await reading();
    // The file is skipped while its first page is being read: what was read of it is not used.
    vi.spyOn(provider, "generateWithFallback").mockImplementation(async () => {
      await skipChatDocument(user, id, documentId);
      return result as never;
    });
    await processChatJob(id, user);
    expect((await jobsOf(id)).map((j) => [j.status, j.errorMessage])).toEqual([
      ["FAILED", "Skipped by you."],
      ["FAILED", "Skipped by you."],
    ]);
    expect(await messages(user, id)).toEqual([]);
  }, 30_000);

  it("a reading that stopped halfway is free again within two minutes; a long one keeps its place", async () => {
    const { user, id } = await setup();
    vi.stubEnv("AI_TOTAL_TIMEOUT_MS", "1500000");
    await uploadChatBatch(user, id, randomUUID(), [await photo("box.jpg")]);
    let finish: (() => void) | null = null;
    const result = await reading();
    vi.spyOn(provider, "generateWithFallback").mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve(result))) as never,
    );
    // Only the repeating timer is under the test's control; the database keeps the real ones.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const started = Date.now();
    const running = processChatJob(id, user);
    await until(() => finish !== null);
    const lease = (await jobsOf(id))[0].leaseUntil!.getTime();
    expect(lease - started).toBeLessThan(120_000);
    await pause(50);
    vi.advanceTimersByTime(60_000);
    await until(async () => (await jobsOf(id))[0].leaseUntil!.getTime() > lease);
    finish!();
    await running;
    const [job] = await jobsOf(id);
    expect([job.status, job.leaseUntil]).toEqual(["SUCCEEDED", null]);
    expect(vi.getTimerCount()).toBe(0);
  }, 30_000);

  it("reads one page at a time on the app's own reading server, so no page waits inside its time limit", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [await photo("a.jpg"), await photo("b.jpg")]);
    const open: (() => void)[] = [];
    const result = await reading();
    vi.spyOn(provider, "generateWithFallback").mockImplementation(
      () => new Promise((resolve) => open.push(() => resolve(result))) as never,
    );
    vi.stubEnv("AI_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("OLLAMA_TEXT_MODEL", "structurer");
    // Pages that other test files left as being read count for the limit across servers; this test is about one server.
    vi.stubEnv("AI_READS_ACROSS_SERVERS", "6");
    const both = [processChatJob(id, user), processChatJob(id, user)];
    await until(() => open.length >= 1);
    await pause(300);
    expect((await jobsOf(id)).map((j) => [j.status, j.attempts])).toEqual([
      ["RUNNING", 1],
      ["QUEUED", 0],
    ]);
    open[0]();
    await until(() => open.length === 2);
    open[1]();
    expect(await Promise.all(both)).toEqual([{ processed: true }, { processed: true }]);
    expect((await jobsOf(id)).map((j) => j.status)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  }, 30_000);

  it("keeps the good files of an upload and names the ones that cannot be used, with the reason", async () => {
    const { user, id } = await setup();
    const files = [
      new File([new Uint8Array(64).fill(7)], "IMG_2041.HEIC"),
      await photo("a.jpg"),
      new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.jpg"),
      new File([], "empty.jpg"),
      new File([new TextEncoder().encode("%PDF-1.7 but nothing else")], "broken.pdf"),
      await photo("b.jpg"),
    ];
    const requestId = randomUUID();
    const sent = await uploadChatBatch(user, id, requestId, files);
    expect(sent.refused).toEqual([
      "IMG_2041.HEIC cannot be used. Add a JPG or PNG photo, or a PDF.",
      "large.jpg is larger than 10 MB.",
      "empty.jpg is empty.",
      "broken.pdf: this PDF cannot be read. Remove its password or use clear photos.",
    ]);
    expect((await jobsOf(id)).length).toBe(2);
    // The same upload sent again, after a lost connection, adds nothing and gives the same answer.
    expect(await uploadChatBatch(user, id, requestId, files)).toEqual(sent);
    expect((await jobsOf(id)).length).toBe(2);
  }, 30_000);

  it("refuses an upload in which no file can be used", async () => {
    const { user, id } = await setup();
    const files = [new File([], "empty.jpg"), new File([new Uint8Array(64).fill(7)], "notes.docx")];
    await expect(uploadChatBatch(user, id, randomUUID(), files)).rejects.toThrow(
      "empty.jpg is empty. notes.docx cannot be used. Add a JPG or PNG photo, or a PDF.",
    );
    expect(await jobsOf(id)).toEqual([]);
  }, 30_000);
});

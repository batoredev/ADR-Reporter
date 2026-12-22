// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toFormValues } from "@/lib/domain/case-form";
import { PAGE_MESSAGES } from "@/lib/domain/page-messages";
import { caseDocument } from "@/server/api/files";
import { submitView } from "@/server/api/views";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, retryChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { confirmDocumentBelongs, getReportChat, skipChatDocument } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

/**
 * A report is not submitted while one of its photos is still being read, or shows another patient's initials:
 * the reporter would confirm a report that is missing what that photo says, or that mixes two patients.
 */
describe.skipIf(!hasTestDb)("submitting a report with photos", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  /** A complete report for patient "ZZ" with one prescription photo; read when asked (it shows other initials). */
  async function reportWithPhoto(read: boolean, initials = "ZZ") {
    const user = await userFor("pharmacist@demo.test");
    const id = (await createDraft(user)).id;
    await saveDraft(user, id, 0, { ...form(), patientInitials: initials });
    const bytes = readFileSync("samples/prescriptions/fictional-prescription-scan.jpg");
    await uploadChatBatch(user, id, randomUUID(), [
      new File([new Uint8Array(bytes)], "rx.jpg", { type: "image/jpeg" }),
    ]);
    if (read) await processChatJob(id, user);
    const chat = await getReportChat(user, id);
    return { user, id, chat, documentId: chat.documents[0].id };
  }
  const lockOf = async (user: Awaited<ReturnType<typeof userFor>>, id: string) =>
    (await loadCase(user, id)).c.lockVersion;

  it("waits for a photo that is still being read, and says which one", async () => {
    const { user, id, chat } = await reportWithPhoto(false);
    expect(chat.processing).toBe(true);
    await expect(submitCase(user, id, { lockVersion: chat.lockVersion, declaration: true })).rejects.toThrow(
      /rx\.jpg is still being read/,
    );
    const view = await submitView(user, id);
    expect(view.editable && view.check.ready).toBe(false);
    expect(view.editable && view.check.missing.map((m) => m.message).join(" ")).toMatch(/rx\.jpg is still being read/);
  });

  it("submits once the photo still being read is skipped", async () => {
    const { user, id, documentId } = await reportWithPhoto(false);
    await skipChatDocument(user, id, documentId);
    await expect(
      submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true }),
    ).resolves.toBeTruthy();
  });

  it("does not submit while a photo shows another patient's initials, and says which one", async () => {
    const { user, id, chat } = await reportWithPhoto(true);
    expect(chat.documents[0].held).toBe(true);
    await expect(submitCase(user, id, { lockVersion: chat.lockVersion, declaration: true })).rejects.toThrow(
      /rx\.jpg shows other patient initials/,
    );
    const view = await submitView(user, id);
    expect(view.editable && view.check.missing.map((m) => m.message).join(" ")).toMatch(
      /rx\.jpg shows other patient initials/,
    );
  });

  it("submits once the reporter confirms the photo is this patient's", async () => {
    const { user, id, documentId } = await reportWithPhoto(true);
    await confirmDocumentBelongs(user, id, documentId);
    await expect(
      submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true }),
    ).resolves.toBeTruthy();
  });

  it("leaves out a photo of another patient: nothing from it is used, the file is kept, and the report submits", async () => {
    const { user, id, documentId } = await reportWithPhoto(true);
    const before = toFormValues((await loadCase(user, id)).c);
    const chat = await skipChatDocument(user, id, documentId);
    expect(chat.documents.map((d) => [d.id, d.held])).toEqual([[documentId, false]]);
    expect(chat.summary.attention.some((n) => n.kind === "HELD")).toBe(false);
    const jobs = await db.documentExtractionJob.findMany({ where: { caseId: id, documentId } });
    expect(jobs.every((j) => j.status === "FAILED" && j.errorMessage === PAGE_MESSAGES.SKIPPED)).toBe(true);
    expect(await db.uploadedDocument.count({ where: { id: documentId, caseId: id } })).toBe(1);
    const after = toFormValues((await loadCase(user, id)).c);
    expect(after.suspectedMedicines.map((m) => m.name)).toEqual(before.suspectedMedicines.map((m) => m.name));
    expect(after.concomitantProducts).toEqual(before.concomitantProducts);
    await expect(
      submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true }),
    ).resolves.toBeTruthy();
  });

  it("does not leave out a fully read photo of this patient", async () => {
    const { user, id, documentId } = await reportWithPhoto(true);
    await confirmDocumentBelongs(user, id, documentId);
    await expect(skipChatDocument(user, id, documentId)).rejects.toThrow("This document has no pages waiting.");
  });

  it("does not show a reviewer the photo left out as another patient's; its reporter still sees it", async () => {
    const { user, id, documentId } = await reportWithPhoto(true);
    await skipChatDocument(user, id, documentId);
    await submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true });
    const reviewer = await userFor("amc.coordinator@demo.test");
    expect((await getCaseDetails(reviewer, id)).documents.map((d) => d.id)).not.toContain(documentId);
    await expect(caseDocument(reviewer, id, documentId)).rejects.toThrow("Document not found.");
    expect((await getCaseDetails(user, id)).documents.map((d) => d.id)).toContain(documentId);
    expect((await caseDocument(user, id, documentId)).status).toBe(200);
  });

  it("still shows a reviewer a photo of this patient that was skipped before it could be read", async () => {
    const { user, id, documentId } = await reportWithPhoto(false);
    await skipChatDocument(user, id, documentId);
    await submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true });
    const reviewer = await userFor("amc.coordinator@demo.test");
    expect((await getCaseDetails(reviewer, id)).documents.map((d) => d.id)).toContain(documentId);
    expect((await caseDocument(reviewer, id, documentId)).status).toBe(200);
  });

  /** The photo is read while the report has no initials, so it is used; then the reporter types other initials. */
  async function photoReadBeforeInitials() {
    const r = await reportWithPhoto(true, "");
    const { c } = await loadCase(r.user, r.id);
    await saveDraft(r.user, r.id, c.lockVersion, { ...toFormValues(c), patientInitials: "ZZ" });
    return r;
  }

  it("does not read again a photo left out as another patient's", async () => {
    const { user, id, documentId } = await reportWithPhoto(true);
    await skipChatDocument(user, id, documentId);
    const job = await db.documentExtractionJob.findFirstOrThrow({ where: { caseId: id, documentId } });
    await expect(retryChatJob(user, id, job.id)).rejects.toThrow(/left out/);
  });

  it("does not submit a photo whose initials differ from those typed after it was read", async () => {
    const { user, id } = await photoReadBeforeInitials();
    await expect(submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true })).rejects.toThrow(
      /rx\.jpg shows other patient initials/,
    );
  });

  it("does not submit while details taken from a photo it then left out are still in the report", async () => {
    const { user, id, documentId } = await photoReadBeforeInitials();
    const taken = await db.fieldProvenance.count({ where: { caseId: id, documentId } });
    expect(taken).toBeGreaterThan(0);
    await skipChatDocument(user, id, documentId);
    await expect(submitCase(user, id, { lockVersion: await lockOf(user, id), declaration: true })).rejects.toThrow(
      /still come from rx\.jpg/,
    );
  });
});

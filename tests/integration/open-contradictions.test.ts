import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { openContradictions } from "@/lib/domain/contradictions";
import { editView, submitView } from "@/server/api/views";
import type { CurrentUser } from "@/server/auth/current-user";
import * as provider from "@/server/ai/provider";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import {
  contradictionsBeforeApproval,
  createDraft,
  escalateCase,
  loadCase,
  saveDraft,
  submitCase,
} from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, skipChatDocument } from "@/server/workflow/report-chat";
import {
  addComment,
  approveCase,
  claimCase,
  closeIssue,
  recordChecklistItem,
  resumeReview,
  returnCase,
} from "@/server/workflow/review";
import { date, form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type Fact = [field: ChatExtraction["extraFields"][number]["field"], value: string, words: string];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const DIED: Fact[] = [["outcome", "FATAL", "Patient expired on 22/10/2026"]];

/**
 * A paper that says the patient died, beside a report that says "Recovering": both cannot be true. The report is sent in
 * without delay, but not approved as if nothing were the matter, and the urgent contacts can be told at once.
 */
describe.skipIf(!hasTestDb)("a report and a paper that contradict each other (CHAT-03)", () => {
  let reporter: CurrentUser, reviewer: CurrentUser;
  let shade = 0;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    [reporter, reviewer] = await Promise.all(["pharmacist", "hod"].map((name) => userFor(`${name}@demo.test`)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  const lockOf = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).lockVersion;
  const valuesOf = async (id: string) => toFormValues((await loadCase(reporter, id)).c);
  const submit = async (id: string) => submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  const change = async (id: string, values: Partial<CaseFormValues>) =>
    saveDraft(reporter, id, await lockOf(id), { ...(await valuesOf(id)), ...values });
  async function draft(values: Partial<CaseFormValues> = {}) {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form(values));
    return id;
  }
  /** A discharge summary in which only these facts are written. */
  async function addPaper(id: string, facts: Fact[], initials: string | null = null) {
    const { output } = await provider.configuredProviders({ AI_PROVIDER: "fixture" })[0].generate({
      task: "extract-document",
      system: "",
      prompt: "",
      schema: chatExtractionSchema,
    });
    shade++;
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: shade * 9, g: 40, b: 200 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(reporter, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `summary-${shade}.png`, { type: "image/png" }),
    ]);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: "DISCHARGE_SUMMARY",
        patient: {
          initials: { ...none, value: initials, sourceText: initials },
          age: none,
          ageUnit: none,
          gender: none,
          weightKg: none,
        },
        documentDate: null,
        investigations: [],
        medications: [],
        extraFields: facts.map(([field, value, sourceText]) => ({
          entity: "case",
          medicationIndex: null,
          field,
          reading: { value, sourceText, uncertain: false, approximate: false },
        })),
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, reporter)).toEqual({ processed: true });
    spy.mockRestore();
  }

  /** Typed in the chat; the reader finds nothing in it, so that only the app's own understanding counts. */
  async function answer(id: string, content: string) {
    const view = await getReportChat(reporter, id);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates: [], roles: [] },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
    spy.mockRestore();
  }

  const flags = async (id: string) => {
    const { c, access } = await loadCase(reporter, id);
    return [c.isPotentiallySerious, access.escalate];
  };
  const verify = async (id: string) => {
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  };
  const settled = {
    outcome: "FATAL",
    seriousAnswer: "YES",
    seriousnessCriteria: ["DEATH"],
    deathDate: date("2026-10-22"),
  } satisfies Partial<CaseFormValues>;

  it("the urgent contacts can be told at once, before it is settled", async () => {
    const id = await draft();
    await expect(escalateCase(reporter, id, "Fictional urgent note")).rejects.toThrow(/potentially serious/);
    await addPaper(id, DIED);
    // The report itself is not changed by the paper.
    expect((await valuesOf(id)).outcome).toBe("RECOVERING");
    expect(await flags(id)).toEqual([true, true]);
    // Nor does saving the form lift the mark.
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    expect(await flags(id)).toEqual([true, true]);
    await expect(escalateCase(reporter, id, "Fictional urgent note")).resolves.toHaveProperty("id");
  });

  it("the form knows of it as long as it is open, as the server does", async () => {
    const id = await draft();
    const inForm = async () => {
      const page = await editView(reporter, id);
      if (!page.editable) throw new Error("not editable");
      return openContradictions(page.values, page.statements).map((m) => m.message);
    };
    expect(await inForm()).toEqual([]);
    await addPaper(id, DIED);
    expect(await inForm()).toEqual([expect.stringMatching(/Patient expired on 22\/10\/2026.*Recovering/)]);
    expect(await flags(id)).toEqual([true, true]);
    // Still open after an answer that settles nothing.
    await answer(id, "Maybe he died");
    expect(await inForm()).toHaveLength(1);
    expect(await flags(id)).toEqual([true, true]);
    await answer(id, "No, he is alive and recovering");
    expect(await inForm()).toEqual([]);
    expect(await flags(id)).toEqual([false, false]);
  });

  it("is sent in with a warning, and not approved until the report agrees with the paper", async () => {
    const id = await draft();
    await addPaper(id, DIED);
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    await submit(id);
    const sent = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "CASE_SUBMITTED" } });
    expect((sent.details as { warnings: string[] }).warnings.join(" ")).toMatch(
      /Patient expired on 22\/10\/2026.*Recovering/,
    );
    expect((await flags(id))[0]).toBe(true);

    await claimCase(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Patient expired on 22\/10\/2026.*Recovering/);
    expect((await loadCase(reviewer, id)).c.status).toBe("UNDER_REVIEW");

    await returnCase(reviewer, id, "Did the patient die? The summary says so.");
    await change(id, settled);
    await submit(id);
    await resumeReview(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 2)).resolves.toMatchObject({ versionNo: 3 });
  });

  it("the reporter sees it on the page before sending the report in", async () => {
    const id = await draft();
    await addPaper(id, DIED);
    const page = await submitView(reporter, id);
    if (!page.editable) throw new Error("not editable");
    // It is a warning: nothing is missing, and the report can be sent in.
    expect(page.check.ready).toBe(true);
    expect(page.check.warnings.map((w) => w.message).filter((m) => /Patient expired/.test(m))).toHaveLength(1);
  });

  it("a contradiction in the report itself is told once, not twice", async () => {
    const page = await submitView(reporter, await draft({ seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] }));
    if (!page.editable) throw new Error("not editable");
    expect(page.check.warnings.filter((w) => /died|death/i.test(w.message))).toHaveLength(1);
  });

  it("is sent in as urgent even if the mark was not set before", async () => {
    const id = await draft();
    await addPaper(id, DIED);
    // As when the server stopped after recording an answer and before filling the report.
    await db.adrCase.update({ where: { id }, data: { isPotentiallySerious: false } });
    await submit(id);
    expect((await flags(id))[0]).toBe(true);
  });

  /** The reviewer raises an issue on a field and closes it at once. */
  const closeOn = async (id: string, fieldPath: string, status: "RESOLVED" | "ACKNOWLEDGED_UNAVAILABLE") => {
    const body = `Fictional question ${randomUUID()}`;
    await addComment(reviewer, id, { kind: "ISSUE", body, fieldPath });
    const issue = await db.reviewComment.findFirstOrThrow({ where: { caseId: id, body } });
    await closeIssue(reviewer, id, issue.id, { status, note: "Fictional: the family cannot be reached" });
  };
  const underReview = async (facts = DIED) => {
    const id = await draft();
    await addPaper(id, facts);
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    return id;
  };

  it("nobody can find out whether the patient died: a written reason does not approve the report", async () => {
    const id = await underReview();
    const told = [expect.stringMatching(/Patient expired on 22\/10\/2026.*Return the report/)];
    expect((await getCaseDetails(reviewer, id)).contradictions).toEqual(told);
    // No way out is offered that does not exist.
    expect((await getCaseDetails(reviewer, id)).contradictions.join()).not.toMatch(/raise an issue/);

    for (const path of ["outcome", "seriousnessCriteria", "seriousAnswer", "deathDate"])
      await closeOn(id, path, "ACKNOWLEDGED_UNAVAILABLE");
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Patient expired/);
    expect((await getCaseDetails(reviewer, id)).contradictions).toEqual(told);
    // It stays under review, marked as urgent, and the urgent contacts can still be told.
    const { c, access } = await loadCase(reviewer, id);
    expect([c.status, c.outcome, c.isPotentiallySerious]).toEqual(["UNDER_REVIEW", "RECOVERING", true]);
    expect(access.escalate).toBe(true);
  });

  it("nor does the outcome “Unknown” beside a paper that says the patient died", async () => {
    const id = await draft({ outcome: "UNKNOWN" });
    await addPaper(id, DIED);
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    await closeOn(id, "outcome", "ACKNOWLEDGED_UNAVAILABLE");
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Patient expired on 22\/10\/2026.*Unknown/);
  });

  it("nor “Unknown” beside a death in the report itself; “Unknown” alone is an answer of the official form", async () => {
    const { c } = await loadCase(reporter, await draft());
    const open = (values: Partial<CaseFormValues>) =>
      contradictionsBeforeApproval(db, c, form({ outcome: "UNKNOWN", ...values }));
    const told = [expect.stringMatching(/death.*Unknown.*Return the report/)];
    expect(await open({ seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] })).toEqual(told);
    expect(await open({ deathDate: date("2026-10-22") })).toEqual(told);
    expect(await open({})).toEqual([]);
  });

  const ADMITTED: Fact[] = [["seriousnessCriteria", '["HOSPITALIZATION"]', "Admitted to the ward for 4 days"]];
  const notSerious = async () => {
    const id = await draft({ seriousAnswer: "NO", seriousnessCriteria: [] });
    await addPaper(id, ADMITTED);
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    return id;
  };

  it("nobody can find out whether it was serious: approved once the reviewer has acknowledged that with a reason", async () => {
    const id = await notSerious();
    // The way out is told in the refusal, and beforehand on the reviewer's page.
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Admitted to the ward.*raise an issue on “/);
    expect((await getCaseDetails(reviewer, id)).contradictions).toEqual([
      expect.stringMatching(/Admitted to the ward.*Information genuinely unavailable/),
    ]);

    // Neither another field nor "resolved" is that acknowledgement.
    await closeOn(id, "medicalHistory", "ACKNOWLEDGED_UNAVAILABLE");
    await closeOn(id, "seriousAnswer", "RESOLVED");
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Admitted to the ward/);

    await closeOn(id, "seriousAnswer", "ACKNOWLEDGED_UNAVAILABLE");
    expect((await getCaseDetails(reviewer, id)).contradictions).toEqual([]);
    await expect(approveCase(reviewer, id, 1)).resolves.toMatchObject({ versionNo: 2 });
    // Nobody confirmed it, so the report does not say it; the case stays marked as urgent.
    const { c } = await loadCase(reviewer, id);
    expect([c.seriousAnswer, c.isPotentiallySerious]).toEqual(["NO", true]);
  });

  it("an acknowledgement counts for the version it was given for, not for a later one", async () => {
    const id = await notSerious();
    await closeOn(id, "seriousAnswer", "ACKNOWLEDGED_UNAVAILABLE");
    await returnCase(reviewer, id, "Fictional: please add the batch number.");
    await submit(id);
    await resumeReview(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 2)).rejects.toThrow(/Admitted to the ward/);
  });

  it("two answers in the report itself cannot be acknowledged: the report is corrected", async () => {
    const id = await underReview();
    for (const path of ["outcome", "seriousnessCriteria", "seriousAnswer"])
      await closeOn(id, path, "ACKNOWLEDGED_UNAVAILABLE");
    const { c } = await loadCase(reviewer, id);
    const inReport = form({ outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["DISABILITY"] });
    expect(await contradictionsBeforeApproval(db, c, inReport)).toEqual([expect.stringMatching(/fatal.*Return/)]);
  });

  it("only the reviewer who decides is told what stops the approval", async () => {
    const id = await underReview();
    expect((await getCaseDetails(reporter, id)).contradictions).toEqual([]);
  });

  it("a date of death on a paper counts as well", async () => {
    const id = await draft();
    await addPaper(id, [["deathDate", "2026-10-22", "Date of death: 22/10/2026"]]);
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    expect(await flags(id)).toEqual([true, true]);
  });

  it("a paper with another outcome that is no death changes nothing", async () => {
    const id = await draft();
    await addPaper(id, [["outcome", "RECOVERED", "Recovered at discharge"]]);
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    expect(await flags(id)).toEqual([false, false]);
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 1)).resolves.toMatchObject({ versionNo: 2 });
  });

  it("another patient's paper counts no longer once it is left out", async () => {
    const id = await draft();
    await addPaper(id, DIED, "R.K.");
    const [paper] = (await getReportChat(reporter, id)).documents;
    await skipChatDocument(reporter, id, paper.id);
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    expect(await flags(id)).toEqual([false, false]);
    await submit(id);
    const sent = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "CASE_SUBMITTED" } });
    expect((sent.details as { warnings: string[] }).warnings).toEqual([]);
  });

  it("a report without a conversation is not touched by it", async () => {
    const id = await draft();
    expect(await db.reportChat.count({ where: { caseId: id } })).toBe(0);
    await change(id, { reactionDescription: "Fictional rash on both arms" });
    expect(await flags(id)).toEqual([false, false]);
  });
});

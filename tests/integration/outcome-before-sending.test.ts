import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { routes } from "@/server/api/routes";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import {
  addComment,
  approveCase,
  claimCase,
  recordChecklistItem,
  resumeReview,
  returnCase,
} from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

/**
 * No list of words finds every way to tell of a death. Whoever sends the report says whether the patient is alive, and
 * a report that says otherwise is not sent: whatever was typed in the chat, and whatever the reader made of it.
 */

/** Typed beside a report that says "recovering", and not noticed as a death. */
const DEATHS = [
  "He never made it out of the ICU alive.",
  "The patient is no longer among the living.",
  "His heart never started beating again.",
  "Sadly, she never made it home alive.",
];
/** Typed beside a recorded death, and not noticed as a correction. */
const CORRECTIONS = [
  "He was presumed dead but revived in the ambulance.",
  "There was no loss of life.",
  "There were zero fatalities in this case.",
  "The patient is out of danger now.",
  "The deceased was the donor, not the recipient.",
  "I tapped yes by accident for death.",
  "Please take fatal off the report.",
  "Strike out deceased.",
  "I retract my last statement about her death.",
];
/** The same news behind something that the report does take up. */
const BESIDE_A_DETAIL = "Amoxicillin was stopped. ";

describe.skipIf(!hasTestDb)("whether the patient is alive, said when the report is sent", () => {
  let reporter: CurrentUser, reviewer: CurrentUser;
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

  async function say(id: string, content: string) {
    const updates = content.startsWith(BESIDE_A_DETAIL)
      ? [
          {
            entity: "medicine",
            entityName: "Amoxicillin",
            field: "actionTaken",
            value: "DRUG_WITHDRAWN",
            sourceText: BESIDE_A_DETAIL.trim(),
            approximate: false,
            uncertain: false,
          },
        ]
      : [];
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates, roles: [] },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    const view = await getReportChat(reporter, id);
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
    spy.mockRestore();
    // The other detail in the message really is in the report: the message was not simply passed over.
    if (updates.length)
      expect(toFormValues((await loadCase(reporter, id)).c).suspectedMedicines[0].actionTaken).toBe("DRUG_WITHDRAWN");
  }
  async function draft(values: Parameters<typeof form>[0] = {}) {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form(values));
    return id;
  }
  /** As the page sends it. */
  async function send(id: string, body: object, page?: number) {
    const lockVersion = page ?? (await lockOf(id));
    const route = routes.find((r) => r.method === "POST" && r.path === "/cases/:id/submit")!;
    const request = new Request("http://test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lockVersion, declaration: true, responseNote: "", ...body }),
    });
    return route.handler({ user: reporter, params: { id }, request, query: new URLSearchParams(), token: "" });
  }
  const lockOf = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).lockVersion;
  const answersOf = async (id: string) =>
    (
      await db.auditLog.findMany({
        where: { caseId: id, action: { in: ["CASE_SUBMITTED", "CASE_RESUBMITTED"] } },
        orderBy: { createdAt: "asc" },
      })
    ).map((sent) => (sent.details as { patient?: string }).patient);
  const statusOf = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).status;
  async function verify(id: string) {
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  }

  it.each(DEATHS.flatMap((words) => [words, BESIDE_A_DETAIL + words]))(
    "a report that says recovering is not sent by somebody who says the patient died: %s",
    async (words) => {
      const id = await draft();
      await say(id, words);
      await expect(send(id, { patient: "DIED" })).rejects.toThrow(/does not say that the patient died/);
      expect(await statusOf(id)).toBe("DRAFT");
      // The way out that the message names.
      await say(id, "The patient died");
      expect(toFormValues((await loadCase(reporter, id)).c).outcome).toBe("FATAL");
      await send(id, { patient: "DIED" });
      expect(await statusOf(id)).toBe("SUBMITTED");
    },
  );

  it.each(CORRECTIONS.flatMap((words) => [words, BESIDE_A_DETAIL + words]))(
    "a report that says the patient died is not sent by somebody who says the patient is alive: %s",
    async (words) => {
      const id = await draft({ outcome: "", seriousAnswer: "" });
      await say(id, "The patient died on 14/12/2026");
      await say(id, words);
      await expect(send(id, { patient: "ALIVE" })).rejects.toThrow(/says that the patient died/);
      expect(await statusOf(id)).toBe("DRAFT");
      await say(id, "The patient is alive");
      await say(id, "NO");
      const now = toFormValues((await loadCase(reporter, id)).c);
      expect(now).toMatchObject({ seriousnessCriteria: [], deathDate: { value: "" } });
      expect(now.outcome).not.toBe("FATAL");
      await send(id, { patient: "ALIVE" });
      expect(await statusOf(id)).toBe("SUBMITTED");
    },
  );

  it.each([{}, { patient: "" }, { patient: "alive" }, { patient: true }])(
    "is needed for every report: %o",
    async (body) => {
      const id = await draft();
      await expect(send(id, body)).rejects.toThrow(/whether the patient is alive/);
      expect(await statusOf(id)).toBe("DRAFT");
    },
  );

  it("is kept with the version that was sent", async () => {
    const id = await draft();
    await send(id, { patient: "ALIVE" });
    const sent = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "CASE_SUBMITTED" } });
    expect(sent.details).toMatchObject({ versionNo: 1, patient: "ALIVE" });
  });

  describe("sent again from the same page, because the reply was lost or in a second window", () => {
    const FATAL = {
      outcome: "FATAL",
      seriousAnswer: "YES",
      seriousnessCriteria: ["DEATH"],
      deathDate: { value: "2026-12-14", approx: false },
    } as Parameters<typeof form>[0];

    it.each([
      ["ALIVE", "DIED"],
      ["ALIVE", "UNKNOWN"],
      ["DIED", "ALIVE"],
      ["DIED", "UNKNOWN"],
      ["UNKNOWN", "ALIVE"],
      ["UNKNOWN", "DIED"],
    ])("%s is not answered as sent when it now says %s", async (first, then) => {
      const id = await draft(first === "DIED" ? FATAL : {});
      const page = await lockOf(id);
      const sent = await send(id, { patient: first }, page);
      expect(await send(id, { patient: first }, page)).toEqual(sent);
      const refused = send(id, { patient: then }, page);
      await expect(refused).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(refused).rejects.toThrow(
        /already submitted.*“(The patient (is alive|died)|I do not know)”.*reviewer/,
      );
      expect(await answersOf(id)).toEqual([first]);
    });

    it("of two answers at the same moment, only the stored one is told that it was sent", async () => {
      const id = await draft();
      const page = await lockOf(id);
      const answers = ["ALIVE", "UNKNOWN"];
      const replies = await Promise.allSettled(answers.map((patient) => send(id, { patient }, page)));
      const stored = await answersOf(id);
      expect(stored).toHaveLength(1);
      expect(answers.filter((_, i) => replies[i].status === "fulfilled")).toEqual(stored);
    });

    it("another note to the reviewer is not taken as sent, the same one is", async () => {
      const id = await draft();
      await send(id, { patient: "ALIVE" });
      await claimCase(reviewer, id);
      await verify(id);
      await returnCase(reviewer, id, "Please check the dates", 1);
      const page = await lockOf(id);
      const responseNote = "  Confirmed by the treating team.\n";
      const sent = await send(id, { patient: "ALIVE", responseNote }, page);
      expect(await send(id, { patient: "ALIVE", responseNote }, page)).toEqual(sent);
      for (const other of ["Please wait. New information from the ward.", ""])
        await expect(send(id, { patient: "ALIVE", responseNote: other }, page)).rejects.toThrow(
          /already submitted.*another note/,
        );
      const notes = await db.reviewComment.findMany({ where: { caseId: id, kind: "NOTE" } });
      expect(notes.map((n) => n.body)).toEqual([responseNote.trim()]);
    });

    it("a note added to a report that was sent without one is not lost silently", async () => {
      const id = await draft();
      const page = await lockOf(id);
      await send(id, { patient: "ALIVE" }, page);
      await expect(send(id, { patient: "ALIVE", responseNote: "One more thing." }, page)).rejects.toThrow(
        /another note/,
      );
    });

    it.each([undefined, "Seen on the ward."])(
      "a comment written after the report was sent is not taken for the note sent with it (%s)",
      async (responseNote) => {
        const id = await draft();
        const page = await lockOf(id);
        const sent = await send(id, { patient: "ALIVE", responseNote }, page);
        const comment = "The relatives called again.";
        await addComment(reporter, id, { kind: "NOTE", body: comment });
        expect(await send(id, { patient: "ALIVE", responseNote }, page)).toEqual(sent);
        await expect(send(id, { patient: "ALIVE", responseNote: comment }, page)).rejects.toThrow(/another note/);
      },
    );

    it.each(["x".repeat(3998) + "💊", "word ".repeat(800)])(
      "a note as long as allowed is known again",
      async (responseNote) => {
        const id = await draft();
        const page = await lockOf(id);
        const sent = await send(id, { patient: "ALIVE", responseNote }, page);
        expect(await send(id, { patient: "ALIVE", responseNote }, page)).toEqual(sent);
        const [note] = await db.reviewComment.findMany({ where: { caseId: id, kind: "NOTE" } });
        expect(note.body).toBe(responseNote.trim());
      },
    );

    it.each(["x".repeat(3999) + "💊", "x".repeat(4000) + "First"])(
      "a longer note is refused before anything is sent, never cut",
      async (responseNote) => {
        const id = await draft();
        await expect(send(id, { patient: "ALIVE", responseNote })).rejects.toThrow(/note.*too long.*4,000/);
        expect(await answersOf(id)).toEqual([]);
        expect(await db.reviewComment.count({ where: { caseId: id } })).toBe(0);
        await send(id, { patient: "ALIVE", responseNote: "Short enough." });
        expect(await answersOf(id)).toEqual(["ALIVE"]);
      },
    );
  });

  it("when nobody knows it: the report is sent as urgent, and not approved until the reporter has found out", async () => {
    const id = await draft({ outcome: "UNKNOWN" });
    await send(id, { patient: "UNKNOWN" });
    expect(await db.adrCase.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "SUBMITTED",
      isPotentiallySerious: true,
    });
    await claimCase(reviewer, id);
    await verify(id);
    expect((await getCaseDetails(reviewer, id)).contradictions.join(" ")).toMatch(/does not know whether/);
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/does not know whether.*Return/);

    await returnCase(reviewer, id, "Please find out how the patient is", 1);
    await send(id, { patient: "ALIVE" });
    await resumeReview(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 2)).resolves.toHaveProperty("versionNo", 3);
  });

  it("is not urgent any more once the patient is known to be alive, also when nothing else was changed", async () => {
    const id = await draft({ outcome: "RECOVERING", seriousAnswer: "NO", seriousnessCriteria: [] });
    const urgent = async () => (await db.adrCase.findUniqueOrThrow({ where: { id } })).isPotentiallySerious;
    await send(id, { patient: "UNKNOWN" });
    expect(await urgent()).toBe(true);
    await claimCase(reviewer, id);
    await returnCase(reviewer, id, "Please find out how the patient is", 1);
    await send(id, { patient: "ALIVE" });
    expect(await urgent()).toBe(false);
  });

  it("stays urgent when the reaction itself was serious", async () => {
    const id = await draft({ outcome: "RECOVERING", seriousAnswer: "YES", seriousnessCriteria: ["LIFE_THREATENING"] });
    await send(id, { patient: "UNKNOWN" });
    await claimCase(reviewer, id);
    await returnCase(reviewer, id, "Please find out how the patient is", 1);
    await send(id, { patient: "ALIVE" });
    expect((await db.adrCase.findUniqueOrThrow({ where: { id } })).isPotentiallySerious).toBe(true);
  });
});

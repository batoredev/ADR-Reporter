// Regression: ISSUE-003 — the same action sent twice at once was stored twice (submissions, urgent alerts, acknowledgements)
// Found by /qa on 2026-12-19
// Report: .gstack/qa-reports/qa-report-adr-reporter-2026-12-19.md
// Each test creates its own fictional cases and leaves the seeded ones alone.
import { afterAll, describe, expect, it } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import type { CaseFormValues } from "@/lib/domain/case-form";
import { nowAsLocalInput } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { createDraft, escalateCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { WorkflowError } from "@/server/workflow/errors";
import { acknowledgeEscalation, closeEscalation } from "@/server/workflow/escalations";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { recordAcknowledgement, recordSubmission } from "@/server/workflow/submissions";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const lockOf = async (id: string) =>
  (await db.adrCase.findUniqueOrThrow({ where: { id }, select: { lockVersion: true } })).lockVersion;

async function draft(reporter: CurrentUser, values: CaseFormValues) {
  const { id } = await createDraft(reporter);
  await saveDraft(reporter, id, await lockOf(id), values);
  return id;
}

async function checkedCase(reporter: CurrentUser, reviewer: CurrentUser) {
  const id = await draft(reporter, form());
  await submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  await claimCase(reviewer, id);
  for (const item of Object.values(ChecklistItemKey))
    await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  return id;
}

const hoursAgo = (h: number) => nowAsLocalInput(new Date(Date.now() - h * 3600_000));

/** Runs the actions together; exactly one may succeed and every other one must get a clear refusal. */
async function onlyOneWins(actions: (() => Promise<unknown>)[]) {
  const results = await Promise.allSettled(actions.map((run) => run()));
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(WorkflowError);
  return results.findIndex((r) => r.status === "fulfilled");
}

/** One person pressed twice, or sent it again because the reply was lost: done once, and each press is told so. */
async function doneOnce(actions: (() => Promise<unknown>)[]) {
  const [first, ...others] = await Promise.all(actions.map((run) => run()));
  for (const other of others) expect(other).toEqual(first);
}

describe.skipIf(!hasTestDb)("the same action sent at the same moment (test database)", () => {
  afterAll(() => db.$disconnect());

  it("approves, submits and acknowledges a report once", async () => {
    const [pharmacist, hod, amc] = await Promise.all(
      ["pharmacist", "hod", "amc.coordinator"].map((name) => userFor(`${name}@demo.test`)),
    );
    const id = await checkedCase(pharmacist, hod);

    await doneOnce([1, 2, 3].map(() => () => approveCase(hod, id)));
    expect(await db.caseVersion.count({ where: { caseId: id, reason: "APPROVED" } })).toBe(1);
    // Approved six hours ago, so the submission and acknowledgement times below come after it.
    await db.adrCase.update({ where: { id }, data: { approvedAt: new Date(Date.now() - 6 * 3600_000) } });

    const sent = { method: "AMC_EMAIL", destination: "Fictional AMC", submittedAt: hoursAgo(3) };
    await doneOnce([1, 2, 3].map(() => () => recordSubmission(amc, id, sent)));
    const submissions = await db.externalSubmission.findMany({ where: { caseId: id } });
    expect(submissions).toHaveLength(1);

    const winner = await onlyOneWins(
      ["A", "B", "C"].map(
        (reference) => () =>
          recordAcknowledgement(amc, submissions[0].id, { acknowledgedAt: hoursAgo(1), reference: `ACK-${reference}` }),
      ),
    );
    const stored = await db.externalSubmission.findUniqueOrThrow({ where: { id: submissions[0].id } });
    expect(stored.acknowledgementReference).toBe(`ACK-${"ABC"[winner]}`);
  });

  it("raises, acknowledges and closes an urgent alert once", async () => {
    const [physician, hod, chief, amc] = await Promise.all(
      ["physician", "hod", "chief.pharmacist", "amc.coordinator"].map((name) => userFor(`${name}@demo.test`)),
    );
    const id = await draft(physician, form({ seriousAnswer: "YES", seriousnessCriteria: ["LIFE_THREATENING"] }));

    await doneOnce([1, 2, 3].map(() => () => escalateCase(physician, id, "Fictional urgent note")));
    const alerts = await db.urgentEscalation.findMany({ where: { caseId: id } });
    expect(alerts).toHaveLength(1);

    const contacts = [hod, chief, amc];
    const first = await onlyOneWins(contacts.map((user) => () => acknowledgeEscalation(user, alerts[0].id)));
    const closer = await onlyOneWins(
      contacts.map((user) => () => closeEscalation(user, alerts[0].id, `Closed by ${user.name}`)),
    );
    const stored = await db.urgentEscalation.findUniqueOrThrow({ where: { id: alerts[0].id } });
    expect(stored.acknowledgedById).toBe(contacts[first].id);
    expect(stored.closedById).toBe(contacts[closer].id);
    expect(stored.closingNote).toBe(`Closed by ${contacts[closer].name}`);
  });
});

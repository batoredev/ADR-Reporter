// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { afterAll, describe, expect, it } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { nowAsLocalInput } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { createDraft, saveDraft, submitCase } from "@/server/workflow/cases";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { recordSubmission } from "@/server/workflow/submissions";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const lockOf = async (id: string) =>
  (await db.adrCase.findUniqueOrThrow({ where: { id }, select: { lockVersion: true } })).lockVersion;

async function approvedCase(reporter: CurrentUser, reviewer: CurrentUser) {
  const { id } = await createDraft(reporter);
  await saveDraft(reporter, id, await lockOf(id), form());
  await submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  await claimCase(reviewer, id);
  for (const item of Object.values(ChecklistItemKey))
    await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  await approveCase(reviewer, id);
  return id;
}

/** A routine report is sent to the AMC only after the institution approved it: a time before that is a mistake. */
describe.skipIf(!hasTestDb)("the time a routine report was sent", () => {
  afterAll(() => db.$disconnect());

  it("cannot be before the report was approved", async () => {
    const [pharmacist, hod, amc] = await Promise.all(
      ["pharmacist", "hod", "amc.coordinator"].map((name) => userFor(`${name}@demo.test`)),
    );
    const id = await approvedCase(pharmacist, hod);
    const sent = { method: "AMC_EMAIL", destination: "Fictional AMC" };
    const before = nowAsLocalInput(new Date(Date.now() - 2 * 3600_000));
    await expect(recordSubmission(amc, id, { ...sent, submittedAt: before })).rejects.toThrow(
      /cannot be earlier than its approval/,
    );
    expect(await db.externalSubmission.count({ where: { caseId: id } })).toBe(0);
  });

  it("may be in the same minute as the approval", async () => {
    const [pharmacist, hod, amc] = await Promise.all(
      ["pharmacist", "hod", "amc.coordinator"].map((name) => userFor(`${name}@demo.test`)),
    );
    const id = await approvedCase(pharmacist, hod);
    const { approvedAt } = await db.adrCase.findUniqueOrThrow({ where: { id }, select: { approvedAt: true } });
    const sameMinute = nowAsLocalInput(approvedAt!);
    await recordSubmission(amc, id, { method: "AMC_EMAIL", destination: "Fictional AMC", submittedAt: sameMinute });
    expect(await db.externalSubmission.count({ where: { caseId: id } })).toBe(1);
  });
});

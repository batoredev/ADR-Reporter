// Two saves of the same report at once: the second waits for the first instead of failing after 5 seconds.
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createDraft, saveDraft } from "@/server/workflow/cases";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const lockOf = async (id: string) =>
  (await db.adrCase.findUniqueOrThrow({ where: { id }, select: { lockVersion: true } })).lockVersion;

describe.skipIf(!hasTestDb)("a report being saved by someone else (test database)", () => {
  afterAll(() => db.$disconnect());

  it("saves the draft once the other save of the same report is done, also after 6 seconds", async () => {
    const reporter = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(reporter);
    // Another save holds the report for 6 seconds, as storing several photos on a slow connection can.
    const other = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AdrCase" WHERE id = ${id} FOR UPDATE`;
        await new Promise((done) => setTimeout(done, 6_000));
      },
      { timeout: 20_000 },
    );
    await new Promise((done) => setTimeout(done, 200));
    await saveDraft(reporter, id, await lockOf(id), form());
    await other;
    expect(await lockOf(id)).toBe(1);
  }, 60_000);
});

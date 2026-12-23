// Exercise the actual saved-row classification and merge callback during an unrelated chat answer.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft, saveDraft, loadCase } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { emptySuspectedMedicine, toFormValues, type SuspectedMedicineValues } from "@/lib/domain/case-form";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const stamp = (approx = false) => ({ value: "2025-04-22", approx });
const groups: Partial<SuspectedMedicineValues>[][] = [
  [
    {},
    { manufacturer: "Example Labs" },
    { batchLot: "A007" },
    { expiryDate: stamp() },
    { expiryDate: stamp(true) },
    { dose: "1 tablet" },
    { route: "oral" },
    { frequency: "BD" },
    { indication: "Example" },
    { unknownFields: ["frequency"] },
  ],
  [
    {},
    { startDate: stamp() },
    { startDate: stamp(true) },
    { stopDate: stamp() },
    { stopDate: stamp(true) },
    { ongoing: true },
    { actionTaken: "DRUG_WITHDRAWN" },
    { rechallenge: "YES" },
    { rechallenge: "YES", rechallengeDose: "125 mg" },
    { unknownFields: ["dose"] },
  ],
  [
    "125 mg/5 mL",
    "250 mg/10 mL",
    "125 mg/mL",
    "125 mg",
    "125 mcg",
    "125 µg",
    "125 g",
    "125 IU",
    "125 mg/10 mL",
    "125 mg/puff",
  ].map((x) => ({ name: "Alpha " + x })),
  [
    "5% Dextrose",
    "25% Dextrose",
    "Alpha .5 mg",
    "Alpha 5 mg",
    "Alpha 5-10 mg",
    "Alpha 5 10 mg",
    "Alpha 1:1000",
    "Alpha 1 1000",
    "Alpha 1:100",
    "Alpha 1.5 mg",
  ].map((name) => ({ name })),
];
describe.skipIf(!hasTestDb)("preservation of a full ten-line report", () => {
  afterAll(() => db.$disconnect());
  afterEach(() => vi.unstubAllEnvs());
  for (const made of ["assistant", "typed", "alternating"] as const)
    for (const reverse of [true, false])
      for (const [index, group] of groups.entries()) {
        it(`retains identity and every field for group ${index + 1}, origin=${made}, reverse=${reverse}`, async () => {
          vi.stubEnv("AI_PROVIDER", "fixture");
          const user = await userFor("pharmacist@demo.test");
          const { id } = await createDraft(user);
          const rows = group.map((fields) => ({ ...emptySuspectedMedicine(), name: "Alpha 125 mg/5 mL", ...fields }));
          await saveDraft(
            user,
            id,
            0,
            form({ patientInitials: "", suspectedMedicines: reverse ? rows.reverse() : rows }),
          );
          const before = toFormValues((await loadCase(user, id)).c).suspectedMedicines;
          expect(before).toHaveLength(10);
          await getReportChat(user, id);
          if (made !== "typed") {
            const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
            await db.reportChat.update({
              where: { caseId: id },
              data: {
                state: {
                  ...(chat.state as Record<string, unknown>),
                  made: before.filter((_, i) => made === "assistant" || i % 2 === 0).map((r) => r.id!),
                },
              },
            });
          }
          const view = await getReportChat(user, id);
          expect(view.question?.field).toBe("patient");
          const answer = {
            requestId: randomUUID(),
            revision: view.revision,
            lockVersion: view.lockVersion,
            content: "AB, 32 M",
            questionKey: view.question!.key,
          };
          await sendReportChatMessage(user, id, answer);
          await sendReportChatMessage(user, id, answer);
          // The app proposes a route only on the line that says "tablet" or "/puff".
          // Check the inference and its provenance, including which row received it.
          const expected = before.map((row) => {
            if (row.dose === "1 tablet") return { ...row, route: "Oral" };
            if (row.name.endsWith("/puff")) return { ...row, route: "Inhalation" };
            return row;
          });
          expect(toFormValues((await loadCase(user, id)).c).suspectedMedicines).toEqual(expected);
          const state = (await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state as {
            notes: { key: string; value: string; kind: string }[];
          };
          for (const [i, row] of expected.entries())
            if (row.route !== before[i].route)
              expect(state.notes).toContainEqual(
                expect.objectContaining({
                  key: "suspectedMedicines." + row.id + ".route",
                  kind: "INFERRED",
                  value: row.route,
                }),
              );
        }, 25000);
      }
});

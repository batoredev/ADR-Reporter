// Regression: ISSUE-010..013 — two medicines the reporter typed into the form became one after an unrelated answer
// Found by /qa on 2026-12-22
// Report: .gstack/qa-reports/run-20261221T022423Z/qa-report-adr-reporter-2026-12-22.md
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { emptySuspectedMedicine, type SuspectedMedicineValues } from "@/lib/domain/case-form";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type Row = Partial<SuspectedMedicineValues> & { name: string };
const date = (value: string) => ({ value, approx: false });

/** Saves the rows as the reporter typed them, then answers the patient question, which says nothing about medicines. */
async function afterPatientAnswer(rows: Row[], madeByAssistant = false) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  const suspectedMedicines = rows.map((r) => ({ ...emptySuspectedMedicine(), ...r }));
  await saveDraft(user, id, 0, form({ patientInitials: "", suspectedMedicines }));
  let view = await getReportChat(user, id);
  if (madeByAssistant) {
    // As if the assistant had entered both from what it read.
    const { c } = await loadCase(user, id);
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    const made = c.suspectedMedicines.map((m) => m.id);
    await db.reportChat.update({
      where: { id: chat.id },
      data: { state: { ...(chat.state as Record<string, unknown>), made } },
    });
    view = await getReportChat(user, id);
  }
  for (let i = 0; i < 15 && view.question && view.question.field !== "patient"; i++)
    view = await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: "not known",
      questionKey: view.question?.key ?? null,
    });
  expect(view.question?.field).toBe("patient");
  view = await sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content: "AB, 32 M",
    questionKey: view.question?.key ?? null,
  });
  const { c } = await loadCase(user, id);
  return { view, rows: c.suspectedMedicines };
}

describe.skipIf(!hasTestDb)("medicines the reporter typed into the form are not joined by another answer", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await db.$disconnect();
  });

  it.each([
    ["Diclofenac 1% gel", "Diclofenac 1% cream"],
    ["Azithromycin 250 mg tablet", "Azithromycin 250 mg dispersible tablet"],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 125 mg + Clavulanate 500 mg"],
    ["Paracetamol 120 mg/5 mL", "Paracetamol 120 mg/mL"],
    ["Insulin 100 IU/mL", "Insulin 100 mg/mL"],
    // ISSUE-014: a leading number was not compared, and a brand was taken for its generic name.
    ["5% Dextrose", "25% Dextrose"],
    ["Crocin 500 mg", "Dolo 500 mg"],
    ["Crocin 500 mg", "Paracetamol 500 mg"],
    // Units in other scripts, leading decimals, ranges and ratios are part of the name.
    ["Fentanyl 50 µg", "Fentanyl 50 g"],
    ["Clonazepam .5 mg", "Clonazepam 5 mg"],
    ["Prednisolone 5-10 mg", "Prednisolone 5 10 mg"],
    ["Adrenaline 1:1000", "Adrenaline 1 1000"],
  ])("keeps %s and %s as two entries, with the listed-twice warning", async (a, b) => {
    const { view, rows } = await afterPatientAnswer([{ name: a }, { name: b }]);
    expect(rows.map((r) => r.name)).toEqual([a, b]);
    expect(JSON.stringify(view.summary)).not.toMatch(/are now one|entered once/);
  });

  it("keeps two courses of one medicine apart instead of making one course of them", async () => {
    const { rows } = await afterPatientAnswer([
      { name: "Paracetamol 500 mg", startDate: date("2024-01-01") },
      { name: "Paracetamol 500 mg", stopDate: date("2025-12-10") },
    ]);
    expect(rows.map((r) => [r.name, r.startDate ?? "", r.stopDate ?? ""])).toEqual([
      ["Paracetamol 500 mg", "2024-01-01", ""],
      ["Paracetamol 500 mg", "", "2025-12-10"],
    ]);
  });

  it.each([
    [
      { name: "Paracetamol 500 mg", startDate: date("2025-12") },
      { name: "Paracetamol 500 mg", startDate: { value: "2025-12", approx: true } },
    ],
    [{ name: "Paracetamol 500 mg" }, { name: "Paracetamol 500 mg", unknownFields: ["frequency"] }],
  ])("keeps an entry apart from one that differs only in what is approximate or not known: %o", async (a, b) => {
    const { rows } = await afterPatientAnswer([a, b]);
    expect(rows).toHaveLength(2);
  });

  it.each([
    [{ name: "Amoxycillin 500 mg" }, { name: "Amoxicillin 500 mg" }],
    [
      { name: "Paracetamol 500 mg", dose: "1 tablet", frequency: "TDS" },
      { name: "paracetamol 500 mg", dose: "1 tablet", frequency: "TDS" },
    ],
  ])("still enters the same entry typed twice once: %o", async (a, b) => {
    const { rows } = await afterPatientAnswer([a, b]);
    expect(rows).toHaveLength(1);
  });
  // ISSUE-015: two entries the assistant made joined when one had a detail the other lacked.
  describe("entries the assistant made", () => {
    it.each<[string, Row, Row]>([
      ["a dose on one only", { name: "Alpha 125 mg/5 mL", dose: "1 tablet" }, { name: "Alpha 125 mg/5 mL" }],
      ["a batch on one only", { name: "Alpha 125 mg/5 mL" }, { name: "Alpha 125 mg/5 mL", batchLot: "AL2201" }],
      [
        "an approximate start date on one",
        { name: "Alpha 125 mg/5 mL", startDate: date("2025-12") },
        { name: "Alpha 125 mg/5 mL", startDate: { value: "2025-12", approx: true } },
      ],
      [
        "a detail not known on one",
        { name: "Alpha 125 mg/5 mL" },
        { name: "Alpha 125 mg/5 mL", unknownFields: ["frequency"] },
      ],
    ])("stay two when they differ by %s", async (_, a, b) => {
      const { rows } = await afterPatientAnswer([a, b], true);
      expect(rows).toHaveLength(2);
    });

    it("still become one when they are the same entry twice", async () => {
      const row = { name: "Alpha 125 mg/5 mL", dose: "1 tablet", frequency: "BD" };
      const { rows } = await afterPatientAnswer([row, { ...row }], true);
      expect(rows).toHaveLength(1);
    });
  });
});

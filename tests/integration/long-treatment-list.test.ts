import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { emptyConcomitantProduct, emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// "How the reaction was managed" is written from the treatments in the report. Longer than its field, the whole form was
// refused at every try, and the reporter's answers never got into the report.

const GIVEN = [
  ["Hydrocortisone", "Adrenaline", "Pheniramine", "Ranitidine", "Paracetamol", "Ondansetron", "Furosemide"],
  ["Noradrenaline", "Meropenem", "Vancomycin", "Insulin", "Potassium chloride", "Salbutamol", "Budesonide"],
  ["Dexamethasone", "Cetirizine", "Calamine", "Midazolam", "Fentanyl", "Heparin"],
].flat();
const STOPPED = ["Amoxicillin", "Ibuprofen", "Phenytoin", "Allopurinol", "Cefixime"];
const long = (name: string, length: number) => `${name} ${"with extract ".repeat(20)}`.slice(0, length).trim();

describe.skipIf(!hasTestDb)("a long list of treatments does not keep an answer out of the report", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["with dose, route and frequency", 60, 0, "Hydrocortisone with extract with extract with extract with e 10 mg"],
    ["by name when that is too long", 180, 0, "Hydrocortisone with extract"],
    ["cut when the names alone are too long", 199, 5, "Amoxicillin with extract"],
  ])("written %s", async (_, length, stopped, start) => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(
      user,
      id,
      0,
      form({
        weightKg: "",
        reactionManagement: "",
        suspectedMedicines: STOPPED.slice(0, stopped || 1).map((name) => ({
          ...emptySuspectedMedicine(),
          name: long(name, length),
          actionTaken: stopped ? ("DRUG_WITHDRAWN" as const) : ("DOSE_NOT_CHANGED" as const),
        })),
        concomitantProducts: GIVEN.map((name) => ({
          ...emptyConcomitantProduct(),
          name: long(name, length),
          dose: "10 mg",
          route: "Intravenous",
          frequency: "Once daily",
          usedToTreatReaction: true,
        })),
      }),
    );
    const view = await getReportChat(user, id);
    const words = "The weight is 61 kg";
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        updates: [
          {
            entity: "case",
            entityName: "",
            field: "weightKg",
            value: "61",
            sourceText: "61 kg",
            approximate: false,
            uncertain: false,
          },
        ],
        roles: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: words,
      questionKey: view.question?.key ?? null,
    });
    const values = toFormValues((await loadCase(user, id)).c);
    expect(values.weightKg).toBe("61");
    expect(values.reactionManagement).toContain(start);
    expect(values.reactionManagement.length).toBeLessThanOrEqual(4000);
    expect(values.reactionManagement.endsWith(".")).toBe(true);
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    expect((chat.state as { unfilled?: number }).unfilled).toBeUndefined();
  });
});

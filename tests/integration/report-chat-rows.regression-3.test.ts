import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, type ReportChatView } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Two entries already in the report become one only when they are the same entry, whoever made them (the reporter
// or the assistant); a "same medicine" answer joins only the two entries it was about. Cases from Codex's review
// (real workflow, no saved state changed by hand; and a report mixing the reporter's and the assistant's entries).

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med, string>>;
type Row = { name: string; dose?: string; frequency?: string; batchLot?: string };

const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}-${randomUUID()}.png`, { type: "image/png" });
}
async function show(user: User, id: string, kind: "prescription" | "pack", ...medicines: Shown[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      ...output,
      documentType: kind === "pack" ? "MEDICINE_PACK" : "PRESCRIPTION",
      patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
      documentDate: null,
      investigations: [],
      medications: medicines.map(
        (fields) => ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
      ),
      extraFields: [],
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  expect(await processChatJob(id, user)).toEqual({ processed: true });
  spy.mockRestore();
  return getReportChat(user, id);
}
const say = (user: User, id: string, view: ReportChatView, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
/** Answers "not known" until the patient is asked, then gives the patient: the report is filled again each time. */
async function answerPatient(user: User, id: string) {
  let view = await getReportChat(user, id);
  for (let i = 0; i < 15 && view.question && view.question.field !== "patient"; i++)
    view = await say(user, id, view, "not known");
  expect(view.question?.field).toBe("patient");
  return say(user, id, view, "AB, 32 M");
}
async function rowsOf(user: User, id: string) {
  const { c } = await loadCase(user, id);
  return [
    ...c.suspectedMedicines.map((m) => [m.name, m.dose ?? "", m.frequency ?? "", m.batchLot ?? ""].join(" | ")),
    ...c.concomitantProducts.map((m) => [m.name, m.dose ?? "", m.frequency ?? "", ""].join(" | ")),
  ];
}

describe.skipIf(!hasTestDb)("entries already in the report are joined only when they are the same", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  for (const extra of [
    { name: "Flutifer Nasal spray 125 mcg" },
    { name: "Flutifer Nasal spray", batchLot: "ZZ9999" },
    { name: "Flutifer Nasal spray", dose: "10 sprays" },
  ])
    it(`a "same medicine" answer does not join a third entry added later: ${JSON.stringify(extra)}`, async () => {
      const user = await userFor("pharmacist@demo.test");
      const { id } = await createDraft(user);
      await saveDraft(user, id, 0, form({ suspectedMedicines: [] }));
      await show(user, id, "prescription", { name: "Flutifer Nasal spray" });
      let view = await show(user, id, "pack", { name: "Flutiler", batchLot: "NND0361A" });
      expect(view.question?.kind).toBe("pair");
      view = await say(user, id, view, "SAME");
      expect(await rowsOf(user, id)).toHaveLength(1);
      const { c } = await loadCase(user, id);
      const values = toFormValues(c);
      values.suspectedMedicines.push({ ...emptySuspectedMedicine(), ...extra });
      values.patientInitials = "";
      await saveDraft(user, id, c.lockVersion, values);
      expect(await rowsOf(user, id)).toHaveLength(2);
      await answerPatient(user, id);
      expect(await rowsOf(user, id)).toHaveLength(2);
    }, 60_000);

  /** Entries typed into the form; those at the given places count as made by the assistant. */
  async function mixed(rows: Row[], madeAt: number[]) {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    const suspectedMedicines = rows.map((r) => ({ ...emptySuspectedMedicine(), ...r }));
    await saveDraft(user, id, 0, form({ patientInitials: "", suspectedMedicines }));
    await getReportChat(user, id);
    const { c } = await loadCase(user, id);
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    const made = c.suspectedMedicines.filter((_, i) => madeAt.includes(i)).map((m) => m.id);
    await db.reportChat.update({
      where: { id: chat.id },
      data: { state: { ...(chat.state as Record<string, unknown>), made } },
    });
    await answerPatient(user, id);
    return rowsOf(user, id);
  }
  const ALPHA = "Alpha 125 mg/5 mL syrup";

  it("keeps every entry of a report mixing the reporter's and the assistant's entries when each differs", async () => {
    const rows: Row[] = [
      { name: ALPHA, dose: "5 mL" },
      { name: ALPHA, dose: "10 mL" },
      { name: ALPHA, batchLot: "AA1" },
      { name: ALPHA, frequency: "BD" },
      { name: ALPHA },
      { name: ALPHA, dose: "5 mL", frequency: "TDS" },
    ];
    expect(await mixed(rows, [0, 2, 4])).toHaveLength(6);
    expect(await mixed(rows, [1, 3, 5])).toHaveLength(6);
  }, 60_000);

  it("still joins the same entry entered twice, once by the reporter and once by the assistant", async () => {
    expect(
      await mixed(
        [
          { name: ALPHA, dose: "5 mL", frequency: "BD" },
          { name: ALPHA, dose: "5 mL", frequency: "BD" },
        ],
        [1],
      ),
    ).toEqual([`${ALPHA} | 5 mL | BD | `]);
  }, 60_000);
});

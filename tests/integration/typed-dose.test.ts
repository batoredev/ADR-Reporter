import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The dose of an answer is saved whole: "1 / 2 tablet" is no "2 tablet", in the report and after it is opened again.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 90, b: 160 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}-${shade}.png`, { type: "image/png" });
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
        ({ composition: _, ...fields }) =>
          ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
      ),
      extraFields: medicines.flatMap((m, medicationIndex) =>
        m.composition
          ? [{ entity: "medicine", medicationIndex, field: "composition", reading: read(m.composition) }]
          : [],
      ),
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
/** A report with everything but its medicines. */
async function draft() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  return { user, id };
}
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
describe.skipIf(!hasTestDb)("a dose typed in an answer", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["1 / 2 tablet daily", "1/2 tablet"],
    ["2 1/2 tablets daily", "2 1/2 tablets"],
    ["one and a half tablets daily", "one and a half tablets"],
    ["1 - 2 tablets daily", "1 - 2 tablets"],
  ])(
    "%s is saved as %s",
    async (said, dose) => {
      const { user, id } = await draft();
      let view = await show(user, id, "prescription", { name: "Tab Dolo 650" });
      // What was done with the medicine comes first.
      for (let i = 0; i < 4 && view.question?.field !== "details"; i++) view = await say(user, id, view, "Not known");
      expect(view.question).toMatchObject({ field: "details", fields: expect.arrayContaining(["dose"]) });
      // No AI is needed for it: were it asked, what it says would be another dose.
      const ai = vi.spyOn(provider, "generateWithFallback").mockRejectedValue(new Error("not reached"));
      const after = await say(user, id, view, said);
      ai.mockRestore();
      const saved = async () => (await loadCase(user, id)).c.suspectedMedicines.map((m) => [m.dose, m.frequency]);
      expect(await saved()).toEqual([[dose, "daily"]]);
      expect(after.question?.fields ?? []).not.toContain("dose");
      await getReportChat(user, id);
      expect(await saved()).toEqual([[dose, "daily"]]);
    },
    60_000,
  );
});

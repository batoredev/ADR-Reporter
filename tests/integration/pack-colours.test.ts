import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Colours are printed with nearly every composition. They change neither which medicine it is nor what is asked.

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
const RX = { dose: "1 tablet", frequency: "1-0-1" };
type Update = { entity: "case" | "medicine"; entityName: string; field: string; value: string; sourceText: string };
/** An answer, with what the AI makes of it. */
async function say(user: User, id: string, view: View, content: string, updates: Update[] = []) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: { updates: updates.map((u) => ({ ...u, approximate: false, uncertain: false })), roles: [] },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const after = await sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
  spy.mockRestore();
  return after;
}
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
async function start(details?: object) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  if (details) await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...details }));
  return { user, id };
}
const COLOURS = "Colours: Iron Oxide Yellow, Sunset Yellow FCF and Titanium Dioxide IP";
const RX_NAME = "Metoprolol 50 mg tablet";
const PLAIN = "Each tablet contains Metoprolol Tartrate IP 50 mg.";
const SLOW = "Metoprolol Extended Release Tablets IP 50 mg.";
const names = (rows: { name: string }[]) => rows.map((m) => m.name);

describe.skipIf(!hasTestDb)("colours printed on a pack", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  it.each(["prescription first", "pack first"])(
    "leave one medicine one entry, without them in its name: %s",
    async (order) => {
      const { user, id } = await start({});
      const prescribed = () => show(user, id, "prescription", { name: RX_NAME, ...RX });
      const pack = () =>
        show(user, id, "pack", {
          name: "Metolar 50",
          composition: `${PLAIN} ${COLOURS}`,
          batchLot: "MT5001",
          expiryDate: "2027-10",
        });
      for (const photo of order === "pack first" ? [pack, prescribed] : [prescribed, pack]) await photo();
      const v = await values(user, id);
      expect([...v.suspectedMedicines, ...v.concomitantProducts]).toHaveLength(1);
      expect(v.suspectedMedicines[0]).toMatchObject({ dose: RX.dose, batchLot: "MT5001" });
      expect(v.suspectedMedicines[0].name).not.toMatch(/oxide|yellow|colour/i);
    },
    60_000,
  );

  it.each([RX_NAME, "other"])(
    "still ask which medicine is suspected after two different ones: %s",
    async (chosen) => {
      const { user, id } = await start({});
      await show(user, id, "prescription", { name: RX_NAME, ...RX });
      let view = await show(user, id, "pack", { name: RX_NAME, composition: `${SLOW} ${COLOURS}`, batchLot: "MT5001" });
      expect(view.question?.kind).toBe("pair");
      expect(view.question?.text).not.toMatch(/oxide/i);
      view = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(view.question?.kind).toBe("suspect");
      const options = Object.keys(view.question!.options!);
      const pick = chosen === "other" ? options.find((o) => o !== RX_NAME)! : RX_NAME;
      await say(user, id, view, pick);
      const v = await values(user, id);
      expect(names(v.suspectedMedicines)).toEqual([pick]);
      expect(names(v.concomitantProducts)).toEqual(options.filter((o) => o !== pick));
    },
    60_000,
  );

  it("keep the medicine to be confirmed when a pack shows more ingredients than the prescription", async () => {
    const { user, id } = await start({});
    await show(user, id, "prescription", { name: "Zorvix 10", ...RX });
    await show(user, id, "pack", {
      name: "Zorvix 10",
      composition: "Paracetamol IP 325 mg and Tramadol Hydrochloride IP 37.5 mg",
      batchLot: "ZV1234",
    });
    let view = await show(user, id, "prescription", { name: "T. Plimota 5", ...RX });
    for (let i = 0; i < 6 && view.question && view.question.kind !== "suspect"; i++)
      view = await say(user, id, view, "Not known");
    expect(view.question?.kind).toBe("suspect");
    const [first, second] = Object.keys(view.question!.options!);
    expect(first).toMatch(/^Zorvix 10/);
    await say(user, id, view, first);
    const v = await values(user, id);
    expect(names(v.suspectedMedicines)).toEqual([expect.stringMatching(/^Zorvix 10/)]);
    expect(names(v.concomitantProducts)).toEqual([second]);
  }, 60_000);
});

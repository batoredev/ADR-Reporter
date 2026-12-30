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

// "Dolo 500" was typed and a paper says "Crocin 650": another brand and another strength. The other brand alone is the same
// medicine under another name, but it must not hide the strength: the dose of the 650 mg never stands with the 500 mg.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
type Paper = "LAB_REPORT" | "CLINICAL_NOTE" | "DISCHARGE_SUMMARY" | "OTHER";
type Photo = ["prescription" | "pack" | Paper, ...Shown[]];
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
async function show(user: User, id: string, ...photos: Photo[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const [kind, ...medicines] of photos) {
    await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: { pack: "MEDICINE_PACK", prescription: "PRESCRIPTION" }[kind as string] ?? kind,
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
  }
  return getReportChat(user, id);
}
async function start() {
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
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
/** Every medicine of the report with its dose and how often. */
const report = async (user: User, id: string) => {
  const v = await values(user, id);
  return [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => [m.name, m.dose, m.frequency].join(" | "));
};

describe.skipIf(!hasTestDb)("a paper of another brand and another strength than the typed medicine", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const papers = ["prescription", "LAB_REPORT", "DISCHARGE_SUMMARY", "OTHER"] as const;
  const details = { dose: "2 tablets", frequency: "1-0-1" };

  it.each(papers.flatMap((p) => ["Dolo 500", "The patient took Dolo 500"].map((text) => [p, text] as const)))(
    "%s: asks, and the typed entry gets nothing of it (%s)",
    async (paper, text) => {
      const { user, id } = await start();
      await say(user, id, await getReportChat(user, id), text);
      const view = await show(user, id, [paper, { name: "Crocin 650", ...details }]);
      expect(view.question?.text).toBe('Are "Dolo 500" and "Crocin 650" the same medicine?');
      expect(await report(user, id)).toEqual(["Dolo 500 |  | ", "Crocin 650 | 2 tablets | 1-0-1"]);
    },
  );

  it.each(papers)("%s: two medicines stay two, each with its own dose", async (paper) => {
    const { user, id } = await start();
    await say(user, id, await getReportChat(user, id), "Dolo 500");
    const asked = await show(user, id, [paper, { name: "Crocin 650", ...details }]);
    await say(user, id, asked, "DIFFERENT");
    expect(await report(user, id)).toEqual(["Dolo 500 |  | ", "Crocin 650 | 2 tablets | 1-0-1"]);
  });

  it.each(papers)("%s: another brand of the same strength is still the same medicine", async (paper) => {
    const { user, id } = await start();
    await say(user, id, await getReportChat(user, id), "Dolo 500");
    const view = await show(user, id, [paper, { name: "Crocin 500", ...details }]);
    expect(view.question?.text ?? "").not.toContain("the same medicine?");
    expect((await report(user, id)).map((r) => r.replace(/^[^|]+/, ""))).toEqual(["| 2 tablets | 1-0-1"]);
  });
});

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

// "Calpol 500" was typed. One paper names Calpol 650 and another one Calpol 500: the second paper agrees with what was
// typed, and does not turn the entry into the 650 of the first one.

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
describe.skipIf(!hasTestDb)("a typed strength and two papers", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const OTHER: Photo = ["DISCHARGE_SUMMARY", { name: "Calpol 650", dose: "2 tablets" }];
  const SAME: Photo = ["prescription", { name: "Calpol 500", dose: "1 tablet" }];

  it.each(
    ["He took Calpol 500 twice daily, not Calpol 650", "He took Calpol 500 twice daily", "Calpol 500"].flatMap((said) =>
      (
        [
          ["the other strength first", [OTHER, SAME]],
          ["the typed strength first", [SAME, OTHER]],
          ["the other strength on a prescription", [["prescription", OTHER[1]], SAME]],
        ] as [string, Photo[]][]
      ).map(([order, papers]) => [said, order, papers] as const),
    ),
  )("keep the typed one as it is: “%s”, %s", async (said, _, papers) => {
    const { user, id } = await start();
    await say(user, id, await getReportChat(user, id), said);
    for (const paper of papers) await show(user, id, paper);
    const view = await getReportChat(user, id);
    const { suspectedMedicines } = await values(user, id);
    expect(suspectedMedicines.map((m) => m.name)).toEqual(["Calpol 500"]);
    expect(suspectedMedicines[0].dose).not.toBe("2 tablets");
    if (said.includes("twice")) expect(suspectedMedicines[0].frequency).toBe("twice daily");
    // The other strength is not passed over.
    const told = view.summary.attention.map((n) => n.message).join(" ");
    expect(`${view.question?.text} ${told}`).toContain("Calpol 650");
  });
});

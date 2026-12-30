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

// "Crocin 650" and then "Crocin 500" are typed, and it is asked whether the two are one medicine. The question stays
// open until it is answered, whatever is shown or said in between, and the report tells of it while it is open.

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
/** The medicines of the report. */
const report = async (user: User, id: string) => {
  const v = await values(user, id);
  return [...v.suspectedMedicines.map((m) => m.name), ...v.concomitantProducts.map((m) => `${m.name} | other`)];
};

describe.skipIf(!hasTestDb)("two strengths typed one after the other", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const QUESTION = 'Are "Crocin 650" and "Crocin 500" the same medicine?';
  const OPEN = /"Crocin 650" and "Crocin 500" are the same medicine|different strengths/;
  const told = (view: View) => view.summary.attention.map((n) => n.message).join(" ");
  const asked = async (second: string) => {
    const { user, id } = await start();
    const first = await say(user, id, await getReportChat(user, id), "Crocin 650");
    const view = await say(user, id, await say(user, id, first, "not known"), second);
    expect(view.question?.text).toBe(QUESTION);
    return { user, id, view };
  };
  const next: [string, Photo | string][] = [
    ["another medicine on a prescription", ["prescription", { name: "Pantoprazole 40", dose: "1 tablet" }]],
    ["a paper of the first one", ["LAB_REPORT", { name: "Crocin 650", dose: "2 tablets" }]],
    ["a paper of another brand", ["LAB_REPORT", { name: "Dolo 650", dose: "2 tablets" }]],
    ["a message", "The patient also has diabetes"],
  ];
  const go = async (user: User, id: string, view: View, step: Photo | string) =>
    typeof step === "string" ? say(user, id, view, step) : show(user, id, step);

  it.each(
    ["Crocin 500", "He took Crocin 500", "Crocin 500 once daily"].flatMap((said) =>
      next.map(([name, step]) => [said, name, step] as const),
    ),
  )("is still asked about after the next step: “%s”, %s", async (said, _, step) => {
    const { user, id, view } = await asked(said);
    let after = await go(user, id, view, step);
    expect(after.question?.text).toBe(QUESTION);
    expect(told(after)).toMatch(OPEN);
    // After two replies that choose nothing the next question comes, and the report still says that this one is open.
    for (const words of ["The patient is 40 years old", "It was itchy"]) after = await say(user, id, after, words);
    expect(told(after)).toMatch(OPEN);
  });

  it.each(["SAME", "DIFFERENT", "not known"])("is not asked again once it is answered: %s", async (answer) => {
    const { user, id, view } = await asked("Crocin 500");
    const later = await go(user, id, view, next[0][1]);
    const after = await go(user, id, await say(user, id, later, answer), next[3][1]);
    expect(after.question?.text ?? "").not.toContain("the same medicine?");
    const names = (await report(user, id)).filter((n) => n.startsWith("Crocin"));
    expect(names).toHaveLength(answer === "SAME" ? 1 : 2);
    if (answer === "not known") expect(told(after)).toMatch(OPEN);
  });

  it("is not asked about when the second one is said to be added", async () => {
    const { user, id } = await start();
    const first = await say(user, id, await getReportChat(user, id), "Crocin 650");
    const view = await say(user, id, first, "He also took Crocin 500");
    const after = await show(user, id, next[0][1] as Photo);
    for (const v of [view, after]) expect(v.question?.text ?? "").not.toContain("the same medicine?");
  });
});

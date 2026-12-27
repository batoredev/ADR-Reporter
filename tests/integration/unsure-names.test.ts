import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The app names a medicine "Brand (composition)" from its pack. What was hard to read on the pack stays marked for a look
// in that name, and never supplies the strength of a prescribed medicine (CHAT-08).

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (raw: string) => {
  const value = raw.replace(/^~/, "");
  return { value, sourceText: value, uncertain: raw.startsWith("~"), approximate: false };
};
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
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
async function start(details?: object) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  if (details) await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...details }));
  return { user, id };
}
type Case = [field: string, value: string, quote: string];
/** A discharge summary or prescription that gives facts about the case and, if any, medicines. */
async function doc(
  user: User,
  id: string,
  facts: Case[],
  medicines: Shown[] = [],
  { kind = "DISCHARGE_SUMMARY", initials }: { kind?: string; initials?: string } = {},
) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  const single = Object.fromEntries(
    facts
      .filter(([field]) => field.startsWith("reaction.") || field === "medicalHistory")
      .map(([field, value, sourceText]) => [field, { value, sourceText, uncertain: false, approximate: false }]),
  );
  await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      ...output,
      documentType: kind,
      patient: { initials: initials ? read(initials) : none, age: none, ageUnit: none, gender: none, weightKg: none },
      documentDate: null,
      investigations: [],
      medications: medicines.map(
        ({ composition: _, ...f }) =>
          ({ ...blank, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, read(v)])) }) as Med,
      ),
      reaction: Object.fromEntries(
        ["terms", "startDate", "stopDate", "description", "management"].map((k) => [
          k,
          single[`reaction.${k}`] ?? none,
        ]),
      ) as ChatExtraction["reaction"],
      medicalHistory: single.medicalHistory ?? none,
      extraFields: medicines.flatMap(({ composition }, medicationIndex) =>
        composition ? [{ entity: "medicine", medicationIndex, field: "composition", reading: read(composition) }] : [],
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
const blank = {
  patientInitials: "R.K.",
  reactionTerms: "",
  reactionManagement: "",
  medicalHistory: "",
  outcome: "",
  seriousAnswer: "",
  reactionDescription: "",
  reactionStartDate: { value: "", approx: false },
  reactionStopDate: { value: "", approx: false },
};

/** What the report calls its medicines, and which of those names are marked for a look. */
async function named(user: User, id: string) {
  const view = await getReportChat(user, id);
  const names = (await values(user, id)).suspectedMedicines.concat(
    (await values(user, id)).concomitantProducts as never,
  );
  const marked = view.summary.attention.filter((n) => /\.name$/.test(n.key) && n.kind === "UNCLEAR");
  return { names: names.map((m) => m.name), marked: marked.map((n) => n.value), notes: marked.map((n) => n.message) };
}
const PACK = { kind: "MEDICINE_PACK" };

describe.skipIf(!hasTestDb)("a name put together from a pack that was hard to read (CHAT-08)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each<[string, Shown, boolean]>([
    ["both clear", { name: "Zorvix", composition: "Cefixime Tablets IP 200 mg" }, false],
    ["the composition unclear", { name: "Zorvix", composition: "~Cefixime Tablets IP 200 mg" }, true],
    ["the brand unclear", { name: "~Zorvix", composition: "Cefixime Tablets IP 200 mg" }, true],
  ])("is marked for a look when needed: %s", async (_, pack, look) => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [pack], PACK);
    const { names, marked, notes } = await named(user, id);
    expect(names).toEqual([expect.stringMatching(/^Zorvix \(Cefixime/)]);
    expect(marked).toEqual(look ? names : []);
    if (look) expect(notes[0]).toMatch(/not clear.*Check/);
  });

  it("is no longer marked once another photo shows it clearly", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [{ name: "Zorvix", composition: "~Cefixime Tablets IP 200 mg", batchLot: "ZX101" }], PACK);
    expect((await named(user, id)).marked).toHaveLength(1);
    await doc(user, id, [], [{ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101" }], PACK);
    expect(await named(user, id)).toMatchObject({ names: [expect.stringMatching(/^Zorvix \(Cefixime/)], marked: [] });
  });

  it("takes the clear composition when photos differ", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [{ name: "Zorvix", composition: "~Cefixime Tablets IP 100 mg", batchLot: "ZX101" }], PACK);
    await doc(user, id, [], [{ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101" }], PACK);
    const { names, marked } = await named(user, id);
    expect(names.join()).toMatch(/200 mg/);
    expect(names.join()).not.toMatch(/100 mg/);
    expect(marked).toEqual([]);
  });

  it("gives a prescribed medicine no strength from a composition that was hard to read", async () => {
    const strength = async (composition: string) => {
      const { user, id } = await start(blank);
      await doc(user, id, [], [{ name: "T. Cefixime" }], { kind: "PRESCRIPTION" });
      await doc(user, id, [], [{ composition }], PACK);
      return (await named(user, id)).names.join();
    };
    expect(await strength("Cefixime Tablets IP 200 mg")).toMatch(/200 mg/);
    expect(await strength("~Cefixime Tablets IP 200 mg")).not.toMatch(/200/);
  });

  it("is settled when the reporter names the medicine, and stays settled", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [{ name: "~Zorvix", composition: "Cefixime Tablets IP 200 mg" }], PACK);
    expect((await named(user, id)).marked).toHaveLength(1);
    const view = await getReportChat(user, id);
    await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: "The medicine is Zorvix 200 mg",
      questionKey: view.question?.key ?? null,
    });
    expect((await named(user, id)).marked).toEqual([]);
    await doc(user, id, [["medicalHistory", "Asthma", "k/c/o asthma"]]);
    expect((await named(user, id)).marked).toEqual([]);
  });

  it("does not mark a prescribed name for what is unclear on its pack only", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [{ name: "T. Cefixime 200 mg" }], { kind: "PRESCRIPTION" });
    await doc(user, id, [], [{ name: "Cefixime", composition: "~Cefixime Tablets IP 200 mg" }], PACK);
    expect(await named(user, id)).toMatchObject({ names: ["T. Cefixime 200 mg"], marked: [] });
  });
});

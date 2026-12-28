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

// A button shows the contents of a pack in brackets. A strength typed against it is another product, not that pack.

type Med = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });

/** Two packs on photos, one of them not in the report yet, and the question which medicine is suspected. */
const TWO: [string, string][] = [
  ["Zorvix 10", "Amlodipine Besylate Tablets IP 10 mg"],
  ["Quelmar 20", "Quelmarin Tablets 20 mg"],
];
async function packs(labels = TWO) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((key) => [key, none])) as Med;
  for (const [i, [name, composition]] of labels.entries()) {
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 40 + i, g: 90, b: 160 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(user, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `pack-${i}.png`, { type: "image/png" }),
    ]);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: "MEDICINE_PACK",
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: [{ ...blank, name: read(name) }],
        extraFields: [{ entity: "medicine", medicationIndex: 0, field: "composition", reading: read(composition) }],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, user)).toEqual({ processed: true });
    spy.mockRestore();
  }
  const say = async (content: string) => {
    const view = await getReportChat(user, id);
    await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
  };
  // Whatever is asked before it is not known.
  for (let i = 0; i < 4 && (await getReportChat(user, id)).question?.kind !== "suspect"; i++) await say("not known");
  const { question } = await getReportChat(user, id);
  expect(question?.kind).toBe("suspect");
  expect(Object.keys(question?.options ?? {}).join(" ")).toContain("(");
  const suspected = async () =>
    toFormValues((await loadCase(user, id)).c).suspectedMedicines.map((m) => m.name.replace(/\s*\(.*/, ""));
  const others = async () =>
    toFormValues((await loadCase(user, id)).c).concomitantProducts.map((m) => m.name.replace(/\s*\(.*/, ""));
  const typed = async () => (await getReportChat(user, id)).messages.filter((m) => m.role === "USER").at(-1)?.content;
  const rows = async () => toFormValues((await loadCase(user, id)).c).suspectedMedicines.map((m) => m.name);
  return { say, suspected, others, typed, rows, question: async () => (await getReportChat(user, id)).question };
}

describe.skipIf(!hasTestDb)("a name typed for a button that shows the contents", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    "Zorvix 5",
    "zorvix 5 mg",
    "amlodipine 5 mg",
    "Zorvix 20",
    "amlodipine 20 mg",
    "Quelmar 40",
    "quelmar 40 mg",
  ])("is another product with another strength, and which one was taken is asked: %s", async (text) => {
    const { say, suspected, question } = await packs();
    await say(text);
    expect(await suspected()).toEqual([text]);
    const asked = await question();
    expect(asked?.field).toBe("taken");
    expect(asked?.text.toLowerCase()).toContain(`the report says "${text.toLowerCase()}", the pack "`);
    expect(asked?.options).not.toHaveProperty("SAME");
  });

  it.each(["Zorvix 10", "zorvix", "zorvix 10 mg", "Zorvix 10mg", "zorvix-10", "amlodipine", "amlodipine 10 mg"])(
    "is that pack: %s",
    async (text) => {
      const { say, suspected, question } = await packs();
      await say(text);
      expect(await suspected()).toEqual(["Zorvix 10"]);
      expect((await question())?.kind).not.toBe("pair");
    },
  );

  it.each(["Quelmar 20", "quelmar", "Quelmar 20mg"])("is the pack that is only on a photo: %s", async (text) => {
    const { say, suspected, question } = await packs();
    await say(text);
    expect(await suspected()).toEqual(["Quelmar 20"]);
    expect((await question())?.kind).not.toBe("pair");
  });

  it.each(["Zorvix 5", "Quelmar 40"])("stays apart from the pack when both were taken: %s", async (text) => {
    const { say, suspected, others, question } = await packs();
    await say(text);
    await say("Both");
    expect(await suspected()).toEqual([text]);
    expect((await others()).sort()).toEqual(["Quelmar 20", "Zorvix 10"]);
    expect((await question())?.kind).not.toBe("pair");
  });

  it.each([
    ["Zorvix 5", "the pack", "Zorvix 10", ["Quelmar 20"]],
    ["Zorvix 5", "10 mg", "Zorvix 10", ["Quelmar 20"]],
    ["Zorvix 5", "Zorvix 5", "Zorvix 5", ["Quelmar 20"]],
    ["Quelmar 40", "the pack", "Quelmar 20", ["Zorvix 10"]],
    ["Quelmar 40", "the one I typed", "Quelmar 40", ["Zorvix 10"]],
  ])("is one entry, of the one that was taken: %s, then “%s”", async (text, answer, taken, left) => {
    const { say, suspected, others, question } = await packs();
    await say(text);
    await say(answer);
    expect(await suspected()).toEqual([taken]);
    expect(await others()).toEqual(left);
    expect((await question())?.kind).not.toBe("pair");
  });

  it.each([
    ["Quelmar 40 and Zorvix 10", ["Quelmar 40", "Zorvix 10"]],
    ["Zorvix 5 and Quelmar 20", ["Quelmar 20", "Zorvix 5"]],
    ["Zorvix 5 and Quelmar 40", ["Quelmar 40", "Zorvix 5"]],
  ])("two named together, with another strength: %s", async (text, names) => {
    const { say, suspected, question } = await packs();
    await say(text);
    expect((await suspected()).sort()).toEqual(names);
    expect((await question())?.kind).toBe("pair");
  });

  // Two packs of one name have one button, with the name of the first. Another strength typed says which was taken.
  const [ten, twenty] = TWO;
  const forty: [string, string] = ["Quelmar 40", "Quelmarin Tablets 40 mg"];
  it.each([
    ["Quelmar 40", "Quelmar 40", [ten, twenty, forty]],
    ["quelmar 40 mg", "Quelmar 40", [ten, twenty, forty]],
    ["Quelmar 20", "Quelmar 20", [ten, forty, twenty]],
  ])("is the other of two packs with one name: %s", async (text, name, labels) => {
    const { say, suspected, others, question } = await packs(labels);
    await say(text);
    expect(await suspected()).toEqual([name]);
    expect(await others()).toEqual(["Zorvix 10"]);
    expect(["pair", "pack"]).not.toContain((await question())?.kind);
  });
  // Each pack has a button of its own, so the one that is chosen is not asked about again.
  it.each([
    ["Quelmar 40", [ten, forty, twenty]],
    ["Quelmar 20", [ten, twenty, forty]],
  ])("two packs have two buttons, and the chosen one is the pack that was taken: %s", async (text, labels) => {
    const { say, suspected, others, question } = await packs(labels);
    const buttons = Object.keys((await question())?.options ?? {}).map((o) => o.split(" (")[0]);
    expect(buttons.sort()).toEqual(["Quelmar 20", "Quelmar 40", "Zorvix 10"]);
    await say(text);
    expect(await suspected()).toEqual([text]);
    expect(await others()).toEqual(["Zorvix 10"]);
    expect(["pair", "pack"]).not.toContain((await question())?.kind);
  });

  // The front has only the brand, and the strength stands in the contents.
  const plain = (mg: number): [string, string] => ["Quelmar", `Quelmarin Tablets ${mg} mg`];
  it("is told apart from a pack by its contents alone", async () => {
    const { say, suspected, question } = await packs([ten, plain(20)]);
    await say("Quelmar 40");
    expect(await suspected()).toEqual(["Quelmar 40"]);
    const asked = await question();
    expect(asked?.kind).toBe("pair");
    expect(asked?.text).toContain("20 mg");
  });
  it.each(["Quelmar 20", "quelmar 20 mg", "quelmar"])("is the pack whose contents say the same: %s", async (text) => {
    const { say, suspected, question } = await packs([ten, plain(20)]);
    await say(text);
    expect((await suspected()).map((name) => name.replace(/ 20.*/, ""))).toEqual(["Quelmar"]);
    expect((await question())?.kind).not.toBe("pair");
  });

  // Two fronts with one name and other contents: the report never holds the other one's contents without a question.
  const whole = async (chat: Awaited<ReturnType<typeof packs>>) => (await chat.rows()).join(" | ");
  it.each([
    [20, [ten, plain(20), plain(40)]],
    [40, [ten, plain(20), plain(40)]],
    [20, [ten, plain(40), plain(20)]],
    [40, [ten, plain(40), plain(20)]],
  ])("is the one of two packs whose contents say %s mg", async (mg, labels) => {
    const chat = await packs(labels);
    await chat.say(`Quelmar ${mg}`);
    expect((await chat.question())?.kind).not.toBe("pair");
    expect(await whole(chat)).toContain(`${mg}`);
    expect(await whole(chat)).not.toContain(`${60 - mg} mg`);
  });

  // Two brands of one medicine: the question names both packs, and the one of the typed brand can be chosen.
  it.each([
    ["Zorvix 80", "Zorvix 40"],
    ["Velpran 80", "Velpran 40"],
  ])("is compared with the pack of its own brand: %s", async (text, packed) => {
    const chat = await packs([
      ["Nuvix 10", "Amlodipine Tablets IP 10 mg"],
      ["Velpran 40", "Telmisartan Tablets IP 40 mg"],
      ["Zorvix 40", "Telmisartan Tablets IP 40 mg"],
    ]);
    await chat.say(text);
    const asked = await chat.question();
    expect(asked?.field).toBe("taken");
    expect(asked?.text).toContain(`The report says "${text}", the packs "Velpran 40" and "Zorvix 40"`);
    expect(Object.keys(asked?.options ?? {})).toContain(packed);
    expect(await chat.suspected()).toEqual([text]);
  });

  it("is not taken for a patient with an age", async () => {
    const { say, typed } = await packs();
    await say("Nova Velmaron 40");
    expect(await typed()).toBe("Nova Velmaron 40");
  });

  it("names both packs in one answer", async () => {
    const { say, suspected } = await packs();
    await say("Quelmar 20 and Zorvix 10");
    expect((await suspected()).sort()).toEqual(["Quelmar 20", "Zorvix 10"]);
  });
});

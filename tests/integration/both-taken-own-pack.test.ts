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

// A pack of Crocin 500 is in the report, Calpol 650 was typed, and the patient took both. A pack of Calpol that is
// photographed after that is Calpol's: its batch never goes to Crocin, and Crocin stays in the report.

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
/** The suspected medicines of the report with their batches, and the names of the others. */
async function report(user: User, id: string) {
  const v = toFormValues((await loadCase(user, id)).c);
  const short = (name: string) => name.split(" (")[0];
  return [
    ...v.suspectedMedicines.map((m) => `${short(m.name)} | ${m.batchLot}`),
    ...v.concomitantProducts.map((m) => short(m.name)),
  ];
}

const pack = (name: string, mg: number, batchLot: string, manufacturer: string): Photo => [
  "pack",
  { name, composition: `Paracetamol Tablets IP ${mg} mg`, batchLot, expiryDate: "2029-06", manufacturer },
];

describe.skipIf(!hasTestDb)("a pack of the typed medicine, after both were taken", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const CROCIN = pack("Crocin 500", 500, "CRX500", "Sava");
  const SUSPECT = "Which medicine is suspected of causing the reaction?";
  const both = async (typed: string) => {
    const { user, id } = await start();
    const view = await say(user, id, await show(user, id, CROCIN), `He took ${typed}`);
    expect(view.question?.text).toContain("Which one did the patient take?");
    const after = await say(user, id, view, "BOTH");
    expect(after.question?.text).toBe(SUSPECT);
    return { user, id, view: after };
  };
  const told = (view: View) => view.summary.attention.map((n) => n.message).join(" ");
  const packQuestion = (view: View) => /photos show \d+ packs/.test(view.question?.text ?? "");

  describe.each([
    ["another strength", "Calpol 650", 650],
    ["the same strength", "Calpol 500", 500],
  ])("%s", (_, typed, mg) => {
    const own = pack(typed, mg, "CLP777", "Zeni");

    it("is that one's when it is suspected", async () => {
      const { user, id } = await both(typed);
      const view = await show(user, id, own);
      expect(view.question?.text).toBe(SUSPECT);
      expect(view.messages.at(-1)?.text).toContain(`Medicines found: ${typed}.`);
      expect(view.messages.at(-1)?.text).not.toContain("Crocin");
      const after = await say(user, id, view, typed);
      expect(await report(user, id)).toEqual([`${typed} | CLP777`, "Crocin 500"]);
      expect(packQuestion(after)).toBe(false);
    });

    it("leaves the other one its own batch when that is suspected", async () => {
      const { user, id } = await both(typed);
      const after = await say(user, id, await show(user, id, own), "Crocin 500");
      expect(await report(user, id)).toEqual(["Crocin 500 | CRX500", typed]);
      expect(packQuestion(after)).toBe(false);
    });

    it.each([
      [typed, [`${typed} | CLP777`, "Crocin 500"]],
      ["Crocin 500", ["Crocin 500 | CRX500", typed]],
    ])("goes to it when the suspected one was named before: %s", async (suspect, expected) => {
      const { user, id, view } = await both(typed);
      await say(user, id, view, suspect);
      const after = await show(user, id, own);
      expect(await report(user, id)).toEqual(expected);
      expect(packQuestion(after)).toBe(false);
    });

    it.each([
      ["front first, before the suspected one is named", [0, 1], false],
      ["back first, before the suspected one is named", [1, 0], false],
      ["front first, after that", [0, 1], true],
      ["back first, after that", [1, 0], true],
    ])("is one pack when its sides are photographed one by one: %s", async (_, order, named) => {
      const { user, id, view } = await both(typed);
      const sides: Photo[] = [
        ["pack", { name: typed, batchLot: "CLP777" }],
        ["pack", { name: `Paracetamol Tablets IP ${mg} mg`, batchLot: "CLP777", manufacturer: "Zeni" }],
      ];
      if (named) await say(user, id, view, typed);
      for (const side of order) await show(user, id, sides[side]);
      const after = named ? await getReportChat(user, id) : await say(user, id, await getReportChat(user, id), typed);
      const { suspectedMedicines, concomitantProducts } = await values(user, id);
      expect(suspectedMedicines.map((m) => m.batchLot)).toEqual(["CLP777"]);
      expect(suspectedMedicines[0].name).toContain(typed);
      expect(concomitantProducts.map((m) => m.name)).toEqual([expect.stringContaining("Crocin 500")]);
      expect(packQuestion(after)).toBe(false);
      expect(told(after)).not.toContain("different strengths");
    });

    it("is not among the packs of the other one", async () => {
      const { user, id, view } = await both(typed);
      await say(user, id, view, "Crocin 500");
      await show(user, id, own);
      const after = await show(user, id, pack("Crocin 500", 500, "CRX888", "Sava"));
      const packs = after.summary.attention.map((n) => n.message).filter((m) => /photos show/.test(m));
      expect(packs).toHaveLength(1);
      expect(packs[0]).toContain("The photos show 2 packs");
      expect(packs[0]).not.toContain("CLP777");
    });
  });

  describe("a pack of a third product is no pack of the first one", () => {
    const DOLO = pack("Dolo 650", 650, "DLO333", "Orla");

    it.each([
      ["Dolo 650", ["Dolo 650 | DLO333"], ["Calpol 650", "Crocin 500"]],
      ["Crocin 500", ["Crocin 500 | CRX500"], ["Calpol 650", "Dolo 650"]],
      ["Calpol 650", ["Calpol 650 | "], ["Crocin 500", "Dolo 650"]],
    ])("when %s is suspected after it", async (suspect, suspected, others) => {
      const { user, id } = await both("Calpol 650");
      const view = await show(user, id, DOLO);
      expect(view.question?.text).toBe(SUSPECT);
      expect(view.messages.at(-1)?.text).not.toContain("another pack");
      const after = await say(user, id, view, suspect);
      const all = await report(user, id);
      expect(all.filter((n) => n.includes("|"))).toEqual(suspected);
      expect(all.filter((n) => !n.includes("|")).sort()).toEqual(others);
      expect(packQuestion(after)).toBe(false);
    });

    it("when the suspected one was named before", async () => {
      const { user, id, view } = await both("Calpol 650");
      await say(user, id, view, "Crocin 500");
      await show(user, id, DOLO);
      const after = await show(user, id, ["pack", { name: "Paracetamol Tablets IP 650 mg", batchLot: "DLO333" }]);
      expect(packQuestion(after)).toBe(false);
      const { suspectedMedicines, concomitantProducts } = await values(user, id);
      expect(suspectedMedicines.map((m) => m.batchLot)).toEqual(["CRX500"]);
      expect(concomitantProducts).toHaveLength(2);
      expect(concomitantProducts.filter((m) => m.name.includes("Dolo 650"))).toHaveLength(1);
      expect(concomitantProducts.filter((m) => m.name.includes("Calpol 650"))).toHaveLength(1);
    });
  });
});

describe.skipIf(!hasTestDb)("a pack, after only one of the two was taken", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const one = async (taken: string) => {
    const { user, id } = await start();
    await show(user, id, pack("Crocin 500", 500, "CRX500", "Sava"));
    const view = await say(user, id, await getReportChat(user, id), "He took Calpol 650");
    expect(view.question?.text).toContain("Which one did the patient take?");
    const answer = Object.keys(view.question?.options ?? {}).find((o) => o.startsWith(taken))!;
    return { user, id, view: await say(user, id, view, answer) };
  };
  const told = (view: View) => view.summary.attention.concat(view.summary.info).map((n) => n.message);

  it("of the one that was not taken adds and asks nothing about it", async () => {
    const { user, id, view } = await one("Crocin 500");
    const note = told(view).filter((m) => m.includes("Calpol 650"));
    expect(note).not.toEqual([]);
    const after = await show(user, id, pack("Calpol 650", 650, "CLP777", "Zeni"));
    expect(after.question?.text ?? "").not.toContain("the same medicine?");
    expect(told(after)).toEqual(expect.arrayContaining(note));
    expect((await report(user, id))[0]).toBe("Crocin 500 | CRX500");
  });

  it("of the typed one that was taken gives it its batch", async () => {
    const { user, id } = await one("Calpol 650");
    await show(user, id, pack("Calpol 650", 650, "CLP777", "Zeni"));
    expect(await report(user, id)).toEqual(["Calpol 650 | CLP777"]);
  });

  it.each(["Crocin 500", "Calpol 650"])("of a third brand is asked about: %s was taken", async (taken) => {
    const { user, id } = await one(taken);
    const after = await show(user, id, pack("Dolo 650", 650, "DLO333", "Orla"));
    expect(after.question?.text).toContain("Which one did the patient take?");
    const all = await report(user, id);
    expect(all).toHaveLength(1);
    expect(all[0]).toContain(taken);
    expect(all[0]).not.toContain("DLO333");
  });

  it.each([
    ["with its contents", { composition: "Paracetamol Tablets IP 500 mg" }],
    ["with its name only", {}],
  ])("keeps its own name when another one was typed before the answer: a pack %s", async (_, more) => {
    const { user, id } = await start();
    const typed = await say(user, id, await getReportChat(user, id), "He took Calpol 500");
    expect(typed.question).toBeTruthy();
    const asked = await show(user, id, ["pack", { name: "Dolo 500", batchLot: "DLO555", ...more }]);
    expect(asked.question?.text).toContain("Which one did the patient take?");
    const again = await say(user, id, asked, "He took Calpol 650");
    expect(again.question?.text).toContain("Which one did the patient take?");
    const after = await say(user, id, again, "Dolo 500");
    const { suspectedMedicines } = await values(user, id);
    expect(suspectedMedicines).toHaveLength(1);
    expect(suspectedMedicines[0]).toMatchObject({ name: expect.stringMatching(/^Dolo 500/), batchLot: "DLO555" });
    expect(suspectedMedicines[0].name).not.toContain("650");
    // A report saved before takenBy was stored uses the last actual answer, not the interruption.
    const { state } = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    const saved = state as { pairs: Record<string, { takenBy?: string }> };
    for (const pair of Object.values(saved.pairs)) delete pair.takenBy;
    await db.reportChat.update({ where: { caseId: id }, data: { state: saved } });
    const reopened = await getReportChat(user, id);
    expect(reopened.values.suspectedMedicines[0].name).toBe(suspectedMedicines[0].name);
    expect(reopened.values.suspectedMedicines[0].batchLot).toBe("DLO555");
    // What was typed last is not passed over.
    expect(`${after.question?.text} ${told(after).join(" ")}`).toContain("Calpol 650");
  });
});

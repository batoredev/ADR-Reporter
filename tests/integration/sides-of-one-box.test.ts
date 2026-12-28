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

// A box has several sides: the front with the brand, one that says what is in it, one with the maker, one with the
// batch and the expiry date. Photographed one by one they are still one medicine, however the prescription writes it.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
type Photo = ["prescription" | "pack", ...Shown[]];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 60, b: 190 } },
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
/** Every medicine of the report: its name, batch, expiry and maker. */
async function report(user: User, id: string) {
  const v = toFormValues((await loadCase(user, id)).c);
  return [
    ...v.suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | ")),
    ...v.concomitantProducts.map((m) => m.name),
  ];
}
/** What is still open about a photo or a medicine. */
const open = (view: View) =>
  view.summary.attention.map((n) => n.message).filter((m) => /pack|which one|same medicine/i.test(m));

const OTHER = { name: "Pan 40", dose: "1 tablet", frequency: "1-0-0" };
const BACK = { batchLot: "VDX-00417", expiryDate: "2028-04", manufacturer: "Vedanta Labs" };
/** The sides of a box in the order they were photographed, with the prescription first, last or between them. */
const orders = (prescription: Photo, sides: Photo[]): [string, Photo[]][] => [
  ["prescription first", [prescription, ...sides]],
  ["prescription last", [...sides, prescription]],
  ["prescription after the front", [sides[0], prescription, ...sides.slice(1)]],
  ["sides the other way round", [prescription, ...[...sides].reverse()]],
];

describe.skipIf(!hasTestDb)("the sides of one box, photographed one by one", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  describe("when the prescription writes the brand a little differently", () => {
    const prescription: Photo = ["prescription", { name: "NidraTone 6", frequency: "HS" }, OTHER];
    const sides: Photo[] = [
      ["pack", { name: "NIDRA-TONE-6", composition: "Melatonin 6 mg. tablets" }],
      ["pack", { composition: "Melatonin 6 mg tablet" }],
      ["pack", BACK],
    ];
    it.each(orders(prescription, sides))(
      "are one medicine, with the batch from the back: %s",
      async (_, photos) => {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        expect(view.question?.field).toBe("name");
        expect(Object.keys(view.question!.options!)).toHaveLength(2);
        const after = await say(
          user,
          id,
          view,
          Object.keys(view.question!.options!).find((o) => /nidra/i.test(o))!,
        );
        const [suspected, ...others] = await report(user, id);
        expect(suspected).toMatch(/^NIDRA-?TONE.* \| VDX-00417 \| 2028-04 \| Vedanta Labs$/i);
        expect(others).toEqual(["Pan 40"]);
        expect(open(after)).toEqual([]);
      },
      60_000,
    );
  });

  const LABS = "Vedanta Labs";
  /** Answers with the pack, and with "same medicine", until the suspected medicine is known; gives the questions. */
  async function answerWithThePack(user: User, id: string, first: View, pack: RegExp) {
    const asked: string[] = [];
    let view = first;
    while (view.question && ["pair", "suspect"].includes(view.question.kind ?? "") && asked.length < 5) {
      const { field, text, options } = view.question;
      const names = Object.keys(options!);
      asked.push(text);
      const its = names.find((o) => pack.test(o)) ?? names[0]!;
      view = await say(user, id, view, field === "pair" ? "SAME" : its);
    }
    return { view, asked };
  }

  describe("when only one side says that it is an extended-release tablet", () => {
    // A brand that is spelt almost like what is in it is still a brand, and does not say "not extended release".
    const prescription: Photo = ["prescription", { name: "Gliclazin 60 mg", dose: "1", frequency: "OD" }, OTHER];
    const GRX = "Gliclazin GRX - 60";
    const sides: Photo[] = [
      ["pack", { name: GRX, composition: "Gliclazide Extended Release Tablets" }],
      ["pack", { name: GRX, composition: "Gliclazide IP 60 mg tablet" }],
      ["pack", { name: GRX, manufacturer: LABS }],
      ["pack", { batchLot: "VDX-00417", expiryDate: "2028-04" }],
    ];
    it.each(orders(prescription, sides))(
      "are one pack of the prescribed brand: %s",
      async (_, photos) => {
        const { user, id } = await start();
        const { view, asked } = await answerWithThePack(user, id, await show(user, id, ...photos), /Gliclazin/);
        const [suspected, ...others] = await report(user, id);
        expect(suspected).toMatch(/^Gliclazin .* \| VDX-00417 \| 2028-04 \| Vedanta Labs$/);
        expect(others).toEqual(["Pan 40"]);
        expect(asked).toEqual([
          'Are "Gliclazin 60 mg" and "Gliclazin GRX - 60" the same medicine?',
          "Which medicine is suspected of causing the reaction?",
        ]);
        expect(open(view)).toEqual([]);
      },
      60_000,
    );
  });

  describe("when the prescription has only the ingredient, and one side says that it is slow release", () => {
    const prescription: Photo = ["prescription", { name: "Metformin 500 mg", dose: "1", frequency: "BD" }, OTHER];
    const BOX = "Okamet 500";
    const sides: Photo[] = [
      ["pack", { name: BOX, composition: "Metformin Hydrochloride Prolonged-Release Tablets IP" }],
      ["pack", { name: BOX, composition: "Metformin Hydrochloride IP 500 mg" }],
      ["pack", { name: BOX, manufacturer: LABS }],
      ["pack", { batchLot: "VDX-00417", expiryDate: "2028-04" }],
    ];
    it.each(orders(prescription, sides))(
      "are one pack, which was taken or not as a whole: %s",
      async (_, photos) => {
        const { user, id } = await start();
        const { view, asked } = await answerWithThePack(user, id, await show(user, id, ...photos), /Okamet/);
        const [suspected, ...others] = await report(user, id);
        expect(suspected).toMatch(/^Okamet 500 \(.*Prolonged-Release.*\) \| VDX-00417 \| 2028-04 \| Vedanta Labs$/);
        expect(others).toEqual(["Pan 40"]);
        expect(asked).toEqual([
          expect.stringMatching(/^The prescription says "Metformin 500 mg", the pack "Okamet 500 .*Which one did/),
          "Which medicine is suspected of causing the reaction?",
        ]);
        expect(open(view)).toEqual([]);
      },
      60_000,
    );
  });

  describe("two boxes that print the same name", () => {
    const prescription: Photo = ["prescription", { name: "Metformin 500 mg", dose: "1", frequency: "BD" }, OTHER];
    const slow = { name: "Okamet 500", composition: "Metformin Hydrochloride Prolonged-Release Tablets IP 500 mg" };
    const plain = { name: "Okamet 500", composition: "Metformin Hydrochloride Tablets IP 500 mg" };
    it.each<[string, Shown, Shown]>([
      ["batch numbers", { batchLot: "SLW-10417" }, { batchLot: "PLN-20655" }],
      ["makers", { manufacturer: LABS }, { manufacturer: "Orchid Remedies" }],
    ])(
      "stay two when their %s differ: the plain one is the prescribed medicine's",
      async (_, ofSlow, ofPlain) => {
        for (const slowFirst of [true, false]) {
          const boxes: Photo[] = [
            ["pack", { ...slow, ...ofSlow }],
            ["pack", { ...plain, ...ofPlain }],
          ];
          const { user, id } = await start();
          const first = await show(user, id, prescription, ...(slowFirst ? boxes : [...boxes].reverse()));
          expect(first.question?.field).toBe("taken");
          const plainOne = Object.keys(first.question!.options!).find((o) => !/Prolonged|BOTH/.test(o))!;
          await answerWithThePack(user, id, await say(user, id, first, plainOne), /Metformin|Okamet/);
          const [suspected, ...others] = await report(user, id);
          expect(suspected).toContain(Object.values(ofPlain)[0]);
          expect(suspected).not.toContain(Object.values(ofSlow)[0]);
          expect(suspected).not.toMatch(/Prolonged/);
          expect(others).toEqual(["Pan 40"]);
        }
      },
      60_000,
    );
  });

  it("a name spelt almost like two brands with other contents is not given to either by itself", async () => {
    const { user, id } = await start();
    await show(
      user,
      id,
      ["prescription", { name: "Zolvera 10" }, OTHER],
      ["pack", { name: "Zolvira 10", composition: "Melatonin 10 mg tablets", batchLot: "MEL-30417" }],
      ["pack", { name: "Zolvora 10", composition: "Gliclazide 10 mg tablets", batchLot: "GLI-40655" }],
    );
    const view = await getReportChat(user, id);
    const all = JSON.stringify([await report(user, id), view.summary, view.question]);
    // Neither batch may stand with the other's contents.
    for (const line of await report(user, id)) {
      if (/Melatonin/.test(line)) expect(line).not.toMatch(/GLI-40655/);
      if (/Gliclazide/.test(line)) expect(line).not.toMatch(/MEL-30417/);
    }
    expect(all).toMatch(/Zolv[ie]ra/);
  });
});

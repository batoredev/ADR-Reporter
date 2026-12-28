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

  describe("when several sides in a row show no name", () => {
    const A = "Okamet 500";
    const B = "Zorvix 10";
    const PAPER: Photo = ["prescription", { name: A, frequency: "BD" }, { name: B, frequency: "OD" }, OTHER];
    const FRONT_A: Photo = ["pack", { name: A, composition: "Metformin Hydrochloride Tablets IP 500 mg" }];
    const FRONT_B: Photo = ["pack", { name: B, composition: "Amlodipine Besylate Tablets IP 10 mg" }];
    const MAKER_A: Photo = ["pack", { manufacturer: "Vedanta Labs" }];
    const MAKER_B: Photo = ["pack", { manufacturer: "Norvane Pharma" }];
    const BATCH_A: Photo = ["pack", { batchLot: "VDX-00417", expiryDate: "2028-04" }];
    const BATCH_B: Photo = ["pack", { batchLot: "NRP-22391", expiryDate: "2027-11" }];
    const [IS_A, IS_B] = [`${A} | VDX-00417 | 2028-04 | Vedanta Labs`, `${B} | NRP-22391 | 2027-11 | Norvane Pharma`];
    /** The suspected medicine as the report has it, and which packs the reporter was asked about on the way there. */
    async function suspected(name: string, photos: Photo[], owner?: string | ((text: string) => string)) {
      const { user, id } = await start();
      let view = await show(user, id, PAPER, ...photos);
      const asked: string[] = [];
      for (let i = 0; i < 6 && ["name", "owner"].includes(view.question?.field ?? ""); i++) {
        const options = Object.keys(view.question!.options!);
        const about = view.question!.field === "owner";
        if (about) asked.push(/VDX-00417|NRP-22391|Vedanta Labs|Norvane Pharma/.exec(view.question!.text)![0]);
        const its = typeof owner === "function" ? owner(view.question!.text) : owner;
        const wanted = about ? (its ?? "NONE") : name;
        view = await say(
          user,
          id,
          view,
          options.find((o) => o.startsWith(wanted))!,
        );
      }
      const [first] = await report(user, id);
      return { asked, first: first.replace(/ \([^)]*\)/, "") };
    }

    it.each<[string, Photo[]]>([
      ["front, maker, batch", [FRONT_A, MAKER_A, BATCH_A]],
      ["front, batch, maker", [FRONT_A, BATCH_A, MAKER_A]],
      ["maker, batch, front", [MAKER_A, BATCH_A, FRONT_A]],
      ["maker, front, batch", [MAKER_A, FRONT_A, BATCH_A]],
    ])("they all belong to the only box: %s", async (_, photos) => {
      expect(await suspected(A, photos)).toEqual({ asked: [], first: IS_A });
    });

    it.each<[string, Photo[]]>([
      ["one box after the other", [FRONT_A, BATCH_A, BATCH_B, FRONT_B]],
      ["with the makers", [FRONT_A, MAKER_A, BATCH_A, BATCH_B, MAKER_B, FRONT_B]],
    ])("another batch number starts another box: %s", async (_, photos) => {
      const makers = photos.length > 4;
      const [a, b] = [IS_A, IS_B].map((all) => (makers ? all : all.replace(/[^|]+$/, " ")));
      expect(await suspected(A, photos)).toEqual({ asked: [], first: a });
      expect(await suspected(B, photos)).toEqual({ asked: [], first: b });
    });

    it("between two boxes they are not given to the next one, and one answer settles them", async () => {
      const photos = [FRONT_A, MAKER_A, BATCH_A, FRONT_B, MAKER_B, BATCH_B];
      expect(await suspected(A, photos, A)).toEqual({ asked: ["VDX-00417"], first: IS_A });
      expect(await suspected(B, photos, A)).toEqual({ asked: ["VDX-00417"], first: IS_B });
    });

    it("between two boxes they are not given to the one before, when they are the next one's", async () => {
      const photos = [FRONT_B, MAKER_A, BATCH_A, FRONT_A];
      expect(await suspected(A, photos, A)).toEqual({ asked: ["VDX-00417", "Vedanta Labs"], first: IS_A });
      expect((await suspected(B, photos, A)).first).toBe(`${B} |  |  | `);
    });

    it("a prescription between a box and its back does not give the back to the next box", async () => {
      const PAPER_2: Photo = ["prescription", { name: "Dolo 650", frequency: "SOS" }];
      const photos = [FRONT_A, PAPER_2, BATCH_A, FRONT_B];
      expect(await suspected(A, photos, A)).toEqual({ asked: ["VDX-00417"], first: `${A} | VDX-00417 | 2028-04 | ` });
      // The other way round it may be the next box's too: the same question as without the prescription.
      expect(await suspected(A, [FRONT_A, BATCH_A, PAPER_2, FRONT_B], A)).toEqual({
        asked: ["VDX-00417"],
        first: `${A} | VDX-00417 | 2028-04 | `,
      });
    });

    it("the back of one of two boxes on one photo is not given to the next box", async () => {
      const both: Photo = ["pack", ...(FRONT_A.slice(1) as Shown[]), { name: "Dolo 650" }];
      const { asked, first } = await suspected(A, [both, BATCH_A, FRONT_B], A);
      expect({ asked, first }).toEqual({ asked: ["VDX-00417"], first: `${A} | VDX-00417 | 2028-04 | ` });
    });

    it("the second batch number after one box is asked about, and the first one stays", async () => {
      expect(await suspected(A, [FRONT_A, BATCH_A, BATCH_B])).toEqual({
        asked: ["NRP-22391"],
        first: `${A} | VDX-00417 | 2028-04 | `,
      });
    });

    it("a maker that both boxes have does not decide while one of them shows none yet", async () => {
      const PAPER_2: Photo = ["prescription", { name: "Dolo 650", frequency: "SOS" }];
      const back: Photo = ["pack", { ...(BATCH_A[1] as Shown), ...(MAKER_A[1] as Shown) }];
      const photos = [MAKER_A, FRONT_B, FRONT_A, PAPER_2, back];
      const its = (text: string) => (/VDX-00417/.test(text) ? A : B);
      expect((await suspected(B, photos, its)).first).toBe(`${B} |  |  | Vedanta Labs`);
      expect((await suspected(A, photos, its)).first).toBe(IS_A);
    });

    it("a side behind another box's batch is not given to the box before that", async () => {
      const PAPER_2: Photo = ["prescription", { name: "Dolo 650", frequency: "SOS" }];
      const photos = [FRONT_B, BATCH_B, BATCH_A, MAKER_A, PAPER_2, FRONT_A];
      // Nobody says whose they are: they stay out, and are not taken for the first box's.
      expect((await suspected(B, photos)).first).toBe(`${B} | NRP-22391 | 2027-11 | `);
      expect((await suspected(A, photos, A)).first).toBe(IS_A);
    });

    it.each<[string, Photo[]]>([
      ["a side of each before it, two companies", [MAKER_B, BATCH_A, MAKER_A]],
      ["a side of each before it, one company", [MAKER_A, BATCH_A, MAKER_A]],
      ["one side before it", [BATCH_A]],
      ["one side before and one behind it", [MAKER_B, BATCH_A]],
    ])(
      "a prescription in the middle of the next box does not give its batch to the first: %s",
      async (label, sides) => {
        const PAPER_2: Photo = ["prescription", { name: "Dolo 650", frequency: "SOS" }];
        const behind = label.endsWith("behind it") ? [MAKER_A] : [];
        const photos = [FRONT_B, ...sides, PAPER_2, ...behind, FRONT_A];
        const of = (text: string) => (/Norvane/.test(text) ? B : A);
        expect((await suspected(B, photos, of)).first).not.toMatch(/VDX-00417/);
        expect((await suspected(A, photos, of)).first).toMatch(/^Okamet 500 \| VDX-00417 \| 2028-04 \| /);
      },
    );

    it("are still the box's when the prescription says the medicine without the kind", async () => {
      const { user, id } = await start();
      const kind = { name: "Okamet", composition: "Metformin Hydrochloride Sustained Release Tablets IP 500 mg" };
      const paper: Photo = ["prescription", { name: "Metformin 500 mg" }, { name: B, frequency: "OD" }, OTHER];
      let view = await show(user, id, paper, ["pack", kind], ["pack", kind], MAKER_A, BATCH_A);
      expect(view.question?.field).toBe("taken");
      for (const wanted of [/^Okamet/, /^Okamet/])
        view = await say(
          user,
          id,
          view,
          Object.keys(view.question!.options!).find((o) => wanted.test(o))!,
        );
      expect(view.question?.field).not.toBe("owner");
      expect((await report(user, id))[0]).toMatch(/^Okamet.* \| VDX-00417 \| 2028-04 \| Vedanta Labs$/);
    });
  });

  it("a side that says in words what DSR means is the same box", async () => {
    const { user, id } = await start();
    const view = await show(
      user,
      id,
      ["prescription", { name: "Nidrapan DSR", frequency: "OD" }, OTHER],
      ["pack", { name: "NIDRAPAN DSR", composition: "Rabeprazole & Domperidone Prolonged Release Capsules IP" }],
      [
        "pack",
        {
          composition:
            "Rabeprazole 20 mg (gastro-resistant granules) with Domperidone 25 mg (Prolonged release granules) in a capsule",
          manufacturer: "Vedanta Labs",
        },
      ],
      ["pack", { batchLot: "VDX-00417", expiryDate: "2028-04" }],
    );
    expect(view.question?.field).toBe("name");
    expect(Object.keys(view.question!.options!)).toHaveLength(2);
    await say(
      user,
      id,
      view,
      Object.keys(view.question!.options!).find((o) => /nidrapan/i.test(o))!,
    );
    const [first, ...others] = await report(user, id);
    expect(first).toMatch(/^Nidrapan DSR.* \| VDX-00417 \| 2028-04 \| Vedanta Labs$/i);
    expect(others).toEqual([OTHER.name]);
  });
});

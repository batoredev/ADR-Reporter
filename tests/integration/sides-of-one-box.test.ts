import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptyConcomitantProduct, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, undoMedicinePair } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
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
    const itsBox = (text: string) => (/VDX-00417|Vedanta/.test(text) ? A : B);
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
      ["both fronts first", [FRONT_A, FRONT_B, MAKER_A, BATCH_A, MAKER_B, BATCH_B]],
      ["one whole box after the other", [FRONT_A, MAKER_A, BATCH_A, FRONT_B, MAKER_B, BATCH_B]],
    ])("one answer settles both batches, and one both makers: %s", async (_, photos) => {
      const makers = photos.length > 4;
      const [a, b] = [IS_A, IS_B].map((all) => (makers ? all : all.replace(/[^|]+$/, " ")));
      // Behind both fronts nothing but the reporter tells whose the first batch is either.
      const first = photos[1] === FRONT_B ? ["NRP-22391", "VDX-00417"] : ["NRP-22391"];
      const asked = makers ? [...first, "Norvane Pharma"] : first;
      // Nobody says whose they are: none of them is in the report.
      expect((await suspected(A, photos)).first).toBe(`${A} |  |  | `);
      expect(await suspected(A, photos, itsBox)).toEqual({ asked, first: a });
      expect(await suspected(B, photos, itsBox)).toEqual({ asked, first: b });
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
      expect((await suspected(B, photos)).first).toBe(`${B} |  |  | `);
      expect((await suspected(B, photos, itsBox)).first).toBe(`${B} | NRP-22391 | 2027-11 | `);
      expect((await suspected(A, photos, itsBox)).first).toBe(IS_A);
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

  describe("when another box on the photos has no batch yet", () => {
    const A: Photo = ["pack", { name: "Velpran 40", composition: "Telmisartan Tablets IP 40 mg" }];
    const B: Photo = ["pack", { name: "Nuvix 10", composition: "Amlodipine Tablets IP 10 mg" }];
    const BACK_A: Photo = ["pack", { batchLot: "KTR-20518", expiryDate: "2029-04" }];
    const BACK_B: Photo = ["pack", { batchLot: "MWE-77341", expiryDate: "2028-09" }];
    const ofA = "Velpran 40 (Telmisartan Tablets IP 40 mg) | KTR-20518 | 2029-04 | ";
    const ofB = "Nuvix 10 (Amlodipine Tablets IP 10 mg) | MWE-77341 | 2028-09 | ";
    /** Answers "which medicine is this photo of" by the batch it shows, and gives how often that was asked. */
    async function answerOwners(user: User, id: string, first: View) {
      let [view, asked] = [first, 0];
      for (; view.question?.kind === "owner" && asked < 5; asked++) {
        const name = view.question.text.includes("MWE-77341") ? "Nuvix" : "Velpran";
        view = await say(
          user,
          id,
          view,
          Object.keys(view.question.options!).find((o) => o.startsWith(name))!,
        );
      }
      return asked;
    }

    it.each<[string, Photo, RegExp]>([
      ["the batch", BACK_A, /KTR-20518/],
      ["the maker", ["pack", { manufacturer: "Northcross Labs" }], /Northcross/],
    ])(
      "asks of which box a side is that is added after an answer: %s",
      async (_, late, shown) => {
        const { user, id } = await start();
        const view = await show(user, id, A, B);
        await say(
          user,
          id,
          view,
          Object.keys(view.question!.options!).find((o) => o.startsWith("Nuvix"))!,
        );
        const after = await show(user, id, late);
        expect((await report(user, id)).join("\n")).not.toMatch(shown);
        expect(after.question?.kind).toBe("owner");
        expect(after.question?.text).toMatch(shown);
      },
      60_000,
    );

    it.each<[string, Photo[], number]>([
      ["both fronts, then both backs", [A, B, BACK_A, BACK_B], 2],
      ["both fronts, then the backs the other way round", [A, B, BACK_B, BACK_A], 2],
      ["one box after the other", [A, BACK_A, B, BACK_B], 1],
    ])(
      "puts each batch with its own box, and none with the other before that is said: %s",
      async (_, photos, most) => {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        const names = Object.keys(view.question!.options!).filter((o) => /^(Velpran|Nuvix)/.test(o));
        const chosen = await say(user, id, view, names.join(" and "));
        for (const row of await report(user, id)) {
          if (row.startsWith("Velpran")) expect(row).not.toContain("MWE-77341");
          if (row.startsWith("Nuvix")) expect(row).not.toContain("KTR-20518");
        }
        expect(await answerOwners(user, id, chosen)).toBeLessThanOrEqual(most);
        expect((await report(user, id)).sort()).toEqual([ofB, ofA]);
      },
      60_000,
    );

    it("asks nothing when every other box has its own batch", async () => {
      const { user, id } = await start();
      const view = await show(user, id, ["pack", { ...A[1], ...BACK_A[1] }], B, BACK_B);
      const chosen = await say(
        user,
        id,
        view,
        Object.keys(view.question!.options!).find((o) => o.startsWith("Nuvix"))!,
      );
      expect(chosen.question?.kind).not.toBe("owner");
      expect((await report(user, id))[0]).toBe(ofB);
    }, 60_000);

    it("does not ask whether two strengths are one medicine when the batch number tells the box", async () => {
      const { user, id } = await start();
      let view = await show(user, id, ["pack", { ...A[1], batchLot: "KTR-20518" }], B, BACK_A);
      view = await say(
        user,
        id,
        view,
        Object.keys(view.question!.options!).find((o) => o.startsWith("Velpran"))!,
      );
      expect(view.question?.kind).not.toBe("pair");
      expect((await report(user, id))[0]).toBe(ofA);
    }, 60_000);
  });

  // Packs that differ in little: neither may take the place of the other without a question, whichever came first.
  describe("two packs that look like one medicine", () => {
    const telmisartan = "Telmisartan Tablets IP 40 mg";
    const twoAmounts = "Felicin 40 mg + Samtide 5 mg";
    const pairs: [string, Shown, Shown][] = [
      [
        "two brands with the same contents",
        { name: "Velpran 40", composition: telmisartan },
        { name: "Zorvix 40", composition: telmisartan },
      ],
      [
        "two brands with the same contents and other makers",
        { name: "Velpran 40", composition: telmisartan, manufacturer: "Northcross Labs" },
        { name: "Zorvix 40", composition: telmisartan, manufacturer: "Norwood Labs" },
      ],
      [
        "a number in the brand that is no strength",
        { name: "Zorvix B12", composition: "Felicin Tablets 10 mg" },
        { name: "Zorvix B12", composition: "Felicin Tablets 20 mg" },
      ],
      [
        "a number before the brand's second word",
        { name: "Q10 Plus", composition: "Felicin Tablets 10 mg" },
        { name: "Q10 Plus", composition: "Felicin Tablets 20 mg" },
      ],
      [
        "the two amounts the other way round",
        { name: "Zorvix 5/40", composition: "Telmisartan 5 mg + Amlodipine 40 mg" },
        { name: "Zorvix 40/5", composition: "Telmisartan 40 mg + Amlodipine 5 mg" },
      ],
      [
        "one ingredient more",
        { name: "Zorvix", composition: twoAmounts },
        { name: "Zorvix", composition: `${twoAmounts} + Norpide 10 mg` },
      ],
    ];
    const named = (m: Shown) => `${m.name} (${m.composition})`;

    it.each(pairs.flatMap(([what, a, b]) => [[what, a, b] as const, [`${what}, turned round`, b, a] as const]))(
      "asks which one was taken, and takes the answer: %s",
      async (_, first, second) => {
        for (const taken of [first, second]) {
          const { user, id } = await start();
          const view = await show(user, id, ["pack", first], ["pack", second]);
          expect(view.question?.kind).toBe("pack");
          const options = Object.keys(view.question!.options!);
          expect(options).toHaveLength(2);
          const after = await say(user, id, view, options[taken === first ? 0 : 1]);
          expect(after.question?.kind).not.toBe("pack");
          expect(after.summary.attention.map((n) => n.message).join("\n")).not.toMatch(/the photos show/i);
          expect(await report(user, id)).toEqual([`${named(taken)} |  |  | ${taken.manufacturer ?? ""}`]);
        }
      },
      60_000,
    );

    const nuvix: Photo = ["pack", { name: "Nuvix 10", composition: "Amlodipine Tablets IP 10 mg" }];
    it.each([false, true])(
      "the contents of both do not choose one, and the name of one does (turned round: %s)",
      async (round) => {
        const both = pairs[0].slice(1).map((m): Photo => ["pack", m as Shown]);
        if (round) both.reverse();
        const { user, id } = await start();
        const view = await show(user, id, nuvix, ...both);
        const asked = await say(user, id, view, "Telmisartan 40 mg");
        expect(asked.question?.kind).toBe("pack");
        expect(Object.keys(asked.question!.options!).sort()).toEqual(["Velpran 40", "Zorvix 40"]);

        const other = await start();
        const again = await show(other.user, other.id, nuvix, ...both);
        const settled = await say(other.user, other.id, again, "Zorvix 40");
        expect(settled.question?.kind).not.toBe("pack");
        expect((await report(other.user, other.id))[0]).toBe(`Zorvix 40 (${telmisartan}) |  |  | `);
      },
      60_000,
    );

    const rows = pairs.filter(([what]) => !/makers/.test(what));
    it.each(rows.flatMap(([what, a, b]) => [[what, a, b] as const, [`${what}, turned round`, b, a] as const]))(
      "beside another medicine, each has a button of its own, and one tap settles it: %s",
      async (_, first, second) => {
        for (const taken of [first, second]) {
          const { user, id } = await start();
          const view = await show(user, id, nuvix, ["pack", first], ["pack", second]);
          expect(view.question?.kind).toBe("suspect");
          const options = Object.keys(view.question!.options!);
          expect(options).toHaveLength(3);
          expect(options[0]).toMatch(/^Nuvix 10/);
          const after = await say(user, id, view, options[taken === first ? 1 : 2]);
          expect(after.question?.kind).not.toBe("pack");
          expect(await report(user, id)).toEqual([
            `${named(taken)} |  |  | `,
            "Nuvix 10 (Amlodipine Tablets IP 10 mg)",
          ]);
        }
      },
      60_000,
    );

    it("has a button for each also when one of them came first", async () => {
      const { user, id } = await start();
      const [, velpran, zorvix] = pairs[0];
      const view = await show(user, id, ["pack", velpran], ["pack", zorvix], nuvix);
      const names = Object.keys(view.question!.options!).map((o) => o.split(" (")[0]);
      expect(names.sort()).toEqual(["Nuvix 10", "Velpran 40", "Zorvix 40"]);
      const after = await say(
        user,
        id,
        view,
        Object.keys(view.question!.options!).find((o) => o.startsWith("Velpran"))!,
      );
      expect(after.question?.kind).not.toBe("pack");
      expect((await report(user, id))[0]).toBe(`Velpran 40 (${telmisartan}) |  |  | `);
    }, 60_000);

    it.each(rows.map(([what, a, b]) => [what, a, b] as const))(
      "asks which one it was also when another medicine is suspected: %s",
      async (_, first, second) => {
        for (const taken of [first, second]) {
          const { user, id } = await start();
          const view = await show(user, id, nuvix, ["pack", first], ["pack", second]);
          const asked = await say(user, id, view, Object.keys(view.question!.options!)[0]);
          expect(asked.question?.kind).toBe("pack");
          const options = Object.keys(asked.question!.options!);
          expect(options).toHaveLength(2);
          const after = await say(user, id, asked, options[taken === first ? 0 : 1]);
          expect(after.question?.kind).not.toBe("pack");
          expect(await report(user, id)).toEqual(["Nuvix 10 (Amlodipine Tablets IP 10 mg) |  |  | ", named(taken)]);
        }
      },
      60_000,
    );

    it("does not ask it of another medicine whose packs differ only in the batch", async () => {
      const { user, id } = await start();
      const pack = { name: "Velpran 40", composition: telmisartan };
      const view = await show(
        user,
        id,
        nuvix,
        ["pack", { ...pack, batchLot: "KTR-20518" }],
        ["pack", { ...pack, batchLot: "MWE-77341" }],
      );
      const after = await say(user, id, view, Object.keys(view.question!.options!)[0]);
      expect(after.question?.kind).not.toBe("pack");
    }, 60_000);

    it("still asks which one it was when both are said, or when one is said not to be it", async () => {
      for (const words of ["Velpran 40 and Zorvix 40", "not Velpran 40"]) {
        const { user, id } = await start();
        const [, velpran, zorvix] = pairs[0];
        const view = await show(user, id, nuvix, ["pack", velpran], ["pack", zorvix]);
        const after = await say(user, id, view, words);
        expect(["pack", "suspect"]).toContain(after.question?.kind);
        expect(Object.values(after.question!.options!).join("\n")).toMatch(/Zorvix 40/);
      }
    }, 60_000);

    // "Not Zorvix": the medicine stays open for the other pack, and Zorvix is not offered as the suspected one again.
    const [, velpran, zorvix] = pairs[0];
    const orders: [string, Photo[]][] = [
      ["the other medicine first", [nuvix, ["pack", velpran], ["pack", zorvix]]],
      ["the other medicine last", [["pack", velpran], ["pack", zorvix], nuvix]],
      ["turned round, the other medicine first", [nuvix, ["pack", zorvix], ["pack", velpran]]],
      ["turned round, the other medicine last", [["pack", zorvix], ["pack", velpran], nuvix]],
    ];
    const buttons = (view: Awaited<ReturnType<typeof show>>) =>
      Object.keys(view.question?.options ?? {})
        .map((o) => o.split(" (")[0])
        .sort();
    it.each(orders)(
      "does not offer a pack again that was said not to be the suspected one: %s",
      async (_, photos) => {
        for (const [denied, left] of [
          [zorvix, velpran],
          [velpran, zorvix],
        ]) {
          const denies = async () => {
            const { user, id } = await start();
            const view = await show(user, id, ...photos);
            expect(buttons(view)).toEqual(["Nuvix 10", "Velpran 40", "Zorvix 40"]);
            const after = await say(user, id, view, `not ${denied.name!.split(" ")[0].toLowerCase()}`);
            expect(after.question?.kind).toBe("suspect");
            expect(buttons(after)).toEqual(["Nuvix 10", left.name]);
            expect(after.messages.at(-1)!.content).toBe(`Noted: not ${denied.name}.`);
            return { user, id, after };
          };
          const suspected = [`${named(left)} |  |  | `, "Nuvix 10 (Amlodipine Tablets IP 10 mg)"];

          const tapped = await denies();
          const button = Object.keys(tapped.after.question!.options!).find((o) => o.startsWith(left.name!))!;
          const settled = await say(tapped.user, tapped.id, tapped.after, button);
          expect(settled.question?.kind).not.toBe("pack");
          expect(await report(tapped.user, tapped.id)).toEqual(suspected);

          // The other two ruled out one after the other: the one that is left is the answer.
          const both = await denies();
          const last = await say(both.user, both.id, both.after, "not nuvix");
          expect(last.question?.kind).not.toBe("pack");
          expect(await report(both.user, both.id)).toEqual(suspected);

          // On second thoughts it was that one.
          const changed = await denies();
          const again = await say(changed.user, changed.id, changed.after, denied.name!);
          expect(again.question?.kind).not.toBe("pack");
          expect((await report(changed.user, changed.id))[0]).toBe(`${named(denied)} |  |  | `);
        }
      },
      120_000,
    );

    it("a pack that is not the suspected one may still have been taken beside it", async () => {
      const { user, id } = await start();
      const view = await show(user, id, ...orders[0][1]);
      const after = await say(user, id, view, "not zorvix");
      const asked = await say(user, id, after, Object.keys(after.question!.options!)[0]);
      expect(asked.question?.kind).toBe("pack");
      expect(buttons(asked)).toEqual(["Velpran 40", "Zorvix 40"]);
    }, 60_000);

    it("two brands typed in one answer are two medicines, also when no photo shows them", async () => {
      for (const words of ["Zorvix 80 and Nuvix 10", "Zorvix 80, Nuvix 10"]) {
        const { user, id } = await start();
        await say(user, id, await getReportChat(user, id), words);
        expect(await report(user, id)).toEqual(["Zorvix 80 |  |  | ", "Nuvix 10 |  |  | "]);
      }
    }, 60_000);

    const notListed = (view: Awaited<ReturnType<typeof show>>) =>
      view.summary.attention
        .map((n) => n.message)
        .filter((m) => /not in the report/.test(m) && /photos also show/.test(m));
    const said = (names: string) =>
      `The photos also show ${names} in the report. If the patient took ${/ are not$/.test(names) ? "them" : "it"} too, add ${/ are not$/.test(names) ? "them" : "it"} in the form.`;
    it.each(orders)(
      "says which photographed pack is not in the report: %s",
      async (_, photos) => {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        expect(notListed(view)).toEqual([]);
        const button = Object.keys(view.question!.options!).find((o) => o.startsWith("Zorvix 40"))!;
        const after = await say(user, id, view, button);
        expect(notListed(after)).toEqual([said("a pack of Velpran 40, which is not")]);

        // A third product, photographed later, is named too.
        const cardomir: Photo = ["pack", { name: "Cardomir 40", composition: telmisartan }];
        const more = await show(user, id, cardomir);
        expect(notListed(more)).toHaveLength(1);
        expect(notListed(more)[0]).toMatch(/Velpran 40 and Cardomir 40|Cardomir 40 and Velpran 40/);

        // The reviewer reads it too, without what only the reporter can do.
        const forReviewer = async () => {
          const { c } = await loadCase(user, id);
          const notes = await notesForReviewer(db, id, toFormValues(c));
          return notes.map((n) => n.message).filter((m) => /photos also show/.test(m));
        };
        const [read, ...others] = await forReviewer();
        expect(others).toEqual([]);
        expect(read).toMatch(/^The photos also show packs of [^.]*, which are not in the report\.$/);

        // Added in the form, however it is written there: the note names only the other one, before the chat is opened too.
        for (const name of ["Velpran 40", "Velpran 40 mg", "Velpran 40 (Telmisartan Tablets IP 40 mg)"]) {
          const { c } = await loadCase(user, id);
          const values = toFormValues(c);
          const kept = values.concomitantProducts.filter((r) => !/velpran/i.test(r.name));
          const row = { ...emptyConcomitantProduct(), name };
          await saveDraft(user, id, c.lockVersion, { ...values, concomitantProducts: [...kept, row] });
          const only = "The photos also show a pack of Cardomir 40, which is not in the report.";
          expect(await forReviewer(), name).toEqual([only]);
          expect(notListed(await getReportChat(user, id)), name).toEqual([said("a pack of Cardomir 40, which is not")]);
          expect(await forReviewer(), name).toEqual([only]);
        }
        // Another strength of it is another product.
        const { c } = await loadCase(user, id);
        const values = toFormValues(c);
        const rows = values.concomitantProducts.map((r) =>
          /velpran/i.test(r.name) ? { ...r, name: "Velpran 80" } : r,
        );
        await saveDraft(user, id, c.lockVersion, { ...values, concomitantProducts: rows });
        expect((await forReviewer()).join()).toMatch(/Velpran 40/);
      },
      60_000,
    );

    describe("two packs of one product and one of another", () => {
      const packs: Record<string, [name: string, batch: string, expiry: string, maker: string]> = {
        A: ["Velpran 40", "VP20002", "2028-02", "Vega Labs"],
        F: ["Velpran 40", "VP80008", "2032-08", "Vega Labs"],
        B: ["Zorvix 40", "ZX30003", "2029-03", "Zeni Labs"],
      };
      const shown = (letters: string) =>
        [...letters].map((letter): Photo => {
          const [name, batchLot, expiryDate, manufacturer] = packs[letter];
          return ["pack", { name, composition: telmisartan, batchLot, expiryDate, manufacturer }];
        });
      const row = (letter: string) => {
        const [name, ...details] = packs[letter];
        return [`${name} (${telmisartan})`, ...details].join(" | ");
      };
      it.each(["ABF", "AFB", "BAF", "BFA", "FAB", "FBA"])(
        "the name comes from the pack that was chosen, not from most photos: %s",
        async (order) => {
          for (const letter of "ABF") {
            const { user, id } = await start();
            const view = await show(user, id, ...shown(order));
            expect(view.question?.kind).toBe("pack");
            // Until it is answered, too, the name and the batch are of one pack.
            expect(Object.keys(packs).map(row)).toContain((await report(user, id))[0]);
            await say(user, id, view, packs[letter][1]);
            expect(await report(user, id), letter).toEqual([row(letter)]);
          }
        },
        60_000,
      );
    });

    describe("a pack that the question about the packs did not name", () => {
      const withBatch = (medicine: Shown, batchLot: string, expiryDate: string): Photo => [
        "pack",
        { ...medicine, batchLot, expiryDate },
      ];
      const cardomir: Shown = { name: "Cardomir 40", composition: telmisartan };
      it.each([
        ["by its name", "Zorvix 40"],
        ["by its batch number", "ZX30003"],
      ])(
        "is said when it is photographed after the answer: %s",
        async (_, answer) => {
          const { user, id } = await start();
          const view = await show(
            user,
            id,
            withBatch(velpran, "VP20002", "2028-02"),
            withBatch(zorvix, "ZX30003", "2029-03"),
          );
          expect(view.question?.kind).toBe("pack");
          expect(notListed(await say(user, id, view, answer))).toEqual([]);
          const more = await show(user, id, withBatch(cardomir, "CM40004", "2030-04"));
          expect(notListed(more)).toEqual([said("a pack of Cardomir 40, which is not")]);
          // Another side of the pack that was asked about brings nothing new.
          const side = await show(user, id, withBatch(velpran, "VP20002", "2028-02"));
          expect(notListed(side)).toEqual([said("a pack of Cardomir 40, which is not")]);
        },
        60_000,
      );

      it("is said when only two batches of the product that was named were asked about", async () => {
        const { user, id } = await start();
        await say(user, id, await getReportChat(user, id), "Zorvix 40");
        const view = await show(
          user,
          id,
          withBatch(zorvix, "ZX30003", "2029-03"),
          withBatch(zorvix, "ZX50005", "2031-05"),
          withBatch(velpran, "VP20002", "2028-02"),
        );
        expect(Object.keys(view.question?.options ?? {})).toEqual(["ZX30003", "ZX50005"]);
        const after = await say(user, id, view, "ZX30003");
        expect(notListed(after)).toEqual([said("a pack of Velpran 40, which is not")]);
      }, 60_000);
    });

    it("does not say it when the reporter was asked which pack the patient took", async () => {
      const { user, id } = await start();
      const view = await show(user, id, ["pack", velpran], ["pack", zorvix]);
      expect(view.question?.kind).toBe("pack");
      expect(notListed(view)).toEqual([]);
      const after = await say(user, id, view, Object.keys(view.question!.options!)[0]);
      expect(notListed(after)).toEqual([]);

      const other = await start();
      const typed = await say(other.user, other.id, await getReportChat(other.user, other.id), "Zorvix 80");
      const asked = await show(other.user, other.id, ["pack", velpran], ["pack", zorvix]);
      expect(asked.question?.field ?? typed.question?.field).toBe("taken");
      const chosen = await say(other.user, other.id, asked, "Velpran 40");
      expect(notListed(chosen)).toEqual([]);

      // Taken back: the question is open again, and it names every pack itself.
      expect(notListed(asked)).toEqual([]);
      const { undoPair, revision, lockVersion } = chosen;
      await undoMedicinePair(other.user, other.id, { id: undoPair!.id, revision, lockVersion });
      expect(notListed(await getReportChat(other.user, other.id))).toEqual([]);
    }, 60_000);

    it("neither of the two packs is the suspected one", async () => {
      const { user, id } = await start();
      const view = await show(user, id, ...orders[0][1]);
      const after = await say(user, id, view, "not velpran or zorvix");
      expect(after.question?.kind).not.toBe("suspect");
      expect((await report(user, id))[0]).toBe("Nuvix 10 (Amlodipine Tablets IP 10 mg) |  |  | ");
    }, 60_000);
  });

  describe("one brand in two strengths, and the suspected one is chosen", () => {
    const box = (name: string, composition: string, batchLot: string, expiryDate: string): Photo => [
      "pack",
      { name, composition, batchLot, expiryDate, manufacturer: "Zeni Labs" },
    ];
    const twenty = box("Zorvix 20", "Telmisartan Tablets IP 20 mg", "ZX90009", "2031-08");
    const forty = box("Zorvix 40", "Telmisartan Tablets IP 40 mg", "ZX30003", "2029-03");
    const nuvix = box("Nuvix 10", "Amlodipine Tablets IP 10 mg", "NV10001", "2028-06");
    const velpran = box("Velpran 40", "Telmisartan Tablets IP 40 mg", "VP20002", "2028-02");
    const is = {
      "Zorvix 20": "Zorvix 20 (Telmisartan Tablets IP 20 mg) | ZX90009 | 2031-08 | Zeni Labs",
      "Zorvix 40": "Zorvix 40 (Telmisartan Tablets IP 40 mg) | ZX30003 | 2029-03 | Zeni Labs",
    };
    const nuvixToo = "Nuvix 10 (Amlodipine Tablets IP 10 mg)";
    const ways = [
      ["on the first photo", [twenty, forty, nuvix]],
      ["on the second photo", [forty, twenty, nuvix]],
      ["on the last photo", [nuvix, forty, twenty]],
      ["with a third pack between", [twenty, velpran, nuvix, forty]],
    ] as [string, Photo[]][];

    it.each(
      ways.flatMap(([where, photos]) =>
        (["Zorvix 20", "Zorvix 40"] as const).flatMap((name) =>
          [name, name.toLowerCase(), `It was ${name}`, `${name} tablet`].map(
            (answer) => [answer, where, name, photos] as const,
          ),
        ),
      ),
    )(
      "%s, with Zorvix 20 %s",
      async (answer, _, name, photos) => {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        expect(Object.keys(view.question?.options ?? {})).toEqual(expect.arrayContaining(["Zorvix 20", "Zorvix 40"]));
        const after = await say(user, id, view, answer);
        expect(await report(user, id)).toEqual([is[name], nuvixToo]);
        expect(after.question?.kind).not.toBe("pair");
        expect(after.question?.kind).not.toBe("pack");
        // Opened again, and after the next answer, it is still that one.
        const next = await say(user, id, await getReportChat(user, id), "not known");
        expect(await report(user, id)).toEqual([is[name], nuvixToo]);
        expect(next.question?.kind).not.toBe("pair");
      },
      60_000,
    );

    it("a strength that is on no pack is still asked about", async () => {
      const { user, id } = await start();
      const after = await say(user, id, await show(user, id, twenty, forty, nuvix), "Zorvix 80");
      expect(["pair", "taken"]).toContain(after.question?.field);
    }, 60_000);
  });
});

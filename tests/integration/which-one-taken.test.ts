import { randomUUID } from "node:crypto";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine, toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState } from "@/lib/domain/report-chat";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, photosBlockingSubmit, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, undoMedicinePair } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The prescription says one product and the pack is another: "Which one did the patient take?" The report has the one
// that was taken with its own details. The dose of the prescribed one never stands with the pack, nor the batch of the
// pack with the prescribed one, and the reviewer can see what was left out.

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
/** Reports with a photo that was sent and is not read yet: the next one shown is that one. */
const waiting = new Set<string>();
async function show(user: User, id: string, ...photos: Photo[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const [kind, ...medicines] of photos) {
    if (!waiting.delete(id)) await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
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
async function start(details: Partial<CaseFormValues> = {}) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...details }));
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
type Update = { field: string; value: string; name: string; quote?: string };
/** A free answer, with what the AI makes of it. */
async function tell(user: User, id: string, view: View, content: string, updates: Update[]) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      updates: updates.map(({ field, value, name, quote }) => ({
        entity: "medicine",
        entityName: name,
        field,
        value,
        sourceText: quote ?? value,
        approximate: false,
        uncertain: false,
      })),
      roles: [],
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const after = await say(user, id, view, content);
  spy.mockRestore();
  return after;
}
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
/** Every medicine of the report with its dose, frequency, batch, expiry and maker. */
const report = async (user: User, id: string) => {
  const v = await values(user, id);
  return [
    ...v.suspectedMedicines.map((m) => [
      m.name,
      m.dose,
      m.frequency,
      m.batchLot,
      m.expiryDate.value,
      m.manufacturer,
      "suspected",
    ]),
    ...v.concomitantProducts.map((m) => [m.name, m.dose, m.frequency, "", "", "", "other"]),
  ].map((r) => r.join(" | "));
};
const told = (view: View) => [...view.summary.attention, ...view.summary.info].map((n) => n.message);
const about = (view: View) => told(view).filter((m) => /patient took|prescription|the pack/i.test(m));
const isAsked = (view: View) => view.question?.field === "taken";
const reviewerReads = async (user: User, id: string) =>
  (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message).join(" ");

const DOSE = { dose: "1 unit", frequency: "1-0-1" };
const LOT = { batchLot: "PK77001", expiryDate: "2027-08", manufacturer: "Sava" };
const [FORTY, EIGHTY, TWENTY] = ["40", "80", "20"].map((n) => `Telmisartan ${n} mg tablet`);
const RX: Photo = ["prescription", { name: FORTY, ...DOSE }];
const PACK: Photo = ["pack", { name: EIGHTY, ...LOT }];
const TAKEN_PACK = `${EIGHTY} |  |  | PK77001 | 2027-08 | Sava | suspected`;
const TAKEN_PRESCRIBED = `${FORTY} | 1 unit | 1-0-1 |  |  |  | suspected`;

describe.skipIf(!hasTestDb)("which one the patient took, when the prescription and the pack differ", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  describe.each([
    ["strength", FORTY, EIGHTY],
    ["form", "Diclofenac 50 mg tablet", "Diclofenac 50 mg capsule"],
    ["concentration", "Paracetamol 250 mg/5 mL suspension", "Paracetamol 50 mg/mL suspension"],
    ["salt", "Metoprolol tartrate 50 mg tablet", "Metoprolol succinate 50 mg tablet"],
    ["type", "Metformin 500 mg tablet", "Metformin XR 500 mg tablet"],
    ["strength of a brand", "Dolo 650 tablet", "Dolo 500 tablet"],
  ])("another %s", (_, prescribed, packed) => {
    it.each([
      ["prescription first", false],
      ["pack first", true],
    ])(
      "is asked once, and only what was taken is in the report: %s",
      async (_, packFirst) => {
        const photos: Photo[] = [
          ["prescription", { name: prescribed, ...DOSE }],
          ["pack", { name: packed, ...LOT }],
        ];
        const of = {
          prescribed: `${prescribed} | 1 unit | 1-0-1 |  |  |  | suspected`,
          packed: `${packed} |  |  | PK77001 | 2027-08 | Sava | suspected`,
        };
        for (const [said, rows, note] of [
          [
            packed,
            [of.packed],
            `The prescription says "${prescribed}" (1 unit, 1-0-1). The patient took "${packed}", so that is what the report has.`,
          ],
          [
            prescribed,
            [of.prescribed],
            `The photos also show a pack of "${packed}" (batch PK77001, expiry August 2027, Sava). The patient took "${prescribed}", so that pack is not in the report.`,
          ],
          ["BOTH", null, null],
          ["Not known", null, null],
        ] as const) {
          const { user, id } = await start();
          const view = await show(user, id, ...(packFirst ? [...photos].reverse() : photos));
          expect(view.question?.text).toBe(
            `The prescription says "${prescribed}", the pack "${packed}". Which one did the patient take?`,
          );
          expect(view.question?.options).toEqual({ [prescribed]: prescribed, [packed]: packed, BOTH: "Both" });
          // Until it is answered only one of them is in the report, with its own details, and that is told.
          expect([[of.prescribed], [of.packed]]).toContainEqual(await report(user, id));
          expect(about(view)).toContain(
            `The prescription says "${prescribed}", the pack "${packed}". Check which one the patient took.`,
          );

          let after = await say(user, id, view, said);
          expect(isAsked(after)).toBe(false);
          if (rows) {
            expect(await report(user, id)).toEqual(rows);
            expect(about(after)).toEqual([note]);
          } else {
            expect(after.question?.kind).toBe("suspect");
            after = await say(user, id, after, packed);
            expect(await report(user, id)).toEqual([of.packed, of.prescribed.replace("suspected", "other")]);
            expect(about(after)).toEqual(
              said === "BOTH"
                ? []
                : [
                    `The prescription says "${prescribed}", the pack "${packed}". It is not known which one the patient took. Both are in the report.`,
                  ],
            );
          }
          // Another photo of the same pack and of the same prescription asks nothing and changes nothing.
          const saved = await report(user, id);
          const again = await show(user, id, photos[1], photos[0]);
          expect(isAsked(again)).toBe(false);
          expect(await report(user, id)).toEqual(saved);
          expect(about(again)).toEqual(about(after));
        }
      },
      90_000,
    );
  });

  describe("an answer in the reporter's own words", () => {
    it.each([
      ["80", TAKEN_PACK],
      ["80 mg", TAKEN_PACK],
      ["The patient took the 80 mg one.", TAKEN_PACK],
      ["it was telmisartan 80 mg tablet", TAKEN_PACK],
      ["the pack", TAKEN_PACK],
      ["the one on the pack", TAKEN_PACK],
      ["second one", TAKEN_PACK],
      ["PK77001", TAKEN_PACK],
      ["40mg", TAKEN_PRESCRIBED],
      ["the prescribed one", TAKEN_PRESCRIBED],
      ["as prescribed", TAKEN_PRESCRIBED],
      ["1st", TAKEN_PRESCRIBED],
    ])("“%s” is understood without the AI", async (said, row) => {
      const { user, id } = await start();
      const view = await show(user, id, RX, PACK);
      const ai = vi.spyOn(provider, "generateWithFallback");
      const after = await say(user, id, view, said);
      expect(ai).not.toHaveBeenCalled();
      expect(await report(user, id)).toEqual([row]);
      expect(after.messages.at(-1)?.content).toMatch(/^Recorded: the patient took Telmisartan (?:40|80) mg tablet\./);
    });
    it.each(["both", "both of them", "He took both"])("“%s” enters both", async (said) => {
      const { user, id } = await start();
      const after = await say(user, id, await show(user, id, RX, PACK), said);
      expect(after.messages.at(-1)?.content).toMatch(/^Recorded: the patient took both\./);
      expect(Object.keys(after.question?.options ?? {}).sort()).toEqual([FORTY, EIGHTY]);
    });
    it.each(["same", "yes", "telmisartan", "60", "40 or 80", "not the 40"])(
      "“%s” does not say which: it is asked again and nothing changes",
      async (said) => {
        const { user, id } = await start();
        const view = await show(user, id, RX, PACK);
        const before = await values(user, id);
        const after = await say(user, id, view, said);
        expect(after.question?.key).toBe(view.question?.key);
        expect(await values(user, id)).toEqual(before);
      },
    );
  });

  it("is one question for a prescription and packs of two other strengths", async () => {
    const other: Photo = ["pack", { name: TWENTY, batchLot: "TW20002", expiryDate: "2028-01" }];
    for (const photos of [
      [RX, PACK, other],
      [other, RX, PACK],
      [PACK, other, RX],
    ])
      for (const [said, rows] of [
        [TWENTY, [`${TWENTY} |  |  | TW20002 | 2028-01 |  | suspected`]],
        [FORTY, [TAKEN_PRESCRIBED]],
        [EIGHTY, [TAKEN_PACK]],
      ] as const) {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        expect(isAsked(view)).toBe(true);
        expect(Object.keys(view.question!.options!)[0]).toBe(FORTY);
        expect(Object.keys(view.question!.options!).sort()).toEqual(["ALL", TWENTY, FORTY, EIGHTY]);
        expect(view.question!.options!.ALL).toBe("All of them");
        const after = await say(user, id, view, said);
        expect(isAsked(after)).toBe(false);
        expect(await report(user, id)).toEqual(rows);
        for (const name of [TWENTY, FORTY, EIGHTY].filter((n) => n !== said))
          expect(about(after).filter((m) => m.includes(`"${name}"`))).toHaveLength(1);
      }
  }, 90_000);

  describe("the pack of another brand than the prescribed one", () => {
    const prescription = (brand: string): Photo => [
      "prescription",
      { name: `Tab. ${brand}`, ...DOSE },
      { name: "Tab. Pantoprazole 40 mg", ...DOSE },
    ];
    const pack: Photo = ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg", ...LOT }];
    const both = [false, true];
    const typed = ["Crocin 650", "Crocin 500"].flatMap((brand) =>
      ["Crocin", brand, `Tab. ${brand}`].flatMap((said) => both.map((packFirst) => [brand, said, packFirst] as const)),
    );
    const until = async (brand: string, packFirst: boolean) => {
      const { user, id } = await start();
      const photos = [prescription(brand), pack];
      const view = await show(user, id, ...(packFirst ? photos.reverse() : photos));
      return { user, id, view };
    };
    const PANTOPRAZOLE = "Tab. Pantoprazole 40 mg | 1 unit | 1-0-1 |  |  |  | other";
    const TAKEN = /^Calpol 500 .*\) \|  \|  \| PK77001 \| 2027-08 \| Sava \| suspected$/;

    // "Calpol 650" too: the brand of the pack in another strength, which was prescribed and not taken.
    const sameBrand = ["Calpol 650", "Tab. Calpol 650"].flatMap((said) =>
      both.map((packFirst) => ["Calpol 650", said, packFirst] as const),
    );
    it.each([...typed.filter(([brand]) => brand === "Crocin 650"), ...sameBrand])(
      "is what was taken, also when the reporter names the prescribed brand after that answer: %s, said %s, pack first %s",
      async (brand, said, packFirst) => {
        const { user, id, view } = await until(brand, packFirst);
        expect(isAsked(view)).toBe(true);
        const after = await say(user, id, view, "Calpol 500");
        await tell(user, id, after, said, [{ field: "name", value: said, name: said }]);
        const [row, ...others] = await report(user, id);
        expect(row).toMatch(TAKEN);
        expect(others).toEqual([PANTOPRAZOLE]);
      },
      60_000,
    );

    // Decided by the owner on 29 December 2026: only a brand that nobody typed is joined with it without a question.
    it.each(typed.filter(([brand, said]) => brand === "Crocin 500" && said !== `Tab. ${brand}`))(
      "is asked about when the reporter types the prescribed brand: %s, said %s, pack first %s",
      async (brand, said, packFirst) => {
        for (const taken of ["Calpol 500", said]) {
          const { user, id, view } = await until(brand, packFirst);
          expect(isAsked(view)).toBe(false);
          expect(view.question?.text).toMatch(/suspected/);
          const asked = await tell(user, id, view, said, [{ field: "name", value: said, name: said }]);
          expect(asked.question?.text).toBe(
            `The report says "${said}", the pack "Calpol 500". Which one did the patient take?`,
          );
          const PRESCRIBED = "Tab. Crocin 500 | 1 unit | 1-0-1 |  |  |  | suspected";
          expect(await report(user, id)).toEqual([PRESCRIBED, PANTOPRAZOLE]);
          const after = await say(user, id, asked, taken);
          expect(isAsked(after)).toBe(false);
          expect(after.question?.kind).not.toBe("suspect");
          const [row, ...others] = await report(user, id);
          // The dose is the prescribed one's.
          if (taken === said) expect(row).toBe(PRESCRIBED);
          else expect(row).toMatch(TAKEN);
          expect(others).toEqual([PANTOPRAZOLE]);
        }
      },
      60_000,
    );

    it.each(both)(
      "is not asked about when the reporter presses the medicine as it was shown: %s",
      async (packFirst) => {
        const { user, id, view } = await until("Crocin 500", packFirst);
        const offered = Object.keys(view.question!.options!).find((name) => /Crocin/.test(name))!;
        const after = await say(user, id, view, offered);
        expect(after.question?.kind).not.toBe("suspect");
        expect(isAsked(after)).toBe(false);
        const [row, ...others] = await report(user, id);
        expect(row).toMatch(
          /^Tab\. Crocin 500 .*Calpol 500.* \| 1 unit \| 1-0-1 \| PK77001 \| 2027-08 \| Sava \| suspected$/,
        );
        expect(others).toEqual([PANTOPRAZOLE]);
      },
    );
  });

  describe("with three to choose from", () => {
    const three = async (said: string) => {
      const { user, id } = await start();
      const other: Photo = ["pack", { name: TWENTY, batchLot: "TW20002", expiryDate: "2028-01" }];
      const view = await show(user, id, RX, PACK, other);
      const before = await values(user, id);
      return { user, id, view, before, after: await say(user, id, view, said) };
    };
    it.each(["both", "BOTH", "both of them", "all two", "different", "80 mg?", "20 mg?", "the second?"])(
      "“%s” leaves it open, and nothing changes",
      async (said) => {
        const { user, id, view, before, after } = await three(said);
        expect(after.question?.key).toBe(view.question?.key);
        expect(await values(user, id)).toEqual(before);
      },
    );
    it.each(["all of them", "all three", "ALL"])("“%s” enters all of them", async (said) => {
      const { after } = await three(said);
      expect(after.messages.at(-1)?.content).toMatch(/^Recorded: the patient took all of them\./);
      expect(isAsked(after)).toBe(false);
    });
  });

  it("offers one product once, also when its two packs write it a little differently", async () => {
    for (const photos of [
      [
        ["pack", { name: "Telma 80", batchLot: "TA11111", expiryDate: "2027-08" }],
        ["pack", { name: "Telma 80 mg tablets", batchLot: "TB22222", expiryDate: "2028-01" }],
      ],
      [
        ["pack", { name: "Telma 80", batchLot: "TA11111", expiryDate: "2027-08" }],
        ["pack", { name: "Telma 80", composition: "Telmisartan Tablets IP 80 mg", batchLot: "TB22222" }],
      ],
    ] as Photo[][])
      for (const rxAt of [0, 1, 2]) {
        const { user, id } = await start();
        const all = [...photos];
        all.splice(rxAt, 0, ["prescription", { name: "T. Telma 40", ...DOSE }]);
        const view = await show(user, id, ...all);
        const options = Object.keys(view.question!.options!);
        expect([options.length, options[0]]).toEqual([3, "T. Telma 40"]);
        let after = await say(user, id, view, options[1]);
        expect((await report(user, id)).length).toBe(1);
        for (let n = 0; n < 12 && after.question && after.question.kind !== "pack"; n++)
          after = await say(user, id, after, "Not known");
        expect(after.question?.kind).toBe("pack");
        await say(user, id, after, "TB22222");
        const [row, ...more] = await report(user, id);
        expect(more).toEqual([]);
        expect(row).toMatch(/^Telma 80.* \|  \|  \| TB22222 \| /);
      }
  }, 90_000);

  it("does not ask once the reporter has entered the pack's medicine by hand", async () => {
    const { user, id } = await start();
    await show(user, id, RX, PACK);
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    v.suspectedMedicines.push({ ...emptySuspectedMedicine(), name: EIGHTY, dose: "2 tablets" });
    await saveDraft(user, id, c.lockVersion, v);
    // Both are in the report by the reporter's own hand, each with its own details: nothing is left to ask.
    expect(isAsked(await getReportChat(user, id))).toBe(false);
    expect(isAsked(await getReportChat(user, id))).toBe(false);
    const [prescribed, added, ...more] = await report(user, id);
    expect(more).toEqual([]);
    expect(prescribed).toBe(TAKEN_PRESCRIBED);
    expect(added).toMatch(/^Telmisartan 80 mg tablet \| 2 tablets \| /);
    expect(added.split(" | ").slice(3)).toEqual(TAKEN_PACK.split(" | ").slice(3));
  }, 60_000);

  it("names every pack when one of them is the prescribed one", async () => {
    const own: Photo = ["pack", { name: FORTY, batchLot: "FT40001", expiryDate: "2028-02" }];
    for (const photos of [
      [RX, own, PACK],
      [PACK, own, RX],
      [own, PACK, RX],
    ])
      for (const [said, row] of [
        [FORTY, `${FORTY} | 1 unit | 1-0-1 | FT40001 | 2028-02 |  | suspected`],
        [EIGHTY, TAKEN_PACK],
      ]) {
        const { user, id } = await start();
        const view = await show(user, id, ...photos);
        expect(view.question?.text).toBe(
          `The prescription says "${FORTY}", and the photos show packs of "${FORTY}" and "${EIGHTY}". Which one did the patient take?`,
        );
        await say(user, id, view, said);
        expect(await report(user, id)).toEqual([row]);
      }
  }, 90_000);

  describe("a name typed in the form, and the pack of another product", () => {
    const typed = (more: object = {}) =>
      start({ suspectedMedicines: [{ ...emptySuspectedMedicine(), name: FORTY, dose: "1 tablet", ...more }] });
    it("is asked too, and what the reporter typed stays with the medicine that was taken", async () => {
      const { user, id } = await typed({ actionTaken: "DRUG_WITHDRAWN" });
      const view = await show(user, id, PACK);
      expect(view.question?.text).toBe(
        `The report says "${FORTY}", the pack "${EIGHTY}". Which one did the patient take?`,
      );
      expect(await report(user, id)).toEqual([`${FORTY} | 1 tablet |  |  |  |  | suspected`]);
      const after = await say(user, id, view, EIGHTY);
      expect(await report(user, id)).toEqual([`${EIGHTY} | 1 tablet |  | PK77001 | 2027-08 | Sava | suspected`]);
      expect((await values(user, id)).suspectedMedicines[0].actionTaken).toBe("DRUG_WITHDRAWN");
      expect(about(after)).toEqual([
        `The report said "${FORTY}". The patient took "${EIGHTY}", so that is what the report has.`,
      ]);
    });
    it("keeps the entry as typed when that one was taken", async () => {
      const { user, id } = await typed({ batchLot: "HAND123" });
      const view = await show(user, id, PACK);
      await say(user, id, view, FORTY);
      expect(await report(user, id)).toEqual([`${FORTY} | 1 tablet |  | HAND123 |  |  | suspected`]);
    });
    it("is not asked when the pack is of what the reporter corrected the name to", async () => {
      const { user, id } = await start();
      await show(user, id, RX);
      const { c } = await loadCase(user, id);
      const v = toFormValues(c);
      v.suspectedMedicines[0].name = EIGHTY;
      await saveDraft(user, id, c.lockVersion, v);
      const view = await show(user, id, PACK);
      expect(isAsked(view)).toBe(false);
      expect(await report(user, id)).toEqual([`${EIGHTY} | 1 unit | 1-0-1 | PK77001 | 2027-08 | Sava | suspected`]);
    });
  });

  describe("a brand that was typed, and the pack of another brand with the same contents", () => {
    const CALPOL: Photo = ["pack", { name: "Calpol 500", ...LOT }];
    const CROCIN: Photo = [
      "pack",
      { name: "Crocin 500", batchLot: "KR40404", expiryDate: "2028-04", manufacturer: "Orla" },
    ];
    const QUESTION = `The report says "Crocin 500", the pack "Calpol 500". Which one did the patient take?`;
    const TYPED = "Crocin 500 |  |  |  |  |  | suspected";
    const PACKED = "Calpol 500 |  |  | PK77001 | 2027-08 | Sava | suspected";
    const inForm = (name = "Crocin 500") => start({ suspectedMedicines: [{ ...emptySuspectedMedicine(), name }] });
    const untilSuspect = async (user: User, id: string, view: View) => {
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      expect(view.question?.kind).toBe("suspect");
      return view;
    };
    const ways: [string, () => Promise<{ user: User; id: string; view: View }>][] = [
      [
        "in the form",
        async () => {
          const { user, id } = await inForm();
          return { user, id, view: await show(user, id, CALPOL) };
        },
      ],
      [
        "in the chat before the photo",
        async () => {
          const { user, id } = await start();
          await say(user, id, await untilSuspect(user, id, await getReportChat(user, id)), "Crocin 500");
          return { user, id, view: await show(user, id, CALPOL) };
        },
      ],
      [
        "in the chat after the photo",
        async () => {
          const { user, id } = await start();
          let view = await show(user, id, CALPOL);
          for (let i = 0; view.question && i < 20; i++) view = await say(user, id, view, "Not known");
          return { user, id, view: await say(user, id, view, "Crocin 500") };
        },
      ],
    ];

    it.each(ways)("asks which one was taken, and the typed one has nothing of the pack: %s", async (way, typed) => {
      const { user, id, view } = await typed();
      expect(view.question?.text).toBe(QUESTION);
      expect(Object.values(view.question?.options ?? {})).toEqual(["Crocin 500", "Calpol 500", "Both"]);
      // With the pack in the report already, the typed one waits for the answer.
      expect(await report(user, id)).toEqual([way === "in the chat after the photo" ? PACKED : TYPED]);
      const again = await getReportChat(user, id);
      expect(again.question?.text).toBe(QUESTION);
      expect(told(again).join(" ")).not.toContain("recognised as the same medicine");
    });

    it.each(
      ways.flatMap(([way, typed]) => ["Calpol 500", "calpol", "the pack"].map((said) => [way, said, typed] as const)),
    )("has the pack with its own details once that was taken: %s, “%s”", async (_, said, typed) => {
      const { user, id, view } = await typed();
      const after = await say(user, id, view, said);
      expect(isAsked(after)).toBe(false);
      expect(await report(user, id)).toEqual([PACKED]);
      expect(told(after)).toContain(
        `The report said "Crocin 500". The patient took "Calpol 500", so that is what the report has.`,
      );
      // Named again, the one that was not taken does not come back.
      await tell(user, id, after, "The rash came after the Crocin", [
        { name: "Crocin", field: "name", value: "Crocin" },
      ]);
      expect(await report(user, id)).toEqual([PACKED]);
    });

    it.each(
      ways.flatMap(([way, typed]) =>
        ["Crocin 500", "crocin", "the one I typed"].map((said) => [way, said, typed] as const),
      ),
    )("keeps nothing of the pack when the typed one was taken: %s, “%s”", async (_, said, typed) => {
      const { user, id, view } = await typed();
      const after = await say(user, id, view, said);
      expect(isAsked(after)).toBe(false);
      expect(await report(user, id)).toEqual([TYPED]);
      expect(JSON.stringify(await values(user, id))).not.toMatch(/PK77001|2027-08|Sava/);
      expect(told(after).join(" ")).toContain(`The photos also show a pack of "Calpol 500" (batch PK77001`);
    });

    it.each(ways)("enters both when both were taken: %s", async (way, typed) => {
      const { user, id, view } = await typed();
      const after = await say(user, id, view, "both");
      if (way === "in the chat after the photo") {
        // Which of the two is suspected is asked before the typed one gets its place.
        expect(after.question?.kind).toBe("suspect");
        await say(user, id, after, "Crocin 500");
      }
      expect(await report(user, id)).toEqual([TYPED, "Calpol 500 |  |  |  |  |  | other"]);
    });

    it.each(ways)("asks again after an undo, and the other answer has its full effect: %s", async (_, typed) => {
      const { user, id, view } = await typed();
      const { undoPair, revision, lockVersion } = await say(user, id, view, "Calpol 500");
      await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
      const undone = await getReportChat(user, id);
      expect(undone.question?.text).toBe(QUESTION);
      await say(user, id, undone, "Crocin 500");
      expect(await report(user, id)).toEqual([TYPED]);
    });

    it("tells the reviewer of the pack that was not taken, also when both had an entry before the answer", async () => {
      const { user, id } = await start();
      await show(user, id, ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg" }]);
      const { c } = await loadCase(user, id);
      const form = toFormValues(c);
      form.suspectedMedicines.push({ ...emptySuspectedMedicine(), name: "Crocin 500" });
      await saveDraft(user, id, c.lockVersion, form);
      const view = await show(user, id, ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }]);
      expect(view.question?.text).toBe(QUESTION);
      const after = await say(user, id, view, "Crocin 500");
      expect(await report(user, id)).toEqual([TYPED]);
      expect(told(after).join(" ")).toContain(`The photos also show a pack of "Calpol 500" (batch PK77001`);
      expect(told(after).join(" ")).not.toContain("recognised as the same medicine");
    });

    it("asks too when the app does not know the brand on the pack, and its label says what is in it", async () => {
      const { user, id } = await inForm();
      const pack = { name: "Zorvix 500", composition: "Paracetamol Tablets IP 500 mg", ...LOT };
      const view = await show(user, id, ["pack", pack]);
      expect(view.question?.text).toBe(
        `The report says "Crocin 500", the pack "Zorvix 500". Which one did the patient take?`,
      );
      expect(await report(user, id)).toEqual([TYPED]);
    });

    it.each([
      ["front, back", [0, 1]],
      ["back, front", [1, 0]],
    ])("a side with only the contents goes with the other brand, never with the typed one: %s", async (_, order) => {
      const sides: Photo[] = [
        ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg" }],
        ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }],
      ];
      const { user, id } = await inForm();
      const view = await show(user, id, ...order.map((i) => sides[i]));
      expect(view.question?.text).toBe(QUESTION);
      expect(await report(user, id)).toEqual([TYPED]);
      await say(user, id, view, "Crocin 500");
      expect(await report(user, id)).toEqual([TYPED]);
      expect(JSON.stringify(await values(user, id))).not.toMatch(/PK77001|2027-08|Sava/);
    });

    it.each([
      [0, 1],
      [1, 0],
    ])("has every detail of the pack that was taken, side %i first", async (...order) => {
      const sides: Photo[] = [
        ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg" }],
        ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }],
      ];
      const { user, id } = await inForm();
      const after = await say(user, id, await show(user, id, ...order.map((i) => sides[i])), "Calpol 500");
      expect(isAsked(after)).toBe(false);
      const [row, ...others] = await report(user, id);
      expect(others).toEqual([]);
      expect(row).toMatch(/^Calpol 500\b.*\| PK77001 \| 2027-08 \| Sava \| suspected$/);
      // The batch number on the side without the brand is no other pack's: the report can be sent.
      expect(await photosBlockingSubmit(db, id)).toEqual([]);
    });

    it.each([
      [0, 1],
      [1, 0],
    ])("is called by the brand on its front with nothing typed, side %i first", async (...order) => {
      const sides: Photo[] = [
        ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg" }],
        ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }],
      ];
      const { user, id } = await start();
      await show(user, id, ...order.map((i) => sides[i]));
      const [row, ...others] = await report(user, id);
      expect(others).toEqual([]);
      expect(row).toMatch(/^Calpol 500\b.*\| PK77001 \| 2027-08 \| Sava \| suspected$/);
      // The batch number on the side without the brand is no other pack's: the report can be sent.
      expect(await photosBlockingSubmit(db, id)).toEqual([]);
    });

    describe("typed in the chat, with the side that names only the contents photographed first", () => {
      const BACK: Photo = ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }];
      const FRONT: Photo = ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg" }];
      const WAYS = ["TBF", "TFB", "BTF", "FTB", "BFT", "FBT"];
      const UNKNOWN = "It is not known which one the patient took.";
      const NAMED = [{ name: "Crocin 500", field: "name", value: "Crocin 500" }];
      /** Typed before the photos, between them or after them. */
      async function sidesOf(way: string) {
        const { user, id } = await start();
        let view = await getReportChat(user, id);
        for (const [i, step] of [...way].entries()) {
          if (step !== "T") view = await show(user, id, step === "B" ? BACK : FRONT);
          else if (i) view = await tell(user, id, view, "The patient took Crocin 500", NAMED);
          else view = await say(user, id, await untilSuspect(user, id, view), "Crocin 500");
        }
        return { user, id, view };
      }
      /** With the pack in the report before the name was typed, which of the two is suspected is asked too. */
      const answer = async (user: User, id: string, view: View, content: string) => {
        const after = await say(user, id, view, content);
        return after.question?.kind === "suspect" ? say(user, id, after, "Crocin 500") : after;
      };

      it.each(WAYS)("is asked with the brand on the front: %s", async (way) => {
        const { user, id, view } = await sidesOf(way);
        expect(view.question?.text).toMatch(/^The report says "Crocin 500", the pack "Calpol 500\b/);
        const [typed, pack] = Object.values(view.question?.options ?? {});
        expect(typed).toBe("Crocin 500");
        expect(pack).toMatch(/^Calpol 500\b/);
        expect(told(view).filter((m) => m.includes('"Crocin 500"') && m.includes("the same medicine"))).toEqual([]);
        // With the front in the report before the name was typed, the typed one waits for the answer.
        const [row, ...others] = await report(user, id);
        expect(others).toEqual([]);
        expect(row).toMatch(
          way.indexOf("F") < way.indexOf("T") ? /^Calpol 500\b/ : /^Crocin 500 \|.*\|  \|  \|  \| suspected$/,
        );
      });

      it.each(WAYS)("has both when both were taken: %s", async (way) => {
        const { user, id, view } = await sidesOf(way);
        await answer(user, id, view, "BOTH");
        for (let i = 0; i < 2; i++) {
          const [row, other, ...more] = await report(user, id);
          expect(more).toEqual([]);
          expect(row).toMatch(/^Crocin 500 \|.*\|  \|  \|  \| suspected$/);
          expect(other).toMatch(/^Calpol 500\b/);
          const next = await getReportChat(user, id);
          if (next.question?.field === "actionTaken") await say(user, id, next, "DRUG_WITHDRAWN");
        }
      });

      it.each(WAYS)("tells both roles that it is not known which one was taken: %s", async (way) => {
        const { user, id, view } = await sidesOf(way);
        await answer(user, id, view, "not known");
        const after = await getReportChat(user, id);
        expect(told(after).join(" ")).toContain(UNKNOWN);
        expect(await reviewerReads(user, id)).toContain(UNKNOWN);
        expect((await report(user, id)).map((r) => r.split(/ [|(]/)[0])).toEqual(["Crocin 500", "Calpol 500"]);
      });

      it.each(WAYS)("has only what was taken: %s", async (way) => {
        const typed = await sidesOf(way);
        await say(typed.user, typed.id, typed.view, "Crocin 500");
        expect(await report(typed.user, typed.id)).toEqual([TYPED]);
        expect(await reviewerReads(typed.user, typed.id)).toContain("Calpol 500");
        const packed = await sidesOf(way);
        await say(packed.user, packed.id, packed.view, "Calpol 500");
        const [row, ...others] = await report(packed.user, packed.id);
        expect(others).toEqual([]);
        expect(row).toMatch(/^Calpol 500\b.*\| PK77001 \| 2027-08 \| Sava \| suspected$/);
        expect(await reviewerReads(packed.user, packed.id)).toContain(`The report said "Crocin 500"`);
      });
    });

    // T is the answer in the chat, P the pack, X a paper that prescribes nothing and names the typed brand too.
    describe("typed in the chat, with a paper that has it too", () => {
      // Decided by the owner on 29 December 2026: a brand that is typed and prescribed is asked about too.
      const PAPERS = ["LAB_REPORT", "CLINICAL_NOTE", "DISCHARGE_SUMMARY", "OTHER", "prescription"] as const;
      const ORDERS = ["TPX", "TXP", "PTX", "PXT", "XTP", "XPT"];
      /** Everything in this order; an "A" is this answer to the question which one was taken. */
      async function inOrder(order: string, paper: Photo, reply = "", typed = "Crocin 500", pack = CALPOL) {
        const { user, id } = await start();
        let view = await getReportChat(user, id);
        for (const step of order) {
          if (step === "P") view = await show(user, id, pack);
          else if (step === "X") view = await show(user, id, paper);
          else if (step === "T")
            view = await tell(user, id, view, `The patient took ${typed}`, [
              { name: typed, field: "name", value: typed },
            ]);
          else {
            expect(isAsked(view)).toBe(true);
            view = await say(user, id, view, reply);
            if (view.question?.kind === "suspect") view = await say(user, id, view, typed);
          }
        }
        return { user, id, view };
      }

      it.each(PAPERS.flatMap((paper) => ORDERS.map((order) => [paper, order] as const)))(
        "is asked about: %s, %s",
        async (paper, order) => {
          const { user, id, view } = await inOrder(order, [paper, { name: "Crocin 500" }]);
          for (const now of [view, await getReportChat(user, id)]) {
            expect(now.question?.text).toBe(QUESTION);
            expect(Object.values(now.question?.options ?? {}).slice(0, 2)).toEqual(["Crocin 500", "Calpol 500"]);
            expect(told(now).join(" ")).not.toMatch(/as on the prescription|recognised as the same medicine/);
          }
          const [row, ...others] = await report(user, id);
          expect(others).toEqual([]);
          expect([TYPED, PACKED]).toContain(row);
        },
      );

      it.each(ORDERS)("is asked about when the brand was typed without its strength: %s", async (order) => {
        const { view } = await inOrder(order, ["LAB_REPORT", { name: "Crocin 500" }], "", "Crocin");
        expect(view.question?.text).toMatch(/^The report says "Crocin(?: 500)?", the pack "Calpol 500"\. Which one/);
      });

      describe("the name typed alone, when the paper has put it into the report already", () => {
        const bare = async (paper: Photo, typed = "Crocin 500") => {
          const { user, id } = await start();
          const shown = await show(user, id, paper);
          return { user, id, shown, view: await say(user, id, shown, typed) };
        };

        it.each(
          PAPERS.flatMap((paper) => ["Crocin 500", "crocin 500.", "Crocin"].map((typed) => [paper, typed] as const)),
        )("is asked about: %s, %s", async (paper, typed) => {
          const { user, id, view } = await bare([paper, { name: "Crocin 500" }], typed);
          expect(view.messages.at(-1)?.content).not.toMatch(/No report detail/);
          expect(await report(user, id)).toEqual([TYPED]);
          expect((await show(user, id, CALPOL)).question?.text).toBe(QUESTION);
        });

        it("changes nothing else, and the open question stays", async () => {
          const { user, id, shown, view } = await bare(["LAB_REPORT", { name: "Crocin 500", ...DOSE }]);
          expect(view.question?.key).toBe(shown.question?.key);
          expect(await report(user, id)).toEqual(["Crocin 500 | 1 unit | 1-0-1 |  |  |  | suspected"]);
        });

        it("is not asked which pack when it was photographed first, and another brand after it", async () => {
          const { user, id } = await bare(CALPOL, "Calpol 500");
          const view = await show(user, id, [
            "pack",
            { name: "Crocin 500", batchLot: "CR10001", expiryDate: "2029-01" },
          ]);
          expect(view.question?.kind).not.toBe("pack");
          expect(isAsked(view)).toBe(false);
          expect(await report(user, id)).toEqual([PACKED]);
          expect(told(view).join(" ")).toMatch(/Crocin 500/);
        });

        it("keeps the name of a pack that has more in it", async () => {
          const { user, id } = await bare(
            ["pack", { ...CALPOL[1], composition: "Paracetamol Tablets IP 500 mg" }],
            "Calpol 500",
          );
          expect((await report(user, id)).join()).toMatch(/^Calpol 500 \(Paracetamol Tablets IP 500 mg\) \|/);
        });
      });

      it.each(["Crocin 500 mg", "Tab. Crocin 500", "Crocin"])(
        "is asked about when the paper has it in other words: %s",
        async (name) => {
          for (const order of ["PTX", "PXT"]) {
            const { view } = await inOrder(order, ["DISCHARGE_SUMMARY", { name }]);
            expect(view.question?.text, order).toBe(QUESTION);
          }
        },
      );

      it("is asked about when the app knows both brands only from this report", async () => {
        const box = { composition: "Telmisartan Tablets IP 40 mg", batchLot: "VP20002", expiryDate: "2028-02" };
        const velpran: Photo = ["pack", { name: "Velpran 40", ...box }];
        const zorvix: Photo = ["LAB_REPORT", { name: "Zorvix 40", composition: "Telmisartan 40 mg" }];
        for (const order of ["PXT", "PTX"]) {
          const { user, id, view } = await inOrder(order, zorvix, "", "Zorvix 40", velpran);
          expect((await report(user, id)).join(), order).not.toMatch(/Zorvix.*VP20002/);
          if (isAsked(view)) expect(Object.values(view.question!.options!)[0], order).toBe("Zorvix 40");
        }
      });

      it.each(
        (["LAB_REPORT", "prescription"] as const).flatMap((paper) =>
          ["PTAX", "TPAX", "PXTA", "XTPA"].flatMap((order) =>
            ["Crocin 500", "Calpol 500", "BOTH", "not known"].map((reply) => [paper, order, reply] as const),
          ),
        ),
      )("keeps the answer: %s, %s, %s", async (paper, order, reply) => {
        const { user, id, view } = await inOrder(order, [paper, { name: "Crocin 500" }], reply);
        expect(isAsked(view)).toBe(false);
        for (let i = 0; i < 2; i++) {
          const rows = await report(user, id);
          const names = rows.map((r) => r.split(/ [|(]/)[0]).sort();
          expect(names).toEqual(/^C/.test(reply) ? [reply] : ["Calpol 500", "Crocin 500"]);
          for (const row of rows) if (row.startsWith("Crocin")) expect(row).not.toMatch(/PK77001|2027|Sava|Calpol/);
          expect(isAsked(await getReportChat(user, id))).toBe(false);
        }
      });

      it.each([
        ["LAB_REPORT", "a document that was uploaded"],
        ["prescription", "the prescription"],
      ])("says where the name is from: %s", async (kind, from) => {
        const { view } = await inOrder("PX", [kind as Photo[0], { name: "Crocin 500" }]);
        expect(told(view).join(" ")).toContain(`Named as on ${from}, with the details from the pack photos`);
      });

      it.each(["PX", "XP"])("is joined without a question when it is only prescribed: %s", async (order) => {
        const { user, id, view } = await inOrder(order, ["prescription", { name: "Crocin 500" }]);
        expect(isAsked(view)).toBe(false);
        expect(await report(user, id)).toEqual([
          "Crocin 500 (Calpol 500) |  |  | PK77001 | 2027-08 | Sava | suspected",
        ]);
      });

      it.each(ORDERS)("is not asked about when only what is in it was typed: %s", async (order) => {
        const rx: Photo = ["prescription", { name: "Crocin 500" }];
        const { user, id, view } = await inOrder(order, rx, "", "Paracetamol 500 mg");
        expect(isAsked(view)).toBe(false);
        const [row, ...others] = await report(user, id);
        expect(others).toEqual([]);
        expect(row).toMatch(/PK77001 \| 2027-08 \| Sava/);
      });

      it.each(ORDERS)("is asked about with a dose on the prescription, which is not lost: %s", async (order) => {
        const rx: Photo = ["prescription", { name: "Crocin 500", ...DOSE }];
        const { user, id, view } = await inOrder(order, rx);
        expect(view.question?.text).toBe(QUESTION);
        const after = await say(user, id, view, "Crocin 500");
        if (after.question?.kind === "suspect") await say(user, id, after, "Crocin 500");
        expect(await report(user, id)).toEqual(["Crocin 500 | 1 unit | 1-0-1 |  |  |  | suspected"]);
      });

      it.each(ORDERS)("gives the pack that was taken nothing of the prescribed one: %s", async (order) => {
        const { user, id, view } = await inOrder(order, ["prescription", { name: "Crocin 500", ...DOSE }]);
        const after = await say(user, id, view, "Calpol 500");
        if (after.question?.kind === "suspect") await say(user, id, after, "Calpol 500");
        expect(await report(user, id)).toEqual([PACKED]);
        expect(await reviewerReads(user, id)).toContain(`The report said "Crocin 500" (1 unit, 1-0-1).`);
      });

      // Typed last, it is the answer to that question.
      const TYPED_BEFORE = ORDERS.filter((order) => !order.endsWith("T"));
      it.each(PAPERS.flatMap((paper) => TYPED_BEFORE.map((order) => [paper, order] as const)))(
        "is asked about with a pack of the same brand in another strength, as before: %s, %s",
        async (paper, order) => {
          const { user, id, view } = await inOrder(order, [paper, { name: "Calpol 650" }], "", "Calpol 650");
          expect(view.question?.text).toMatch(/ says "Calpol 650", the pack "Calpol 500"\. Which one/);
          let now = view;
          if (paper !== "prescription") {
            now = await say(user, id, view, "the prescribed one");
            expect(now.question?.key).toBe(view.question?.key);
          }
          now = await say(user, id, now, "Calpol 500");
          expect(isAsked(now)).toBe(false);
          expect(now.question?.kind).not.toBe("suspect");
          expect(await report(user, id)).toEqual([PACKED]);
        },
      );

      it("leaves one medicine when the pack is another form of what was typed and prescribed", async () => {
        const [tablet, capsule] = ["Diclofenac 50 mg tablet", "Diclofenac 50 mg capsule"];
        const { user, id, view } = await inOrder("PTX", ["prescription", { name: tablet }], "", tablet, [
          "pack",
          { name: capsule, ...LOT },
        ]);
        expect(isAsked(view)).toBe(true);
        const after = await say(user, id, view, capsule);
        if (isAsked(after)) await say(user, id, after, capsule);
        expect(await report(user, id)).toEqual([`${capsule} |  |  | PK77001 | 2027-08 | Sava | suspected`]);
      });

      it.each(ORDERS.flatMap((order) => ["Crocin 500", "Calpol 500"].map((first) => [order, first] as const)))(
        "asks again after an undo, and the other answer has its full effect: %s, %s",
        async (order, first) => {
          const rows: Record<string, string> = {
            "Crocin 500": "Crocin 500 | 1 unit | 1-0-1 |  |  |  | suspected",
            "Calpol 500": PACKED,
          };
          const { user, id, view } = await inOrder(order, ["prescription", { name: "Crocin 500", ...DOSE }]);
          const before = await report(user, id);
          const { undoPair, lockVersion, revision } = await say(user, id, view, first);
          await undoMedicinePair(user, id, { id: undoPair!.id, lockVersion, revision });
          const again = await getReportChat(user, id);
          expect(again.question?.text).toBe(QUESTION);
          expect(await report(user, id)).toEqual(before);
          const second = first === "Crocin 500" ? "Calpol 500" : "Crocin 500";
          const after = await say(user, id, again, second);
          if (after.question?.kind === "suspect") await say(user, id, after, second);
          expect(isAsked(await getReportChat(user, id))).toBe(false);
          expect(await report(user, id)).toEqual([rows[second]]);
        },
      );

      describe("and the paper has the brand in another strength", () => {
        const SIDES: Photo[] = [CALPOL, ["pack", { ...CALPOL[1], composition: "Paracetamol Tablets IP 500 mg" }]];
        const PAPER = (paper: Photo[0]): Photo => [paper, { name: "Crocin 650" }];
        /** The suspected medicines of the report as the reviewer approved it. */
        const approved = async (user: User, id: string) => {
          await submitCase(user, id, { lockVersion: (await loadCase(user, id)).c.lockVersion, declaration: true });
          const reviewer = await userFor("hod@demo.test");
          await claimCase(reviewer, id);
          for (const item of Object.values(ChecklistItemKey))
            await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
          const { versionNo } = await approveCase(reviewer, id, 1);
          const { snapshot } = await db.caseVersion.findFirstOrThrow({ where: { caseId: id, versionNo } });
          return (snapshot as unknown as { suspectedMedicines: { name: string; batchLot: string | null }[] })
            .suspectedMedicines;
        };

        it.each(PAPERS.flatMap((paper) => ORDERS.map((order) => [paper, order] as const)))(
          "is asked about with the typed name, and nothing is called prescribed that is not: %s, %s",
          async (paper, order) => {
            for (const pack of SIDES) {
              const { user, id, view } = await inOrder(order, PAPER(paper), "", "Crocin 500", pack);
              for (const now of [view, await getReportChat(user, id)]) {
                expect(now.question?.text).toBe(QUESTION);
                const offered = Object.values(now.question!.options!);
                expect(offered[0]).toBe("Crocin 500");
                expect(offered[1]).toMatch(/^Calpol 500/);
                if (paper !== "prescription") expect(told(now).join(" ")).not.toMatch(/prescri/i);
              }
              const before = await report(user, id);
              const refused = await say(user, id, view, "the prescribed one");
              expect(refused.question?.key).toBe(view.question?.key);
              expect(await report(user, id)).toEqual(before);
            }
          },
          60_000,
        );

        it.each(
          PAPERS.flatMap((paper) =>
            ORDERS.flatMap((order) => ["Crocin 500", "Calpol 500"].map((taken) => [paper, order, taken] as const)),
          ),
        )("has what was taken as the only suspected one: %s, %s, %s", async (paper, order, taken) => {
          const { user, id, view } = await inOrder(order, PAPER(paper));
          let now = await say(user, id, view, taken);
          if (now.question?.kind === "suspect") now = await say(user, id, now, taken);
          expect(now.question?.kind).not.toBe("suspect");
          expect(isAsked(now)).toBe(false);
          const rows = await report(user, id);
          expect(rows.filter((row) => row.endsWith("suspected"))).toEqual([taken === "Calpol 500" ? PACKED : TYPED]);
          for (const row of rows) if (!row.endsWith("suspected")) expect(row).toMatch(/^Crocin 650 /);
        });

        it.each(PAPERS.flatMap((paper) => ORDERS.map((order) => [paper, order] as const)))(
          "never has the strength that only the paper shows as the suspected one, also when nobody answers: %s, %s",
          async (paper, order) => {
            const shown: Photo = [paper, { name: "Crocin 650", ...DOSE }];
            // With the pack before the typed name, the pack was the only medicine there was.
            const presumed = order.startsWith("P") ? PACKED : TYPED;
            const { user, id, view } = await inOrder(order, shown);
            for (const now of [view, await getReportChat(user, id)]) {
              expect(now.question?.text).toBe(QUESTION);
              expect(told(now).join(" ")).toMatch(/Check which one the patient took/);
              // Its dose and its strength stay with it.
              const [suspected, ...others] = await report(user, id);
              expect(suspected).toBe(presumed);
              for (const row of others) expect(row).toBe("Crocin 650 | 1 unit | 1-0-1 |  |  |  | other");
            }
            expect(await reviewerReads(user, id)).toMatch(/Check which one the patient took/);
            const medicines = await approved(user, id);
            expect(medicines.map((m) => m.name)).toEqual([presumed.split(" | ")[0]]);
          },
        );

        it.each(["both", "not known"].flatMap((reply) => ["XTP", "XPT"].map((order) => [reply, order] as const)))(
          "keeps the typed one as the presumed one after the answer %s: %s",
          async (reply, order) => {
            for (const paper of ["LAB_REPORT", "prescription"] as const) {
              const { user, id, view } = await inOrder(order, PAPER(paper));
              const now = await say(user, id, view, reply);
              expect(isAsked(now)).toBe(false);
              expect((await report(user, id)).filter((row) => row.endsWith("suspected"))).toEqual([TYPED]);
            }
          },
        );

        it.each(["both", "not known"].flatMap((reply) => ["XTP", "XPT"].map((order) => [reply, order] as const)))(
          "says that nobody confirmed it after the answer %s: %s",
          async (reply, order) => {
            const { user, id, view } = await inOrder(order, PAPER("LAB_REPORT"));
            const now = await say(user, id, view, reply);
            expect(told(now).join(" ")).toMatch(
              /Crocin 500 was entered as the suspected medicine, but this is not confirmed/,
            );
            if (reply === "not known")
              expect(await reviewerReads(user, id)).toMatch(/It is not known which one the patient took/);
          },
        );

        // N is "not known" to the question asked next, such as what was done with the medicine of the paper.
        it.each(
          PAPERS.flatMap((paper) => ["XNPT", "XNTP", "XNNPT", "XNNTP", "XNT"].map((order) => [paper, order] as const)),
        )('counts "not known" as nothing said about the medicine of the paper: %s, %s', async (paper, order) => {
          const { user, id } = await start();
          let view = await getReportChat(user, id);
          for (const step of order)
            if (step === "X") {
              view = await show(user, id, PAPER(paper));
              expect(view.question?.field).toBe("actionTaken");
            } else if (step === "P") view = await show(user, id, CALPOL);
            else if (step === "N") view = await say(user, id, view, "not known");
            else
              view = await tell(user, id, view, "The patient took Crocin 500", [
                { name: "Crocin 500", field: "name", value: "Crocin 500" },
              ]);
          expect(view.question?.text).toBe(
            order === "XNT" ? 'Are "Crocin 650" and "Crocin 500" the same medicine?' : QUESTION,
          );
          expect((await report(user, id)).filter((row) => row.endsWith("suspected"))).toEqual([TYPED]);
          // What is not known about the one is not said of the other.
          expect((await values(user, id)).suspectedMedicines.map((m) => [m.actionTaken, m.unknownFields])).toEqual([
            ["", []],
          ]);
          expect(await reviewerReads(user, id)).toMatch(
            order === "XNT" ? /Crocin 650 is not in the report yet/ : /Check which one the patient took/,
          );
          expect((await approved(user, id)).map((m) => m.name)).toEqual(["Crocin 500"]);
        });

        it.each([
          "He took Crocin 500.",
          "The patient was given Crocin 500",
          // With a dose too: it is said of that strength, and not an answer about the one that was asked for.
          "Crocin 500 twice daily",
          "The patient took Crocin 500 twice daily for fever",
        ])("tells a medicine from a dose when the dose was asked for: %s", async (words) => {
          const { user, id } = await start();
          let view = await show(user, id, PAPER("LAB_REPORT"));
          view = await say(user, id, view, "not known");
          expect(view.question?.field).toBe("details");
          view = await tell(user, id, view, words, [{ name: "Crocin 500", field: "name", value: "Crocin 500" }]);
          expect(view.question?.field).toBe("pair");
        });

        it.each(["dose", "batchLot"] as const)("never loses what was typed for it in the form: %s", async (field) => {
          const { user, id } = await start();
          let view = await show(user, id, PAPER("LAB_REPORT"));
          const before = await values(user, id);
          const typed = { ...before.suspectedMedicines[0], [field]: "HB 123" };
          await saveDraft(user, id, (await loadCase(user, id)).c.lockVersion, {
            ...before,
            suspectedMedicines: [typed],
          });
          view = await getReportChat(user, id);
          view = await tell(user, id, view, "The patient took Crocin 500", [
            { name: "Crocin 500", field: "name", value: "Crocin 500" },
          ]);
          view = await show(user, id, CALPOL);
          expect(view.question?.text).toBe(QUESTION);
          expect((await report(user, id)).filter((row) => row.includes("HB 123"))).toHaveLength(1);
          expect((await report(user, id)).find((row) => row.includes("HB 123"))).toMatch(/^Crocin 650 /);
        });

        // Y is another medicine: on a paper of its own, or typed.
        const MORE = ["YXTP", "XYTP", "XTYP", "XTPY", "YXPT", "XPTY", "TYXP", "PYTX"];
        it.each(
          ["paper", "typed"].flatMap((how) =>
            // While a choice is open, another medicine that is typed is not taken: "Choose one of the options shown."
            MORE.filter((order) => how === "paper" || !/T.*Y/.test(order) || order.startsWith("T")).flatMap((order) =>
              ["Crocin 500", "Calpol 500"].map((taken) => [how, order, taken] as const),
            ),
          ),
        )("offers the typed name also with another medicine in the report: %s, %s, %s", async (how, order, taken) => {
          const { user, id } = await start();
          let view = await getReportChat(user, id);
          const Y = "Pantoprazole 40 mg tablet";
          for (const step of order)
            if (step === "P") view = await show(user, id, CALPOL);
            else if (step === "X") view = await show(user, id, PAPER("LAB_REPORT"));
            else if (step === "Y" && how === "paper") view = await show(user, id, ["LAB_REPORT", { name: Y }]);
            else {
              const name = step === "T" ? "Crocin 500" : Y;
              const words = step === "T" ? `The patient took ${name}` : `The patient also takes ${name}`;
              view = await tell(user, id, view, words, [{ name, field: "name", value: name }]);
            }
          expect(view.question?.text).toBe(QUESTION);
          expect(Object.values(view.question!.options!).slice(0, 2)).toEqual(["Crocin 500", "Calpol 500"]);
          for (const row of await report(user, id))
            if (row.endsWith("suspected")) expect(row).not.toMatch(/^Crocin 650/);
          let now = await say(user, id, view, taken);
          expect(isAsked(now)).toBe(false);
          if (now.question?.kind === "suspect") now = await say(user, id, now, taken);
          const rows = await report(user, id);
          const name = (row: string) => row.split(" | ")[0];
          // Typed first, the other medicine was the answer to which one is suspected.
          const suspected = rows.filter((row) => row.endsWith("suspected"));
          if (how === "typed" && order.startsWith("Y")) expect(suspected.map(name)).toEqual([Y]);
          else expect(suspected).toEqual([taken === "Calpol 500" ? PACKED : TYPED]);
          expect(
            rows
              .map(name)
              .filter((n) => n !== "Crocin 650")
              .sort(),
          ).toEqual([taken, Y].sort());
        });

        describe("and no pack was photographed", () => {
          const SAME_QUESTION = 'Are "Crocin 650" and "Crocin 500" the same medicine?';
          const inTurn = async (paper: Photo[0], typed = "Crocin 500") => {
            const { user, id } = await start();
            const view = await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
            const said = await tell(user, id, view, `The patient took ${typed}`, [
              { name: typed, field: "name", value: typed },
            ]);
            return { user, id, view: said };
          };

          it.each(PAPERS)("has the typed one as the presumed one until it is answered: %s", async (paper) => {
            const { user, id, view } = await inTurn(paper);
            for (const now of [view, await getReportChat(user, id)]) {
              expect(now.question?.text).toBe(SAME_QUESTION);
              expect(await report(user, id)).toEqual([TYPED]);
              expect(told(now).join(" ")).toMatch(
                /Crocin 650 is not in the report yet\. Crocin 500 was entered as the suspected medicine, but this is not confirmed/,
              );
            }
            expect(await reviewerReads(user, id)).toMatch(/Crocin 650 is not in the report yet/);
            expect((await approved(user, id)).map((m) => m.name)).toEqual(["Crocin 500"]);
          });

          it.each(["Two different medicines", "not known"])("still asks which one is suspected: %s", async (reply) => {
            for (const suspected of ["Crocin 500", "Crocin 650"]) {
              const { user, id, view } = await inTurn("prescription");
              const now = await say(user, id, view, reply);
              expect(now.question?.kind).toBe("suspect");
              expect(Object.values(now.question!.options!)).toEqual(
                expect.arrayContaining(["Crocin 500", "Crocin 650"]),
              );
              expect(told(now).join(" ")).not.toMatch(/recognised as the same medicine/);
              await say(user, id, now, suspected);
              const rows = await report(user, id);
              expect(rows.filter((row) => row.endsWith("suspected")).map((row) => row.split(" | ")[0])).toEqual([
                suspected,
              ]);
              expect(rows.find((row) => row.startsWith("Crocin 650"))).toMatch(/^Crocin 650 \| 1 unit \| 1-0-1 /);
              expect(rows.find((row) => row.startsWith("Crocin 500"))).toMatch(/^Crocin 500 \|  \|  \| /);
            }
          });

          it.each(["Same medicine", "Two different medicines"])("can be undone: %s", async (reply) => {
            const { user, id, view } = await inTurn("LAB_REPORT");
            const before = await report(user, id);
            const { undoPair, revision, lockVersion } = await say(user, id, view, reply);
            if (!undoPair) return expect(reply).toBe("Two different medicines");
            await undoMedicinePair(user, id, { id: undoPair.id, revision, lockVersion });
            // Undone, the two are kept apart, and it is asked which one is suspected.
            expect((await getReportChat(user, id)).question?.kind).toBe("suspect");
            expect(await report(user, id)).toEqual(before);
          });

          it.each(["the pack", "another paper"])(
            "has the typed one also when it is typed while %s is read",
            async (what) => {
              const { user, id } = await start();
              const view = await show(user, id, ["LAB_REPORT", { name: "Crocin 650", ...DOSE }]);
              await uploadChatBatch(user, id, randomUUID(), [await photo("later")]);
              waiting.add(id);
              await tell(user, id, view, "The patient took Crocin 500", [
                { name: "Crocin 500", field: "name", value: "Crocin 500" },
              ]);
              const now = await show(user, id, what === "the pack" ? CALPOL : ["LAB_REPORT", { name: "Pantolox 40" }]);
              expect(now.question?.text).toBe(what === "the pack" ? QUESTION : SAME_QUESTION);
              expect((await report(user, id)).filter((row) => row.endsWith("suspected"))).toEqual([TYPED]);
            },
          );

          it("asks nothing when the typed name has the strength of the paper", async () => {
            const { user, id, view } = await inTurn("LAB_REPORT", "Crocin 650");
            expect(view.question?.kind).not.toBe("pair");
            expect(view.question?.text ?? "").not.toMatch(/same medicine|Which one did/);
            expect(await report(user, id)).toEqual(["Crocin 650 | 1 unit | 1-0-1 |  |  |  | suspected"]);
          });

          it("has both apart when the pack comes afterwards", async () => {
            for (const taken of ["Crocin 500", "Calpol 500"]) {
              const { user, id } = await inTurn("LAB_REPORT");
              const view = await show(user, id, CALPOL);
              expect(view.question?.text).toBe(QUESTION);
              expect(told(view).join(" ")).toMatch(/because it was typed, but this is not confirmed/);
              expect(told(view).join(" ")).not.toMatch(/The only medicine in this report/);
              const now = await say(user, id, view, taken);
              expect(now.question?.kind).not.toBe("suspect");
              expect(told(now).join(" ")).not.toMatch(/recognised as the same medicine|not confirmed/);
              expect(await report(user, id)).toEqual([
                taken === "Calpol 500" ? PACKED : TYPED,
                "Crocin 650 | 1 unit | 1-0-1 |  |  |  | other",
              ]);
            }
          });
        });

        it.each(PAPERS.flatMap((paper) => ["Crocin 500", "Calpol 500"].map((taken) => [paper, taken] as const)))(
          "approves what was taken, with its own details only: %s, %s",
          async (paper, taken) => {
            for (const pack of SIDES) {
              const { user, id, view } = await inOrder("PTX", PAPER(paper), "", "Crocin 500", pack);
              let now = await say(user, id, view, taken);
              if (now.question?.kind === "suspect") now = await say(user, id, now, taken);
              expect(isAsked(await getReportChat(user, id))).toBe(false);
              const rows = (await report(user, id)).filter((row) => row.endsWith("suspected"));
              expect(rows).toHaveLength(1);
              expect(rows[0].startsWith(taken)).toBe(true);
              expect(/PK77001 \| 2027-08 \| Sava/.test(rows[0])).toBe(taken === "Calpol 500");
              const [medicine, ...more] = await approved(user, id);
              expect(more).toEqual([]);
              expect(medicine.name.startsWith(taken)).toBe(true);
              expect(medicine.batchLot || null).toBe(taken === "Calpol 500" ? "PK77001" : null);
            }
          },
          60_000,
        );

        it.each(["PTAX", "TPAX"].flatMap((order) => ["Crocin 500", "Calpol 500"].map((r) => [order, r] as const)))(
          "is not asked about again when the paper comes after the answer: %s, %s",
          async (order, reply) => {
            for (const paper of PAPERS) {
              const { user, id } = await inOrder(order, PAPER(paper), reply);
              const rows = (await report(user, id)).filter((row) => row.endsWith("suspected"));
              expect(rows, paper).toEqual([reply === "Calpol 500" ? PACKED : TYPED]);
              expect(isAsked(await getReportChat(user, id)), paper).toBe(false);
            }
          },
          60_000,
        );

        it.each(["Crocin 500", "The patient took Crocin 500", "crocin 500."])(
          "keeps a brand that is typed at the question and was not offered: %s",
          async (said) => {
            const { user, id, view } = await inOrder("PX", PAPER("LAB_REPORT"));
            expect(view.question?.text).toMatch(/^Another document says "Crocin 650", the pack "Calpol 500"\./);
            const same = await say(user, id, view, "the prescribed one");
            expect(same.question?.key).toBe(view.question?.key);
            const after = await say(user, id, same, said);
            expect(after.messages.at(-1)?.content).not.toMatch(/Choose one of the options/);
            expect(after.question?.text).toMatch(/^The report says "Crocin 500", the pack "Calpol 500"\./i);
          },
        );
      });
    });

    it.each(["in the form", "in the chat before the photo", "in the chat after the photo"])(
      "keeps the typed brand as its name when a photo shows only the contents: %s",
      async (way) => {
        const side: Photo = ["pack", { name: "Paracetamol Tablets IP 500 mg", ...LOT }];
        const { user, id } = way === "in the form" ? await inForm() : await start();
        let view = await getReportChat(user, id);
        if (way.endsWith("before the photo")) await say(user, id, await untilSuspect(user, id, view), "Crocin 500");
        view = await show(user, id, side);
        if (way.endsWith("after the photo"))
          view = await tell(user, id, view, "The patient took Crocin 500", [
            { name: "Crocin 500", field: "name", value: "Crocin 500" },
          ]);
        expect(isAsked(view)).toBe(false);
        for (let i = 0; i < 2; i++) {
          expect(await report(user, id)).toEqual([
            "Crocin 500 (Paracetamol Tablets IP 500 mg) |  |  | PK77001 | 2027-08 | Sava | suspected",
          ]);
          await getReportChat(user, id);
        }
      },
    );

    it.each([
      ["last", [0, 1]],
      ["first", [1, 0]],
    ])("never gets the batch of a pack without a brand, photographed %s", async (_, order) => {
      const packs: Photo[] = [
        ["pack", { name: "Calpol 500", composition: "Paracetamol Tablets IP 500 mg", ...LOT }],
        ["pack", { name: "Paracetamol Tablets IP 500 mg", batchLot: "GN60002", expiryDate: "2029-01" }],
      ];
      const { user, id } = await start();
      let view = await show(user, id, ...order.map((i) => packs[i]));
      const rows = async () => (await report(user, id)).join("\n");
      expect(await rows()).not.toMatch(/Calpol.*(GN60002|2029-01)/);
      for (let i = 0; view.question?.field !== "pack" && i < 3; i++) view = await say(user, id, view, "Not known");
      expect(await rows()).not.toMatch(/Calpol.*(GN60002|2029-01)/);
      expect(await rows()).not.toMatch(/^Paracetamol.*(PK77001|2027-08|Sava)/m);
    });

    it.each(["Crocin 500 (Paracetamol 500 mg)", "Zorvix 40 (Telmisartan 40 mg)", "Tab Zorvix 40 (Telmisartan)"])(
      "keeps its brand when it is typed with its contents in brackets: %s",
      async (typed) => {
        const { user, id } = await start();
        await say(user, id, await untilSuspect(user, id, await getReportChat(user, id)), typed);
        expect((await report(user, id)).map((r) => r.split(" | ")[0])).toEqual([typed.replace("Tab ", "")]);
      },
    );

    it("is asked about with a pack of the typed brand in another strength on the photos too", async () => {
      const { user, id } = await inForm();
      const other: Photo = ["pack", { name: "Crocin 650", batchLot: "KR65065", expiryDate: "2028-09" }];
      const view = await show(user, id, other, CALPOL);
      expect(Object.values(view.question?.options ?? {})).toEqual(
        expect.arrayContaining(["Crocin 500", "Crocin 650", "Calpol 500"]),
      );
      expect(await report(user, id)).toEqual([TYPED]);
    });

    // The pharmacy may give another brand than the one that was prescribed. A paper that only mentions the typed brand
    // says nothing of that kind.
    it.each(
      (["LAB_REPORT", "CLINICAL_NOTE", "DISCHARGE_SUMMARY", "OTHER"] as const).flatMap((paper) =>
        ["last", "first"].map((order) => [paper, order] as const),
      ),
    )("is asked about too when a paper that is no prescription mentions it: %s, %s", async (paper, order) => {
      const { user, id } = await inForm();
      const mention: Photo = [paper, { name: "Crocin 500" }];
      if (order === "last") expect(isAsked(await show(user, id, CALPOL))).toBe(true);
      const view = await show(user, id, ...(order === "last" ? [mention] : [mention, CALPOL]));
      expect(isAsked(view)).toBe(true);
      expect(await report(user, id)).toEqual([TYPED]);
      await say(user, id, view, "Calpol 500");
      const [row, ...others] = await report(user, id);
      expect(others).toEqual([]);
      expect(row).toMatch(/^Calpol 500\b.*\| PK77001 \| 2027-08 \|/);
    });

    it.each([
      ["another brand", "Crocin 500", [], true],
      ["another brand that a laboratory report mentions", "Crocin 500", [["LAB_REPORT", { name: "Crocin 500" }]], true],
      ["the brand on the prescription", "Crocin 500", [["prescription", { name: "Crocin 500" }]], true],
      ["what is in it", "Paracetamol 500 mg", [], false],
      ["the same brand", "Calpol 500 mg", [], false],
    ] as [string, string, Photo[], boolean][])(
      "tells both people when the pack is renamed in the form: %s",
      async (_, name, papers, noted) => {
        const { user, id } = await start();
        await show(user, id, CALPOL);
        const { c } = await loadCase(user, id);
        const renamed = toFormValues(c);
        renamed.suspectedMedicines[0].name = name;
        await saveDraft(user, id, c.lockVersion, renamed);
        const view = papers.length ? await show(user, id, ...papers) : await getReportChat(user, id);
        const NOTE = `The photo of the pack says "Calpol 500", and the report says "${name}". Check which one the patient took.`;
        const forReviewer = (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message);
        expect([told(view).includes(NOTE), forReviewer.includes(NOTE)]).toEqual([noted, noted]);
      },
    );

    it.each(["last", "first"])("is asked about when it is typed in the form and prescribed: %s", async (order) => {
      const { user, id } = await inForm();
      const rx: Photo = ["prescription", { name: "Crocin 500" }];
      if (order === "last") expect(isAsked(await show(user, id, CALPOL))).toBe(true);
      const view = await show(user, id, ...(order === "last" ? [rx] : [rx, CALPOL]));
      expect(view.question?.text).toBe(QUESTION);
      expect(await report(user, id)).toEqual([TYPED]);
      await say(user, id, view, "Calpol 500");
      for (let i = 0; i < 2; i++) {
        const [row, ...others] = await report(user, id);
        expect(others).toEqual([]);
        expect(row).toMatch(/^Calpol 500\b.*\| PK77001 \| 2027-08 \|/);
        expect(isAsked(await getReportChat(user, id))).toBe(false);
      }
    });

    it("is asked about when a prescription says it, beside such a paper too", async () => {
      const { user, id } = await inForm();
      const view = await show(user, id, ["LAB_REPORT", { name: "Crocin 500" }], CALPOL, [
        "prescription",
        { name: "Crocin 500" },
      ]);
      expect(isAsked(view)).toBe(true);
      expect(await report(user, id)).toEqual([TYPED]);
    });

    describe("brands that the app only knows from their packs", () => {
      const box = (name: string, mg: number, batchLot: string, expiryDate: string): Photo => [
        "pack",
        { name, composition: `Telmisartan Tablets IP ${mg} mg`, batchLot, expiryDate, manufacturer: "Zeni Labs" },
      ];
      const PACKS: Record<string, Photo> = {
        A: box("Velpran 40", 40, "VP20002", "2028-02"),
        B: box("Zorvix 40", 40, "ZX30003", "2029-03"),
        D: box("Zorvix 20", 20, "ZX90009", "2031-08"),
      };
      const names = ["Zorvix 40", "Zorvix 40 mg", "Zorvix 40 tablets"];

      it.each(names.flatMap((name) => ["AD", "DA"].map((order) => [name, order] as const)))(
        "asks when only its other strength and another brand were photographed: %s, %s",
        async (name, order) => {
          const { user, id } = await inForm(name);
          const view = await show(user, id, ...[...order].map((k) => PACKS[k]));
          expect(isAsked(view)).toBe(true);
          expect(Object.values(view.question?.options ?? {})).toEqual(
            expect.arrayContaining([name, "Zorvix 20", "Velpran 40"]),
          );
          expect((await report(user, id)).map((r) => r.split(" | ")[0])).toEqual([name]);
          expect(JSON.stringify(await values(user, id))).not.toMatch(/VP20002|ZX90009/);
          await say(user, id, view, "Velpran 40");
          const [row, ...others] = await report(user, id);
          expect(others).toEqual([]);
          expect(row).toMatch(/^Velpran 40\b.*\| VP20002 \| 2028-02 \|/);
        },
      );

      it.each(
        names.flatMap((name) => ["ABD", "ADB", "BAD", "BDA", "DAB", "DBA"].map((order) => [name, order] as const)),
      )("is the pack that was typed, in whatever order: %s, %s", async (name, order) => {
        const { user, id } = await inForm(name);
        await show(user, id, ...[...order].map((k) => PACKS[k]));
        const [row, ...others] = await report(user, id);
        expect(others).toEqual([]);
        expect(row).toMatch(/^Zorvix 40\b.*\| ZX30003 \| 2029-03 \|/);
      });

      it.each(["NAB", "NBA", "ANB", "ABN"])(
        "are both named for the reporter and the reviewer while the suspected medicine is asked: %s",
        async (order) => {
          const N: Photo = ["pack", { name: "Nuvix 10", composition: "Rosuvastatin Tablets IP 10 mg" }];
          const { user, id } = await start();
          const view = await show(user, id, ...[...order].map((k) => (k === "N" ? N : PACKS[k])));
          expect(view.question?.kind).toBe("suspect");
          const notes = (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message);
          for (const said of [told(view), notes].map((n) => n.join(" "))) {
            expect(said).toContain("Velpran 40");
            expect(said).toContain("Zorvix 40");
            expect(said).toContain("Nuvix 10");
          }
        },
      );
    });

    it.each([
      ["the same brand", "Crocin 500", { name: "Crocin 500 tablet" }],
      ["the same brand with a slip", "Crosin 500", { name: "Crocin 500" }],
      ["the brand without its strength", "Crocin", { name: "Crocin 500" }],
      ["only what is in it, typed", "Paracetamol 500 mg", { name: "Calpol 500" }],
      ["only what is in it, on the pack", "Crocin 500", { name: "Paracetamol Tablets IP 500 mg" }],
    ])("asks nothing for %s", async (_, name, pack) => {
      const { user, id } = await inForm(name);
      const view = await show(user, id, ["pack", { ...pack, ...LOT }]);
      expect(isAsked(view)).toBe(false);
      const [row, ...others] = await report(user, id);
      expect(others).toEqual([]);
      expect(row).toContain("| PK77001 | 2027-08 | Sava | suspected");
    });

    it.each([
      ["its own pack first", [CROCIN, CALPOL]],
      ["its own pack last", [CALPOL, CROCIN]],
    ] as [string, Photo[]][])("has the details of its own pack when both were photographed: %s", async (_, photos) => {
      const { user, id } = await inForm();
      const view = await show(user, id, ...photos);
      expect(isAsked(view)).toBe(false);
      expect(await report(user, id)).toEqual(["Crocin 500 |  |  | KR40404 | 2028-04 | Orla | suspected"]);
      expect(told(view).join(" ")).toContain("Calpol 500");
    });

    it("takes another brand for a prescribed one without a question, as the pharmacy gives it", async () => {
      const { user, id } = await start();
      const view = await show(user, id, ["prescription", { name: "Crocin 500" }], CALPOL);
      expect(isAsked(view)).toBe(false);
      expect(await report(user, id)).toHaveLength(1);
    });
  });

  describe("a name typed in the chat before the photos", () => {
    const TYPED = `${TWENTY} | 20 mg |  |  |  |  | suspected`;
    const QUESTION = `The report says "${TWENTY}", the pack "${EIGHTY}". Which one did the patient take?`;
    /** The name typed as the suspected medicine, then the photos. */
    const typed = async (name: string, ...photos: Photo[]) => {
      const { user, id } = await start();
      let view = await getReportChat(user, id);
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      expect(view.question?.kind).toBe("suspect");
      await say(user, id, view, name);
      return { user, id, view: await show(user, id, ...photos) };
    };

    it.each([
      ["strength", TWENTY, EIGHTY],
      ["form", "Diclofenac 50 mg tablet", "Diclofenac 50 mg capsule"],
      ["type", "Metformin 500 mg tablet", "Metformin XR 500 mg tablet"],
      ["strength of a brand", "Dolo 650 tablet", "Dolo 500 tablet"],
    ])("is never given the batch of a pack of another %s", async (_, name, packed) => {
      const { user, id, view } = await typed(name, ["pack", { name: packed, ...LOT }]);
      expect(view.question?.text).toBe(
        `The report says "${name}", the pack "${packed}". Which one did the patient take?`,
      );
      expect((await values(user, id)).suspectedMedicines.map((m) => m.name)).toEqual([name]);
      expect(JSON.stringify(await values(user, id))).not.toMatch(/PK77001|2027-08|Sava/);
    });

    it("is asked about too when the contents of the pack say another strength", async () => {
      const pack: Photo = ["pack", { name: "Zorvix 10", composition: "Amlodipine Besylate Tablets IP 10 mg", ...LOT }];
      const { user, id, view } = await typed("Zorvix 5", pack);
      expect(isAsked(view)).toBe(true);
      expect(JSON.stringify(await values(user, id))).not.toContain("PK77001");
    });

    it("gives the pack that was taken its own details, and not the strength that was typed as its dose", async () => {
      const { user, id, view } = await typed(TWENTY, PACK);
      expect(await report(user, id)).toEqual([TYPED]);
      await say(user, id, view, EIGHTY);
      expect(await report(user, id)).toEqual([TAKEN_PACK]);
      // Nor later, when the answers are read again.
      await show(user, id, ["pack", { name: "Cefixime 200 mg tablet" }]);
      expect((await report(user, id))[0]).toBe(TAKEN_PACK);
    });

    // "2 tablets" of 20 mg are not 2 tablets of the 80 mg that was taken: how much is asked for again.
    it.each([
      [EIGHTY, ""],
      [TWENTY, "2 tablets"],
    ])("keeps a dose with the strength that it was said of: %s was taken", async (taken, dose) => {
      const { user, id } = await start();
      let view = await getReportChat(user, id);
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      await tell(user, id, view, `${TWENTY}, 2 tablets at night`, [
        { name: TWENTY, field: "name", value: TWENTY },
        { name: TWENTY, field: "dose", value: "2 tablets" },
      ]);
      await say(user, id, await show(user, id, PACK), taken);
      expect((await values(user, id)).suspectedMedicines.map((m) => [m.name, m.dose, m.batchLot])).toEqual([
        [taken, dose, taken === EIGHTY ? "PK77001" : ""],
      ]);
    });

    it("keeps nothing of the pack that was not taken", async () => {
      const { user, id, view } = await typed(TWENTY, PACK);
      const after = await say(user, id, view, TWENTY);
      expect(await report(user, id)).toEqual([TYPED]);
      expect(isAsked(after)).toBe(false);
      expect(about(after).join(" ")).toContain(`The photos also show a pack of "${EIGHTY}" (batch PK77001`);
    });

    it("does not take “the prescribed one” for the typed one", async () => {
      const { user, id, view } = await typed(TWENTY, PACK);
      const after = await say(user, id, view, "the prescribed one");
      expect(after.question?.text).toBe(QUESTION);
      expect(await report(user, id)).toEqual([TYPED]);
    });

    it.each([EIGHTY, "telmisartan 80 mg", "Telmisartan 80mg tab", "telmisartan"])(
      "is the pack when nothing in it differs: “%s”",
      async (name) => {
        const { user, id, view } = await typed(name, PACK);
        expect(view.question?.kind).not.toBe("pair");
        const [row, ...others] = (await values(user, id)).suspectedMedicines;
        expect(others).toEqual([]);
        expect(row).toMatchObject({ batchLot: "PK77001", manufacturer: "Sava" });
        expect(row.expiryDate.value).toBe("2027-08");
      },
    );

    it("is not mixed with a prescription of another strength", async () => {
      const { user, id, view } = await typed(TWENTY, RX);
      const all = await values(user, id);
      const own = all.suspectedMedicines.find((m) => m.name === TWENTY);
      expect(own?.dose).toBe("20 mg");
      expect(own?.frequency).toBe("");
      expect(view.question?.kind).toBe("pair");
    });

    it.each([
      ["both of another strength", [RX, PACK]],
      ["both of another strength, pack first", [PACK, RX]],
      ["the pack as prescribed", [["prescription", { name: EIGHTY, ...DOSE }], PACK]],
      ["the pack as prescribed, pack first", [PACK, ["prescription", { name: EIGHTY, ...DOSE }]]],
    ] as [string, Photo[]][])("is not mixed with a prescription and a pack: %s", async (_, photos) => {
      const { user, id, view } = await typed(TWENTY, ...photos);
      expect(view.question?.kind).toBe("pair");
      const all = await values(user, id);
      const rows = [...all.suspectedMedicines, ...all.concomitantProducts].filter((m) => m.name === TWENTY);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toMatch(/PK77001|2027-08|Sava|1 unit|1-0-1/);
    });

    it.each([
      ["prescription first", false],
      ["pack first", true],
    ])("stays apart from a pack that is as prescribed, when it was typed in the form: %s", async (_, packFirst) => {
      const { user, id } = await start({ suspectedMedicines: [{ ...emptySuspectedMedicine(), name: TWENTY }] });
      const photos: Photo[] = [["prescription", { name: EIGHTY, ...DOSE }], PACK];
      const view = await show(user, id, ...(packFirst ? photos.reverse() : photos));
      expect(view.question?.kind).toBe("pair");
      const rows = (await report(user, id)).filter((r) => r.startsWith(TWENTY));
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toMatch(/PK77001|2027-08|Sava|1 unit|1-0-1/);
    });

    it("stays the pack's when a photo gave the name and the reporter only pressed it", async () => {
      const cefixime: Photo = ["pack", { name: "Cefixime 200 mg tablet" }];
      const { user, id } = await start();
      let view = await show(user, id, PACK, cefixime);
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      await say(user, id, view, EIGHTY);
      const after = await show(user, id, RX);
      expect(after.question?.text).toBe(
        `The prescription says "${FORTY}", the pack "${EIGHTY}". Which one did the patient take?`,
      );
    });

    it("typed after the photo is not given the batch of the pack either", async () => {
      const { user, id } = await start();
      let view = await show(user, id, PACK, ["pack", { name: "Cefixime 200 mg tablet" }]);
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      const after = await say(user, id, view, TWENTY);
      expect(after.question?.kind).toBe("pair");
      expect((await values(user, id)).suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([[TWENTY, ""]]);
    });

    it.each([TWENTY, EIGHTY])("can be undone, and changes nothing when opened again: %s", async (taken) => {
      const { user, id, view } = await typed(TWENTY, PACK);
      const before = await values(user, id);
      const { undoPair, revision, lockVersion } = await say(user, id, view, taken);
      const saved = await values(user, id);
      await getReportChat(user, id);
      expect(await values(user, id)).toEqual(saved);
      await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
      expect((await getReportChat(user, id)).question?.text).toBe(QUESTION);
      expect(await values(user, id)).toEqual(before);
    });
  });

  describe("a strength typed in the chat, and the pack of another one", () => {
    const CEFIXIME = "Cefixime 200 mg tablet";
    const OTHER: Photo = ["pack", { name: CEFIXIME, batchLot: "CX90011", expiryDate: "2028-01", manufacturer: "Orla" }];
    const LEFT = `${CEFIXIME} |  |  |  |  |  | other`;
    const TYPED = `${TWENTY} |  |  |  |  |  | suspected`;
    const QUESTION = `The report says "${TWENTY}", the pack "${EIGHTY}". Which one did the patient take?`;
    const untilSuspect = async (user: User, id: string, view: View) => {
      for (let i = 0; view.question?.kind !== "suspect" && i < 6; i++) view = await say(user, id, view, "Not known");
      expect(view.question?.kind).toBe("suspect");
      return view;
    };
    /** The photos first, and then a name typed as the suspected medicine. */
    const typed = async (photos: Photo[] = [PACK, OTHER], name = TWENTY) => {
      const { user, id } = await start();
      const view = await untilSuspect(user, id, await show(user, id, ...photos));
      return { user, id, view: await say(user, id, view, name) };
    };

    it.each([
      ["its pack first", [PACK, OTHER]],
      ["its pack last", [OTHER, PACK]],
    ] as [string, Photo[]][])("asks which one was taken, and enters nothing of the pack yet: %s", async (_, photos) => {
      const { user, id, view } = await typed(photos);
      expect(view.question?.text).toBe(QUESTION);
      expect(Object.values(view.question?.options ?? {})).toEqual([TWENTY, EIGHTY, "Both"]);
      expect((await report(user, id))[0]).toBe(TYPED);
      expect(JSON.stringify(await values(user, id))).not.toContain("PK77001");
      expect(about(view).join(" ")).toContain("Check which one the patient took.");
    });

    it.each([EIGHTY, "the pack", "80 mg", "batch PK77001"])(
      "gives the pack that was taken its own batch and expiry: “%s”",
      async (said) => {
        const { user, id, view } = await typed();
        const after = await say(user, id, view, said);
        expect(await report(user, id)).toEqual([TAKEN_PACK, LEFT]);
        expect(isAsked(after)).toBe(false);
        expect(about(after)).toEqual([
          `The report said "${TWENTY}". The patient took "${EIGHTY}", so that is what the report has.`,
        ]);
      },
    );

    it.each([TWENTY, "20 mg", "the one I typed"])(
      "keeps nothing of the pack that was not taken: “%s”",
      async (said) => {
        const { user, id, view } = await typed();
        const after = await say(user, id, view, said);
        expect(await report(user, id)).toEqual([TYPED, LEFT]);
        expect(JSON.stringify(await values(user, id))).not.toMatch(/PK77001|2027-08|Sava/);
        expect(isAsked(after)).toBe(false);
        expect(about(after).join(" ")).toContain(`The photos also show a pack of "${EIGHTY}" (batch PK77001`);
      },
    );

    it("enters both when both were taken", async () => {
      const { user, id, view } = await typed();
      await say(user, id, view, "Both");
      expect((await report(user, id)).map((r) => r.split(" | ")[0]).sort()).toEqual([CEFIXIME, EIGHTY, TWENTY].sort());
    });

    it.each(["the prescribed one", "same", "yes", "20 or 80"])("does not guess: “%s”", async (said) => {
      const { user, id, view } = await typed();
      const saved = await report(user, id);
      const after = await say(user, id, view, said);
      expect(after.question?.text).toBe(QUESTION);
      expect(await report(user, id)).toEqual(saved);
    });

    it.each([TWENTY, EIGHTY])("can be undone, and the other answer has its full effect: %s", async (taken) => {
      const { user, id, view } = await typed();
      const before = await values(user, id);
      const { undoPair, revision, lockVersion } = await say(user, id, view, taken);
      expect(undoPair).toMatchObject({ taken });
      await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
      const undone = await getReportChat(user, id);
      expect(undone.question?.text).toBe(QUESTION);
      expect(await values(user, id)).toEqual(before);
      await say(user, id, undone, taken === EIGHTY ? TWENTY : EIGHTY);
      expect(await report(user, id)).toEqual([taken === EIGHTY ? TYPED : TAKEN_PACK, LEFT]);
    });

    it("changes nothing when the report is opened again", async () => {
      for (const said of [TWENTY, EIGHTY, "Both", "Not known"]) {
        const { user, id, view } = await typed();
        const after = await say(user, id, view, said);
        const saved = await values(user, id);
        const again = await getReportChat(user, id);
        expect(again.question?.key).toBe(after.question?.key);
        expect(isAsked(again)).toBe(false);
        expect(await values(user, id)).toEqual(saved);
      }
    });

    it.each([
      ["Diclofenac 50 mg tablet", "Diclofenac 50 mg capsule"],
      ["Metformin 500 mg tablet", "Metformin XR 500 mg tablet"],
    ])("does not press the button of another product: %s, with %s to choose from", async (name, packed) => {
      for (const ai of [true, false]) {
        const { user, id } = await start();
        const view = await untilSuspect(user, id, await show(user, id, ["pack", { name: packed, ...LOT }], OTHER));
        expect(Object.keys(view.question?.options ?? {})).toContain(packed);
        const after = await tell(user, id, view, name, ai ? [{ name, field: "name", value: name }] : []);
        expect(after.question?.text).toBe(
          `The report says "${name}", the pack "${packed}". Which one did the patient take?`,
        );
        expect((await report(user, id)).filter((r) => r.startsWith(name)).join()).not.toMatch(/PK77001|2027-08|Sava/);
      }
    });

    it("asks the same when the photo comes after the typed name", async () => {
      const { user, id } = await start();
      await say(user, id, await untilSuspect(user, id, await getReportChat(user, id)), TWENTY);
      const view = await show(user, id, PACK);
      expect(view.question?.text).toBe(QUESTION);
      await say(user, id, view, EIGHTY);
      expect(await report(user, id)).toEqual([TAKEN_PACK]);
    });

    it("asks nothing when the pack is the one that was typed", async () => {
      const { user, id, view } = await typed([PACK, OTHER], "telmisartan 80 mg");
      expect(isAsked(view)).toBe(false);
      expect(await report(user, id)).toEqual([TAKEN_PACK, LEFT]);
    });

    it("does not ask again what was answered before there was this question", async () => {
      const { user, id } = await typed();
      const { state } = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
      const { pairs, notes } = chatState(state);
      const [[pair, { a, b }]] = Object.entries(pairs);
      const [first, second] = pair.split("|");
      // As it was saved then: the other way round, and without the note of the open question.
      const old = {
        ...(state as object),
        pairs: { [`${second}|${first}`]: { a: b, b: a, answer: "DIFFERENT" } },
        notes: notes.filter((n) => !n.key.startsWith("shared:open:")) as object[],
      };
      await db.reportChat.update({ where: { caseId: id }, data: { state: old } });
      const view = await getReportChat(user, id);
      expect(view.question?.kind).not.toBe("pair");
      expect(about(view).join(" ")).not.toContain("Check which one the patient took.");
    });

    it("still asks whether they are one medicine when there is no pack", async () => {
      const { view } = await typed([["prescription", { name: FORTY, ...DOSE }, { name: CEFIXIME }]], EIGHTY);
      expect(view.question?.field).toBe("pair");
      expect(view.question?.options).toHaveProperty("SAME");
    });
  });

  describe("a name typed when everything about the pack is answered", () => {
    const answered = async (...photos: Photo[]) => {
      const { user, id } = await start();
      let view = await show(user, id, ...photos);
      for (let i = 0; view.question && i < 20; i++) view = await say(user, id, view, "Not known");
      expect(view.question).toBeNull();
      return { user, id, view };
    };
    const PAIRS = [
      ["strength", TWENTY, EIGHTY],
      ["strength of a brand", "Zorvix 5", "Zorvix 10"],
      ["form", "Diclofenac 50 mg tablet", "Diclofenac 50 mg capsule"],
      ["type", "Metformin 500 mg tablet", "Metformin XR 500 mg tablet"],
      ["salt", "Metoprolol tartrate 50 mg tablet", "Metoprolol succinate 50 mg tablet"],
    ];

    it.each(PAIRS.flatMap((p) => [true, false].map((ai) => [...p, ai] as [string, string, string, boolean])))(
      "asks which one was taken when it is of another %s: %s, %s (read by the AI: %s)",
      async (_, name, packed, ai) => {
        const taken = {
          [name]: `${name} |  |  |  |  |  | suspected`,
          [packed]: `${packed} |  |  | PK77001 | 2027-08 | Sava | suspected`,
        };
        for (const said of [name, packed]) {
          const { user, id, view } = await answered(["pack", { name: packed, ...LOT }]);
          const before = await report(user, id);
          expect(before).toHaveLength(1);
          const asked = await tell(user, id, view, name, ai ? [{ name, field: "name", value: name }] : []);
          const question = `The report says "${name}", the pack "${packed}". Which one did the patient take?`;
          expect(asked.question?.text).toBe(question);
          // Nothing of the pack is with the typed name, also when the report is opened again.
          const again = await getReportChat(user, id);
          expect(again.question?.text).toBe(question);
          expect((await report(user, id)).filter((r) => r.startsWith(name)).join()).not.toMatch(/PK77001|2027-08|Sava/);
          const after = await say(user, id, again, said);
          expect(isAsked(after)).toBe(false);
          expect((await report(user, id)).map((r) => r.replace(/\| \d+ mg \|/, "|  |"))).toEqual([taken[said]]);
        }
      },
      60_000,
    );

    it.each([
      ["Zorvix 10", "Zorvix 10"],
      ["zorvix", "Zorvix 10"],
      ["Metformin", "Metformin XR 500 mg tablet"],
      ["Metformin 500", "Metformin XR 500 mg tablet"],
      ["Tab. Diclofenac 50 mg", "Diclofenac 50 mg capsule"],
    ])("asks nothing when the name only leaves something out: %s, %s", async (name, packed) => {
      const { user, id, view } = await answered(["pack", { name: packed, ...LOT }]);
      const after = await say(user, id, view, name);
      expect(isAsked(after)).toBe(false);
      const [row, ...others] = await report(user, id);
      expect(others).toEqual([]);
      expect(row).toMatch(new RegExp(`^${packed} .* PK77001 \\| 2027-08 \\| Sava \\| suspected$`));
    });
  });

  describe("a pack without a name, which the reporter says is of another strength", () => {
    const OTHER = "Cefixime 200 mg tablet";
    const NAMELESS: Photo = ["pack", { batchLot: "PK77001", expiryDate: "2027-08" }];
    /** The prescription has two medicines, or the report two typed ones: nothing tells which one the pack is of. */
    const asked = async (from: "prescription" | "report") => {
      const { user, id } = await start(
        from === "report"
          ? {
              suspectedMedicines: [
                { ...emptySuspectedMedicine(), name: FORTY, ...DOSE },
                { ...emptySuspectedMedicine(), name: OTHER },
              ],
            }
          : {},
      );
      if (from === "prescription") await show(user, id, ["prescription", { name: FORTY, ...DOSE }, { name: OTHER }]);
      let view = await show(user, id, NAMELESS);
      for (let i = 0; view.question?.kind !== "owner" && i < 12; i++) view = await say(user, id, view, "Not known");
      expect(view.question?.kind).toBe("owner");
      return { user, id, view: await say(user, id, view, EIGHTY) };
    };
    const telmisartans = async (user: User, id: string) => {
      const v = await values(user, id);
      return [...v.suspectedMedicines, ...v.concomitantProducts].filter((m) => /telmi/i.test(m.name));
    };
    it.each(["prescription", "report"] as const)(
      "asks which one was taken, not whether they are one: %s",
      async (from) => {
        const { view } = await asked(from);
        expect(view.question?.text).toBe(
          `The ${from} says "${FORTY}", the pack "${EIGHTY}". Which one did the patient take?`,
        );
        expect(view.question?.options).not.toHaveProperty("SAME");
      },
    );
    it.each(["prescription", "report"] as const)("never puts its batch with the one written: %s", async (from) => {
      const { user, id, view } = await asked(from);
      await say(user, id, view, FORTY);
      const [row, ...others] = await telmisartans(user, id);
      expect(others).toEqual([]);
      expect(row).toMatchObject({ name: FORTY, dose: DOSE.dose });
      expect(JSON.stringify(row)).not.toContain("PK77001");
    });
    it("gives the pack that was taken its own batch, and not the prescribed dose", async () => {
      const { user, id, view } = await asked("prescription");
      await say(user, id, view, EIGHTY);
      const [row, ...others] = await telmisartans(user, id);
      expect(others).toEqual([]);
      expect(row.name).toBe(EIGHTY);
      expect(row.dose).toBe("");
      expect(JSON.stringify(await values(user, id))).toContain("PK77001");
    });
    it("enters both when both were taken", async () => {
      const { user, id, view } = await asked("prescription");
      await say(user, id, view, "Both");
      expect((await telmisartans(user, id)).map((m) => m.name).sort()).toEqual([FORTY, EIGHTY]);
    });
  });

  it("asks for the dose of the pack that was taken, with the prescribed one to press", async () => {
    const { user, id } = await start();
    await show(user, id, [
      "prescription",
      { name: FORTY, dose: "1 tablet", frequency: "Once a day", startDate: "2026-10-01" },
    ]);
    let view = await show(user, id, PACK);
    view = await say(user, id, view, EIGHTY);
    const row = async () => (await values(user, id)).suspectedMedicines[0];
    expect(await row()).toMatchObject({ dose: "", frequency: "", startDate: { value: "" } });
    for (let n = 0; n < 12 && view.question && view.question.field !== "details"; n++)
      view = await say(user, id, view, "Not known");
    const button = view.question?.quick?.find((q) => /as prescribed/.test(q.label));
    expect(button?.label).toMatch(/1 tablet, once a day/i);
    await say(user, id, view, button!.text);
    expect(await row()).toMatchObject({ name: EIGHTY, dose: "1 tablet", frequency: "Once a day" });
  });

  it("keeps what the reporter said in the chat before the answer", async () => {
    const { user, id } = await start();
    let view = await show(user, id, RX);
    view = await tell(user, id, view, "Telmisartan was for high blood pressure and was stopped", [
      { name: "Telmisartan", field: "indication", value: "high blood pressure" },
      { name: "Telmisartan", field: "actionTaken", value: "DRUG_WITHDRAWN", quote: "was stopped" },
    ]);
    view = await show(user, id, PACK);
    await say(user, id, view, EIGHTY);
    expect(await report(user, id)).toEqual([TAKEN_PACK]);
    const [m] = (await values(user, id)).suspectedMedicines;
    expect([m.indication.toLowerCase(), m.actionTaken]).toEqual(["high blood pressure", "DRUG_WITHDRAWN"]);
  });

  it("does not bring back the one that was not taken when the reporter names it again", async () => {
    for (const taken of [EIGHTY, FORTY]) {
      const { user, id } = await start();
      let view = await show(user, id, RX, PACK);
      view = await say(user, id, view, taken);
      const saved = (await report(user, id)).map((r) => r.split(" | ")[0]);
      const other = taken === EIGHTY ? FORTY : EIGHTY;
      view = await tell(user, id, view, `${other} was stopped on 12 November 2026`, [
        { name: other, field: "stopDate", value: "2026-11-12", quote: "stopped on 12 November 2026" },
      ]);
      expect((await report(user, id)).map((r) => r.split(" | ")[0])).toEqual(saved);
      expect(isAsked(view)).toBe(false);
    }
  });

  it("takes the place among the other medicines when the suspected one is another", async () => {
    for (const photos of [
      [RX, PACK],
      [PACK, RX],
    ])
      for (const [said, row] of [
        [EIGHTY, `${EIGHTY} |  |  |  |  |  | other`],
        [FORTY, `${FORTY} | 1 unit | 1-0-1 |  |  |  | other`],
      ]) {
        const { user, id } = await start({
          suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Dolo 650 tablet" }],
        });
        const view = await show(user, id, ...photos);
        expect(await report(user, id)).toHaveLength(2);
        await say(user, id, view, said);
        expect(await report(user, id)).toEqual(["Dolo 650 tablet |  |  |  |  |  | suspected", row]);
      }
  }, 60_000);

  describe("a photo after the answer", () => {
    it("of the pack of the prescribed one, which was taken, gives its batch without a question", async () => {
      const { user, id } = await start();
      await say(user, id, await show(user, id, RX, PACK), FORTY);
      const view = await show(user, id, ["pack", { name: FORTY, batchLot: "FT40001", expiryDate: "2028-02" }]);
      expect(isAsked(view)).toBe(false);
      expect(await report(user, id)).toEqual([`${FORTY} | 1 unit | 1-0-1 | FT40001 | 2028-02 |  | suspected`]);
    });
    it("of the pack of the prescribed one, which was not taken, asks again with both packs", async () => {
      const { user, id } = await start();
      await say(user, id, await show(user, id, RX, PACK), EIGHTY);
      const own: Photo = ["pack", { name: FORTY, batchLot: "FT40001", expiryDate: "2028-02" }];
      const view = await show(user, id, own);
      expect(view.question?.text).toBe(
        `The prescription says "${FORTY}", and the photos show packs of "${FORTY}" and "${EIGHTY}". Which one did the patient take?`,
      );
      // What was answered is in the report meanwhile.
      expect(await report(user, id)).toEqual([TAKEN_PACK]);
      const after = await say(user, id, view, EIGHTY);
      expect(await report(user, id)).toEqual([TAKEN_PACK]);
      expect(isAsked(await show(user, id, own))).toBe(false);
      expect(isAsked(after)).toBe(false);
    });
    it("of a third product asks again with all of them, and the report keeps what was answered meanwhile", async () => {
      const third: Photo = ["pack", { name: TWENTY, batchLot: "TW20002", expiryDate: "2028-01" }];
      for (const [taken, row] of [
        [EIGHTY, TAKEN_PACK],
        [FORTY, TAKEN_PRESCRIBED],
      ]) {
        const { user, id } = await start();
        await say(user, id, await show(user, id, RX, PACK), taken);
        const view = await show(user, id, third);
        expect(isAsked(view)).toBe(true);
        expect(Object.keys(view.question!.options!)).toEqual(expect.arrayContaining([FORTY, TWENTY]));
        if (taken === EIGHTY) expect(Object.keys(view.question!.options!)).toContain(EIGHTY);
        expect(await report(user, id)).toEqual([row]);
        const after = await say(user, id, view, taken);
        expect(await report(user, id)).toEqual([row]);
        expect(isAsked(after)).toBe(false);
        expect(about(after).filter((m) => m.includes(`"${TWENTY}"`))).toHaveLength(1);
        const { user: u2, id: i2 } = await start();
        await say(u2, i2, await show(u2, i2, RX, PACK), taken);
        await say(u2, i2, await show(u2, i2, third), TWENTY);
        expect(await report(u2, i2)).toEqual([`${TWENTY} |  |  | TW20002 | 2028-01 |  | suspected`]);
      }
    }, 60_000);
    it("of the prescribed one is what the report has once that is the new answer", async () => {
      const { user, id } = await start();
      await say(user, id, await show(user, id, RX, PACK), EIGHTY);
      const view = await show(user, id, ["pack", { name: FORTY, batchLot: "FT40001", expiryDate: "2028-02" }]);
      await say(user, id, view, FORTY);
      expect(await report(user, id)).toEqual([`${FORTY} | 1 unit | 1-0-1 | FT40001 | 2028-02 |  | suspected`]);
    });
  });

  it.each([
    ["the pack, prescription first", [RX, PACK], EIGHTY],
    ["the pack, pack first", [PACK, RX], EIGHTY],
    ["the prescribed one, prescription first", [RX, PACK], FORTY],
    ["the prescribed one, pack first", [PACK, RX], FORTY],
  ] as [string, Photo[], string][])("can be undone, and is open again as before: %s", async (_, photos, taken) => {
    const { user, id } = await start();
    const view = await show(user, id, ...photos);
    const before = await values(user, id);
    const after = await say(user, id, view, taken);
    expect(after.undoPair).toMatchObject({ taken });
    const { undoPair, revision, lockVersion } = after;
    await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
    const undone = await getReportChat(user, id);
    expect(undone.question?.key).toBe(view.question?.key);
    expect(undone.question?.options).toEqual(view.question?.options);
    expect(undone.undoPair).toBeNull();
    expect(await values(user, id)).toEqual(before);
    expect(about(undone)).toEqual(about(view));
    // The other answer then has its full effect.
    await say(user, id, undone, taken === EIGHTY ? FORTY : EIGHTY);
    expect(await report(user, id)).toEqual([taken === EIGHTY ? TAKEN_PRESCRIBED : TAKEN_PACK]);
  });

  it("changes nothing when the report is opened again", async () => {
    for (const said of [EIGHTY, FORTY, "BOTH", "Not known"]) {
      const { user, id } = await start();
      const view = await say(user, id, await show(user, id, RX, PACK), said);
      const saved = await values(user, id);
      const again = await getReportChat(user, id);
      expect(again.revision).toBe(view.revision);
      expect(again.question?.key).toBe(view.question?.key);
      expect(await values(user, id)).toEqual(saved);
    }
  });

  it("tells the reviewer what was left out, as long as the report still has the one that was taken", async () => {
    const { user, id } = await start();
    const view = await show(user, id, RX, PACK);
    const notes = async () =>
      (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message).filter((m) => /took/.test(m));
    expect(await notes()).toEqual([
      `The prescription says "${FORTY}", the pack "${EIGHTY}". Check which one the patient took.`,
    ]);
    await say(user, id, view, EIGHTY);
    expect(await notes()).toEqual([
      `The prescription says "${FORTY}" (1 unit, 1-0-1). The patient took "${EIGHTY}", so that is what the report has.`,
    ]);
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    v.suspectedMedicines[0].name = "Amlodipine 5 mg tablet";
    await saveDraft(user, id, c.lockVersion, v);
    // The batch in the report is still that of the pack.
    expect(await notes()).toEqual([
      `The photo of the pack says "${EIGHTY}", and the report says "Amlodipine 5 mg tablet". Check which one the patient took.`,
    ]);
  });

  describe("the packs show two brands with the same contents, and another strength was typed", () => {
    const contents = "Telmisartan Tablets IP 40 mg";
    const V: Photo = [
      "pack",
      { name: "Velpran 40", composition: contents, batchLot: "VP20002", expiryDate: "2028-02" },
    ];
    const Z: Photo = ["pack", { name: "Zorvix 40", composition: contents, batchLot: "ZX30003", expiryDate: "2029-03" }];
    const N: Photo = ["pack", { name: "Nuvix 10", composition: "Amlodipine Tablets IP 10 mg", batchLot: "NV10001" }];
    const ITS: Record<string, string> = { "Velpran 40": "VP20002 | 2028-02", "Zorvix 40": "ZX30003 | 2029-03" };
    /** The medicines without the contents that the app adds in brackets. */
    const suspected = async (user: User, id: string) =>
      (await values(user, id)).suspectedMedicines.map((m) =>
        [m.name.replace(/\s*\(.*/, ""), m.batchLot, m.expiryDate.value].join(" | "),
      );
    const names = async (user: User, id: string) => {
      const v = await values(user, id);
      return [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => m.name.replace(/\s*\(.*/, "")).sort();
    };
    const settled = (view: View) => !isAsked(view) && view.question?.kind !== "pack" && view.question?.field !== "pack";
    async function typedAfter(photos: Photo[], name: string) {
      const { user, id } = await start();
      let view = await show(user, id, ...photos);
      for (let i = 0; i < 4 && view.question?.kind !== "suspect"; i++) view = await say(user, id, view, "not known");
      return { user, id, view: await say(user, id, view, name) };
    }
    // The report can be sent while the question is open: then every pack is named to the reviewer too.
    const C: Photo = [
      "pack",
      { name: "Cardomir 40", composition: contents, batchLot: "CM40004", expiryDate: "2030-04" },
    ];
    it.each([
      ["VCNZ", [V, C, N, Z]],
      ["VNCZ", [V, N, C, Z]],
      ["CNVZ", [C, N, V, Z]],
      ["NCVZ", [N, C, V, Z]],
      ["VCZ", [V, C, Z]],
      ["ZVC", [Z, V, C]],
    ] as [string, Photo[]][])("both people read every pack while it is open: %s", async (_, photos) => {
      const { user, id } = await start();
      let view = await getReportChat(user, id);
      for (let i = 0; i < 4 && view.question?.kind !== "suspect"; i++) view = await say(user, id, view, "not known");
      await say(user, id, view, "Zorvix 80");
      view = await show(user, id, ...photos);
      expect(isAsked(view)).toBe(true);
      const reviewer = (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message).join("\n");
      const reporter = view.summary.attention.map((n) => n.message).join("\n");
      for (const pack of ["Velpran 40", "Zorvix 40", "Cardomir 40"])
        for (const text of [reviewer, reporter])
          expect(text).toMatch(new RegExp(`says "Zorvix 80", the packs? .*"${pack}"`));
      // Nobody knows it: the packs are still named, and only what is in the report is said to be there.
      const after = await say(user, id, view, "not known");
      const open = after.summary.attention
        .map((n) => n.message)
        .filter((m) => /not known which one the patient took/.test(m));
      const told = (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message);
      for (const m of open) expect(told).toContain(m);
      const inReport = await names(user, id);
      for (const pack of ["Velpran 40", "Zorvix 40", "Cardomir 40"]) {
        const note = open.find((m) => m.includes(`"${pack}"`));
        expect(note ?? inReport.join(), `named: ${pack}`).toContain(pack);
        if (note) expect(/Both are in the report/.test(note), note).toBe(inReport.includes(pack));
      }
    });
    const ORDERS: [string, Photo[]][] = [
      ["another medicine first", [N, V, Z]],
      ["the other brand last", [N, Z, V]],
      ["another medicine between them", [V, N, Z]],
      ["another medicine last", [Z, V, N]],
    ];

    describe.each(ORDERS)("%s", (_, photos) => {
      it.each([
        ["Zorvix 80", "Zorvix 40"],
        ["Zorvix 80", "Velpran 40"],
        ["Velpran 80", "Velpran 40"],
        ["Velpran 80", "Zorvix 40"],
        ["telmisartan 80 mg", "Zorvix 40"],
      ])("one question names both, and the answer says the pack too: %s, then %s", async (name, taken) => {
        const { user, id, view } = await typedAfter(photos, name);
        expect(
          Object.keys(view.question?.options ?? {})
            .slice(0, 3)
            .sort(),
        ).toEqual([name, "Velpran 40", "Zorvix 40"].sort());
        const after = await say(user, id, view, taken);
        expect(settled(after)).toBe(true);
        expect(await suspected(user, id)).toEqual([`${taken} | ${ITS[taken]}`]);
        expect(await names(user, id)).toEqual(["Nuvix 10", taken]);
      });

      it("a batch number names the brand", async () => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        expect(settled(await say(user, id, view, "batch ZX30003"))).toBe(true);
        expect(await suspected(user, id)).toEqual([`Zorvix 40 | ${ITS["Zorvix 40"]}`]);
      });

      it("the typed one has no batch of a pack", async () => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        expect(settled(await say(user, id, view, "Zorvix 80"))).toBe(true);
        expect(await suspected(user, id)).toEqual(["Zorvix 80 |  | "]);
        expect(await names(user, id)).toEqual(["Nuvix 10", "Zorvix 80"]);
      });

      it("“both” of three is asked again with all of them", async () => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        const again = await say(user, id, view, "both");
        expect(again.question?.options).toEqual(view.question?.options);
        expect(settled(await say(user, id, again, "Zorvix 40"))).toBe(true);
        expect(await suspected(user, id)).toEqual([`Zorvix 40 | ${ITS["Zorvix 40"]}`]);
      });

      it("not known is not asked again as the question about the packs", async () => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        const after = await say(user, id, view, "not known");
        expect(settled(after)).toBe(true);
        expect(await suspected(user, id)).toEqual(["Zorvix 80 |  | "]);
        const open = told(after).filter((m) => m.includes("It is not known which one the patient took"));
        expect(open.some((m) => m.includes('"Zorvix 40"') && m.includes('"Velpran 40"'))).toBe(true);
      });

      it("can be undone, and the other brand has its own batch", async () => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        const before = await values(user, id);
        const { undoPair, revision, lockVersion } = await say(user, id, view, "Zorvix 40");
        await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
        const undone = await getReportChat(user, id);
        expect(undone.question?.options).toEqual(view.question?.options);
        expect(await values(user, id)).toEqual(before);
        await say(user, id, undone, "Velpran 40");
        expect(await suspected(user, id)).toEqual([`Velpran 40 | ${ITS["Velpran 40"]}`]);
      });
    });

    // Batch, expiry date and maker belong to the brand that is stored, whatever was chosen before.
    describe("another answer, and packs photographed after it", () => {
      const C: Photo = [
        "pack",
        { name: "Cardomir 40", composition: contents, batchLot: "CM40004", expiryDate: "2030-04" },
      ];
      const D: Photo = [
        "pack",
        { name: "Zorvix 20", composition: "Telmisartan Tablets IP 20 mg", batchLot: "ZX90009", expiryDate: "2031-08" },
      ];
      const ALL: Record<string, string> = {
        ...ITS,
        "Cardomir 40": "CM40004 | 2030-04",
        "Zorvix 20": "ZX90009 | 2031-08",
        "Zorvix 80": " | ",
      };
      const stored = (name: string) => [`${name} | ${ALL[name]}`];
      const shownIn = (view: View) =>
        view.values.suspectedMedicines.map((m) =>
          [m.name.replace(/\s*\(.*/, ""), m.batchLot, m.expiryDate.value].join(" | "),
        );
      const undo = async (user: User, id: string) => {
        const { undoPair, revision, lockVersion } = await getReportChat(user, id);
        await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
        return getReportChat(user, id);
      };
      const typedBefore = async (photos: Photo[], name: string) => {
        const { user, id } = await start();
        let view = await getReportChat(user, id);
        for (let i = 0; i < 4 && view.question?.kind !== "suspect"; i++) view = await say(user, id, view, "not known");
        await say(user, id, view, name);
        return { user, id, view: await show(user, id, ...photos) };
      };

      it.each([
        ["Velpran 40, then Zorvix 40", [N, Z, V], ["Velpran 40", "Zorvix 40"]],
        ["the third brand, then the first", [N, V, Z, C], ["Cardomir 40", "Zorvix 40"]],
        ["three answers", [N, Z, C, V], ["Cardomir 40", "Velpran 40", "Zorvix 40"]],
        ["two packs, then the typed one", [N, V, Z, C], ["Zorvix 40", "Cardomir 40", "Zorvix 80"]],
        ["the typed one, then a pack", [V, N, Z], ["Zorvix 80", "Zorvix 40"]],
      ] as [string, Photo[], string[]][])("an answer that was undone says nothing: %s", async (_, photos, answers) => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80");
        let asked = view;
        for (const [i, answer] of answers.entries()) {
          if (i) asked = await undo(user, id);
          const after = await say(user, id, asked, answer);
          expect(shownIn(after)).toEqual(stored(answer));
          expect(shownIn(await getReportChat(user, id))).toEqual(stored(answer));
          expect(await suspected(user, id)).toEqual(stored(answer));
        }
      });

      describe.each([
        ["typed after the photos", (name: string) => typedAfter([N, V, Z], name)],
        ["typed before the photos", (name: string) => typedBefore([V, Z], name)],
      ])("%s", (_, begin) => {
        it.each([
          ["Velpran 40", C, "Cardomir 40"],
          ["Velpran 40", D, "Zorvix 20"],
          ["Zorvix 80", C, "Cardomir 40"],
          ["Zorvix 80", D, "Zorvix 20"],
          ["Velpran 40", C, "Zorvix 40"],
        ] as [string, Photo, string][])("a new pack is asked about: %s", async (first, late, then) => {
          const { user, id, view } = await begin("Zorvix 80");
          await say(user, id, view, first);
          const again = await show(user, id, late);
          expect(isAsked(again)).toBe(true);
          expect(Object.keys(again.question!.options!)).toEqual(
            expect.arrayContaining(["Zorvix 80", late[1]!.name!, then]),
          );
          // Until it is answered the report has what was said before.
          expect(await suspected(user, id)).toEqual(stored(first));
          const after = await say(user, id, again, then);
          expect(settled(after)).toBe(true);
          expect(await suspected(user, id)).toEqual(stored(then));
          expect(shownIn(await getReportChat(user, id))).toEqual(stored(then));
          expect(isAsked(await undo(user, id))).toBe(true);
          expect(await suspected(user, id)).toEqual(stored(first));
        });
      });

      describe("a pack of another product, photographed before the pack of the one that was typed", () => {
        const PACKS: Record<string, Photo> = {
          A: V,
          B: Z,
          C,
          D,
          E: ["pack", { name: "Zorvix 40", composition: contents, batchLot: "ZX50005", expiryDate: "2031-05" }],
          F: ["pack", { name: "Velpran 40", composition: contents, batchLot: "VP80008", expiryDate: "2032-08" }],
          N,
        };
        const NAMED: Record<string, string> = { A: "Velpran 40", C: "Cardomir 40", D: "Zorvix 20", F: "Velpran 40" };
        const typedInForm = async () => {
          const { user, id } = await start({
            suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Zorvix 40" }],
          });
          return { user, id, view: await getReportChat(user, id) };
        };
        const others = async (user: User, id: string) =>
          (await values(user, id)).concomitantProducts.map((m) => m.name.replace(/\s*\(.*/, ""));
        const ways = [
          ["in the chat", () => typedBefore([], "Zorvix 40")],
          ["in the form", typedInForm],
        ] as const;

        it.each(["AN", "NA", "ACN", "NCA"])(
          "typed after the photos of others, its own pack last: %s",
          async (order) => {
            const { user, id, view } = await typedAfter(
              [...order].map((k) => PACKS[k]),
              "Zorvix 40",
            );
            expect(view.question?.kind).not.toBe("suspect");
            const after = await show(user, id, Z);
            expect(await suspected(user, id)).toEqual(stored("Zorvix 40"));
            expect(await others(user, id)).toEqual(["Nuvix 10"]);
            for (const name of [...order].flatMap((k) => NAMED[k] ?? []))
              expect(told(after).join("\n")).toContain(name);
          },
        );

        describe.each(ways)("typed %s", (_, begin) => {
          it.each(["AB", "ACB", "AEB", "ABC", "CAB", "CBA", "ADB", "ABEC", "ABFE", "FAEB", "ANB"])(
            "is no medicine of the report, and the note names it: %s",
            async (order) => {
              const { user, id } = await begin();
              const view = await show(user, id, ...[...order].map((k) => PACKS[k]));
              const [first] = [...order].filter((k) => k === "B" || k === "E");
              const lot = first === "B" ? "ZX30003 | 2029-03" : "ZX50005 | 2031-05";
              expect(await suspected(user, id)).toEqual([`Zorvix 40 | ${lot}`]);
              expect(await others(user, id)).toEqual(order.includes("N") ? ["Nuvix 10"] : []);
              const reviewer = await notesForReviewer(db, id, await values(user, id));
              for (const notes of [told(view), reviewer.map((n) => n.message)])
                for (const name of [...order].flatMap((k) => NAMED[k] ?? [])) expect(notes.join("\n")).toContain(name);
              // Which of the two boxes of Zorvix 40 it was is asked, in whatever order they were photographed.
              expect(view.question?.field === "pack").toBe(order.includes("E") && order.includes("B"));
              // A photo more, or the chat opened again, changes nothing.
              await show(user, id, PACKS.A);
              expect(await suspected(user, id)).toEqual([`Zorvix 40 | ${lot}`]);
              expect(await others(user, id)).toEqual(order.includes("N") ? ["Nuvix 10"] : []);
            },
          );

          it("stays when the reporter told something about it", async () => {
            const { user, id } = await begin();
            const view = await show(user, id, V);
            expect(await others(user, id)).toEqual(["Velpran 40"]);
            await tell(user, id, view, "Velpran 40 was taken once daily", [
              { field: "frequency", value: "once daily", name: "Velpran 40" },
            ]);
            await show(user, id, Z);
            expect(await others(user, id)).toEqual(["Velpran 40"]);
          });

          it("stays when something was typed for it in the form", async () => {
            const { user, id } = await begin();
            await show(user, id, V);
            const { c } = await loadCase(user, id);
            const now = toFormValues(c);
            await saveDraft(user, id, c.lockVersion, {
              ...now,
              concomitantProducts: now.concomitantProducts.map((m) => ({ ...m, indication: "High blood pressure" })),
            });
            await show(user, id, Z);
            expect(await others(user, id)).toEqual(["Velpran 40"]);
            expect((await values(user, id)).concomitantProducts[0].indication).toBe("High blood pressure");
          });

          it("stays when a prescription has it", async () => {
            const { user, id } = await begin();
            await show(user, id, V, ["prescription", { name: "Velpran 40" }]);
            await show(user, id, Z);
            expect(await others(user, id)).toEqual(["Velpran 40"]);
          });
        });
      });

      it.each(["AM22222", "NO33333"])(
        "two packs of the product that was taken, only one shows its contents: %s",
        async (lot) => {
          const front = { name: "Zorvix 10 mg tablets" };
          const { user, id } = await typedBefore(
            [
              ["pack", { ...front, composition: "Amitriptyline 10 mg", batchLot: "AM22222", expiryDate: "2027-05" }],
              ["pack", { ...front, batchLot: "NO33333", expiryDate: "2028-09" }],
            ],
            "Zorvix 20 mg tablet",
          );
          let view = await getReportChat(user, id);
          expect(isAsked(view)).toBe(true);
          view = await say(user, id, view, front.name);
          for (let i = 0; i < 6 && view.question?.field !== "pack"; i++) view = await say(user, id, view, "not known");
          await say(user, id, view, lot);
          expect(await suspected(user, id)).toEqual([
            `${front.name} | ${lot} | ${lot === "AM22222" ? "2027-05" : "2028-09"}`,
          ]);
          expect(await names(user, id)).toEqual([front.name]);
        },
      );

      it.each([
        ["the same pack", V],
        ["another medicine", N],
      ] as [string, Photo][])("is not asked again for a photo of %s", async (_, late) => {
        const { user, id, view } = await typedAfter([N, V, Z], "Zorvix 80");
        await say(user, id, view, "Velpran 40");
        expect(settled(await show(user, id, late))).toBe(true);
        expect(await suspected(user, id)).toEqual(stored("Velpran 40"));
      });

      it.each([...ORDERS, ["the other brand first", [Z, N, V]], ["both brands, then another", [V, Z, N]]] as [
        string,
        Photo[],
      ][])("two were typed and the packs are of a third strength: %s", async (_, photos) => {
        const { user, id, view } = await typedAfter(photos, "Zorvix 80 and Velpran 20");
        expect(["pair", "pack", "taken"]).not.toContain(view.question?.field);
        let last = view;
        for (let i = 0; i < 9 && last.question; i++) last = await say(user, id, last, "not known");
        expect((await suspected(user, id)).sort()).toEqual(["Velpran 20 |  | ", "Zorvix 80 |  | "]);
        expect(await names(user, id)).toEqual(["Nuvix 10", "Velpran 20", "Zorvix 80"]);
        // What the packs show is not lost.
        for (const pack of ["Velpran 40, batch VP20002", "Zorvix 40, batch ZX30003"])
          expect(told(last).some((m) => m.includes(pack))).toBe(true);
      });
    });

    it.each(["Zorvix 40", "Velpran 40"])("typed before the photos: %s", async (taken) => {
      const { user, id } = await start();
      let view = await getReportChat(user, id);
      for (let i = 0; i < 4 && view.question?.kind !== "suspect"; i++) view = await say(user, id, view, "not known");
      await say(user, id, view, "Zorvix 80");
      view = await show(user, id, V, Z);
      for (let i = 0; i < 4 && !isAsked(view); i++) view = await say(user, id, view, "not known");
      expect(Object.keys(view.question?.options ?? {})).toEqual(expect.arrayContaining(["Velpran 40", "Zorvix 40"]));
      expect(settled(await say(user, id, view, taken))).toBe(true);
      expect(await suspected(user, id)).toEqual([`${taken} | ${ITS[taken]}`]);
      expect(await names(user, id)).toEqual([taken]);
    });

    it.each(["Zorvix 40", "Velpran 40"])("written on a prescription: %s", async (taken) => {
      const { user, id } = await start();
      let view = await show(user, id, ["prescription", { name: EIGHTY, ...DOSE }], V, Z);
      for (let i = 0; i < 4 && !isAsked(view); i++) view = await say(user, id, view, "not known");
      expect(Object.keys(view.question?.options ?? {})).toEqual(expect.arrayContaining(["Velpran 40", "Zorvix 40"]));
      expect(settled(await say(user, id, view, taken))).toBe(true);
      expect(await suspected(user, id)).toEqual([`${taken} | ${ITS[taken]}`]);
      expect(await names(user, id)).toEqual([taken]);
    });
  });
});

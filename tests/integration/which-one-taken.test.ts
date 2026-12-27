import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine, toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, undoMedicinePair } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The prescription says one product and the pack is another: "Which one did the patient take?" The report has the one
// that was taken with its own details. The dose of the prescribed one never stands with the pack, nor the batch of the
// pack with the prescribed one, and the reviewer can see what was left out.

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
    expect(await notes()).toEqual([]);
  });
});

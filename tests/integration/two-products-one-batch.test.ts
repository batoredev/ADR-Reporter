import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Two photos with one batch number that print two products of one medicine: 250 mg and 500 mg, a tablet and a capsule.
// One pack cannot say both, so the reporter is asked once which one was taken, and the report has that one's details.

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

type Page = { kind: string; initials?: string; facts?: Case[]; medicines?: Shown[] };
const add = (user: User, id: string, { kind, initials, facts = [], medicines = [] }: Page) =>
  doc(user, id, facts, medicines, { kind, initials });

const RX = (...medicines: Shown[]): Page => ({ kind: "PRESCRIPTION", medicines });
const BOX = (...medicines: Shown[]): Page => ({ kind: "MEDICINE_PACK", medicines });
const known = {
  ...blank,
  reactionTerms: "Rash",
  reactionStartDate: { value: "2026-11-10", approx: false },
  outcome: "RECOVERING",
  seriousAnswer: "NO",
};
type View = Awaited<ReturnType<typeof getReportChat>>;
const answer = async (user: User, id: string, content: string) => {
  const { question, revision, lockVersion } = await getReportChat(user, id);
  return sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision,
    lockVersion,
    content,
    questionKey: question?.key ?? null,
  });
};
const notes = (view: View) => view.summary.attention.map((n) => n.message).join("\n");

const LOT = { batchLot: "AB12345", expiryDate: "2029-05" };
const pack = (name: string, more: Shown = {}) => BOX({ name, ...LOT, ...more });
const suspect = async (user: User, id: string) => {
  const v = await values(user, id);
  expect([...v.suspectedMedicines, ...v.concomitantProducts]).toHaveLength(1);
  const [m] = v.suspectedMedicines;
  return [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | ");
};
/** Answers the other questions with "Not known" until one that shows choices of packs, or none is left. */
async function untilPack(user: User, id: string): Promise<View> {
  let view = await getReportChat(user, id);
  for (let n = 0; n < 40 && view.question && !["pack", "owner", "pair"].includes(view.question.kind ?? ""); n++)
    view = await answer(user, id, "Not known");
  return view;
}
const shownIn = (view: View) => Object.values(view.question?.options ?? {});
const reportOf = async (...pages: Page[]) => {
  const { user, id } = await start(known);
  for (const page of pages) await add(user, id, page);
  return { user, id };
};
const A = "Testora 250 mg tablet",
  B = "Testora 500 mg tablet";

describe.skipIf(!hasTestDb)("two products of one medicine on one batch number", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe.each([
    [A, B],
    ["Amoxicillin 250 mg capsule", "Amoxicillin 500 mg capsule"],
    [A, "Testora 250 mg capsule"],
    ["Testora 125 mg/5 mL syrup", "Testora 250 mg/10 mL syrup"],
    [B, "Testora XR 500 mg tablet"],
    ["Metoprolol succinate 50 mg tablet", "Metoprolol tartrate 50 mg tablet"],
    [A, "~Testora 500 mg tablet"],
  ])("%s and %s", (one, two) => {
    it.each([
      ["the first", false],
      ["the second", true],
    ])(
      "asks once which was taken, and %s photo's details are in the report",
      async (_, second) => {
        for (const names of [
          [one, two],
          [two, one],
        ]) {
          const maker = (name: string) => (name === one ? "Aurora" : "Delta");
          const { user, id } = await reportOf(...names.map((n) => pack(n, { manufacturer: maker(n) })));
          const view = await untilPack(user, id);
          const plain = names.map((n) => n.replace("~", ""));
          expect(view.question?.text).toMatch(/: the photos show 2 packs\. Which one did the patient take\?$/);
          expect([...shownIn(view)].sort()).toEqual(
            names.map((n) => `${n.replace("~", "")}, batch AB12345, expiry May 2029`).sort(),
          );
          const taken = plain[Number(second)];
          const key = Object.keys(view.question!.options!).find((k) => k.startsWith(taken))!;
          const ai = vi.spyOn(provider, "generateWithFallback");
          await answer(user, id, key);
          expect(ai).not.toHaveBeenCalled();
          expect(await suspect(user, id)).toBe(`${taken} | AB12345 | 2029-05 | ${maker(names[Number(second)])}`);
          const after = await untilPack(user, id);
          expect(after.question).toBeNull();
          expect(notes(after)).not.toMatch(/different strengths|appears as|packs|Sources differ/);
        }
      },
      60_000,
    );
  });

  it("“Not known” keeps what both photos show, and says that the name is one of the two", async () => {
    const { user, id } = await reportOf(pack(A, { manufacturer: "Aurora" }), pack(B, { manufacturer: "Delta" }));
    await untilPack(user, id);
    const view = await answer(user, id, "Not known");
    expect(await suspect(user, id)).toBe(`${A} | AB12345 | 2029-05 | `);
    expect(notes(view)).toMatch(
      /The photos show 2 packs: Testora 250 mg tablet, batch AB12345, .*; Testora 500 mg tablet, batch .* It is not known which one the patient took/,
    );
    expect(notes(view)).not.toMatch(/different strengths/);
    expect((await untilPack(user, id)).question).toBeNull();
    // Neither after a second photo of one of them.
    await add(user, id, pack(B, { manufacturer: "Delta" }));
    expect((await untilPack(user, id)).question).toBeNull();
    expect(await suspect(user, id)).toBe(`${A} | AB12345 | 2029-05 | `);
  });

  it.each(["500", "500 mg", "the 500 one", "testora 500mg tablet", "second one", "it was 500"])(
    "understands “%s” without the AI",
    async (said) => {
      const { user, id } = await reportOf(pack(A), pack(B));
      await untilPack(user, id);
      const ai = vi.spyOn(provider, "generateWithFallback");
      await answer(user, id, said);
      expect(ai).not.toHaveBeenCalled();
      expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | `);
    },
  );

  it("“650”, which is on neither pack, is no batch number", async () => {
    const { user, id } = await reportOf(pack(A), pack(B));
    await untilPack(user, id);
    await answer(user, id, "650");
    expect(await suspect(user, id)).toMatch(/ \| AB12345 \| 2029-05 \| $/);
  });

  it("is not asked when the name typed in the form tells it, and the other pack is still mentioned", async () => {
    const { user, id } = await start({ ...known, suspectedMedicines: [{ ...emptySuspectedMedicine(), name: B }] });
    await add(user, id, pack(A, { manufacturer: "Aurora" }));
    await add(user, id, pack(B, { manufacturer: "Delta" }));
    const view = await untilPack(user, id);
    expect(view.question).toBeNull();
    expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | Delta`);
    expect(notes(view)).toContain("The photos show 2 packs: Testora 250 mg tablet, batch AB12345");
  });
  it("is asked when the name typed in the form leaves the strength out", async () => {
    const { user, id } = await start({
      ...known,
      suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Testora" }],
    });
    await add(user, id, pack(A));
    await add(user, id, pack(B));
    expect((await untilPack(user, id)).question?.kind).toBe("pack");
    await answer(user, id, "500");
    expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | `);
  });

  it.each([
    ["before", true],
    ["after", false],
  ])(
    "two strips in one photo, %s a prescription of one of them, are two entries with their own details when both were taken",
    async (_, first) => {
      const strips = BOX({ name: A, ...LOT, manufacturer: "Aurora" }, { name: B, ...LOT, manufacturer: "Delta" });
      const rx = RX({ name: B, dose: "1 tab" });
      const { user, id } = await reportOf(...(first ? [strips, rx] : [rx, strips]));
      expect((await untilPack(user, id)).question?.field).toBe("taken");
      expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | Delta`);
      let view = await answer(user, id, "both");
      expect(view.question?.kind).toBe("suspect");
      view = await answer(user, id, B);
      const v = await values(user, id);
      expect(v.concomitantProducts.map((m) => `${m.name} | ${m.dose}`)).toEqual([`${A} | `]);
      expect(v.suspectedMedicines.map((m) => `${m.name} | ${m.manufacturer} | ${m.dose}`).sort()).toEqual([
        `${B} | Delta | 1 tab`,
      ]);
    },
  );

  it.each<[string, Shown[]]>([
    [
      "two strips of one batch",
      [
        { name: A, ...LOT },
        { name: A, ...LOT, manufacturer: "Aurora" },
      ],
    ],
    [
      "the front and the strip",
      [
        { name: A, manufacturer: "Aurora" },
        { name: "Testora", ...LOT },
      ],
    ],
    ["the front and the back", [{ name: A, manufacturer: "Aurora" }, { ...LOT }]],
  ])("%s in one photo are one entry", async (_, shown) => {
    const { user, id } = await reportOf(BOX(...shown));
    expect(await suspect(user, id)).toBe(`${A} | AB12345 | 2029-05 | Aurora`);
    // Photographed once more, each on its own.
    for (const one of shown) await add(user, id, BOX(one));
    expect(await suspect(user, id)).toBe(`${A} | AB12345 | 2029-05 | Aurora`);
    expect((await untilPack(user, id)).question).toBeNull();
  });
  it("a back beside two fronts in one photo is asked about", async () => {
    const { user, id } = await reportOf(BOX({ name: A }, { name: B }, { ...LOT }));
    const view = await untilPack(user, id);
    expect(view.question?.kind).toBe("owner");
    expect(shownIn(view)).toEqual([A, B, "None of these"]);
    expect((await values(user, id)).suspectedMedicines.map((m) => m.batchLot)).toEqual(["", ""]);
    await answer(user, id, B);
    expect((await values(user, id)).suspectedMedicines.map((m) => `${m.name} ${m.batchLot}`)).toEqual([
      `${A} `,
      `${B} AB12345`,
    ]);
  });

  describe("what the reporter types in the form stays, also when it is of the other pack", () => {
    const OTHER = { batchLot: "CD67890", expiryDate: "2030-01", manufacturer: "Delta" };
    const typeIn = async (user: User, id: string, change: object) => {
      const { c } = await loadCase(user, id);
      const v = toFormValues(c);
      Object.assign(v.suspectedMedicines[0], change);
      await saveDraft(user, id, c.lockVersion, v);
    };
    it.each([
      ["with a prescription", [RX({ name: A, dose: "1 tab" })]],
      ["without one", []],
    ])("the batch number, %s", async (_, rx) => {
      const { user, id } = await reportOf(...rx, pack(A, { manufacturer: "Aurora" }), pack(B, OTHER));
      expect(await suspect(user, id)).toBe(`${A} | AB12345 | 2029-05 | Aurora`);
      await typeIn(user, id, { batchLot: "CD67890", expiryDate: { value: "2030-01", approx: false } });
      // Another photo, and the questions after it, change nothing of that.
      await add(user, id, pack(A, { manufacturer: "Aurora" }));
      expect(await suspect(user, id)).toContain(" | CD67890 | 2030-01 | ");
      await untilPack(user, id);
      expect(await suspect(user, id)).toContain(" | CD67890 | 2030-01 | ");
    });
    it("the maker and the expiry date", async () => {
      const { user, id } = await reportOf(pack(A, { manufacturer: "Aurora" }), pack(B, { manufacturer: "Delta" }));
      const before = await suspect(user, id);
      const maker = before.includes("Aurora") ? "Delta" : "Aurora";
      await typeIn(user, id, { manufacturer: maker });
      await add(user, id, pack(A, { manufacturer: "Aurora" }));
      expect(await suspect(user, id)).toMatch(new RegExp(` \\| ${maker}$`));
    });
    it("the name: the details are then those of its pack", async () => {
      const { user, id } = await reportOf(pack(A, { manufacturer: "Aurora" }), pack(B, OTHER));
      await typeIn(user, id, { name: B });
      await add(user, id, pack(A, { manufacturer: "Aurora" }));
      expect(await suspect(user, id)).toBe(`${B} | CD67890 | 2030-01 | Delta`);
      expect((await untilPack(user, id)).question).toBeNull();
    });
  });

  it("a typed batch number that both show does not tell which: the question stays", async () => {
    const { user, id } = await reportOf(pack(A), pack(B));
    await answer(user, id, "batch AB12345");
    const view = await untilPack(user, id);
    expect(view.question?.kind).toBe("pack");
    await answer(user, id, B);
    expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | `);
    expect((await untilPack(user, id)).question).toBeNull();
  });

  it("is asked before the questions that name the medicine", async () => {
    const { user, id } = await reportOf(pack(A), pack(B));
    expect((await getReportChat(user, id)).question?.kind).toBe("pack");
  });

  it("is asked when the fronts show no batch number at all, and nothing is mixed", async () => {
    const { user, id } = await reportOf(BOX({ name: A }), BOX({ name: B }));
    const view = await untilPack(user, id);
    expect(shownIn(view)).toEqual([A, B]);
    await answer(user, id, B);
    expect(await suspect(user, id)).toBe(`${B} |  |  | `);
    expect(notes(await getReportChat(user, id))).not.toMatch(/different strengths|packs/);
  });

  it.each([
    [B, `${B} |  | 2029-05 | `],
    [A, `${A} | AB12345 | 2029-05 | `],
  ])("a batch that only the photo of 250 mg shows is not put beside 500 mg: %s", async (taken, report) => {
    const { user, id } = await reportOf(pack(A), BOX({ name: B, expiryDate: "2029-05" }));
    const view = await untilPack(user, id);
    const key = Object.entries(view.question!.options!).find(([, label]) => label.startsWith(taken))![0];
    await answer(user, id, key);
    expect(await suspect(user, id)).toBe(report);
  });

  describe("a back without a name", () => {
    const back = (more: Shown = {}) => BOX({ ...LOT, ...more });
    it("with the shared batch is no third pack", async () => {
      for (const pages of [
        [pack(A), pack(B), back()],
        [back(), pack(A), pack(B)],
      ]) {
        const { user, id } = await reportOf(...pages);
        expect(shownIn(await untilPack(user, id))).toHaveLength(2);
        await answer(user, id, B);
        expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | `);
        expect((await untilPack(user, id)).question).toBeNull();
      }
    });
    it("goes with the front of its maker", async () => {
      const { user, id } = await reportOf(
        BOX({ name: A, manufacturer: "Aurora" }),
        BOX({ name: B, manufacturer: "Delta" }),
        back({ manufacturer: "Delta" }),
      );
      expect(shownIn(await untilPack(user, id)).sort()).toEqual([A, `${B}, batch AB12345, expiry May 2029`]);
      const [key] = Object.entries((await getReportChat(user, id)).question!.options!).find(([, l]) =>
        l.startsWith(B),
      )!;
      await answer(user, id, key);
      expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | Delta`);
    });
    it("is asked about when it may be of either front", async () => {
      const { user, id } = await reportOf(BOX({ name: A }), BOX({ name: B }), back());
      expect(await suspect(user, id)).toBe(`${A} |  |  | `);
      expect(shownIn(await untilPack(user, id))).toEqual([A, B]);
      await answer(user, id, B);
      const view = await untilPack(user, id);
      expect(view.question?.kind).toBe("owner");
      expect(shownIn(view)).toEqual([B, "None of these"]);
      await answer(user, id, B);
      expect(await suspect(user, id)).toBe(`${B} | AB12345 | 2029-05 | `);
      expect((await untilPack(user, id)).question).toBeNull();
    });
  });

  it.each([
    [
      "before the packs",
      [RX({ name: B, dose: "1 tab" }), pack(A, { manufacturer: "Aurora" }), pack(B, { manufacturer: "Delta" })],
    ],
    [
      "after the packs",
      [pack(A, { manufacturer: "Aurora" }), pack(B, { manufacturer: "Delta" }), RX({ name: B, dose: "1 tab" })],
    ],
  ])("the details are those of the pack that was taken, whatever the prescription names, %s", async (_, pages) => {
    for (const [taken, maker, dose] of [
      [A, "Aurora", ""],
      [B, "Delta", "1 tab"],
    ]) {
      const { user, id } = await reportOf(...pages);
      expect((await untilPack(user, id)).question?.text).toContain(`The prescription says "${B}"`);
      const view = await answer(user, id, taken);
      expect(await suspect(user, id)).toBe(`${taken} | AB12345 | 2029-05 | ${maker}`);
      expect((await values(user, id)).suspectedMedicines[0].dose).toBe(dose);
      const told = view.summary.info.map((n) => n.message).join("\n");
      expect(told).toContain(
        taken === A
          ? `The prescription says "${B}" (1 tab). The patient took "${A}"`
          : `The photos also show a pack of "${A}" (batch AB12345, expiry May 2029, Aurora). The patient took "${B}"`,
      );
      expect((await untilPack(user, id)).question).toBeNull();
    }
  });
  it("also when the two packs have a batch each", async () => {
    const other = { batchLot: "CD67890", expiryDate: "2030-01", manufacturer: "Delta" };
    const pages = [pack(A, { manufacturer: "Aurora" }), pack(B, other), RX({ name: B, dose: "1 tab" })];
    for (const order of [pages, [pages[2], pages[0], pages[1]]]) {
      for (const [said, row] of [
        ["AB12345", `${A} | AB12345 | 2029-05 | Aurora`],
        ["batch no. CD67890", `${B} | CD67890 | 2030-01 | Delta`],
      ]) {
        const { user, id } = await reportOf(...order);
        await untilPack(user, id);
        await answer(user, id, said);
        expect(await suspect(user, id)).toBe(row);
      }
    }
  });

  it.each([
    [A, "Testora"],
    [A, "Testora tablet"],
    [A, "Testora 250"],
    [A, "Testora 250 mg film coated tablets"],
    ["Testora 0.5 g tablet", B],
    [A, "~Testora 260 mg tablet"],
  ])("%s and %s are one pack: nothing is asked", async (one, two) => {
    for (const names of [
      [one, two],
      [two, one],
    ]) {
      const { user, id } = await reportOf(...names.map((n) => pack(n)));
      expect((await untilPack(user, id)).question).toBeNull();
      expect(await suspect(user, id)).toMatch(/^Testora (?:250|500|0\.5).* \| AB12345 \| 2029-05 \| $/);
      expect(notes(await getReportChat(user, id))).not.toMatch(/different strengths|packs/);
    }
  });
});

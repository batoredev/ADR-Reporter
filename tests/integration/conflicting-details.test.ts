import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState } from "@/lib/domain/report-chat";
import { buildCaseSnapshot } from "@/lib/domain/snapshot";
import * as provider from "@/server/ai/provider";
import { generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, type ReportChatView } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
type Photo = [kind: "prescription" | "pack", ...medicines: Partial<Record<keyof Med, string>>[]];

const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
/** A photo like no other: the same photo added twice is stored once. */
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
  const { output } = await provider.configuredProviders({ AI_PROVIDER: "fixture" })[0].generate({
    task: "extract-document",
    system: "",
    prompt: "",
    schema: chatExtractionSchema,
  });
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
          (m) => ({ ...blank, ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, read(v)])) }) as Med,
        ),
        extraFields: [],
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
const say = (user: User, id: string, view: ReportChatView, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
async function start() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [] }));
  return { user, id };
}
/** The medicines as they are stored, read again from the database. */
async function rows(user: User, id: string) {
  const { c } = await loadCase(user, id);
  return [...c.suspectedMedicines, ...c.concomitantProducts];
}
const conflicts = async (id: string) =>
  chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state).notes.filter(
    (n) => n.kind === "CONFLICT",
  );
/** The words printed on every page of the report's form. */
async function printed(user: User, id: string) {
  const { c } = await loadCase(user, id);
  const { bytes } = await generatePvpiPdf(buildCaseSnapshot(c), {
    caseNumber: c.caseNumber,
    mode: "draft",
    versionLabel: "draft",
    generatedOn: "23/12/2026",
    fictional: true,
  });
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const words: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++)
      words.push(
        ...(await (await pdf.getPage(i)).getTextContent()).items.flatMap((item) => ("str" in item ? [item.str] : [])),
      );
    // The form prints the micro sign as the Greek letter that looks the same.
    return words.join(" ").normalize("NFKC").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

describe.skipIf(!hasTestDb)("details that differ between two photos of one medicine", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  const micro = String.fromCharCode(0xb5);
  const mu = String.fromCharCode(0x3bc);
  it.each([
    ["dose", "0.5 mg", "5.0 mg"],
    ["dose", ".5 mg", "5 mg"],
    // A comma may be a decimal point: "0,125 mg" is never 125 mg.
    ["dose", "0,125 mg", "125 mg"],
    ["dose", "0,25 mg", "25 mg"],
    ["dose", "2,5 mg", "5 mg"],
    ["dose", "2,5 mg", "25 mg"],
    ["dose", "1,125 mg", "1.125 mg"],
    ["dose", "5,000 IU", "5 IU"],
    ["dose", "10,00,000 IU", "1,00,000 IU"],
    ["dose", "5 mg", "5 g"],
    ["dose", `5 ${micro}g`, "5 g"],
    ["dose", `5 ${mu}g`, "5 g"],
    ["dose", "5 mcg", "5 g"],
    ["dose", "10 mg/5 mL", "5 mg/10 mL"],
    ["dose", "125 mg/5 mL", "250 mg/10 mL"],
    ["dose", "1 500 mg", "1500 mg"],
    ["dose", "1  500 mg", "1500 mg"],
    ["dose", "500 mg/125 mg", "125 mg/500 mg"],
    ["dose", "Amoxicillin 500 mg, clavulanic acid 125 mg", "Amoxicillin 125 mg, clavulanic acid 500 mg"],
    ["dose", "1 mg morning 2 mg night", "1 mg night 2 mg morning"],
    ["dose", "1/2 tablet", "1-2 tablets"],
    ["dose", "Alpha 5 mg + Beta 10 mg", "Beta 5 mg + Alpha 10 mg"],
    ["dose", "1 tablet before food", "1 tablet after food"],
    ["dose", "less than 5 mg", "5 mg"],
    ["dose", "<5 mg", ">5 mg"],
    ["frequency", "1-0-0", "0-0-1"],
    ["frequency", "1-0-1", "0-1-0"],
  ] as const)(
    "shows both values of the %s, %s and %s, and keeps the first until it is corrected",
    async (field, a, b) => {
      for (const [first, second] of [
        [a, b],
        [b, a],
      ]) {
        const { user, id } = await start();
        await show(
          user,
          id,
          ["prescription", { name: "Warfarin", [field]: first }],
          ["prescription", { name: "Warfarin", [field]: second }],
        );
        const kept = await rows(user, id);
        expect(kept.map((r) => r[field])).toEqual([first]);
        const [conflict, ...more] = await conflicts(id);
        expect(more).toEqual([]);
        expect(conflict?.message ?? "no conflict shown").toContain(`"${second}"`);
        expect(conflict?.message ?? "no conflict shown").toContain(`"${first}"`);
        // Opening the report again still shows it.
        expect((await getReportChat(user, id)).summary.attention.map((n) => n.message)).toContain(conflict.message);
        // The reporter's own correction is what is stored and printed.
        const { c } = await loadCase(user, id);
        const values = toFormValues(c);
        const row = [...values.suspectedMedicines, ...values.concomitantProducts].find((m) => m.name === "Warfarin")!;
        row[field] = second;
        await saveDraft(user, id, c.lockVersion, values);
        await getReportChat(user, id);
        expect((await rows(user, id)).map((r) => r[field])).toEqual([second]);
        expect(await printed(user, id)).toContain(second.normalize("NFKC").replace(/\s+/g, " "));
      }
    },
    60_000,
  );

  it.each([
    ["dose", "5.0 mg", "5 mg"],
    ["dose", "500mg", "500 mg"],
    ["dose", "5 mcg", `5 ${micro}g`],
    ["dose", `5 ${micro}g`, `5 ${mu}g`],
    ["dose", "10 mg/5 mL", "10mg / 5ml"],
    ["dose", "5,000 IU", "5000 IU"],
    ["dose", "10,00,000 IU", "1000000 IU"],
    ["dose", "0,125 mg", "0.125 mg"],
    ["dose", "2,5 mg", "2.5 mg"],
    ["frequency", "1-0-1", "BD"],
  ] as const)(
    "says nothing when the %s is written in two ways, %s and %s",
    async (field, a, b) => {
      for (const [first, second] of [
        [a, b],
        [b, a],
      ]) {
        const { user, id } = await start();
        await show(
          user,
          id,
          ["prescription", { name: "Warfarin", [field]: first }],
          ["prescription", { name: "Warfarin", [field]: second }],
        );
        expect(await rows(user, id)).toHaveLength(1);
        expect(await conflicts(id)).toEqual([]);
      }
    },
    60_000,
  );

  it.each([
    ["Tab Digoxin 0,125 mg once daily", "Digoxin", "0,125 mg"],
    ["Tab Digoxin .25 mg OD", "Digoxin", ".25 mg"],
    ["Tab Warfarin 2,5 mg HS", "Warfarin", "2,5 mg"],
    ["Inj Heparin 5,000 IU SC", "Heparin", "5,000 IU"],
    ["T. Dolo 650 1/2 tab BD", "Dolo", "1/2 tab"],
  ])(
    "saves and prints the dose of the typed line %s as it was typed",
    async (line, name, dose) => {
      const { user, id } = await start();
      const view = await getReportChat(user, id);
      // The assistant reads the name and no dose: the app fills that in from the line.
      vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: { updates: [], roles: [] },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      await say(user, id, view, `He was taking ${line}`);
      const saved = (await rows(user, id)).filter((r) => r.name?.includes(name));
      expect(saved.map((r) => r.dose)).toEqual([dose]);
      expect(await printed(user, id)).toContain(dose);
    },
    30_000,
  );

  it("tells the reporter about two batch numbers with the same characters in another order", async () => {
    for (const [first, second] of [
      ["A-100", "100-A"],
      ["100-A", "A-100"],
    ]) {
      const { user, id } = await start();
      await show(
        user,
        id,
        ["prescription", { name: "Warfarin 5 mg tablet" }],
        ["pack", { name: "Warfarin 5 mg tablet", batchLot: first }],
        ["pack", { name: "Warfarin 5 mg tablet", batchLot: second }],
      );
      const told = (await conflicts(id)).map((n) => n.message).join(" ");
      expect(told).toContain(first);
      expect(told).toContain(second);
    }
  }, 60_000);

  it.each([
    ["Amoxicillin 125 mg/5 mL syrup", "Amoxicillin 250 mg/10 mL syrup"],
    ["Amoxicillin 500 mg + Clavulanic acid 125 mg tablet", "Amoxicillin 125 mg + Clavulanic acid 500 mg tablet"],
  ])(
    "keeps %s and %s as two entries of the report",
    async (a, b) => {
      for (const names of [
        [a, b],
        [b, a],
      ]) {
        const { user, id } = await start();
        const view = await show(user, id, ["prescription", { name: names[0] }, { name: names[1] }]);
        if (view.question?.kind === "suspect") await say(user, id, view, names[0]);
        await getReportChat(user, id);
        expect((await rows(user, id)).map((r) => r.name).sort()).toEqual([a, b].sort());
      }
    },
    60_000,
  );

  it("never gives a pack's batch to another medicine while it is asked whether they are one", async () => {
    const photos: Photo[] = [
      ["prescription", { name: "Amphotericin B 50 mg", dose: "50 mg" }],
      ["pack", { name: "Liposomal Amphotericin B 50 mg", batchLot: "AM445566" }],
    ];
    for (const order of [photos, [...photos].reverse()]) {
      const { user, id } = await start();
      let view = await show(user, id, ...order);
      const batches = async () =>
        (await rows(user, id)).map((r) => [r.name, r.dose, "batchLot" in r ? (r.batchLot ?? "") : ""]);
      /** Everything entered for the plain medicine; before the answer it may not be entered yet. */
      const plain = async () => (await batches()).filter(([name]) => !/liposomal/i.test(name ?? ""));
      expect(view.question?.kind).toBe("pair");
      expect((await plain()).filter(([, , batch]) => batch)).toEqual([]);
      view = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      if (view.question?.kind === "suspect") view = await say(user, id, view, "Amphotericin B 50 mg");
      await getReportChat(user, id);
      expect(await plain()).toEqual([["Amphotericin B 50 mg", "50 mg", ""]]);
      // The batch is not lost either: it stays with the medicine whose pack shows it.
      const kept = chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);
      const owners = Object.values(kept.medicines).filter((m) => m.packs.some((p) => p.batch === "AM445566"));
      expect(owners.map((m) => m.name)).toEqual([expect.stringMatching(/liposomal/i)]);
      expect(await printed(user, id)).toContain("Amphotericin B 50 mg");
    }
  }, 60_000);

  const lots = async (a: string, b: string) => {
    const { user, id } = await start();
    const pack = (batchLot: string): Photo => [
      "pack",
      { name: "Paracetamol 650 mg tablet", batchLot, expiryDate: "2027-10" },
    ];
    let view = await show(user, id, pack(a), pack(b));
    for (let i = 0; i < 12 && view.question && view.question.field !== "batchLot"; i++)
      view = await say(
        user,
        id,
        view,
        view.question.kind === "suspect" ? Object.keys(view.question.options!)[0] : "not known",
      );
    expect(Object.keys(view.question?.options ?? {}).sort()).toEqual([a, b].sort());
    return { user, id, view, pack };
  };
  const batches = async (user: User, id: string) =>
    (await rows(user, id)).map((r) => ("batchLot" in r ? (r.batchLot ?? "") : ""));
  it.each(["both", "neither", "none", "yes", "two packs", "can't read it", "the first one"])(
    "never saves the answer %s as a batch number",
    async (answer) => {
      const { user, id, view } = await lots("DL123456", "DL123457");
      const before = await batches(user, id);
      vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: { updates: [], roles: [] },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      await say(user, id, view, answer);
      expect(await batches(user, id)).toEqual(before);
    },
    30_000,
  );
  it("keeps two packs one character apart as two entries once the reporter adds the second", async () => {
    for (const [a, b] of [
      ["DL123456", "DL123457"],
      ["DL123457", "DL123456"],
    ]) {
      const { user, id, view, pack } = await lots(a, b);
      await say(user, id, view, a);
      const { c } = await loadCase(user, id);
      const values = toFormValues(c);
      values.suspectedMedicines.push({ ...values.suspectedMedicines[0], id: undefined, batchLot: b });
      await saveDraft(user, id, c.lockVersion, values);
      await getReportChat(user, id);
      expect(await batches(user, id)).toEqual([a, b]);
      // Another photo of the second pack, and a prescription, join neither to the other.
      await show(user, id, pack(b), ["prescription", { name: "Paracetamol 650 mg tablet", dose: "1 tab" }]);
      expect(await batches(user, id)).toEqual([a, b]);
      const text = await printed(user, id);
      expect(text).toContain(a);
      expect(text).toContain(b);
    }
  }, 60_000);
  it.each([
    ["6 months", 6, "MONTHS"],
    ["18 months", 18, "MONTHS"],
    ["10 days", 10, "DAYS"],
    ["2 years", 2, "YEARS"],
    ["18 yrs", 18, "YEARS"],
  ] as const)("keeps the unit the reporter gives with an age: %s", async (said, value, unit) => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form({ ageValue: "", ageUnit: "" }));
    await say(user, id, await getReportChat(user, id), said);
    await getReportChat(user, id);
    const { c } = await loadCase(user, id);
    expect([c.ageValue, c.ageUnit]).toEqual([value, unit]);
    expect(await printed(user, id)).toContain(`${value} ${unit.toLowerCase()}`);
  });

  // Two medicines in the report, so a pack without a name cannot be matched to one.
  const two: Photo = ["prescription", { name: "Warfarin 5 mg tablet" }, { name: "Cetirizine 10 mg tablet" }];
  const unmatched = async (id: string) =>
    chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state)
      .notes.filter((n) => n.key.startsWith("pack:"))
      .map((n) => n.message)
      .join(" ");
  it("lists each pack without a name when one photo shows two of them", async () => {
    const { user, id } = await start();
    await show(user, id, two, [
      "pack",
      { batchLot: "KX44120", expiryDate: "2027-10" },
      { batchLot: "PL90331", expiryDate: "2028-02" },
    ]);
    const told = await unmatched(id);
    expect(told).toContain("KX44120");
    expect(told).toContain("PL90331");
  }, 60_000);
  it("keeps both makers of two packs without a name that share a batch number", async () => {
    const { user, id } = await start();
    await show(user, id, two, ["pack", { batchLot: "KX44120", manufacturer: "Sava" }], two, [
      "pack",
      { batchLot: "KX44120", manufacturer: "Nimbus Pharma" },
    ]);
    const told = await unmatched(id);
    expect(told).toContain("Sava");
    expect(told).toContain("Nimbus Pharma");
  }, 60_000);

  it("works out the route from the form the entry ends up with, whichever photo was added first", async () => {
    const photos: Photo[] = [
      ["prescription", { name: "Paracetamol 250 mg suppository" }],
      ["pack", { name: "Paracetamol 250 mg tablet", batchLot: "PC445566" }],
    ];
    for (const order of [photos, [...photos].reverse()]) {
      const { user, id } = await start();
      await show(user, id, ...order);
      const found = await rows(user, id);
      expect(found.length).toBeGreaterThan(0);
      for (const row of found)
        expect(row.route ?? "").not.toMatch(/suppository/i.test(row.name ?? "") ? /oral/i : /rectal/i);
    }
  }, 60_000);

  it.each([
    ["Paracetamol 250 mg suppository", "Paracetamol 250 mg tablet"],
    ["Diclofenac 50 mg tablet", "Diclofenac gel 1%"],
  ])(
    "never puts on the prescribed %s the batch and maker of a pack of %s",
    async (prescribed, packed) => {
      const pack = { name: packed, batchLot: "PC445566", manufacturer: "Cipla" };
      const photos: Photo[] = [
        ["prescription", { name: prescribed }],
        ["pack", pack],
      ];
      const held = async (user: User, id: string) =>
        (await rows(user, id)).map((r) => [
          r.name,
          "batchLot" in r ? r.batchLot : null,
          "manufacturer" in r ? r.manufacturer : null,
        ]);
      for (const order of [photos, [...photos].reverse()])
        for (const suspected of [prescribed, packed]) {
          const { user, id } = await start();
          const view = await show(user, id, ...order);
          for (const [name, batch, maker] of await held(user, id))
            expect([name, batch, maker]).toEqual(
              name === packed ? [packed, "PC445566", "Cipla"] : [prescribed, null, null],
            );
          // Whether the pack is the prescribed medicine is asked, not assumed.
          expect(view.question?.kind).toBe("pair");
          const after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
          // The second medicine enters the report with the answer to which of them is suspected.
          expect(after.question?.kind).toBe("suspect");
          await say(user, id, after, suspected);
          const { c } = await loadCase(user, id);
          expect(c.suspectedMedicines.map((m) => [m.name, m.batchLot, m.manufacturer])).toEqual([
            suspected === packed ? [packed, "PC445566", "Cipla"] : [prescribed, null, null],
          ]);
          // The form keeps no batch for the other medicines, so only its name is there to compare.
          expect(c.concomitantProducts.map((m) => m.name)).toEqual([suspected === packed ? prescribed : packed]);
        }
    },
    60_000,
  );

  describe("a prescription with two lines of one ingredient", () => {
    const pairs = [
      ["Diclofenac gel", "Diclofenac 50 mg tablet"],
      ["Cefixime 200 mg tablet", "Cefixime 400 mg tablet"],
      ["Metformin 500 mg tablet", "Metformin XR 1000 mg tablet"],
    ];
    const photosOf = (a: string, b: string): Record<string, Photo> => ({
      prescription: [
        "prescription",
        { name: a, dose: "1 unit", frequency: "1-0-1" },
        { name: b, dose: "2 units", frequency: "0-0-1" },
      ],
      "first pack": ["pack", { name: a, batchLot: "AAA10001", expiryDate: "2027-08" }],
      "second pack": ["pack", { name: b, batchLot: "BBB20002", expiryDate: "2028-01" }],
    });
    /** Adds the photos, answers the suspected medicine once they are read, and adds the photos that come later. */
    async function entered(pair: string[], suspected: string, first: string[], later: string[]) {
      const [a, b] = pair;
      const photos = photosOf(a, b);
      const { user, id } = await start();
      let view = await show(user, id, ...first.map((name) => photos[name]));
      expect(view.question?.kind).toBe("suspect");
      view = await say(user, id, view, suspected);
      if (later.length) await show(user, id, ...later.map((name) => photos[name]));
      const { c } = await loadCase(user, id);
      return [
        ...c.suspectedMedicines.map((m) => ["suspected", m.name, m.dose, m.frequency, m.batchLot]),
        ...c.concomitantProducts.map((m) => ["other", m.name, m.dose, m.frequency]),
      ];
    }
    const wanted = ([a, b]: string[], suspected: string, packs: string[]) => {
      const own = (name: string) => (name === a ? [a, "1 unit", "1-0-1"] : [b, "2 units", "0-0-1"]);
      const batch = suspected === a ? ["first pack", "AAA10001"] : ["second pack", "BBB20002"];
      return [
        ["suspected", ...own(suspected), packs.includes(batch[0]) ? batch[1] : null],
        ["other", ...own(suspected === a ? b : a)],
      ];
    };
    const everyLine = pairs.flatMap((pair) => pair.map((suspected) => [suspected, pair] as const));
    it.each(everyLine)(
      "keeps each line's dose, frequency and pack when %s is the suspected one",
      async (suspected, pair) => {
        for (const [first, later] of [
          [["prescription"], ["first pack", "second pack"]],
          [["prescription"], ["second pack", "first pack"]],
          [["prescription", "first pack", "second pack"], []],
          [["first pack", "second pack", "prescription"], []],
          [["second pack", "first pack", "prescription"], []],
          [["second pack", "prescription"], ["first pack"]],
        ])
          expect(await entered(pair, suspected, first, later), [...first, "|", ...later].join(", ")).toEqual(
            wanted(pair, suspected, [...first, ...later]),
          );
      },
      60_000,
    );
    it.each(everyLine)(
      "enters no line twice when the prescription is photographed again and %s is the suspected one",
      async (suspected, pair) => {
        for (const [first, later] of [
          [["prescription"], ["prescription"]],
          [["prescription", "second pack"], ["prescription"]],
          [["first pack", "second pack", "prescription"], ["prescription"]],
          [["prescription", "prescription"], []],
          [["second pack", "prescription", "prescription"], []],
        ])
          expect(await entered(pair, suspected, first, later), [...first, "|", ...later].join(", ")).toEqual(
            wanted(pair, suspected, [...first, ...later]),
          );
      },
      60_000,
    );
  });

  it.each([
    [
      "said to be another medicine",
      [
        ["pack", { name: "Diclofenac 50 mg tablet", batchLot: "PC445566" }],
        ["prescription", { name: "Diclofenac gel" }],
      ],
      "Diclofenac gel",
    ],
    [
      "on a second prescription",
      [
        ["prescription", { name: "Diclofenac gel" }],
        ["prescription", { name: "Cetirizine 10 mg" }],
      ],
      "Cetirizine 10 mg",
    ],
  ] as [string, Photo[], string][])(
    "names a medicine %s that is not in the report yet, for the reporter may submit without answering",
    async (_, photos, waiting) => {
      const { user, id } = await start();
      let view = await show(user, id, ...photos);
      if (view.question?.kind === "pair")
        view = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(view.question?.kind).toBe("suspect");
      const told = view.summary.attention.map((n) => `${n.label}: ${n.message}`);
      if (!(await rows(user, id)).some((r) => r.name === waiting)) expect(told.join("\n")).toContain(waiting);
      const all = [...view.summary.attention, ...view.summary.info].map((n) => n.message).join("\n");
      expect(all).not.toMatch(/the only medicine in this report|recognised as the same medicine/i);
    },
    30_000,
  );

  it("never takes the strength of another product for the dose of the entry", async () => {
    const { user, id } = await start();
    const view = await show(user, id, ["prescription", { name: "Cefixime 400 mg tablet", dose: "1 tablet" }]);
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates: [], roles: [] },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    await say(user, id, view, "He also took Cefixime 200 mg tablet");
    expect((await rows(user, id)).find((r) => r.name === "Cefixime 400 mg tablet")?.dose).toBe("1 tablet");
  }, 30_000);

  it.each(["6 months", "6 महीने", "6 महिने", "6 mahine"])(
    "never records an age typed as %s in years, whatever unit the AI gives",
    async (typed) => {
      for (const unit of ["MONTHS", "YEARS", null]) {
        const { user, id } = await start();
        await db.adrCase.update({ where: { id }, data: { ageValue: null, ageUnit: null } });
        const view = await show(user, id, ["prescription", { name: "Paracetamol 120 mg/5 ml syrup" }]);
        const update = { entity: "case", entityName: "", sourceText: `The patient is ${typed} old`, uncertain: false };
        vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
          output: {
            roles: [],
            updates: [
              { ...update, field: "ageValue", value: "6" },
              ...(unit ? [{ ...update, field: "ageUnit", value: unit }] : []),
            ],
          },
          provider: "fixture",
          model: "test",
          meta: {},
          attempts: [],
        } as never);
        await say(user, id, view, update.sourceText);
        const { c } = await loadCase(user, id);
        expect([c.ageValue, c.ageUnit], `the AI says ${unit}`).toEqual([6, "MONTHS"]);
      }
    },
    30_000,
  );

  /** The AI's reading of the next message. */
  const reading = (updates: object[], roles: object[] = []) =>
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates, roles },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);

  it.each(["He should have been given 200 mg, not 400 mg", "After the rash he was given 200 mg instead of 400 mg"])(
    "keeps the medicine that the patient took when told: %s",
    async (words) => {
      const { user, id } = await start();
      const name = "Cefixime 400 mg tablet";
      const view = await show(user, id, ["prescription", { name }], ["pack", { name, batchLot: "AB12345" }]);
      reading([]);
      await say(user, id, view, words);
      expect((await rows(user, id)).map((r) => [r.name, "batchLot" in r && r.batchLot])).toEqual([[name, "AB12345"]]);
    },
    30_000,
  );

  it("never makes a child of 6 six days old because of a rash six days ago: the unit is asked", async () => {
    const { user, id } = await start();
    await db.adrCase.update({ where: { id }, data: { ageValue: null, ageUnit: null } });
    const view = await show(user, id, ["prescription", { name: "Paracetamol 120 mg/5 ml syrup" }]);
    const words = "She is 6, the rash came 6 days ago";
    const said = { entity: "case", entityName: "", sourceText: words, approximate: false, uncertain: false };
    reading([
      { ...said, field: "ageValue", value: "6" },
      { ...said, field: "ageUnit", value: "YEARS" },
    ]);
    const after = await say(user, id, view, words);
    const { c } = await loadCase(user, id);
    expect([c.ageValue, c.ageUnit]).toEqual([6, null]);
    expect(after.question?.text).toBe("Is the patient 6 years or 6 months old?");
  }, 30_000);

  describe("two suspected strengths of one medicine, edited in the form after the first question", () => {
    const names = ["Cefixime 200 mg tablet", "Cefixime 400 mg tablet"];
    async function answeredOnce(answer: string) {
      const { user, id } = await start();
      let view = await show(user, id, ["prescription", { name: names[0] }, { name: names[1] }]);
      reading(
        [],
        names.map((entityName) => ({ entityName, role: "SUSPECTED", sourceText: "both are suspected" })),
      );
      view = await say(user, id, view, "not known");
      reading([]);
      expect(view.question?.text).toBe(`What was done with ${names[0]} after the reaction?`);
      await say(user, id, view, answer);
      return { user, id };
    }
    async function edit(user: User, id: string, change: (medicines: { name: string }[]) => void) {
      const { c } = await loadCase(user, id);
      const values = toFormValues(c);
      change(values.suspectedMedicines);
      await saveDraft(user, id, c.lockVersion, values);
      return getReportChat(user, id);
    }

    it.each([0, 1])(
      "keeps the answers about entry %i on it once it is renamed",
      async (index) => {
        const { user, id } = await answeredOnce("Drug withdrawn");
        const other = "Azithromycin 500 mg tablet";
        let view = await edit(user, id, (medicines) => (medicines[index].name = other));
        for (let i = 0; i < 6 && view.question; i++)
          view = await say(user, id, view, view.question.field === "actionTaken" ? "Dose not changed" : "not known");
        const { c } = await loadCase(user, id);
        expect(c.suspectedMedicines.map((m) => [m.name, m.actionTaken])).toEqual([
          [index ? names[0] : other, "DRUG_WITHDRAWN"],
          [index ? other : names[1], "DOSE_NOT_CHANGED"],
        ]);
      },
      60_000,
    );

    it("still asks about the second once the first, whose question was skipped, is removed", async () => {
      const { user, id } = await answeredOnce("not known");
      const view = await edit(user, id, (medicines) => medicines.splice(0, 1));
      expect(view.question?.text).toBe(`What was done with ${names[1]} after the reaction?`);
    }, 60_000);
  });
});

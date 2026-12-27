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

// A pack that is of another form, type or salt than the prescription says: the reporter is asked which one was taken,
// nothing is taken from one for the other, and the answer lasts. One with another ingredient is shown beside the
// prescribed one. In either order of photos.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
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
async function show(user: User, id: string, kind: "prescription" | "pack", ...medicines: Shown[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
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
  return getReportChat(user, id);
}
/** A report with everything but its medicines. */
async function draft() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  return { user, id };
}
const ORDERS = ["prescription first", "pack first"] as const;
async function both(order: (typeof ORDERS)[number], prescribed: Shown, ...packs: Shown[]) {
  const { user, id } = await draft();
  const photos = [
    () => show(user, id, "prescription", prescribed),
    ...packs.map((pack) => () => show(user, id, "pack", pack)),
  ];
  for (const step of order === "pack first" ? [...photos.slice(1), photos[0]] : photos) await step();
  return { user, id, view: await getReportChat(user, id) };
}
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
async function rows(user: User, id: string) {
  const { c } = await loadCase(user, id);
  return [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => ({
    name: m.name ?? "",
    dose: m.dose ?? "",
    route: m.route ?? "",
    batch: "batchLot" in m ? (m.batchLot ?? "") : "",
  }));
}
const warnings = (view: View) =>
  view.summary.attention.map((n) => n.message).filter((m) => !m.startsWith("The only medicine in this report"));

const RX = { dose: "1 tablet", frequency: "1-0-1" };
const LIPOSOMAL: [Shown, Shown] = [
  { name: "Inj. Amphotericin B 50 mg", dose: "50 mg", route: "IV" },
  { name: "Ambisome", composition: "Liposomal Amphotericin B 50 mg", batchLot: "AA1009" },
];
const DIFFERENT: [string, Shown, Shown][] = [
  ["type, on the label only", ...LIPOSOMAL],
  [
    "type",
    { name: "T. Metoprolol 50 mg", ...RX },
    { name: "Metolar XR 50", composition: "Metoprolol Succinate Extended Release Tablets 50 mg", batchLot: "AA1003" },
  ],
  [
    "type, of another brand",
    { name: "Glycomet SR 500", ...RX },
    { name: "Obimet 500", composition: "Metformin Hydrochloride Tablets 500 mg", batchLot: "AA1004" },
  ],
  [
    "salt",
    { name: "T. Metoprolol tartrate 50 mg", ...RX },
    { name: "Metoprolol succinate 50 mg", composition: "Metoprolol Succinate Tablets 50 mg", batchLot: "AA1005" },
  ],
  [
    "form",
    { name: "Paracetamol 250 mg syrup", dose: "5 ml", frequency: "1-0-1" },
    { name: "Paracetamol 250 mg tablets", composition: "Paracetamol Tablets IP 250 mg", batchLot: "AA1006" },
  ],
  [
    "form, on the label only",
    { name: "Ibuprofen gel", frequency: "1-0-1" },
    { name: "Brufen 400", composition: "Ibuprofen Tablets IP 400 mg", batchLot: "AA1014" },
  ],
  [
    "place it is used",
    { name: "Ciprofloxacin eye drops", dose: "1 drop", frequency: "1-1-1" },
    { name: "Ciprofloxacin ear drops 0.3%", composition: "Ciprofloxacin Ear Drops 0.3%", batchLot: "AA1007" },
  ],
];
const inOrders = DIFFERENT.flatMap((c) => ORDERS.map((order) => [c[0], order, c] as const));

describe.skipIf(!hasTestDb)("a pack that differs from the prescription", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each(inOrders)(
    "in its %s is what the report has when the patient took it, and the prescribed one is told: %s",
    async (_, order, [, prescribed, pack]) => {
      const { user, id, view } = await both(order, prescribed, pack);
      expect(view.question?.kind).toBe("pair");
      expect(view.question?.text).toContain(prescribed.name);
      expect(view.question?.text).toContain(pack.name);
      for (const row of await rows(user, id)) if (row.name.includes(prescribed.name!)) expect(row.batch).toBe("");
      const [first, second] = Object.keys(view.question!.options!);
      expect(first).toContain(prescribed.name);
      expect(second).toContain(pack.name);
      const after = await say(user, id, view, second);
      const saved = await rows(user, id);
      expect(saved).toHaveLength(1);
      expect(saved[0].name.startsWith(pack.name!)).toBe(true);
      // The prescribed dose is that of the other one.
      expect(saved[0]).toMatchObject({ batch: pack.batchLot, dose: "" });
      const told = after.summary.info.filter((n) => n.message.includes(`The prescription says "${prescribed.name}"`));
      expect(told.map((n) => n.message)).toEqual([expect.stringContaining(`The patient took "${pack.name}`)]);
      if (prescribed.dose) expect(told[0].message).toContain(prescribed.dose);
      expect(warnings(after)).toEqual([]);
      // The answer lasts: another photo of the pack asks nothing and changes nothing.
      const again = await show(user, id, "pack", pack);
      expect(again.question?.kind).not.toBe("pair");
      expect(await rows(user, id)).toEqual(saved);
      expect(warnings(again)).toEqual(warnings(after));
    },
    90_000,
  );

  it.each(inOrders)(
    "in its %s is a medicine of its own when the reporter says so: %s",
    async (_, order, [, prescribed, pack]) => {
      const { user, id, view } = await both(order, prescribed, pack);
      let after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      if (after.question?.kind === "suspect") after = await say(user, id, after, pack.name!);
      const saved = await rows(user, id);
      expect(saved).toHaveLength(2);
      const [own, asked] = [
        saved.find((r) => r.name.startsWith(pack.name!)),
        saved.find((r) => r.name === prescribed.name),
      ];
      expect(asked).toMatchObject({ batch: "" });
      expect(own).toMatchObject({ batch: pack.batchLot });
      // Its name says what is in it, in whichever order the photos came.
      const words = (text: string): string[] => text.toLowerCase().match(/[a-z]+/g) ?? [];
      const missing = words(pack.composition!).filter((w) => !words(own!.name).includes(w));
      if (!pack.name!.startsWith(prescribed.name!.split(" ").find((w) => w.length > 4)!)) expect(missing).toEqual([]);
      const again = await show(user, id, "pack", pack);
      expect(again.question?.kind).not.toBe("pair");
      expect(await rows(user, id)).toEqual(saved);
    },
    90_000,
  );

  it.each(ORDERS)(
    "says what the label adds when the name of the pack does not show it: %s",
    async (order) => {
      const { view } = await both(order, ...LIPOSOMAL);
      expect(view.question?.text).toBe(
        'The prescription says "Inj. Amphotericin B 50 mg", the pack "Ambisome (Liposomal Amphotericin B 50 mg)". Which one did the patient take?',
      );
    },
    60_000,
  );

  it.each(ORDERS)(
    "knows the pack again on a photo that shows only its name: %s",
    async (order) => {
      const back = { name: "Ambisome", expiryDate: "2027-10", batchLot: "AA1009" };
      const { composition, name } = LIPOSOMAL[1];
      const { user, id, view } = await both(order, LIPOSOMAL[0], { name, composition }, back);
      expect(view.question?.kind).toBe("pair");
      for (const row of await rows(user, id)) if (row.name.startsWith("Inj.")) expect(row.batch).toBe("");
      const after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(after.question?.kind).toBe("suspect");
      expect(Object.keys(after.question?.options ?? {})).toHaveLength(2);
    },
    60_000,
  );

  it.each(ORDERS)(
    "is one medicine when its brand is on one photo and its contents on the other: %s",
    async (order) => {
      const [prescribed, pack] = [DIFFERENT[1][1], DIFFERENT[1][2]];
      const { user, id, view } = await both(
        order,
        prescribed,
        { name: pack.name, batchLot: "AA1003" },
        { name: pack.composition, batchLot: "AA1003" },
      );
      expect(view.question?.kind).toBe("pair");
      const after = await say(user, id, view, Object.keys(view.question!.options!)[1]);
      expect(after.question?.kind).not.toBe("pair");
      expect((await rows(user, id)).map((r) => r.batch)).toEqual(["AA1003"]);
    },
    60_000,
  );

  it.each([
    [
      { name: "Seloken 50", ...RX },
      { name: "Seloken 50", composition: "Metoprolol Succinate Extended Release Tablets 50 mg" },
    ],
    [
      { name: "Taxim-O 200", ...RX },
      { name: "Zifi 200", composition: "Cefixime Dispersible Tablets 200 mg" },
    ],
    [
      { name: "T. Cefixime 200 mg", ...RX },
      { name: "Taxim-O 200", composition: "Cefixime Tablets IP 200 mg" },
    ],
    [
      { name: "Tab Omeprazole 20 mg", ...RX },
      { name: "Omez", composition: "Omeprazole Capsules IP 20 mg" },
    ],
  ] as [Shown, Shown][])(
    "is not asked about when nothing says that it differs: %o",
    async (prescribed, pack) => {
      for (const order of ORDERS) {
        const { user, id, view } = await both(order, prescribed, { ...pack, batchLot: "AA1020" });
        expect(view.question?.kind).not.toBe("pair");
        expect((await rows(user, id)).map((r) => r.batch)).toEqual(["AA1020"]);
        expect(warnings(view).filter((m) => m.includes("another"))).toEqual([]);
      }
    },
    60_000,
  );

  it("keeps a name typed in the form after the answer", async () => {
    const { user, id, view } = await both("pack first", ...LIPOSOMAL);
    await say(user, id, view, Object.keys(view.question!.options!)[1]);
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.suspectedMedicines[0].name = "Ambisome 50 mg vial";
    await saveDraft(user, id, c.lockVersion, values);
    await show(user, id, "pack", LIPOSOMAL[1]);
    expect((await rows(user, id)).map((r) => r.name)).toEqual(["Ambisome 50 mg vial"]);
  }, 60_000);

  it("gives the route its label states at once", async () => {
    const { user, id, view } = await both(
      "prescription first",
      { name: "T. Augmentin 625", ...RX },
      { name: "Mox 500", composition: "Amoxycillin Capsules IP 500 mg", batchLot: "AA1012" },
    );
    expect(view.question?.kind).toBe("suspect");
    await say(user, id, view, "Mox 500");
    expect((await rows(user, id)).map((r) => r.route)).toEqual(["Oral", "Oral"]);
  }, 60_000);

  it.each(
    ORDERS.flatMap((order) => [
      [
        order,
        "T. Amoxicillin 500 mg",
        { name: "Augmentin 625", composition: "Amoxycillin 500 mg + Clavulanic Acid 125 mg" },
      ] as const,
      [order, "T. Augmentin 625", { name: "Mox 500", composition: "Amoxycillin Capsules IP 500 mg" }] as const,
    ]),
  )(
    "with more or fewer ingredients is shown beside the prescribed one: %s, %s",
    async (order, name, pack) => {
      const { user, id, view } = await both(order, { name, ...RX }, { ...pack, batchLot: "AA1011" });
      const after =
        view.question?.kind === "suspect" ? await say(user, id, view, Object.keys(view.question.options!)[0]) : view;
      expect(await rows(user, id)).toHaveLength(2);
      const told = warnings(after).filter((m) => m.includes(`"${name}"`) && m.includes(`"${pack.name}`));
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/ingredient/);
      // Taken out in the form: there is nothing left to compare.
      const { c } = await loadCase(user, id);
      await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), concomitantProducts: [] });
      expect(warnings(await getReportChat(user, id)).filter((m) => /ingredient/.test(m))).toEqual([]);
    },
    60_000,
  );

  it("says nothing about shared ingredients when the prescription has both", async () => {
    const { user, id } = await draft();
    await show(user, id, "prescription", { name: "T. Amoxicillin 500 mg", ...RX }, { name: "T. Augmentin 625", ...RX });
    let view = await show(user, id, "pack", {
      name: "Augmentin 625",
      composition: "Amoxycillin 500 mg + Clavulanic Acid 125 mg",
    });
    if (view.question?.kind === "suspect") view = await say(user, id, view, Object.keys(view.question.options!)[0]);
    expect(await rows(user, id)).toHaveLength(2);
    expect(warnings(view).filter((m) => /ingredient/.test(m))).toEqual([]);
  }, 60_000);
});

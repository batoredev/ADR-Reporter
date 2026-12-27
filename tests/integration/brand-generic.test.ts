import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptyConcomitantProduct, emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState } from "@/lib/domain/report-chat";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// One medicine entered twice, by its brand and by its generic name. A photo of the pack prints both, so by ingredient
// it fits either entry: its batch, expiry and maker belong to the entry with the name printed on the pack.

type User = Awaited<ReturnType<typeof userFor>>;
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
async function typed(suspected: string[], concomitant: string[] = []) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(
    user,
    id,
    0,
    form({
      suspectedMedicines: suspected.map((name) => ({ ...emptySuspectedMedicine(), name })),
      concomitantProducts: concomitant.map((name) => ({ ...emptyConcomitantProduct(), name })),
    }),
  );
  return { user, id };
}
async function rows(user: User, id: string) {
  const { c } = await loadCase(user, id);
  return c.suspectedMedicines.map((m) => ({
    name: m.name,
    batch: m.batchLot ?? "",
    expiry: m.expiryDate ?? "",
    maker: m.manufacturer ?? "",
  }));
}
const notesOf = async (id: string) =>
  chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state).notes;
const dolo = {
  name: "Dolo 650",
  composition: "Paracetamol Tablets IP 650 mg",
  batchLot: "DOBS4021",
  expiryDate: "2027-10",
  manufacturer: "Micro Labs Limited",
};
const zorvix = {
  name: "Zorvix",
  composition: "Zorvixinib Tablets 10 mg",
  batchLot: "ZX20261",
  expiryDate: "2027-05",
  manufacturer: "Nimbus Pharma",
};

describe.skipIf(!hasTestDb)("a brand entry beside a generic entry of the same medicine", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  const empty = { batch: "", expiry: "", maker: "" };
  const of = (pack: Shown) => ({ batch: pack.batchLot, expiry: pack.expiryDate, maker: pack.manufacturer });
  const packNotes = async (id: string) => (await notesOf(id)).filter((n) => n.key.startsWith("pack:"));

  it.each([
    ["a listed brand first", ["Dolo 650", "Paracetamol 650 mg"], dolo, "Dolo 650"],
    ["a listed brand second", ["Paracetamol 650 mg", "Dolo 650"], dolo, "Dolo 650"],
    ["an unknown brand first", ["Zorvix", "Zorvixinib 10 mg"], zorvix, "Zorvix"],
    ["an unknown brand second", ["Zorvixinib 10 mg", "Zorvix"], zorvix, "Zorvix"],
    [
      "the generic's own pack",
      ["Dolo 650", "Paracetamol 650 mg"],
      { ...dolo, name: "Paracetamol 650 mg" },
      "Paracetamol 650 mg",
    ],
    [
      "the strength tells",
      ["Cefixime 200 mg", "Cefixime 400 mg"],
      { ...dolo, name: "Taxim-O 400", composition: "Cefixime Tablets 400 mg" },
      "Cefixime 400 mg",
    ],
    ["one of two strengths of a brand", ["Dolo 500", "Dolo 650"], dolo, "Dolo 650"],
  ])(
    "gives the pack's details to the entry they belong to, and to no other: %s",
    async (_, names, pack, owner) => {
      const { user, id } = await typed(names);
      const before = (await loadCase(user, id)).c.suspectedMedicines.map((m) => m.id);
      await show(user, id, "pack", pack);
      const expected = names.map((name) => ({ name, ...(name === owner ? of(pack) : empty) }));
      expect(await rows(user, id)).toEqual(expected);
      expect((await loadCase(user, id)).c.suspectedMedicines.map((m) => m.id)).toEqual(before);
      expect((await notesOf(id)).filter((n) => n.kind === "INVALID")).toEqual([]);
      // Opened again, and the same pack photographed again: nothing moves.
      await show(user, id, "pack", pack);
      expect(await rows(user, id)).toEqual(expected);
    },
    60_000,
  );

  it.each([
    ["two entries with the brand", ["Dolo 650", "Dolo 650", "Paracetamol 650 mg"], dolo],
    ["the brand in another strength", ["Dolo 500", "Paracetamol 650 mg"], dolo],
    ["it fits both", ["Paracetamol", "Paracetamol 650 mg"], dolo],
    ["the brand in another kind", ["Zorvix XR", "Zorvixinib 10 mg"], zorvix],
  ])(
    "leaves the details out, and says so, when it cannot tell: %s",
    async (_, names, pack) => {
      const { user, id } = await typed(names);
      if (names[0] === names[1]) {
        const { c } = await loadCase(user, id);
        await db.suspectedMedicine.update({ where: { id: c.suspectedMedicines[0].id }, data: { dose: "1 tablet" } });
      }
      await show(user, id, "pack", pack);
      expect((await rows(user, id)).map((r) => r.batch)).toEqual(names.map(() => ""));
      expect(await rows(user, id)).toHaveLength(names.length);
      const notes = await packNotes(id);
      expect(notes).toHaveLength(1);
      expect(notes[0].message).toContain(pack.batchLot);
      expect(notes[0].message).toContain(pack.name);
    },
    60_000,
  );

  it("keeps the back of a box with no name off both entries", async () => {
    const { user, id } = await typed(["Dolo 650", "Paracetamol 650 mg"]);
    await show(user, id, "pack", { batchLot: "DOBS4021", expiryDate: "2027-10" });
    expect((await rows(user, id)).map((r) => r.batch)).toEqual(["", ""]);
    expect(await packNotes(id)).toHaveLength(1);
  }, 60_000);

  it("lists every pack of a photo it cannot place", async () => {
    const { user, id } = await typed(["Paracetamol", "Paracetamol 650 mg"]);
    await show(user, id, "pack", dolo, { ...dolo, batchLot: "OTHER77" }, { ...dolo, expiryDate: "2028-01" });
    const told = (await packNotes(id)).map((n) => n.message);
    expect(told).toHaveLength(3);
    expect(told.filter((m) => m.includes("OTHER77"))).toHaveLength(1);
    expect(told.filter((m) => m.includes("2028-01"))).toHaveLength(1);
  }, 60_000);

  it("does not put another batch over the one the entry has", async () => {
    const { user, id } = await typed(["Paracetamol 650 mg", "Dolo 650"]);
    const { c } = await loadCase(user, id);
    await db.suspectedMedicine.update({ where: { id: c.suspectedMedicines[1].id }, data: { batchLot: "TYPED1" } });
    await show(user, id, "pack", dolo);
    expect((await rows(user, id)).map((r) => r.batch)).toEqual(["", "TYPED1"]);
    expect((await notesOf(id)).some((n) => n.kind === "CONFLICT" && n.message.includes("DOBS4021"))).toBe(true);
  }, 60_000);

  const lines = [
    { name: "Cefixime 200 mg", frequency: "1-0-1" },
    { name: "Cefixime 400 mg", frequency: "0-0-1" },
  ];
  const cefixime = { ...dolo, name: "Taxim-O 400", composition: "Cefixime Tablets 400 mg" };
  it.each(["prescription first", "pack first"])(
    "finds the line of a prescription: %s",
    async (order) => {
      const { user, id } = await typed(["Amoxicillin 500 mg"]);
      const show2 = [() => show(user, id, "prescription", ...lines), () => show(user, id, "pack", cefixime)];
      for (const step of order === "pack first" ? show2.reverse() : show2) await step();
      const { c } = await loadCase(user, id);
      const made = [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => [m.name, m.frequency ?? ""]);
      expect(made).toEqual(expect.arrayContaining([["Amoxicillin 500 mg", ""]]));
      expect(made.filter(([name]) => name?.includes("200")).map(([, f]) => f)).toEqual(["1-0-1"]);
      expect(made.filter(([name]) => name?.includes("400")).map(([, f]) => f)).toEqual(["0-0-1"]);
      expect(made).toHaveLength(3);
    },
    60_000,
  );

  it("gives a prescription's line to the entry that has its name", async () => {
    const { user, id } = await typed(["Cefixime 400 mg"]);
    await show(user, id, "prescription", ...lines);
    const { c } = await loadCase(user, id);
    expect(c.suspectedMedicines.map((m) => [m.name, m.frequency])).toEqual([["Cefixime 400 mg", "0-0-1"]]);
    expect(c.concomitantProducts.map((m) => [m.name, m.frequency])).toEqual([["Cefixime 200 mg", "1-0-1"]]);
    await show(user, id, "pack", cefixime);
    expect((await rows(user, id)).map((r) => [r.name, r.batch])).toEqual([["Cefixime 400 mg", "DOBS4021"]]);
  }, 60_000);

  // The answers about one entry of a medicine go to that entry.
  it.each([
    ["the first", "Dolo 650"],
    ["the second", "Paracetamol 650 mg"],
  ])(
    "puts a typed detail on the entry it names: %s",
    async (_, name) => {
      const { user, id } = await typed(["Dolo 650", "Paracetamol 650 mg"]);
      const view = await getReportChat(user, id);
      vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: {
          reply: "",
          roles: [],
          updates: [
            {
              entity: "medicine",
              entityName: name,
              field: "batchLot",
              value: "AB1234",
              sourceText: "batch AB1234",
              approximate: false,
              uncertain: false,
            },
          ],
        },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      await sendReportChatMessage(user, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content: `${name} batch AB1234`,
        questionKey: null,
      });
      expect((await rows(user, id)).map((r) => [r.name, r.batch])).toEqual(
        ["Dolo 650", "Paracetamol 650 mg"].map((n) => [n, n === name ? "AB1234" : ""]),
      );
    },
    60_000,
  );

  // The pack is read first and makes the entry; the prescription then says another type of the medicine.
  it.each(["Metformin XR 500 mg", "Metformin 500 mg", "BOTH"])(
    "keeps a pack read first apart until the reporter says which one was taken: %s",
    async (answer) => {
      const { user, id } = await typed([]);
      await show(user, id, "pack", { name: "Metformin XR 500 mg", batchLot: "MX100" });
      const [made] = (await loadCase(user, id)).c.suspectedMedicines;
      let view = await show(user, id, "prescription", { name: "Metformin 500 mg", frequency: "1-0-1" });
      const all = async () => {
        const { c } = await loadCase(user, id);
        return [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => ({
          id: m.id,
          name: m.name ?? "",
          batch: "batchLot" in m ? (m.batchLot ?? "") : "",
          frequency: m.frequency ?? "",
        }));
      };
      expect(view.question?.kind).toBe("pair");
      expect((await all()).filter((m) => m.batch)).toEqual([
        { id: made.id, name: "Metformin XR 500 mg", batch: "MX100", frequency: "" },
      ]);
      const say = (content: string) =>
        sendReportChatMessage(user, id, {
          requestId: randomUUID(),
          revision: view.revision,
          lockVersion: view.lockVersion,
          content,
          questionKey: view.question?.key ?? null,
        });
      view = await say(answer);
      if (view.question?.kind === "suspect") view = await say("Metformin 500 mg");
      const saved = await all();
      // The frequency is that of the prescribed one, the batch that of the pack.
      if (answer !== "BOTH") {
        const [batch, frequency] = answer.includes("XR") ? ["MX100", ""] : ["", "1-0-1"];
        expect(saved).toEqual([expect.objectContaining({ name: answer, batch, frequency })]);
      } else {
        expect(saved).toHaveLength(2);
        expect(saved.find((m) => m.name === "Metformin 500 mg")).toMatchObject({ batch: "", frequency: "1-0-1" });
        expect(saved.find((m) => m.name.includes("XR"))).toMatchObject({ frequency: "" });
      }
    },
    60_000,
  );

  // Another form is another product: its batch and route never go onto the prescribed one. "Tab." for a capsule is a
  // slip doctors make, so that alone brings no question.
  it.each([
    ["a capsule pack for a “Tab.”", ["Tab. Amoxicillin 500 mg"], "Amoxicillin 500 mg capsule", null, /amoxicillin/i],
    ["a capsule pack for a tablet", ["Amoxicillin 500 mg tablet"], "Amoxicillin 500 mg capsule", "pair", /capsule/i],
    ["a slow capsule for a tablet", ["Metformin 500 mg tablet"], "Metformin XR 500 mg capsule", "pair", /XR/],
    ["a gel for a tablet", ["Diclofenac 50 mg tablet"], "Diclofenac gel 1%", "pair", /gel/],
    ["a gel with its own line", ["Diclofenac 50 mg tablet", "Diclofenac gel 1%"], "Diclofenac gel 1%", null, /gel/],
    ["a gel on the first line", ["Diclofenac gel 1%", "Diclofenac 50 mg tablet"], "Diclofenac gel 1%", null, /gel/],
  ])(
    "gives the batch of %s to the right medicine, in either photo order",
    async (_, lines, pack, asked, owner) => {
      for (const packFirst of [false, true]) {
        const { user, id } = await typed([]);
        const prescription = () => show(user, id, "prescription", ...lines.map((name) => ({ name })));
        if (!packFirst) await prescription();
        await show(user, id, "pack", { name: pack, batchLot: "QK70551", expiryDate: "2027-08" });
        if (packFirst) await prescription();
        const view = await getReportChat(user, id);
        if (asked) expect(view.question?.kind).toBe(asked);
        else expect(view.question?.kind).not.toBe("pair");
        const { medicines } = chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);
        const owners = Object.values(medicines).filter((m) => m.packs.some((p) => p.batch === "QK70551"));
        expect(owners.map((m) => m.name)).toEqual([expect.stringMatching(owner)]);
        for (const m of await rows(user, id)) if (!owner.test(m.name ?? "")) expect(m.batch).toBe("");
      }
    },
    60_000,
  );

  // Photos come in any order. Which of two forms of one ingredient is suspected is the reporter's to say, and the one
  // they name must be the one reported.
  describe("two forms of one ingredient, once the reporter says they are two medicines", () => {
    const own = { name: "Diclofenac gel", batchLot: "OWN10001", expiryDate: "2027-08" };
    const other = { name: "Diclofenac 50 mg tablets", batchLot: "OTH20002", expiryDate: "2028-01" };
    const answer = async (user: User, id: string, content: string) => {
      const view = await getReportChat(user, id);
      return sendReportChatMessage(user, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content,
        questionKey: view.question?.key ?? null,
      });
    };
    const report = async (user: User, id: string) => {
      const { c } = await loadCase(user, id);
      return {
        suspected: c.suspectedMedicines.map((m) => [m.name, m.batchLot ?? ""]),
        others: c.concomitantProducts.map((m) => m.name),
      };
    };
    const orders: ("rx" | "own" | "other")[][] = [
      ["other", "rx"],
      ["rx", "other"],
      ["own", "other", "rx"],
      ["other", "own", "rx"],
      ["other", "rx", "own"],
      ["rx", "own", "other"],
    ];
    it.each(
      orders.flatMap((order) => [own.name, other.name].map((picked) => [picked, order.join(", "), order] as const)),
    )(
      "reports %s as suspected when they name it (%s)",
      async (picked, _, order) => {
        const { user, id } = await typed([]);
        for (const photo of order)
          if (photo === "rx") await show(user, id, "prescription", { name: own.name });
          else await show(user, id, "pack", photo === "own" ? own : other);
        expect((await getReportChat(user, id)).question?.kind).toBe("pair");
        const asked = await answer(user, id, "DIFFERENT");
        expect(asked.question?.kind).toBe("suspect");
        expect(Object.keys(asked.question?.options ?? {}).sort()).toEqual([other.name, own.name].sort());
        await answer(user, id, picked);
        const batch = { [own.name]: order.includes("own") ? own.batchLot : "", [other.name]: other.batchLot };
        const expected = {
          suspected: [[picked, batch[picked]]],
          others: [picked === own.name ? other.name : own.name],
        };
        expect(await report(user, id)).toEqual(expected);
        expect((await notesOf(id)).filter((n) => /only medicine in this report/.test(n.message))).toEqual([]);
        // Another photo of the other pack still belongs to the other medicine.
        await show(user, id, "pack", other);
        expect(await report(user, id)).toEqual(expected);
      },
      60_000,
    );

    it("keeps a batch typed in the form when the prescription tells the two apart", async () => {
      const { user, id } = await typed([]);
      await show(user, id, "pack", own);
      await show(user, id, "pack", other);
      const { c } = await loadCase(user, id);
      const values = toFormValues(c);
      expect(values.suspectedMedicines).toHaveLength(1);
      values.suspectedMedicines[0].batchLot = "HAND7777";
      await saveDraft(user, id, c.lockVersion, values);
      await show(user, id, "prescription", { name: own.name });
      await answer(user, id, "DIFFERENT");
      await answer(user, id, own.name);
      expect((await report(user, id)).suspected).toEqual([[own.name, "HAND7777"]]);
    }, 60_000);
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import fieldMap from "../../docs/reference/adrrf-v1.4-field-map.json";
import { db } from "@/server/db";
import { emptyConcomitantProduct, emptySuspectedMedicine } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState } from "@/lib/domain/report-chat";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import { toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import {
  getReportChat,
  sendReportChatMessage,
  skipChatDocument,
  undoMedicinePair,
  type ReportChatView,
} from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
/** A value read clearly, "?value" for one that was hard to read, or "?value|other" for one read two ways. */
type Shown = Partial<Record<keyof Med | "composition", string>>;

const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (shown: string) => {
  const [value, alternative] = shown.replace(/^\?/, "").split("|");
  return {
    value,
    sourceText: value,
    uncertain: shown.startsWith("?"),
    approximate: false,
    ...(alternative ? { alternative } : {}),
  };
};
let shade = 0;
/** A photo like no other: the same photo added twice is stored once. */
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}.png`, { type: "image/png" });
}

describe.skipIf(!hasTestDb)("report assistant: several photos of one medicine", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  async function setup(medicines: string[] = []) {
    const user = await userFor("pharmacist@demo.test");
    const id = (await createDraft(user)).id;
    await saveDraft(
      user,
      id,
      0,
      form({ suspectedMedicines: medicines.map((name) => ({ ...emptySuspectedMedicine(), name })) }),
    );
    return { user, id };
  }
  type Photo = [kind: "prescription" | "pack", ...medicines: Shown[]];
  /** Adds photos one after the other that are read as given: "prescription" or "pack", and the medicines on each. */
  async function show(user: User, id: string, ...photos: Photo[]) {
    for (const p of photos) await showTogether(user, id, p);
    return getReportChat(user, id);
  }
  /** Adds the photos in one go; they are read one by one. An empty one is not read. */
  async function showTogether(user: User, id: string, ...photos: Photo[]) {
    const fixture = provider.configuredProviders({ AI_PROVIDER: "fixture" })[0];
    const { output } = await fixture.generate({
      task: "extract-document",
      system: "",
      prompt: "",
      schema: chatExtractionSchema,
    });
    const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
    const files = [];
    for (const [kind] of photos) files.push(await photo(`${kind}-${shade}`));
    await uploadChatBatch(user, id, randomUUID(), files);
    for (const [kind, ...medicines] of photos.filter((p) => p.length > 1)) {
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
  const say = (user: User, id: string, view: ReportChatView, content: string) =>
    sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
  /** Skips questions with "not known" until the given kind of question comes up. */
  async function upTo(user: User, id: string, view: ReportChatView, wanted: string) {
    for (let i = 0; i < 15 && view.question && (view.question.kind ?? view.question.field) !== wanted; i++)
      view = await say(
        user,
        id,
        view,
        view.question.kind === "suspect" ? Object.keys(view.question.options!)[0] : "not known",
      );
    expect(view.question?.kind ?? view.question?.field).toBe(wanted);
    return view;
  }
  async function medicines(user: User, id: string) {
    const { c } = await loadCase(user, id);
    return [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => m.name);
  }
  const suspect = async (user: User, id: string) => (await loadCase(user, id)).c.suspectedMedicines[0];
  const saved = async (id: string) =>
    chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);

  it("uses the prescription's name for every photo of the medicine, however the packs were read", async () => {
    const { user, id } = await setup();
    await show(
      user,
      id,
      ["pack", { name: "Flutifar", composition: "Fluticasone Furoate Nasal Spray IP 27.5 mcg" }],
      [
        "pack",
        { name: "Flutifer", batchLot: "NND0361A", expiryDate: "2027-10", manufacturer: "Sava Healthcare Limited" },
      ],
      // The strip: the same batch, and a name read quite wrong.
      ["pack", { name: "?Plutilor", batchLot: "NND 0361A" }],
      ["prescription", { name: "Flutifer Nasal spray", dose: "2 sprays", frequency: "0-0-1" }],
    );
    expect(await medicines(user, id)).toEqual(["Flutifer Nasal spray (Fluticasone Furoate Nasal Spray IP 27.5 mcg)"]);
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer, m.dose, m.frequency]).toEqual([
      "NND0361A",
      "2027-10",
      "Sava Healthcare Limited",
      "2 sprays",
      "0-0-1",
    ]);
    // One saved object for the medicine, with one pack seen on two photos.
    const records = Object.values((await saved(id)).medicines);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      prescribed: "Flutifer Nasal spray",
      spellings: expect.arrayContaining(["Flutifar", "Plutilor", "Flutifer Nasal spray"]),
    });
    expect(records[0].documents).toHaveLength(4);
    expect(records[0].packs).toHaveLength(1);
    expect(records[0].packs[0].photos).toHaveLength(2);
    expect((await saved(id)).pairs).toEqual({});
  }, 60_000);

  it("enters a medicine that is not on the prescription once, from all the photos of it", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["prescription", { name: "Flutifer Nasal spray" }, { name: "Cetirizine 10 mg tablet" }],
      ["pack", { name: "Zorvix", composition: "Zorvixinib Tablets 10 mg" }],
      ["pack", { name: "Zorvex", batchLot: "ZX20261", expiryDate: "2027-05" }],
      ["pack", { name: "?Torvlx", batchLot: "ZX20261" }],
      ["pack", { batchLot: "ZX20261", manufacturer: "Nimbus Pharma" }],
    );
    expect(view.question?.kind).toBe("suspect");
    expect(Object.keys(view.question!.options!)).toHaveLength(3);
    view = await say(
      user,
      id,
      view,
      Object.keys(view.question!.options!).find((name) => /Zorv/.test(name))!,
    );
    expect(await medicines(user, id)).toEqual([
      "Zorvix (Zorvixinib Tablets 10 mg)",
      "Flutifer Nasal spray",
      "Cetirizine 10 mg tablet",
    ]);
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["ZX20261", "2027-05", "Nimbus Pharma"]);
    // The photos are told once, not photo by photo.
    expect(view.summary.attention.filter((n) => /could not be matched/.test(n.message))).toEqual([]);
  }, 60_000);

  describe("when it is not known which medicine caused the reaction", () => {
    const suspected = async (user: User, id: string) =>
      (await loadCase(user, id)).c.suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate]);
    const toCheck = (view: ReportChatView) => view.summary.attention.map((n) => n.kind);
    const AUGMENTIN: Shown = { name: "Augmentin 625 Duo", batchLot: "AB123", expiryDate: "2027-05" };
    const COMBIFLAM: Shown = { name: "Combiflam", batchLot: "CF456", expiryDate: "2028-01" };

    it("enters each one as suspected, marked for a look, and loses none", async () => {
      const { user, id } = await setup();
      let view = await show(user, id, ["pack", AUGMENTIN], ["pack", COMBIFLAM]);
      expect(Object.keys(view.question?.options ?? {})).toEqual(["Augmentin 625 Duo", "Combiflam"]);
      view = await say(user, id, view, "not known");
      expect(await suspected(user, id)).toEqual([
        ["Augmentin 625 Duo", "AB123", "2027-05"],
        ["Combiflam", "CF456", "2028-01"],
      ]);
      expect(view.messages.at(-1)?.content).toMatch(
        /^Recorded as not known\. Augmentin 625 Duo and Combiflam are entered as suspected, marked for review\./,
      );
      expect(toCheck(view)).toEqual(["UNDECIDED"]);
      expect(view.question?.kind).not.toBe("suspect");
      // A photo added later is of one more medicine that may have caused it.
      view = await show(user, id, ["pack", { name: "Zerodol SP", batchLot: "ZD789", expiryDate: "2027-11" }]);
      expect((await suspected(user, id)).at(-1)).toEqual(["Zerodol SP", "ZD789", "2027-11"]);
      expect(toCheck(view)).toEqual(["UNDECIDED"]);
    }, 60_000);

    it("also when the reporter said so before the photos were added", async () => {
      const { user, id } = await setup();
      let view = await getReportChat(user, id);
      expect([view.question?.kind, view.question?.options]).toEqual(["suspect", undefined]);
      view = await say(user, id, view, "not known");
      expect(view.messages.at(-1)?.content).toMatch(/^Recorded as not known\. This field is mandatory/);
      view = await show(user, id, ["pack", AUGMENTIN], ["pack", COMBIFLAM]);
      expect((await suspected(user, id)).map(([name]) => name)).toEqual(["Augmentin 625 Duo", "Combiflam"]);
      expect(toCheck(view)).toEqual(["UNDECIDED"]);
    }, 60_000);

    it("waits for the last photo of a batch, and does not promise a choice that was already left open", async () => {
      const { user, id } = await setup();
      await say(user, id, await getReportChat(user, id), "not known");
      const view = await showTogether(user, id, ["pack", AUGMENTIN], ["pack", COMBIFLAM]);
      expect(view.messages.at(-2)?.content).toMatch(
        /Medicines found: Augmentin 625 Duo\. They are added once every photo is read\.$/,
      );
      expect(view.messages.at(-1)?.content).toMatch(
        /Augmentin 625 Duo and Combiflam are entered as suspected, marked for review\. Added to the report:/,
      );
      expect((await suspected(user, id)).map(([name]) => name)).toEqual(["Augmentin 625 Duo", "Combiflam"]);
    }, 60_000);

    it("adds what waited for a photo when that photo is skipped", async () => {
      for (const first of ["not known", null]) {
        const { user, id } = await setup();
        if (first) await say(user, id, await getReportChat(user, id), first);
        let view = await showTogether(user, id, ["pack", AUGMENTIN], ["pack"]);
        expect(await suspected(user, id)).toEqual([]);
        const unread = view.jobs.find((j) => j.status === "QUEUED")!;
        view = await skipChatDocument(user, id, unread.documentId);
        expect(await suspected(user, id)).toEqual([["Augmentin 625 Duo", "AB123", "2027-05"]]);
        expect(view.messages.at(-1)?.content).toMatch(/^Added to the report: Augmentin 625 Duo \(/);
        expect(view.question?.kind).not.toBe("suspect");
      }
    }, 60_000);

    it("does not count a medicine the reporter moved in the form as one that may have caused it", async () => {
      const { user, id } = await setup();
      await say(user, id, await getReportChat(user, id), "not known");
      let view = await show(user, id, ["pack", AUGMENTIN]);
      expect(await lists(user, id)).toEqual([["Augmentin 625 Duo"], []]);
      await saveDraft(user, id, view.lockVersion, {
        ...view.values,
        suspectedMedicines: [],
        concomitantProducts: [{ ...emptyConcomitantProduct(), name: "Augmentin 625 Duo" }],
      });
      view = await show(user, id, ["pack", COMBIFLAM]);
      expect(await lists(user, id)).toEqual([["Combiflam"], ["Augmentin 625 Duo"]]);
      // Combiflam is suspected only because it is the only medicine left: to be checked, not counted as named.
      expect(toCheck(view)).toEqual(["PRESUMED"]);
      await show(user, id, ["pack", { name: "Zerodol SP" }]);
      expect(await lists(user, id)).toEqual([["Combiflam", "Zerodol SP"], ["Augmentin 625 Duo"]]);
    }, 60_000);

    it("says so in the description of the reaction, until the reporter names the medicine", async () => {
      const sentence = "It is not known which of these medicines caused the reaction.";
      const { user, id, view } = await undecided();
      let next = view;
      for (let i = 0; i < 40 && next.question; i++) next = await say(user, id, next, "not known");
      expect(next.values.reactionDescription).toContain(sentence);
      next = await tell(user, id, next, "It was Combiflam that caused it", ["Combiflam", "SUSPECTED"]);
      expect(next.values.reactionDescription).toContain("given Combiflam");
      expect(next.values.reactionDescription).not.toContain(sentence);
    }, 60_000);

    /** A message the AI reads as naming medicines with these roles. */
    const tell = async (
      user: User,
      id: string,
      view: ReportChatView,
      content: string,
      ...roles: [name: string, role: "SUSPECTED" | "CONCOMITANT" | "TREATMENT"][]
    ) => {
      const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: {
          updates: [],
          roles: roles.map(([entityName, role]) => ({ entityName, role, sourceText: content })),
        },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      const next = await say(user, id, view, content);
      spy.mockRestore();
      return next;
    };
    const lists = async (user: User, id: string) => {
      const { c } = await loadCase(user, id);
      return [c.suspectedMedicines, c.concomitantProducts].map((list) => list.map((m) => m.name));
    };
    const undecided = async () => {
      const { user, id } = await setup();
      const view = await show(user, id, ["pack", AUGMENTIN], ["pack", COMBIFLAM]);
      return { user, id, view: await say(user, id, view, "not known") };
    };

    it("leaves out what was given for the reaction and what is taken regularly", async () => {
      const { user, id } = await setup();
      let view = await show(user, id, [
        "prescription",
        { name: "Metformin 500 mg" },
        { name: "Cetirizine 10 mg" },
        { name: "Amoxicillin 500 mg" },
        { name: "Ibuprofen 400 mg" },
      ]);
      const key = view.question?.key;
      view = await tell(
        user,
        id,
        view,
        "She takes metformin regularly. Cetirizine was given for the rash.",
        ["Metformin 500 mg", "CONCOMITANT"],
        ["Cetirizine 10 mg", "TREATMENT"],
      );
      expect(view.question?.key).toBe(key);
      await say(user, id, view, "not known");
      expect(await lists(user, id)).toEqual([
        ["Amoxicillin 500 mg", "Ibuprofen 400 mg"],
        ["Metformin 500 mg", "Cetirizine 10 mg"],
      ]);
    }, 60_000);

    it("enters a medicine seen on two photos once", async () => {
      const { user, id } = await setup();
      const view = await show(
        user,
        id,
        ["prescription", { name: "Augmentin 625 Duo" }, { name: "Combiflam" }],
        ["pack", AUGMENTIN],
      );
      await say(user, id, view, "not known");
      expect((await suspected(user, id)).map(([name, batch]) => [name, batch])).toEqual([
        ["Augmentin 625 Duo", "AB123"],
        ["Combiflam", null],
      ]);
    }, 60_000);

    it("moves the others out again once the reporter names the suspected one", async () => {
      const { user, id, view } = await undecided();
      const next = await tell(user, id, view, "It was Combiflam that caused it", ["Combiflam", "SUSPECTED"]);
      expect(await suspected(user, id)).toEqual([["Combiflam", "CF456", "2028-01"]]);
      expect((await lists(user, id))[1]).toEqual(["Augmentin 625 Duo"]);
      expect(next.messages.at(-1)?.content).toMatch(
        /^Recorded: Combiflam is suspected of causing the reaction; Augmentin 625 Duo is another medicine/,
      );
      expect(toCheck(next)).toEqual([]);
      // From now on the suspected medicine is known.
      await show(user, id, ["pack", { name: "Zerodol SP" }]);
      expect(await lists(user, id)).toEqual([["Combiflam"], ["Augmentin 625 Duo", "Zerodol SP"]]);
    }, 60_000);

    it("keeps them all when one was only stopped", async () => {
      const { user, id, view } = await undecided();
      const next = await tell(user, id, view, "Combiflam stopped", ["Combiflam", "SUSPECTED"]);
      expect((await suspected(user, id)).map(([name]) => name)).toEqual(["Augmentin 625 Duo", "Combiflam"]);
      expect(toCheck(next)).toEqual(["UNDECIDED"]);
    }, 60_000);

    it("takes the one that is left as suspected when the other is ruled out, in the chat or in the form", async () => {
      const told = await undecided();
      const next = await tell(told.user, told.id, told.view, "Combiflam is taken regularly, not suspected", [
        "Combiflam",
        "CONCOMITANT",
      ]);
      expect(await lists(told.user, told.id)).toEqual([["Augmentin 625 Duo"], ["Combiflam"]]);
      expect(toCheck(next)).toEqual([]);

      const { user, id, view } = await undecided();
      const values = view.values;
      await saveDraft(user, id, view.lockVersion, {
        ...values,
        suspectedMedicines: values.suspectedMedicines.filter((m) => m.name !== "Combiflam"),
      });
      expect(toCheck(await getReportChat(user, id))).toEqual([]);
      await show(user, id, ["pack", { name: "Zerodol SP" }]);
      expect(await lists(user, id)).toEqual([["Augmentin 625 Duo"], ["Zerodol SP"]]);
    }, 60_000);

    it("loses no medicine when there are more than the form has room for", async () => {
      const { user, id } = await setup();
      const names = [
        "Amoxicillin",
        "Ibuprofen",
        "Paracetamol",
        "Omeprazole",
        "Ondansetron",
        "Domperidone",
        "Azithromycin",
        "Ciprofloxacin",
        "Metronidazole",
        "Diclofenac",
        "Ranitidine",
        "Levocetirizine",
      ];
      const view = await show(user, id, ["prescription", ...names.map((name) => ({ name }))]);
      const next = await say(user, id, view, "not known");
      const [first, rest] = await lists(user, id);
      expect([first.length, rest.length]).toEqual([10, 2]);
      expect([...first, ...rest].sort()).toEqual([...names].sort());
      expect(toCheck(next)).toEqual(["UNDECIDED"]);
    }, 60_000);

    it("does not ask about each of many medicines one by one", async () => {
      const { user, id } = await setup();
      const names = ["Amoxicillin", "Ibuprofen", "Omeprazole", "Ondansetron", "Azithromycin", "Metronidazole"];
      let view = await show(user, id, ["prescription", ...names.map((name) => ({ name }))]);
      view = await say(user, id, view, "not known");
      const about: string[] = [];
      for (let i = 0; i < 40 && view.question; i++) {
        if (view.question.entity === "medicine") about.push(view.question.key);
        view = await say(user, id, view, "not known");
      }
      expect(view.question).toBeNull();
      expect(about).toEqual([]);
      expect((await lists(user, id))[0]).toEqual(names);
      // What is missing is still there to see.
      const missing = view.completeness.gaps.map((g) => g.message);
      for (const name of names) expect(missing).toContain(`${name}: action taken`);
    }, 60_000);

    it("but asks what was done with each of two", async () => {
      const { user, id, view } = await undecided();
      const about: string[] = [];
      let next = view;
      for (let i = 0; i < 40 && next.question; i++) {
        if (next.question.field === "actionTaken") about.push(next.question.entityName);
        next = await say(user, id, next, "not known");
      }
      expect(about).toEqual(["Augmentin 625 Duo", "Combiflam"]);
    }, 60_000);

    it("fills in the batch and expiry its photo showed when another medicine is suspected later", async () => {
      const { user, id } = await setup();
      let view = await show(user, id, ["pack", AUGMENTIN], ["pack", COMBIFLAM]);
      view = await say(user, id, view, "Augmentin 625 Duo");
      expect(await lists(user, id)).toEqual([["Augmentin 625 Duo"], ["Combiflam"]]);
      view = await tell(user, id, view, "Combiflam is suspected too", ["Combiflam", "SUSPECTED"]);
      expect(await suspected(user, id)).toEqual([
        ["Augmentin 625 Duo", "AB123", "2027-05"],
        ["Combiflam", "CF456", "2028-01"],
      ]);
      expect(toCheck(view)).toEqual([]);
    }, 60_000);

    it("but a medicine added after the suspected one is in the report is another medicine", async () => {
      const { user, id } = await setup();
      const view = await say(user, id, await getReportChat(user, id), "not known");
      await saveDraft(
        user,
        id,
        view.lockVersion,
        form({ suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Zorvix" }] }),
      );
      await show(user, id, ["pack", COMBIFLAM]);
      const { c } = await loadCase(user, id);
      expect([c.suspectedMedicines, c.concomitantProducts].map((list) => list.map((m) => m.name))).toEqual([
        ["Zorvix"],
        ["Combiflam"],
      ]);
    }, 60_000);
  });

  it("asks once whether two names written almost alike are one medicine, and acts on the answer", async () => {
    for (const [answer, names] of [
      ["SAME", ["Flutifer Nasal spray"]],
      ["DIFFERENT", ["Flutifer Nasal spray", "Flutiler"]],
    ] as const) {
      const { user, id } = await setup();
      let view = await show(
        user,
        id,
        ["prescription", { name: "Flutifer Nasal spray" }],
        ["pack", { name: "Flutiler", batchLot: "NND0361A" }],
      );
      // Asked before the suspected medicine, which would otherwise offer one medicine twice.
      expect(view.question).toMatchObject({
        kind: "pair",
        text: 'Are "Flutifer Nasal spray" and "Flutiler" the same medicine?',
      });
      const ai = vi.spyOn(provider, "generateWithFallback");
      view = await say(user, id, view, answer);
      expect(ai).not.toHaveBeenCalled();
      ai.mockRestore();
      expect(view.messages.filter((m) => m.role === "USER").at(-1)?.text).toBe(
        answer === "SAME" ? "Same medicine" : "Two different medicines",
      );
      if (answer === "DIFFERENT") {
        expect(view.question?.kind).toBe("suspect");
        view = await say(user, id, view, "Flutifer Nasal spray");
      }
      expect(await medicines(user, id)).toEqual(names);
      expect(view.question?.kind).not.toBe("pair");
      expect(view.summary.attention.filter((n) => n.kind === "SIMILAR")).toEqual([]);
      // A later photo with the misread name belongs where the reporter put it, and nothing is asked again.
      view = await show(user, id, ["pack", { name: "Flutiler", expiryDate: "2027-10" }]);
      expect(await medicines(user, id)).toEqual(names);
      expect(view.question?.kind).not.toBe("pair");
      if (answer === "SAME")
        expect([(await suspect(user, id)).batchLot, (await suspect(user, id)).expiryDate]).toEqual([
          "NND0361A",
          "2027-10",
        ]);
    }
  }, 60_000);

  it("asks when the back of a box has the batch number of a strip whose name was read quite differently", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["pack", { name: "Zorvix", composition: "Zorvixinib Tablets 10 mg" }],
      ["pack", { batchLot: "ZX20261", expiryDate: "2027-05", manufacturer: "Nimbus Pharma" }],
      ["pack", { name: "?Torvlx", batchLot: "ZX20261" }],
    );
    expect(view.question).toMatchObject({ kind: "pair", text: 'Are "Zorvix" and "Torvlx" the same medicine?' });
    view = await say(user, id, view, "SAME");
    expect(await medicines(user, id)).toEqual(["Zorvix (Zorvixinib Tablets 10 mg)"]);
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["ZX20261", "2027-05", "Nimbus Pharma"]);
  }, 60_000);

  it("takes a batch number read differently on the back of the same pack as one pack, and asks which is right", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["pack", { name: "Moxikind CV 625", batchLot: "NND0361A", expiryDate: "2027-10" }],
      ["pack", { batchLot: "HND0361A", expiryDate: "2027-10", manufacturer: "Copmed" }],
    );
    view = await upTo(user, id, view, "batchLot");
    expect(Object.keys(view.question!.options!).sort()).toEqual(["HND0361A", "NND0361A"]);
    view = await say(user, id, view, "NND0361A");
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["NND0361A", "2027-10", "Copmed"]);
    expect(view.question?.field).not.toBe("batchLot");
  }, 60_000);

  it.each([
    [
      "two expiry dates on one batch",
      ["pack", { name: "Moxikind CV 625", batchLot: "NND0361A", expiryDate: "2027-10" }],
      ["pack", { name: "Moxikind CV 625", batchLot: "NND0361A", expiryDate: "2028-10" }],
      /Expiry date: .* The report value was kept/,
    ],
    [
      "two makers of one batch",
      ["pack", { name: "Moxikind CV 625", batchLot: "NND0361A", manufacturer: "Mankind" }],
      ["pack", { name: "Moxikind CV 625", batchLot: "NND0361A", manufacturer: "Cipla" }],
      /Manufacturer: .* The report value was kept/,
    ],
    [
      "two strengths on one batch",
      ["pack", { name: "Dolo 650", batchLot: "DL123456" }],
      ["pack", { name: "Dolo 500", batchLot: "DL123456" }],
      /show 2 packs: Dolo (?:650|500), batch DL123456; Dolo (?:650|500), batch DL123456\./,
    ],
    [
      "two batches with numbers in a row",
      ["pack", { name: "Dolo 650", batchLot: "DL123456", expiryDate: "2027-10" }],
      ["pack", { name: "Dolo 650", batchLot: "DL123457", expiryDate: "2027-10" }],
      /Batch or lot: .* The report value was kept/,
    ],
    [
      "strengths written with a separator",
      ["prescription", { name: "Heparin 5,000 IU" }],
      ["pack", { name: "Heparin 25,000 IU", batchLot: "HP445566" }],
      /The prescription says "Heparin 5,000 IU", the pack "Heparin 25,000 IU"\. Check which one the patient took/,
    ],
  ] as [string, Photo, Photo, RegExp][])(
    "tells the reporter about %s, whichever photo was added first",
    async (_, one, two, told) => {
      for (const order of [
        [one, two],
        [two, one],
      ]) {
        const { user, id } = await setup();
        await show(user, id, ...order);
        expect(
          (await saved(id)).notes.filter((n) => n.kind === "CONFLICT").map((n) => `${n.label}: ${n.message}`),
        ).toEqual(expect.arrayContaining([expect.stringMatching(told)]));
      }
    },
    60_000,
  );
  it("tells the reporter about each of three batch numbers in a row, in every order of the photos", async () => {
    const batches = ["AX00121", "AX00122", "AX00123"];
    for (const [i, j, k] of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const { user, id } = await setup();
      const pack = (n: number): Photo => [
        "pack",
        { name: "Paracetamol 500 mg tablet", batchLot: batches[n], expiryDate: "2027-10" },
      ];
      await show(user, id, ["prescription", { name: "Paracetamol 500 mg tablet" }], pack(i), pack(j), pack(k));
      const { medicines: records, notes } = await saved(id);
      const packs = Object.values(records).flatMap((r) => r.packs);
      expect(packs.map((p) => p.batch).sort()).toEqual(batches);
      expect(new Set(packs.flatMap((p) => p.photos)).size).toBe(3);
      const told = notes.filter((n) => n.kind === "CONFLICT").map((n) => n.message);
      for (const batch of batches) expect(told.join(" ")).toContain(batch);
    }
  }, 60_000);
  it.each([
    ["two expiry dates", { expiryDate: "2027-10" }, { expiryDate: "2028-10" }, "October 2028", "October 2027"],
    ["two makers", { manufacturer: "Sava" }, { manufacturer: "Nimbus Pharma" }, "Nimbus Pharma", "Sava"],
  ] as [string, Shown, Shown, string, string][])(
    "tells the reporter about %s on packs with one batch number",
    async (_, one, two, ...values) => {
      for (const [first, second] of [
        [one, two],
        [two, one],
      ]) {
        const { user, id } = await setup();
        const pack = (more: Shown): Photo => [
          "pack",
          { name: "Paracetamol 500 mg tablet", batchLot: "AX00121", ...more },
        ];
        await show(user, id, pack(first), pack(second));
        const told = (await saved(id)).notes.filter((n) => n.kind === "CONFLICT").map((n) => n.message);
        for (const value of values) expect(told.join(" ")).toContain(value);
      }
    },
    60_000,
  );
  it("asks whether plain and liposomal amphotericin B are one medicine, whichever photo was added first", async () => {
    const photos: Photo[] = [
      ["prescription", { name: "Amphotericin B 50 mg" }],
      ["pack", { name: "Liposomal Amphotericin B 50 mg", batchLot: "AM445566" }],
    ];
    for (const order of [photos, [...photos].reverse()]) {
      const { user, id } = await setup();
      expect((await show(user, id, ...order)).question?.kind).toBe("pair");
    }
  }, 60_000);

  it("merges two entries when the reporter says they are one medicine", async () => {
    const { user, id } = await setup(["Amoxicillin"]);
    let view = await show(user, id, ["prescription", { name: "Flutifer Nasal spray" }], ["pack", { name: "Flutiler" }]);
    expect(await medicines(user, id)).toEqual(["Amoxicillin", "Flutifer Nasal spray", "Flutiler"]);
    view = await upTo(user, id, view, "pair");
    await say(user, id, view, "same");
    expect(await medicines(user, id)).toEqual(["Amoxicillin", "Flutifer Nasal spray"]);
  }, 60_000);

  it("does not ask about names on one prescription, and keeps known look-alikes apart without a question", async () => {
    const { user, id } = await setup(["Cetirizine"]);
    const view = await show(
      user,
      id,
      ["prescription", { name: "Telma 40" }, { name: "Telma AM 40" }, { name: "Amoxicillin 500 mg" }],
      ["pack", { name: "Ampicillin" }],
    );
    expect((await saved(id)).pairs).toEqual({});
    expect(await medicines(user, id)).toEqual([
      "Cetirizine",
      "Telma 40",
      "Telma AM 40",
      "Amoxicillin 500 mg",
      "Ampicillin",
    ]);
    expect(view.summary.attention.some((n) => n.kind === "SIMILAR" && /Ampicillin/.test(n.label))).toBe(true);
  }, 60_000);

  it("asks which of two packs was taken, and fills in that pack's batch, expiry and maker together", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["prescription", { name: "Moxikind CV 625" }],
      ["pack", { name: "Moxikind CV 625", batchLot: "A7AEZ002", expiryDate: "2027-10", manufacturer: "Copmed" }],
      ["pack", { name: "Moxikind CV 625", batchLot: "GKH1585A", expiryDate: "2028-02", manufacturer: "Mankind" }],
    );
    let m = await suspect(user, id);
    // Until it is answered, the report holds one pack's details, not a mixture.
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["A7AEZ002", "2027-10", "Copmed"]);
    expect(view.summary.attention.some((n) => /show 2 packs/.test(n.message))).toBe(true);
    view = await upTo(user, id, view, "pack");
    expect(view.question!.options).toEqual({
      A7AEZ002: "Batch A7AEZ002, expiry October 2027",
      GKH1585A: "Batch GKH1585A, expiry February 2028",
    });
    const ai = vi.spyOn(provider, "generateWithFallback");
    view = await say(user, id, view, "GKH1585A");
    expect(ai).not.toHaveBeenCalled();
    m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["GKH1585A", "2028-02", "Mankind"]);
    expect(view.question?.kind).not.toBe("pack");
    expect(view.summary.attention.filter((n) => /packs|Understood from/.test(n.message))).toEqual([]);
  }, 60_000);

  it("asks which pack was taken when two batch numbers differ in one character and the makers differ", async () => {
    const name = "Paracetamol 650 mg tablet";
    const cipla: Photo = ["pack", { name, batchLot: "AX4417", expiryDate: "2027-10", manufacturer: "Cipla" }];
    const sun: Photo = ["pack", { name, batchLot: "AX4418", expiryDate: "2027-10", manufacturer: "Sun Pharma" }];
    const makers: Record<string, string> = { AX4417: "Cipla", AX4418: "Sun Pharma" };
    for (const order of [
      [cipla, sun],
      [sun, cipla],
    ])
      for (const taken of Object.keys(makers)) {
        const { user, id } = await setup();
        let view = await show(user, id, ["prescription", { name }], ...order);
        const packs = Object.values((await saved(id)).medicines).flatMap((r) => r.packs);
        expect(Object.fromEntries(packs.map((p) => [p.batch, p.manufacturer]))).toEqual(makers);
        // Until it is answered, the report holds one pack's details, not a mixture.
        const held = await suspect(user, id);
        expect(held.manufacturer).toBe(makers[held.batchLot!]);
        view = await upTo(user, id, view, "pack");
        expect(Object.keys(view.question!.options!).sort()).toEqual(Object.keys(makers));
        await say(user, id, view, taken);
        const m = await suspect(user, id);
        expect([m.batchLot, m.manufacturer]).toEqual([taken, makers[taken]]);
      }
  }, 60_000);

  it.each([
    ["strength", "Dolo 500", "Dolo 650"],
    ["salt", "Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg"],
    ["release", "Metformin 500 mg", "Metformin XR 500 mg"],
  ])(
    "names a medicine after the pack in the report when two packs differ in %s",
    async (_, first, second) => {
      const { user, id } = await setup();
      let view = await show(
        user,
        id,
        ["pack", { name: first, batchLot: "AB10001", expiryDate: "2027-08" }],
        ["pack", { name: second, batchLot: "CD20002", expiryDate: "2028-01" }],
      );
      // Until it is answered, the name and the batch are those of one pack.
      let m = await suspect(user, id);
      expect([m.name, m.batchLot]).toEqual([first, "AB10001"]);
      view = await upTo(user, id, view, "pack");
      await say(user, id, view, "CD20002");
      m = await suspect(user, id);
      expect([m.name, m.batchLot, m.expiryDate]).toEqual([second, "CD20002", "2028-01"]);
    },
    60_000,
  );

  it("gives the route of the pack the reporter chose when two packs are two forms of one medicine", async () => {
    const gel: Photo = ["pack", { name: "Diclofenac gel", batchLot: "DG10001", expiryDate: "2027-08" }];
    const tablets: Photo = ["pack", { name: "Diclofenac 50 mg tablets", batchLot: "DT20002", expiryDate: "2028-01" }];
    // The gel says nothing about the route of the tablets in the report.
    let { user, id } = await setup();
    await show(user, id, tablets, gel);
    let m = await suspect(user, id);
    expect([m.name, m.batchLot, m.route]).toEqual(["Diclofenac 50 mg tablets", "DT20002", "Oral"]);
    ({ user, id } = await setup());
    let view = await show(user, id, gel, tablets);
    m = await suspect(user, id);
    expect([m.name, m.batchLot, m.route]).toEqual(["Diclofenac gel", "DG10001", "Topical"]);
    view = await upTo(user, id, view, "pack");
    view = await say(user, id, view, "DT20002");
    m = await suspect(user, id);
    expect([m.name, m.batchLot, m.route]).toEqual(["Diclofenac 50 mg tablets", "DT20002", "Oral"]);
    // Which form was taken is answered with the pack.
    expect(view.summary.attention.filter((n) => /appears as|packs/.test(n.message))).toEqual([]);
  }, 60_000);

  it("never keeps the maker of the other pack beside the batch of the pack chosen", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["pack", { name: "Moxikind CV 625", batchLot: "A7AEZ002", expiryDate: "2027-10", manufacturer: "Copmed" }],
      ["pack", { name: "Moxikind CV 625", batchLot: "GKH1585A", expiryDate: "2028-02" }],
    );
    view = await upTo(user, id, view, "pack");
    await say(user, id, view, "GKH1585A");
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["GKH1585A", "2028-02", null]);
  }, 60_000);

  /** Answers which medicine is suspected, if that is asked, so that no medicine is still waiting for it. */
  const suspecting = (user: User, id: string, view: ReportChatView, name: string) =>
    view.question?.kind === "suspect" ? say(user, id, view, name) : view;

  it("asks which was taken of a suppository and a tablet, and has only that one, or both", async () => {
    const [prescribed, packed] = ["Paracetamol 250 mg suppository", "Paracetamol 250 mg tablet"];
    const photos: Photo[] = [
      ["prescription", { name: prescribed }],
      ["pack", { name: packed, batchLot: "PC445566" }],
    ];
    for (const order of [photos, [...photos].reverse()])
      for (const answer of [packed, prescribed, "BOTH"]) {
        const { user, id } = await setup();
        let view = await show(user, id, ...order);
        expect(view.question?.kind).toBe("pair");
        view = await say(user, id, view, answer);
        view = await suspecting(user, id, view, prescribed);
        expect((await medicines(user, id)).sort()).toEqual(answer === "BOTH" ? [prescribed, packed] : [answer]);
        expect(view.summary.attention.filter((n) => /which (?:form|one) the patient took/.test(n.message))).toEqual([]);
      }
  }, 60_000);

  describe("a pack of the prescribed medicine and one of another form or kind", () => {
    const photosOf = (prescribed: string, other: string): Photo[] => [
      ["prescription", { name: prescribed }],
      ["pack", { name: prescribed, batchLot: "OWN10001", expiryDate: "2027-08" }],
      ["pack", { name: other, batchLot: "OTH20002", expiryDate: "2028-01" }],
    ];
    it("are told apart by the answer: the one that was taken has its own batch, the other pack is mentioned", async () => {
      const { user, id } = await setup();
      let view = await show(user, id, ...photosOf("Diclofenac gel", "Diclofenac 50 mg tablets"));
      view = await upTo(user, id, view, "pair");
      view = await say(user, id, view, "Diclofenac 50 mg tablets");
      const { name, batchLot, route } = await suspect(user, id);
      expect([name, batchLot, route]).toEqual(["Diclofenac 50 mg tablets", "OTH20002", "Oral"]);
      expect(await medicines(user, id)).toHaveLength(1);
      expect(view.summary.info.map((n) => n.message)).toContain(
        'The prescription says "Diclofenac gel". The patient took "Diclofenac 50 mg tablets", so that is what the report has.',
      );
    }, 60_000);
    const names = ["prescription", "its pack", "other pack"];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    it.each(
      [
        ["Diclofenac gel", "Diclofenac 50 mg tablets"],
        ["Metformin 500 mg", "Metformin XR 500 mg"],
      ].flatMap(([prescribed, other]) =>
        orders.map((order) => [prescribed, other, order.map((n) => names[n]).join(", "), order] as const),
      ),
    )(
      "are two medicines, %s with its own batch and %s, when the reporter says so (%s)",
      async (prescribed, other, _, order) => {
        const { user, id } = await setup();
        const photos = photosOf(prescribed, other);
        let view = await show(user, id, ...order.map((n) => photos[n]));
        view = await upTo(user, id, view, "pair");
        view = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
        const asked = view.question?.kind;
        await suspecting(user, id, view, prescribed);
        expect((await medicines(user, id)).sort()).toEqual([prescribed, other].sort());
        const { c } = await loadCase(user, id);
        expect(c.suspectedMedicines.find((m) => m.name === prescribed)?.batchLot).toBe("OWN10001");
        // Which of the two is suspected is the reporter's to say, whichever photo came first.
        expect(asked).toBe("suspect");
      },
      60_000,
    );
  });

  it("keeps the route of the chosen pack when the other pack shows no form", async () => {
    const { user, id } = await setup();
    await show(
      user,
      id,
      ["pack", { name: "Diclofenac gel", batchLot: "DG10001", expiryDate: "2027-08" }],
      ["pack", { name: "Diclofenac 50 mg", batchLot: "DX20002", expiryDate: "2028-01" }],
    );
    const m = await suspect(user, id);
    expect([m.name, m.batchLot, m.route]).toEqual(["Diclofenac gel", "DG10001", "Topical"]);
  }, 60_000);

  it("tells what the prescription says when the pack taken is another type or salt of the medicine", async () => {
    for (const [prescribed, packed] of [
      ["Metformin 500 mg", "Metformin XR 500 mg"],
      ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg"],
    ]) {
      const { user, id } = await setup();
      let view = await show(
        user,
        id,
        ["prescription", { name: prescribed }],
        ["pack", { name: packed, batchLot: "PK10001", expiryDate: "2027-08" }],
      );
      expect(view.question?.kind).toBe("pair");
      view = await say(user, id, view, packed);
      const notes = view.summary.info.filter((n) => n.message.includes("The prescription says"));
      expect(notes.map((n) => n.message)).toEqual([
        `The prescription says "${prescribed}". The patient took "${packed}", so that is what the report has.`,
      ]);
    }
  }, 60_000);

  it("does not ask about a brand given instead, a salt only the pack names, or a medicine entered twice", async () => {
    for (const [prescribed, packed, entered] of [
      ["T. Dolo 650", "Calpol 650", []],
      ["Metoprolol 50 mg", "Metoprolol succinate 50 mg", []],
      // Two entries of the medicine are told by the "listed twice" warning, not twice.
      ["Metformin 500 mg", "Metformin XR 500 mg", ["Metformin 500 mg", "Metformin XR 500 mg"]],
    ] as const) {
      const { user, id } = await setup([...entered]);
      const view = await show(
        user,
        id,
        ["prescription", { name: prescribed }],
        ["pack", { name: packed, batchLot: "PK10001", expiryDate: "2027-08" }],
      );
      expect(view.summary.attention.filter((n) => n.message.includes("The prescription says"))).toEqual([]);
    }
  }, 60_000);

  it("asks one question about print that was hard to read: a tap, the right value, or a closer photo settles it", async () => {
    const blurred: Shown = { name: "Moxikind CV 625", batchLot: "?A7AEZ002", expiryDate: "?2027-10" };
    const settle = async (act: (user: User, id: string, view: ReportChatView) => Promise<ReportChatView>) => {
      const { user, id } = await setup();
      let view = await show(user, id, ["pack", blurred]);
      view = await upTo(user, id, view, "confirm");
      expect(view.question!.text).toBe(
        "Moxikind CV 625: batch number A7AEZ002 and expiry date October 2027 were hard to read. Right? If not, type them or add a closer photo.",
      );
      const ai = vi.spyOn(provider, "generateWithFallback");
      view = await act(user, id, view);
      expect(ai).not.toHaveBeenCalled();
      ai.mockRestore();
      const m = await suspect(user, id);
      expect(view.question?.kind).not.toBe("confirm");
      const unclear = view.summary.sections
        .flatMap((s) => s.rows)
        .flatMap((r) => r.notes)
        .filter((n) => n.kind === "UNCLEAR" && /Batch|Expiry/i.test(n.label));
      expect(unclear).toEqual([]);
      return [m.batchLot, m.expiryDate];
    };
    expect(await settle((user, id, view) => say(user, id, view, "YES"))).toEqual(["A7AEZ002", "2027-10"]);
    expect(await settle((user, id, view) => say(user, id, view, "a7aez082, 11/2027"))).toEqual(["A7AEZ082", "2027-11"]);
    // As it is copied from the pack, labels and all.
    expect(await settle((user, id, view) => say(user, id, view, "A7AEZ082 exp 11/27"))).toEqual([
      "A7AEZ082",
      "2027-11",
    ]);
    expect(
      await settle((user, id) => show(user, id, ["pack", { ...blurred, batchLot: "A7AEZ008", expiryDate: "2027-10" }])),
    ).toEqual(["A7AEZ008", "2027-10"]);
  }, 60_000);

  it("says what to do when the answer is only no", async () => {
    const { user, id } = await setup();
    let view = await show(user, id, ["pack", { name: "Moxikind CV 625", batchLot: "?A7AEZ002" }]);
    view = await upTo(user, id, view, "confirm");
    view = await say(user, id, view, "no");
    expect(view.messages.at(-1)?.content).toBe("Type what is printed, or add a closer photo of it.");
  }, 60_000);

  it("takes the name the reporter types for one that was hard to read, for later photos too", async () => {
    const { user, id } = await setup();
    let view = await show(user, id, ["pack", { name: "?Zxrvlk", batchLot: "ZX20261" }]);
    view = await upTo(user, id, view, "confirm");
    expect(view.question!.text).toMatch(/Is it "Zxrvlk"\?/);
    view = await say(user, id, view, "Zorvix 10 mg");
    expect(await medicines(user, id)).toEqual(["Zorvix 10 mg"]);
    view = await show(
      user,
      id,
      ["pack", { name: "?Zxrvlk", expiryDate: "2027-05" }],
      ["pack", { name: "Zorvix 10 mg", manufacturer: "Nimbus Pharma" }],
    );
    expect(await medicines(user, id)).toEqual(["Zorvix 10 mg"]);
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate, m.manufacturer]).toEqual(["ZX20261", "2027-05", "Nimbus Pharma"]);
    expect(view.question?.key ?? "").not.toMatch(/confirmName/);
  }, 60_000);

  it("takes only the name from a sentence, and no name from one that gives none", async () => {
    const { user, id } = await setup();
    let view = await show(user, id, ["pack", { name: "?Zxrvlk", batchLot: "ZX20261" }]);
    view = await upTo(user, id, view, "confirm");
    view = await say(user, id, view, "same as the photo");
    expect(await medicines(user, id)).toEqual(["Zxrvlk"]);
    expect(view.question?.kind).toBe("confirm");
    view = await say(user, id, view, "No, its Zorvix");
    expect(await medicines(user, id)).toEqual(["Zorvix"]);
    expect((await suspect(user, id)).batchLot).toBe("ZX20261");
  }, 60_000);

  it("reads 'both' and 'not this one' as the suspected medicine, as they are meant", async () => {
    const offered = async () => {
      const { user, id } = await setup();
      const view = await show(user, id, [
        "prescription",
        { name: "Amoxicillin 500 mg capsule" },
        { name: "Paracetamol 650 mg tablet" },
      ]);
      expect(view.question?.kind).toBe("suspect");
      const ai = vi.spyOn(provider, "generateWithFallback");
      const answer = async (text: string) => {
        const after = await say(user, id, view, text);
        expect(ai).not.toHaveBeenCalled();
        ai.mockRestore();
        return { c: (await loadCase(user, id)).c, after };
      };
      return answer;
    };
    const both = await (await offered())("both");
    expect(both.c.suspectedMedicines.map((m) => m.name).sort()).toEqual([
      "Amoxicillin 500 mg capsule",
      "Paracetamol 650 mg tablet",
    ]);
    expect(both.after.question?.kind).not.toBe("suspect");
    const one = await (await offered())("amoxicillin, not paracetamol");
    expect(one.c.suspectedMedicines.map((m) => m.name)).toEqual(["Amoxicillin 500 mg capsule"]);
  }, 60_000);

  it("never stores 'not paracetamol' as the suspected medicine, and asks again without it", async () => {
    const { user, id } = await setup();
    let view = await show(user, id, [
      "prescription",
      { name: "Amoxicillin 500 mg capsule" },
      { name: "Paracetamol 650 mg tablet" },
      { name: "Ibuprofen 400 mg tablet" },
    ]);
    const ai = vi.spyOn(provider, "generateWithFallback").mockRejectedValue(new Error("no answer"));
    view = await say(user, id, view, "not paracetamol");
    expect(ai).not.toHaveBeenCalled();
    ai.mockRestore();
    const { c } = await loadCase(user, id);
    expect(c.suspectedMedicines.filter((m) => m.name)).toEqual([]);
    expect(c.concomitantProducts.map((m) => m.name)).toEqual(["Paracetamol 650 mg tablet"]);
    expect(view.messages.at(-1)?.content).toMatch(/^Recorded: Paracetamol 650 mg tablet is another medicine/);
    expect(view.question?.kind).toBe("suspect");
    expect(Object.keys(view.question?.options ?? {})).toEqual([
      "Amoxicillin 500 mg capsule",
      "Ibuprofen 400 mg tablet",
    ]);
  }, 60_000);

  it("offers both spellings as buttons when a pack's name is read two ways", async () => {
    for (const [answer, expected] of [
      ["YES", "Zorvix"],
      ["Zorvax", "Zorvax"],
    ]) {
      const { user, id } = await setup();
      let view = await show(user, id, ["pack", { name: "?Zorvix|Zorvax", batchLot: "ZX20261" }]);
      view = await upTo(user, id, view, "confirm");
      expect(view.question!.text).toBe("The medicine's name can be read two ways. Which is printed on the pack?");
      expect(view.question!.options).toEqual({ YES: "Zorvix", Zorvax: "Zorvax" });
      view = await say(user, id, view, answer);
      expect(await medicines(user, id)).toEqual([expected]);
      expect((await suspect(user, id)).batchLot).toBe("ZX20261");
      expect(view.question?.text ?? "").not.toMatch(/read two ways/);
      // Another photo of the pack, read either way, is the same medicine and is not asked about again.
      view = await show(user, id, ["pack", { name: "?Zorvax|Zorvix", batchLot: "ZX20261", expiryDate: "2027-05" }]);
      expect(await medicines(user, id)).toEqual([expected]);
      expect(view.question?.text ?? "").not.toMatch(/read two ways/);
    }
  }, 60_000);

  it("enters two brands of one ingredient once, and asks by brand which pack was taken", async () => {
    const { user, id } = await setup();
    let view = await show(
      user,
      id,
      ["prescription", { name: "Tab Paracetamol 650 mg" }],
      ["pack", { name: "Crocin 650", batchLot: "CR10001", expiryDate: "2027-05" }],
      ["pack", { name: "Dolo 650", batchLot: "DL20002", expiryDate: "2028-01" }],
    );
    expect(await medicines(user, id)).toEqual(["Tab Paracetamol 650 mg (Crocin 650)"]);
    expect(view.messages.filter((m) => m.role === "SYSTEM").at(-1)?.content).toMatch(
      /another pack of Tab Paracetamol 650 mg .*\(batch DL20002, expiry January 2028\)\.$/,
    );
    view = await upTo(user, id, view, "pack");
    expect(view.question!.options).toEqual({
      CR10001: "Crocin 650, batch CR10001, expiry May 2027",
      DL20002: "Dolo 650, batch DL20002, expiry January 2028",
    });
    view = await say(user, id, view, "DL20002");
    expect(await medicines(user, id)).toEqual(["Tab Paracetamol 650 mg (Dolo 650)"]);
    const m = await suspect(user, id);
    expect([m.batchLot, m.expiryDate]).toEqual(["DL20002", "2028-01"]);
    // The same pack photographed again adds nothing, and says so.
    view = await show(user, id, ["pack", { name: "Dolo 650", batchLot: "DL20002" }]);
    expect(await medicines(user, id)).toHaveLength(1);
    expect(view.messages.filter((m) => m.role === "SYSTEM").at(-1)?.content).toMatch(
      /another pack|already in the report/,
    );
  }, 60_000);

  it("says which medicines a photo shows for the first time, and which were seen before", async () => {
    const { user, id } = await setup();
    const said = (view: ReportChatView) => view.messages.filter((m) => m.role === "SYSTEM").at(-1)?.content;
    let view = await show(user, id, ["prescription", { name: "Tab Zantac 150 mg" }, { name: "Tab Zyrtec 10 mg" }]);
    expect(said(view)).toMatch(/Medicines found: Tab Zantac 150 mg, Tab Zyrtec 10 mg\./);
    view = await show(user, id, ["pack", { name: "Zantac" }]);
    expect(said(view)).toMatch(/Another photo of Tab Zantac 150 mg\.$/);
    expect(said(view)).not.toMatch(/Medicines found/);
    view = await show(user, id, ["pack", { name: "Janumet" }]);
    expect(said(view)).toMatch(/Medicines found: Janumet\./);
  }, 60_000);

  it("never changes back a name the reporter changed in the form", async () => {
    const { user, id } = await setup();
    await show(user, id, ["prescription", { name: "Flutifer Nasal spray" }]);
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.suspectedMedicines[0].name = "Flutifer nasal spray 120 doses";
    await saveDraft(user, id, c.lockVersion, values);
    for (let i = 0; i < 2; i++) {
      await show(user, id, [
        "pack",
        { name: "Flutifer", composition: "Fluticasone Furoate Nasal Spray", dose: `${i}` },
      ]);
      expect(await medicines(user, id)).toEqual(["Flutifer nasal spray 120 doses"]);
    }
  }, 60_000);

  // ISSUE-014: two entries the reporter typed are joined only when they are the same entry; a brand and its generic
  // name stay two, told by the "listed twice" warning. The pack's batch goes to the entry with exactly its name.
  it("keeps a brand and its generic name typed into the draft as two entries, and says the medicine is listed twice", async () => {
    const { user, id } = await setup(["Crocin 500 mg", "Paracetamol 500 mg"]);
    await show(user, id, ["pack", { name: "Crocin 500 mg", batchLot: "PX22014" }]);
    const { c } = await loadCase(user, id);
    expect(c.suspectedMedicines.map((m) => [m.name, m.batchLot ?? ""])).toEqual([
      ["Crocin 500 mg", "PX22014"],
      ["Paracetamol 500 mg", ""],
    ]);
    const view = await getReportChat(user, id);
    expect(view.completeness.warnings.some((w) => w.message.includes("is listed twice"))).toBe(true);
  }, 60_000);

  /** Submits the report, and gives the medicine rows of the submitted copy and of the printed form. */
  async function submittedRows(user: User, id: string) {
    const { c } = await loadCase(user, id);
    await submitCase(user, id, { lockVersion: c.lockVersion, declaration: true });
    const { snapshot } = await db.caseVersion.findFirstOrThrow({
      where: { caseId: id },
      orderBy: { versionNo: "desc" },
    });
    const copy = snapshot as unknown as CaseSnapshot;
    const { filledFields } = await generatePvpiPdf(copy, {
      mode: "draft",
      caseNumber: c.caseNumber,
      versionLabel: "v1",
      generatedOn: "23/12/2026",
      fictional: true,
    });
    const filled = filledFields as Record<string, string>;
    return {
      form: c.suspectedMedicines.map((m) => [m.name, m.manufacturer, m.batchLot, m.expiryDate]),
      copy: copy.suspectedMedicines.map((m) => [m.name, m.manufacturer, m.batchLot, m.expiryDate]),
      pdf: fieldMap.suspectedMedicines.rows
        .map((r) => [r.name, r.manufacturer, r.batchLotNo, r.expiryDate].map((box) => filled[box] ?? ""))
        .filter((r) => r.some(Boolean)),
      all: Object.values(filled).join(" "),
    };
  }

  it.each([
    ["A7AEZ002", "2027-10", "Copmed", "GKH1585A", "Mankind"],
    ["GKH1585A", "2028-02", "Mankind", "A7AEZ002", "Copmed"],
  ])(
    "prints the batch, expiry and maker of pack %s when that is the pack chosen",
    async (batch, expiry, maker, otherBatch, otherMaker) => {
      const name = "Moxikind CV 625";
      const { user, id } = await setup();
      let view = await show(
        user,
        id,
        ["prescription", { name }],
        ["pack", { name, batchLot: "A7AEZ002", expiryDate: "2027-10", manufacturer: "Copmed" }],
        ["pack", { name, batchLot: "GKH1585A", expiryDate: "2028-02", manufacturer: "Mankind" }],
      );
      view = await upTo(user, id, view, "pack");
      await say(user, id, view, batch);
      const rows = await submittedRows(user, id);
      expect(rows.form).toEqual([[name, maker, batch, expiry]]);
      expect(rows.copy).toEqual(rows.form);
      expect(rows.pdf).toHaveLength(1);
      expect(rows.pdf[0].slice(0, 3)).toEqual([name, maker, batch]);
      expect(rows.pdf[0][3]).toContain(expiry.slice(0, 4));
      expect(rows.all).not.toContain(otherBatch);
      expect(rows.all).not.toContain(otherMaker);
    },
    60_000,
  );

  it.each<[string, string[], string, string]>([
    ["no other medicine", [], "Flutiler", "Flutifer Nasal spray"],
    ["no other medicine", [], "Flutifer Nasal spray", "Flutiler"],
    ["a suspected medicine already in the report", ["Amoxicillin 500 mg"], "Amoxicillin 500 mg", ""],
  ])(
    'leaves the report as if they had been called different when "same" is undone: %s %j, suspected %s',
    async (_, already, suspected, other) => {
      const packed = { name: "Flutiler", batchLot: "NND0361A", expiryDate: "2027-10", manufacturer: "Cipla" };
      const story = async (undone: boolean) => {
        const { user, id } = await setup(already);
        let view = await show(user, id, ["prescription", { name: "Flutifer Nasal spray" }], ["pack", packed]);
        expect(view.question?.kind).toBe("pair");
        if (undone) {
          view = await say(user, id, view, "SAME");
          const { revision, lockVersion } = view;
          await undoMedicinePair(user, id, { id: view.undoPair!.id, revision, lockVersion });
          view = await getReportChat(user, id);
        } else view = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
        const rows = async () => {
          const { c } = await loadCase(user, id);
          return [
            c.suspectedMedicines.map((m) => [m.name, m.manufacturer, m.batchLot, m.expiryDate]),
            c.concomitantProducts.map((m) => m.name),
          ];
        };
        const first = {
          rows: await rows(),
          asked: view.question && [view.question.kind, view.question.text, view.question.options],
          notes: view.summary.attention.map((n) => [n.kind, n.label, n.message]),
        };
        if (view.question?.kind === "suspect") await say(user, id, view, suspected);
        return { first, rows: await rows(), printed: await submittedRows(user, id) };
      };
      const [different, undone] = [await story(false), await story(true)];
      expect(undone.first).toEqual(different.first);
      expect(undone.rows).toEqual(different.rows);
      expect(undone.printed.pdf).toEqual(different.printed.pdf);
      // The medicine that is suspected keeps what its own photo shows, and nothing from the other.
      const own = suspected === "Flutiler" ? ["Cipla", "NND0361A", "2027-10"] : [null, null, null];
      expect(undone.rows[0]).toEqual([[suspected, ...own]]);
      expect(undone.rows[1]).toEqual(other ? [other] : ["Flutifer Nasal spray", "Flutiler"]);
      expect(undone.printed.copy).toEqual(undone.printed.form);
    },
    60_000,
  );
});

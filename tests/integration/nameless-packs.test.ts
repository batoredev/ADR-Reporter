import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { editView, submitView } from "@/server/api/views";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, undoMedicinePair } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The back of a box shows a batch and an expiry date, and often no name. When nothing tells which medicine it is, the
// reporter is asked once, and the details go to the medicine they choose (CX-02).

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
const TWO = RX({ name: "T. Cefixime 200 mg", dose: "1 tab" }, { name: "T. Pantoprazole 40 mg", dose: "1 tab" });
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
/** Answers "not known" until the pack without a name is asked about, or nothing is left. */
async function untilOwner(user: User, id: string): Promise<View> {
  for (let n = 0; n < 40; n++) {
    const view = await getReportChat(user, id);
    if (!view.question || view.question.kind === "owner") return view;
    await answer(user, id, view.question.kind === "suspect" ? Object.keys(view.question.options!)[0] : "Not known");
  }
  throw new Error("The questions do not end");
}
const packs = async (user: User, id: string) => {
  const v = await values(user, id);
  return Object.fromEntries(
    [
      ...v.suspectedMedicines.map((m) => [m.name, [m.batchLot, m.expiryDate.value].join(" ")]),
      ...v.concomitantProducts.map((m) => [m.name, "-"]),
    ].sort(([a], [b]) => a.localeCompare(b)),
  );
};
const notes = (view: View) => view.summary.attention.map((n) => n.message).join("\n");

describe.skipIf(!hasTestDb)("a pack photographed without its name", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("is asked about once, with the medicines as buttons, and goes to the one chosen", async () => {
    const { user, id } = await start(known);
    await add(user, id, TWO);
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    const { question } = await untilOwner(user, id);
    expect(question?.text).toBe(
      "A pack photo shows batch ZX101, expiry May 2027, but no medicine name. Which medicine is it? Choose it, type its name, or add a photo of the side with the name.",
    );
    expect(Object.values(question!.options!)).toEqual(["T. Cefixime 200 mg", "T. Pantoprazole 40 mg", "None of these"]);
    // Loaded again, it is the same question.
    expect((await getReportChat(user, id)).question?.key).toBe(question!.key);
    const view = await answer(user, id, "T. Cefixime 200 mg");
    expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": "ZX101 2027-05", "T. Pantoprazole 40 mg": "-" });
    expect(notes(view)).not.toMatch(/no medicine name/);
    expect((await untilOwner(user, id)).question).toBeNull();
  });

  it.each(["cefixime", "It is the cefixime one", "cefixime box", "back of the cefixime strip", "the first one"])(
    "understands “%s”",
    async (said) => {
      const { user, id } = await start(known);
      await add(user, id, TWO);
      await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
      await untilOwner(user, id);
      const reply = (await answer(user, id, said)).messages.at(-1)?.content;
      expect(reply).toMatch(/^Recorded: the pack is T\. Cefixime 200 mg\. Added to the report: .*batch or lot ZX101/);
      expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": "ZX101 2027-05", "T. Pantoprazole 40 mg": "-" });
    },
  );

  it.each([
    [
      "pantoprazole box",
      /^Recorded: the pack is T\. Pantoprazole 40 mg\. The report form has a batch and expiry only for/,
    ],
    ["none", /^Recorded: the pack is none of the medicines in the report\.$/],
    ["both", /^No report detail found/],
    ["cefixime or pantoprazole", /^No report detail found/],
  ])("adds nothing after “%s”, and says why", async (said, reply) => {
    const { user, id } = await start(known);
    await add(user, id, TWO);
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    await untilOwner(user, id);
    expect((await answer(user, id, said)).messages.at(-1)?.content).toMatch(reply);
    expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": " ", "T. Pantoprazole 40 mg": "-" });
  });

  it("belongs to the entry chosen when two entries are of one medicine", async () => {
    const { user, id } = await start(known);
    await add(
      user,
      id,
      RX({ name: "T. Cefixime 200 mg", dose: "1 tab" }, { name: "T. Cefixime 400 mg", dose: "1 tab" }),
    );
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    await untilOwner(user, id);
    await answer(user, id, "T. Cefixime 200 mg");
    expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": "ZX101 2027-05", "T. Cefixime 400 mg": "-" });
  });

  it("is a medicine of its own when another name is typed", async () => {
    const { user, id } = await start(known);
    await add(user, id, TWO);
    await add(user, id, BOX({ batchLot: "DF5", expiryDate: "2027-05" }));
    await untilOwner(user, id);
    // The suspected medicine is chosen already, so this one is among the others, which have no batch in the report.
    const view = await answer(user, id, "Dolofin 650");
    expect(await packs(user, id)).toEqual({
      "Dolofin 650": "-",
      "T. Cefixime 200 mg": " ",
      "T. Pantoprazole 40 mg": "-",
    });
    expect(notes(view)).not.toMatch(/no medicine name/);
    expect((await untilOwner(user, id)).question).toBeNull();
  });

  it("gives its details to the suspected medicine typed for it", async () => {
    const { user, id } = await start(known);
    await add(user, id, BOX({ batchLot: "DF5", expiryDate: "2027-05" }));
    await answer(user, id, "Dolofin 650");
    expect(await packs(user, id)).toEqual({ "Dolofin 650": "DF5 2027-05" });
    expect((await untilOwner(user, id)).question).toBeNull();
  });

  it.each([
    ["Not known", "It is not known which medicine it is"],
    ["NONE", "It is none of the medicines in the report"],
  ])("stays out of the report after “%s”, with a note, and is not asked again", async (said, note) => {
    const { user, id } = await start(known);
    await add(user, id, TWO);
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    await untilOwner(user, id);
    expect(notes(await answer(user, id, said))).toContain(note);
    expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": " ", "T. Pantoprazole 40 mg": "-" });
    // Neither after a second photo of it.
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    expect((await untilOwner(user, id)).question).toBeNull();
    // A photo of its other side, with the name, tells it after all.
    await add(user, id, BOX({ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101" }));
    expect(Object.values(await packs(user, id))).toContain("ZX101 2027-05");
  });

  it("is one question for two photos of one pack, and two for two packs", async () => {
    const { user, id } = await start(known);
    await add(user, id, TWO);
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    await add(user, id, BOX({ batchLot: "PF77", expiryDate: "2028-01" }));
    await add(user, id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    expect((await untilOwner(user, id)).question?.text).toContain("batch ZX101");
    await answer(user, id, "T. Cefixime 200 mg");
    expect((await untilOwner(user, id)).question?.text).toContain("batch PF77");
    await answer(user, id, "T. Pantoprazole 40 mg");
    expect((await untilOwner(user, id)).question).toBeNull();
    expect(await packs(user, id)).toEqual({ "T. Cefixime 200 mg": "ZX101 2027-05", "T. Pantoprazole 40 mg": "-" });
  });

  it("is not given to the medicine of a prescription uploaded next to it", async () => {
    const { user, id } = await start(known);
    await answer(user, id, "Dolofin 650");
    await add(user, id, RX({ name: "T. Pantoprazole 40 mg", dose: "1 tab" }));
    await add(user, id, BOX({ batchLot: "DF5", expiryDate: "2027-05" }));
    expect(Object.values((await untilOwner(user, id)).question?.options ?? {})).toEqual([
      "Dolofin 650",
      "T. Pantoprazole 40 mg",
      "None of these",
    ]);
    await answer(user, id, "Dolofin 650");
    expect(await packs(user, id)).toEqual({ "Dolofin 650": "DF5 2027-05", "T. Pantoprazole 40 mg": "-" });
  });

  it("is not asked about when it is the only medicine's, or the other side of the pack beside it", async () => {
    const one = await start(known);
    await add(one.user, one.id, RX({ name: "T. Cefixime 200 mg", dose: "1 tab" }));
    await add(one.user, one.id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    expect((await untilOwner(one.user, one.id)).question).toBeNull();
    expect(await packs(one.user, one.id)).toEqual({ "T. Cefixime 200 mg": "ZX101 2027-05" });
    const two = await start(known);
    await add(two.user, two.id, TWO);
    await add(two.user, two.id, BOX({ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg" }));
    await add(two.user, two.id, BOX({ batchLot: "ZX101", expiryDate: "2027-05" }));
    expect((await untilOwner(two.user, two.id)).question).toBeNull();
    expect(Object.values(await packs(two.user, two.id))).toContain("ZX101 2027-05");
  });
});

// Pack's cases of 25 December: what was filled in while there was one medicine must not stay with it afterwards.
describe.skipIf(!hasTestDb)("a pack without a name that was put with the only medicine", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const NAMELESS = BOX({ batchLot: "NN10001", expiryDate: "2027-08", manufacturer: "Sava" });
  const last = (view: View) => view.messages.filter((m) => m.role !== "USER").at(-1)?.content;
  const suspect = async (user: User, id: string) => {
    const [m] = (await values(user, id)).suspectedMedicines;
    return [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | ");
  };
  const EMPTY = "Amoxicillin 500 mg capsule |  |  | ";
  const FULL = "Amoxicillin 500 mg capsule | NN10001 | 2027-08 | Sava";
  /** Amoxicillin typed as the suspected medicine, the pack, and then a prescription of another medicine. */
  const later = async () => {
    const { user, id } = await start(known);
    await answer(user, id, "Amoxicillin 500 mg capsule");
    await add(user, id, NAMELESS);
    expect(await suspect(user, id)).toBe(FULL);
    const view = await add(user, id, RX({ name: "Telmisartan 40 mg tablet", dose: "1 tablet" }));
    return { user, id, view };
  };

  it("is taken out again, and asked about, when another medicine comes", async () => {
    const { user, id, view } = await later();
    expect(await suspect(user, id)).toBe(EMPTY);
    expect(last(view)).toMatch(
      /Taken out again, as the pack may be another medicine's: Amoxicillin 500 mg capsule \(.*NN10001.*August 2027.*\)/,
    );
    expect((await untilOwner(user, id)).question?.text).toContain("batch NN10001");
  });

  it.each(["Telmisartan 40 mg tablet", "NONE", "Not known", "Cefixime 200 mg tablet"])(
    "is not with the first medicine after “%s”",
    async (said) => {
      const { user, id } = await later();
      await untilOwner(user, id);
      await answer(user, id, said);
      expect(await suspect(user, id)).toBe(EMPTY);
      expect((await untilOwner(user, id)).question).toBeNull();
      expect(await suspect(user, id)).toBe(EMPTY);
      expect(await db.fieldProvenance.count({ where: { caseId: id, fieldPath: { endsWith: ".batchLot" } } })).toBe(0);
    },
  );

  it("is with the first medicine again when the reporter says so", async () => {
    const { user, id } = await later();
    await untilOwner(user, id);
    await answer(user, id, "Amoxicillin 500 mg capsule");
    expect(await suspect(user, id)).toBe(FULL);
  });

  it("leaves what the reporter changed or typed", async () => {
    const { user, id } = await start(known);
    await answer(user, id, "Amoxicillin 500 mg capsule");
    await add(user, id, NAMELESS);
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    v.suspectedMedicines[0].batchLot = "AM-77";
    await saveDraft(user, id, c.lockVersion, v as never);
    await add(user, id, RX({ name: "Telmisartan 40 mg tablet", dose: "1 tablet" }));
    await untilOwner(user, id);
    await answer(user, id, "NONE");
    expect(await suspect(user, id)).toBe("Amoxicillin 500 mg capsule | AM-77 |  | ");
  });

  it("leaves what the reporter had typed in the form before the photo said the same", async () => {
    const { user, id } = await start(known);
    await answer(user, id, "Amoxicillin 500 mg capsule");
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    v.suspectedMedicines[0].batchLot = "NN10001";
    await saveDraft(user, id, c.lockVersion, v as never);
    await add(user, id, NAMELESS);
    expect(await suspect(user, id)).toBe(FULL);
    await add(user, id, RX({ name: "Telmisartan 40 mg tablet", dose: "1 tablet" }));
    expect(await suspect(user, id)).toBe("Amoxicillin 500 mg capsule | NN10001 |  | ");
  });

  it("leaves what another photo of the first medicine says too", async () => {
    const { user, id } = await start(known);
    await answer(user, id, "Amoxicillin 500 mg capsule");
    await add(user, id, BOX({ expiryDate: "2027-08", manufacturer: "Sava" }));
    await add(user, id, BOX({ name: "Amoxicillin 500 mg capsule", expiryDate: "2027-08" }));
    await add(user, id, RX({ name: "Telmisartan 40 mg tablet", dose: "1 tablet" }));
    await add(user, id, RX({ name: "Domperidone 10 mg tablet", dose: "1 tablet" }));
    if ((await untilOwner(user, id)).question) await answer(user, id, "NONE");
    expect(await suspect(user, id)).toMatch(/^Amoxicillin 500 mg capsule \|  \| 2027-08 \|/);
  });

  it("goes to the named pack uploaded with it, whichever is read first", async () => {
    for (const order of [
      [NAMELESS, BOX({ name: "Cefixime 200 mg tablet" })],
      [BOX({ name: "Cefixime 200 mg tablet" }), NAMELESS],
    ]) {
      const { user, id } = await start(known);
      await answer(user, id, "Amoxicillin 500 mg capsule");
      for (const page of order) await add(user, id, page);
      expect(await suspect(user, id)).toBe(EMPTY);
      expect(await packs(user, id)).toHaveProperty(["Cefixime 200 mg tablet"], "-");
    }
  });
});

const names = async (user: User, id: string) => {
  const v = await values(user, id);
  return [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => m.name).sort();
};

describe.skipIf(!hasTestDb)("the name typed for a pack without one", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const asked = async (...medicines: Shown[]) => {
    const { user, id } = await start(known);
    await add(user, id, RX(...medicines));
    await add(user, id, BOX({ batchLot: "NN10001", expiryDate: "2027-08" }));
    await untilOwner(user, id);
    return { user, id };
  };
  const said = async (user: User, id: string, text: string) =>
    (await answer(user, id, text)).messages.filter((m) => m.role !== "USER").at(-1)?.content;
  const PAIR = [{ name: "Amoxicillin 500 mg capsule" }, { name: "Cefixime 200 mg tablet" }];

  it.each([
    ["Amoxicillin 250 mg capsule", { name: "Amoxicillin 500 mg capsule" }],
    ["diclofenac gel", { name: "Diclofenac 50 mg tablet" }],
  ])("“%s” is not the entry of another strength or form", async (text, entry) => {
    const { user, id } = await asked(entry, { name: "Cefixime 200 mg tablet" });
    expect(await said(user, id, text)).toMatch(new RegExp(`^Recorded: the pack is ${text}\\.`, "i"));
    expect((await packs(user, id))[entry.name]).toBe(" ");
  });

  it.each(["amoxicillin 500", "Amoxicillin", "amoxicilin cap", "Amoxicillin, he took it for 3 days"])(
    "“%s” is the entry it names",
    async (text) => {
      const { user, id } = await asked(...PAIR);
      expect(await said(user, id, text)).toMatch(/^Recorded: the pack is Amoxicillin 500 mg capsule\./);
      expect((await packs(user, id))["Amoxicillin 500 mg capsule"]).toBe("NN10001 2027-08");
    },
  );

  it.each([
    ["the white tablet from the ward", /^No report detail found/],
    ["HTN: nil", /^No report detail found/],
    ["maybe cefixime, not sure", /^Choose a medicine only if it is certain/],
    ["cefixime or amoxicillin, he took both", /^No report detail found/],
  ])("“%s” names none", async (text, reply) => {
    const { user, id } = await asked(...PAIR);
    const before = await packs(user, id);
    expect(await said(user, id, text)).toMatch(reply);
    expect(await packs(user, id)).toEqual(before);
    expect((await getReportChat(user, id)).question?.kind).toBe("owner");
  });

  it("asks which strength when the name alone fits two entries", async () => {
    const { user, id } = await asked({ name: "Amoxicillin 500 mg capsule" }, { name: "Amoxicillin 250 mg capsule" });
    expect(await said(user, id, "amoxicillin")).toBe(
      "Which one is meant: Amoxicillin 500 mg capsule and Amoxicillin 250 mg capsule? Choose it, or type its full name.",
    );
    await answer(user, id, "Amoxicillin 250 mg capsule");
    expect((await packs(user, id))["Amoxicillin 500 mg capsule"]).toBe(" ");
  });

  it.each(["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule", "Both"])(
    "of another strength asks which one was taken, and its batch never goes to the prescribed one: %s",
    async (taken) => {
      const { user, id } = await asked(...PAIR);
      await answer(user, id, "Amoxicillin 250 mg capsule");
      const { question } = await getReportChat(user, id);
      expect(question?.field).toBe("taken");
      expect(question?.options).not.toHaveProperty("SAME");
      await answer(user, id, taken);
      expect((await packs(user, id))["Amoxicillin 500 mg capsule"] ?? " ").toBe(" ");
      const entered = (await names(user, id)).filter((name) => /amoxicillin/i.test(name)).sort();
      expect(entered).toEqual(
        taken === "Both" ? ["Amoxicillin 250 mg capsule", "Amoxicillin 500 mg capsule"] : [taken],
      );
    },
  );

  it.each([
    ["Amoxicillin 250 mg capsule", "Amoxicillin 250 mg capsule"],
    ["I think it was amoxicillin syrup", "amoxicillin syrup"],
    ["amoxicillin 250", "amoxicillin 250"],
  ])("as the suspected medicine, “%s” is entered as typed, and the two are asked about", async (text, name) => {
    const { user, id } = await start(known);
    await add(user, id, RX(...PAIR));
    await answer(user, id, text);
    let v = await values(user, id);
    expect(v.suspectedMedicines.map((m) => m.name)).toEqual([name]);
    expect(v.concomitantProducts.map((m) => m.name)).toEqual(PAIR.map((m) => m.name));
    expect((await getReportChat(user, id)).question?.kind).toBe("pair");
    await answer(user, id, "SAME");
    v = await values(user, id);
    expect(v.suspectedMedicines).toHaveLength(1);
    expect(v.concomitantProducts.map((m) => m.name)).toEqual(["Cefixime 200 mg tablet"]);
  });

  it("leaves the report as it was when the choice is undone", async () => {
    const { user, id } = await asked(...PAIR);
    await answer(user, id, "Amoxicillin 250 mg capsule");
    const before = await names(user, id);
    await answer(user, id, "Amoxicillin 250 mg capsule");
    expect(await names(user, id)).not.toEqual(before);
    const { undoPair, revision, lockVersion } = await getReportChat(user, id);
    await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
    expect((await packs(user, id))["Amoxicillin 500 mg capsule"]).toBe(" ");
    expect(await names(user, id)).toEqual(before);
    expect((await getReportChat(user, id)).question?.field).toBe("taken");
  });

  it("as the suspected medicines, another strength of one and the name of the other are both entered", async () => {
    const { user, id } = await start(known);
    await add(user, id, RX(...PAIR));
    await answer(user, id, "Amoxicillin 250 mg and cefixime");
    const v = await values(user, id);
    expect(v.suspectedMedicines.map((m) => m.name).sort()).toEqual(["Amoxicillin 250 mg", "Cefixime 200 mg tablet"]);
    expect(v.concomitantProducts.map((m) => m.name)).toEqual(["Amoxicillin 500 mg capsule"]);
  });

  it.each(["amoxicillin", "amoxicillin 500", "Amoxicillin 500 mg"])(
    "as the suspected medicine, “%s” is the one offered",
    async (text) => {
      const { user, id } = await start(known);
      await add(user, id, RX(...PAIR));
      await answer(user, id, text);
      const v = await values(user, id);
      expect(v.suspectedMedicines.map((m) => m.name)).toEqual(["Amoxicillin 500 mg capsule"]);
      expect(v.concomitantProducts.map((m) => m.name)).toEqual(["Cefixime 200 mg tablet"]);
    },
  );

  it.each(["HTN: nil", "Non diabetic", "known case of T2DM", "the white tablet from the ward"])(
    "“%s” is no suspected medicine",
    async (text) => {
      const { user, id } = await start(known);
      expect((await getReportChat(user, id)).question?.kind).toBe("suspect");
      await answer(user, id, text);
      expect(await packs(user, id)).toEqual({});
      expect((await getReportChat(user, id)).question?.kind).toBe("suspect");
    },
  );
});

describe.skipIf(!hasTestDb)("two prescriptions of one medicine", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const untilCourse = async (user: User, id: string) => {
    for (let n = 0; n < 40; n++) {
      const { question } = await getReportChat(user, id);
      if (!question || question.kind === "course") return question;
      await answer(user, id, "Not known");
    }
    throw new Error("The questions do not end");
  };
  const both = async () => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: "T. Cefixime 200 mg", dose: "1 tab", frequency: "Once daily" }));
    await add(user, id, RX({ name: "T. Cefixime 200 mg", dose: "2 tab", frequency: "Twice daily" }));
    return { user, id };
  };
  const taken = async (user: User, id: string) => {
    const [m] = (await values(user, id)).suspectedMedicines;
    return `${m.dose}, ${m.frequency}`;
  };

  it.each(["1 tab, Once daily", "2 tab, Twice daily"])(
    "asks once which was taken, dose and frequency together: %s",
    async (said) => {
      const { user, id } = await both();
      const question = await untilCourse(user, id);
      expect(question?.text).toMatch(
        /the report has “1 tab, Once daily”, but .* says “2 tab, Twice daily”\. Which was taken\?$/,
      );
      await answer(user, id, said);
      expect(await taken(user, id)).toBe(said);
      expect(await untilCourse(user, id)).toBeNull();
    },
  );

  it.each([
    ["2 tabs BD", "2 tab, Twice daily"],
    ["twice daily", "2 tab, Twice daily"],
    ["the patient took 2 tablets", "2 tab, Twice daily"],
    ["the second one", "2 tab, Twice daily"],
    ["1 tab", "1 tab, Once daily"],
  ])("understands “%s”", async (said, course) => {
    const { user, id } = await both();
    await untilCourse(user, id);
    await answer(user, id, said);
    expect(await taken(user, id)).toBe(course);
    expect(await untilCourse(user, id)).toBeNull();
  });

  it("keeps the first with a note when nobody knows, and does not ask again", async () => {
    const { user, id } = await both();
    await untilCourse(user, id);
    expect(notes(await answer(user, id, "Not known"))).toMatch(/Twice daily/);
    expect(await taken(user, id)).toBe("1 tab, Once daily");
    expect(await untilCourse(user, id)).toBeNull();
  });

  it("does not ask when both say the same in other words", async () => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: "T. Cefixime 200 mg", dose: "1 tab", frequency: "BD" }));
    await add(user, id, RX({ name: "T. Cefixime 200 mg", dose: "1 tab", frequency: "1-0-1" }));
    expect(await untilCourse(user, id)).toBeNull();
  });
});

describe.skipIf(!hasTestDb)("a medicine entered as suspected in the form", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const TEL = "Telmisartan 40 mg tablet";
  const PACK = BOX({ name: TEL, batchLot: "TT90009", expiryDate: "2027-05" });
  /** Telmisartan is among the other medicines; in the form it is removed there and entered as suspected. */
  async function moved(typed: object = {}, before?: (user: User, id: string) => Promise<unknown>) {
    const { user, id } = await start({
      ...known,
      suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Amoxicillin 500 mg capsule" }],
    });
    await add(user, id, PACK);
    await before?.(user, id);
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    expect(v.concomitantProducts.map((m) => m.name)).toEqual([TEL]);
    v.concomitantProducts = [];
    v.suspectedMedicines.push({ ...emptySuspectedMedicine(), name: TEL, ...typed });
    await saveDraft(user, id, c.lockVersion, v as never);
    return { user, id };
  }
  const batch = async (user: User, id: string) => {
    const m = (await values(user, id)).suspectedMedicines[1];
    return `${m.name} | ${m.batchLot} | ${m.expiryDate.value}`;
  };

  it("gets what its pack shows when the chat is opened, and it is said once", async () => {
    const { user, id } = await moved();
    const view = await getReportChat(user, id);
    expect(await batch(user, id)).toBe(`${TEL} | TT90009 | 2027-05`);
    const said = view.messages.at(-1)!.content;
    expect(said).toMatch(/TT90009/);
    expect(said).not.toMatch(/earlier answer/);
    const again = await getReportChat(user, id);
    expect(again.messages).toHaveLength(view.messages.length);
    expect(again.lockVersion).toBe(view.lockVersion);
  });

  it.each([
    ["the form", editView],
    ["the last page before submitting", submitView],
  ])("gets it when %s is opened", async (_, open) => {
    const { user, id } = await moved();
    await open(user, id);
    expect(await batch(user, id)).toBe(`${TEL} | TT90009 | 2027-05`);
  });

  it("keeps the batch typed in the form, with a note on the pack's", async () => {
    const { user, id } = await moved({ batchLot: "TT11111" });
    const view = await getReportChat(user, id);
    expect(await batch(user, id)).toBe(`${TEL} | TT11111 | 2027-05`);
    expect(notes(view)).toMatch(/TT90009/);
  });

  it("does not get the batch of a pack of another strength", async () => {
    const { user, id } = await moved({ name: "Telmisartan 80 mg tablet" });
    await getReportChat(user, id);
    expect(await batch(user, id)).toBe("Telmisartan 80 mg tablet |  | ");
  });

  it("adds nothing for a medicine only removed in the form", async () => {
    const { user, id } = await start({
      ...known,
      suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Amoxicillin 500 mg capsule" }],
    });
    const before = await add(user, id, PACK);
    const { c } = await loadCase(user, id);
    await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), concomitantProducts: [] } as never);
    const view = await getReportChat(user, id);
    expect(view.messages).toHaveLength(before.messages.length);
    const v = await values(user, id);
    expect([v.suspectedMedicines.length, v.concomitantProducts.length]).toEqual([1, 0]);
  });
});

describe.skipIf(!hasTestDb)("an answer that says more than the name of the medicine", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const AMOX = "Amoxicillin 500 mg capsule";
  const CEF = "Cefixime 200 mg tablet";
  const SYRUP = "Amoxicillin 250 mg/5 mL syrup";
  const INSULIN = "Insulin glargine 100 IU/mL injection";
  const NAMELESS = BOX({ batchLot: "NN10001", expiryDate: "2027-08" });
  const FULL = "NN10001 2027-08";

  it.each([
    ["the amoxicillin strip, batch NN10001", AMOX],
    ["amoxicillin batch NN10001", AMOX],
    ["amoxicillin exp 08/2027", AMOX],
    ["amoxicillin 500 mg, 3 times a day", AMOX],
    ["it is not cefixime, it is amoxicillin", AMOX],
    ["cefixime strip batch no NN10001", CEF],
  ])("“%s” gives the pack to %s and adds no entry", async (text, owner) => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: AMOX }, { name: CEF }));
    await add(user, id, NAMELESS);
    await untilOwner(user, id);
    await answer(user, id, text);
    expect(await names(user, id)).toEqual([AMOX, CEF]);
    const all = await packs(user, id);
    // Cefixime is among the other medicines, where the form has no place for a batch.
    expect(all[AMOX]).toBe(owner === AMOX ? FULL : " ");
    expect((await getReportChat(user, id)).question?.kind).not.toBe("owner");
  });

  it("“neither of them” gives it to none", async () => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: AMOX }, { name: CEF }));
    await add(user, id, NAMELESS);
    await untilOwner(user, id);
    await answer(user, id, "neither of them");
    expect(await packs(user, id)).toEqual({ [AMOX]: " ", [CEF]: "-" });
    expect((await untilOwner(user, id)).question).toBeNull();
  });

  it("another strength is an entry of its own, under the name that was typed", async () => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: AMOX }, { name: CEF }));
    await add(user, id, NAMELESS);
    await untilOwner(user, id);
    await answer(user, id, "amoxicillin strip 250 mg, batch NN10001");
    expect((await getReportChat(user, id)).question?.field).toBe("taken");
    await answer(user, id, "Both");
    const all = await names(user, id);
    expect(all).toHaveLength(3);
    expect(all.join()).toMatch(/amoxicillin.* 250 mg/i);
    expect(all.join()).not.toMatch(/#|batch|NN10001/i);
  });

  it.each([
    ["amoxicillin 5 ml", SYRUP],
    ["amoxicillin 5 ml thrice daily", SYRUP],
    ["insulin 10 units", INSULIN],
    ["insulin 12 IU", INSULIN],
    ["glargine 10 units at night", INSULIN],
  ])("the amount in “%s” is no other strength of %s", async (text, entry) => {
    const pair = [SYRUP, INSULIN];
    // As the suspected medicine.
    const { user, id } = await start(known);
    await add(user, id, RX({ name: SYRUP }, { name: INSULIN }));
    await answer(user, id, text);
    expect(await names(user, id)).toEqual(pair);
    expect((await values(user, id)).suspectedMedicines.map((m) => m.name)).toEqual([entry]);
    // As the medicine of a pack without a name.
    const second = await start(known);
    await add(second.user, second.id, RX({ name: SYRUP }, { name: INSULIN }));
    await add(second.user, second.id, NAMELESS);
    await untilOwner(second.user, second.id);
    await answer(second.user, second.id, text);
    expect(await names(second.user, second.id)).toEqual(pair);
    expect((await packs(second.user, second.id))[SYRUP]).toBe(entry === SYRUP ? FULL : " ");
  });

  it.each([
    ["1st one", AMOX],
    ["the 2nd one", CEF],
  ])("“%s” is the suspected medicine at that place", async (text, name) => {
    const { user, id } = await start(known);
    await add(user, id, RX({ name: AMOX }, { name: CEF }));
    expect(Object.keys((await getReportChat(user, id)).question!.options!).slice(0, 2)).toEqual([AMOX, CEF]);
    await answer(user, id, text);
    expect((await values(user, id)).suspectedMedicines.map((m) => m.name)).toEqual([name]);
  });

  it("the pack stays while another photo is being read", async () => {
    const { user, id } = await start(known);
    await answer(user, id, AMOX);
    await add(user, id, NAMELESS);
    await uploadChatBatch(user, id, randomUUID(), [await photo("waiting")]);
    await getReportChat(user, id);
    expect(await packs(user, id)).toEqual({ [AMOX]: FULL });
  });

  it("a pack of another medicine photographed later does not take it without a question", async () => {
    const { user, id } = await start(known);
    await answer(user, id, AMOX);
    await add(user, id, NAMELESS);
    await add(user, id, BOX({ name: CEF }));
    expect(await packs(user, id)).toEqual({ [AMOX]: " ", [CEF]: "-" });
    expect((await untilOwner(user, id)).question?.text).toContain("NN10001");
  });

  it("another medicine told in the chat brings the question at once", async () => {
    const { user, id } = await start(known);
    await answer(user, id, AMOX);
    await add(user, id, NAMELESS);
    await answer(user, id, "He also took Cefixime 200 mg tablet");
    expect(await packs(user, id)).toEqual({ [AMOX]: " ", [CEF]: "-" });
    expect((await untilOwner(user, id)).question?.text).toContain("NN10001");
  });
});

describe.skipIf(!hasTestDb)("photos of one batch with different expiry dates", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const AMOX = "Amoxicillin 500 mg capsule";
  const side = (expiryDate: string, batchLot = "AX10001") => BOX({ name: AMOX, batchLot, expiryDate });
  async function show(...pages: Page[]) {
    const { user, id } = await start(known);
    await answer(user, id, AMOX);
    for (const page of pages) await add(user, id, page);
    return { user, id };
  }
  const expiry = async (user: User, id: string) => {
    const [m] = (await values(user, id)).suspectedMedicines;
    return `${m.batchLot} ${m.expiryDate.value}`;
  };
  /** Answers "not known" until the expiry is asked about; null when it never is. */
  async function untilExpiry(user: User, id: string) {
    for (let n = 0; n < 40; n++) {
      const { question } = await getReportChat(user, id);
      if (!question || question.field === "expiryDate") return question;
      await answer(user, id, "Not known");
    }
    throw new Error("The questions do not end");
  }

  it.each([
    ["2027-08", "2027-09"],
    ["2027-09", "2027-08"],
  ])("%s and then %s: both are offered, in one order, and the one chosen is used", async (...dates) => {
    const { user, id } = await show(...dates.map((d) => side(d)));
    const question = await untilExpiry(user, id);
    expect(question?.text).toBe(`${AMOX}: the photos of batch AX10001 show 2 expiry dates. Which is printed on it?`);
    expect(Object.values(question!.options!).slice(0, 2)).toEqual(["August 2027", "September 2027"]);
    await answer(user, id, dates[1]);
    expect(await expiry(user, id)).toBe(`AX10001 ${dates[1]}`);
    expect(await untilExpiry(user, id)).toBeNull();
  });

  it("“Not known” keeps neither", async () => {
    const { user, id } = await show(side("2027-08"), side("2027-09"));
    await untilExpiry(user, id);
    await answer(user, id, "Not known");
    expect(await expiry(user, id)).toBe("AX10001 ");
    expect((await values(user, id)).suspectedMedicines[0].unknownFields).toContain("expiryDate");
    expect(await untilExpiry(user, id)).toBeNull();
    await editView(user, id);
    await submitView(user, id);
    expect(await expiry(user, id)).toBe("AX10001 ");
  });

  it("a third date typed in the answer is used", async () => {
    const { user, id } = await show(side("2027-08"), side("2027-09"));
    await untilExpiry(user, id);
    await answer(user, id, "exp 10/2027");
    expect(await expiry(user, id)).toBe("AX10001 2027-10");
    expect(await untilExpiry(user, id)).toBeNull();
  });

  it.each(["2027-09", "2027-12"])("%s entered in the form settles it", async (date) => {
    const { user, id } = await show(side("2027-08"), side("2027-09"));
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    v.suspectedMedicines[0].expiryDate = { value: date, approx: false };
    await saveDraft(user, id, c.lockVersion, v as never);
    expect(await untilExpiry(user, id)).toBeNull();
    expect(await expiry(user, id)).toBe(`AX10001 ${date}`);
  });

  it.each([
    ["~2027-08", "2027-09"],
    ["2027-09", "~2027-08"],
  ])("a clear date settles an unclear one: %s, %s", async (...dates) => {
    const { user, id } = await show(...dates.map((d) => side(d)));
    expect(await untilExpiry(user, id)).toBeNull();
    expect(await expiry(user, id)).toBe("AX10001 2027-09");
  });

  it("the same month with and without its day is one date", async () => {
    const { user, id } = await show(side("2027-08"), side("2027-08-31"));
    expect(await untilExpiry(user, id)).toBeNull();
  });

  it("the other pack, named in words, brings its own date with it", async () => {
    for (const said of ["batch BX20002", "the second pack", "BX20002 exp 02/2028"]) {
      const { user, id } = await show(side("2027-08"), side("2028-01", "BX20002"));
      let view = await getReportChat(user, id);
      for (let n = 0; n < 40 && view.question?.kind !== "pack"; n++) view = await answer(user, id, "Not known");
      expect(Object.keys(view.question!.options!).slice(0, 2)).toEqual(["AX10001", "BX20002"]);
      await answer(user, id, said);
      expect(await expiry(user, id)).toBe(`BX20002 ${said.includes("exp") ? "2028-02" : "2028-01"}`);
      expect(await untilExpiry(user, id)).toBeNull();
    }
  });

  it("“1st one” is the first date offered", async () => {
    const { user, id } = await show(side("2027-09"), side("2027-08"));
    await untilExpiry(user, id);
    await answer(user, id, "1st one");
    expect(await expiry(user, id)).toBe("AX10001 2027-08");
    expect(await untilExpiry(user, id)).toBeNull();
  });

  it.each(["AX10001", "batch AX10001", "the 1st one", "1st", "the first pack"])(
    "choosing between two packs with “%s” does not settle the date of the one chosen",
    async (said) => {
      const { user, id } = await show(side("2028-01", "BX20002"), side("2027-08"), side("2027-09"));
      let view = await getReportChat(user, id);
      for (let n = 0; n < 40 && view.question?.kind !== "pack"; n++) view = await answer(user, id, "Not known");
      expect(Object.values(view.question!.options!).join()).toMatch(/AX10001, expiry August 2027 or September 2027/);
      expect(Object.keys(view.question!.options!).slice(0, 2)).toEqual(["AX10001", "BX20002"]);
      await answer(user, id, said);
      const question = await untilExpiry(user, id);
      expect(Object.keys(question!.options!).slice(0, 2)).toEqual(["2027-08", "2027-09"]);
      await answer(user, id, "2027-09");
      expect(await expiry(user, id)).toBe("AX10001 2027-09");
    },
  );

  it.each([
    ["2028-09", "2028-09-05", "2028-09-23"],
    ["2028-09-23", "2028-09", "2028-09-05"],
  ])("two days of one month are two dates, also with a photo of the month alone: %s, %s, %s", async (...dates) => {
    const { user, id } = await show(...dates.map((d) => side(d)));
    expect(Object.keys((await untilExpiry(user, id))!.options!).slice(0, 2)).toEqual(["2028-09-05", "2028-09-23"]);
    await answer(user, id, "2028-09-23");
    expect(await expiry(user, id)).toBe("AX10001 2028-09-23");
    expect(await untilExpiry(user, id)).toBeNull();
  });

  const made = (manufacturer: string) => BOX({ name: AMOX, batchLot: "AX10001", expiryDate: "2027-08", manufacturer });
  const maker = async (user: User, id: string) => (await values(user, id)).suspectedMedicines[0].manufacturer;
  async function untilMaker(user: User, id: string) {
    for (let n = 0; n < 40; n++) {
      const { question } = await getReportChat(user, id);
      if (!question || question.field === "manufacturer") return question;
      await answer(user, id, "Not known");
    }
    throw new Error("The questions do not end");
  }

  it.each([
    ["Delta Pharma", "Aurora Labs", "Delta Pharma", "Delta Pharma"],
    ["Aurora Labs", "Delta Pharma", "delta pharma", "Delta Pharma"],
    ["Aurora Labs", "Delta Pharma", "Not known", ""],
  ])("two companies on one pack, %s and %s: “%s”", async (first, second, said, kept) => {
    const { user, id } = await show(made(first), made(second));
    const question = await untilMaker(user, id);
    expect(question?.text).toBe(
      `${AMOX}: the photos of batch AX10001 name 2 companies. Which one made it? Look for “Mfd. by” on the pack.`,
    );
    expect(Object.keys(question!.options!).slice(0, 2)).toEqual(["Aurora Labs", "Delta Pharma"]);
    await answer(user, id, said);
    expect(await maker(user, id)).toBe(kept);
    expect(await untilMaker(user, id)).toBeNull();
    expect(await maker(user, id)).toBe(kept);
  });

  it.each([
    ["~Aurora Labs", "Delta Pharma"],
    ["Delta Pharma", "~Aurora Labs"],
    ["Delta Pharma Pvt. Ltd.", "Delta Pharma"],
  ])("no question about the maker for %s and %s", async (...companies) => {
    const { user, id } = await show(...companies.map(made));
    expect(await untilMaker(user, id)).toBeNull();
    expect(await maker(user, id)).toMatch(/^Delta Pharma/);
  });
});

describe.skipIf(!hasTestDb)("a medicine typed in the form, and a prescription of another product", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  async function typed(name: string, ...pages: Page[]) {
    const { user, id } = await start({ ...known, suspectedMedicines: [{ ...emptySuspectedMedicine(), name }] });
    for (const page of pages) await add(user, id, page);
    return { user, id };
  }
  const rows = async (user: User, id: string) => {
    const v = await values(user, id);
    return [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => [m.name, m.dose].join(" | "));
  };

  it.each([
    ["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule"],
    ["Metoprolol succinate 50 mg tablet", "Metoprolol tartrate 50 mg tablet"],
    ["Paracetamol 500 mg tablet", "Paracetamol 250 mg/5 mL syrup"],
  ])("%s keeps its name, %s is an entry of its own, and the two are asked about", async (name, other) => {
    const { user, id } = await typed(name, RX({ name: other, dose: "1 unit" }));
    expect(await rows(user, id)).toEqual([`${name} | `, `${other} | 1 unit`]);
    let view = await getReportChat(user, id);
    expect(await rows(user, id)).toEqual([`${name} | `, `${other} | 1 unit`]);
    for (let n = 0; n < 40 && view.question?.kind !== "pair"; n++) view = await answer(user, id, "Not known");
    await answer(user, id, "SAME");
    expect(await rows(user, id)).toHaveLength(1);
  });

  /** Every question until nothing is asked; the one about two medicines gets the reply, the others "Not known". */
  async function asked(user: User, id: string, reply: string) {
    const kinds: (string | undefined)[] = [];
    for (let view = await getReportChat(user, id); view.question; view = await getReportChat(user, id)) {
      if (kinds.length > 40) throw new Error("The questions do not end");
      kinds.push(view.question.kind ?? view.question.field);
      await answer(user, id, view.question.kind === "pair" ? reply : "Not known");
    }
    return kinds.filter((k) => k === "pair").length;
  }

  it.each([
    ["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule"],
    ["Metoprolol succinate 50 mg tablet", "Metoprolol tartrate 50 mg tablet"],
    ["Paracetamol 500 mg tablet", "Paracetamol 250 mg/5 mL syrup"],
    ["Metformin 500 mg tablet", "Metformin XR 500 mg tablet"],
  ])("whether %s and %s are one is asked once, also after another photo of the prescription", async (name, other) => {
    for (const [reply, entries] of [
      ["SAME", 1],
      ["DIFFERENT", 2],
      ["Not known", 2],
    ] as const) {
      const page = RX({ name: other, dose: "1 unit" });
      const { user, id } = await typed(name, page);
      expect(await asked(user, id, reply), reply).toBe(1);
      expect(await rows(user, id), reply).toHaveLength(entries);
      expect((await values(user, id)).suspectedMedicines[0].name, reply).toBe(name);
      await add(user, id, page);
      expect(await asked(user, id, reply), `${reply}, photographed again`).toBe(0);
      expect(await rows(user, id), `${reply}, photographed again`).toHaveLength(entries);
    }
  });

  it("“Same medicine” can be undone, and is not asked again then", async () => {
    const [name, other] = ["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule"];
    const { user, id } = await typed(name, RX({ name: other, dose: "1 unit" }));
    let view = await getReportChat(user, id);
    for (let n = 0; n < 40 && view.question?.kind !== "pair"; n++) view = await answer(user, id, "Not known");
    await answer(user, id, "SAME");
    const { undoPair, revision, lockVersion } = await getReportChat(user, id);
    await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
    expect(await rows(user, id)).toEqual([`${name} | `, `${other} | 1 unit`]);
    expect(await asked(user, id, "SAME")).toBe(0);
    expect(await rows(user, id)).toEqual([`${name} | `, `${other} | 1 unit`]);
  });

  /** The answer to whether two medicines are one, and what is left to check then. */
  async function settled(reply: string, name: string, ...pages: Page[]) {
    const { user, id } = await typed(name, ...pages);
    let view = await getReportChat(user, id);
    for (let n = 0; n < 40 && view.question?.kind !== "pair"; n++) view = await answer(user, id, "Not known");
    await answer(user, id, reply);
    return { user, id };
  }
  const inForm = async (user: User, id: string, edit: (v: Awaited<ReturnType<typeof values>>) => void) => {
    const { c } = await loadCase(user, id);
    const v = toFormValues(c);
    edit(v);
    await saveDraft(user, id, c.lockVersion, v);
    return notes(await getReportChat(user, id));
  };

  it.each([
    ["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule", "another strength"],
    ["Metoprolol succinate 50 mg tablet", "Metoprolol tartrate 50 mg tablet", "another salt"],
    ["Paracetamol 500 mg tablet", "Paracetamol 250 mg/5 mL syrup", "another form"],
    ["Metformin 500 mg tablet", "Metformin XR 500 mg tablet", "another type"],
  ])("“Same medicine” for %s keeps what the prescription says, %s, in sight", async (name, other, reason) => {
    const { user, id } = await settled("SAME", name, RX({ name: other, dose: "1 unit" }));
    const told = `The report says "${name}", the prescription "${other}": ${reason}`;
    expect(notes(await getReportChat(user, id))).toContain(told);
    expect(notes(await getReportChat(user, id))).toContain(told);
    expect(await inForm(user, id, (v) => void (v.suspectedMedicines[0].name = other))).not.toContain("The report says");
  });

  it("“Not known” leaves both entries, and the report says that it is open until one is taken out", async () => {
    const [name, other] = ["Amoxicillin 500 mg capsule", "Amoxicillin 250 mg capsule"];
    const { user, id } = await settled("Not known", name, RX({ name: other, dose: "1 unit" }));
    const open = `It is not known whether "${name}" and "${other}" are the same medicine.`;
    expect(notes(await getReportChat(user, id))).toContain(open);
    expect(notes(await getReportChat(user, id)).split(open)).toHaveLength(2);
    expect(await inForm(user, id, (v) => void (v.concomitantProducts = []))).not.toContain("It is not known whether");
  });

  it("nothing is left to check after “Two different medicines”", async () => {
    const page = RX({ name: "Amoxicillin 250 mg capsule", dose: "1 unit" });
    const { user, id } = await settled("DIFFERENT", "Amoxicillin 500 mg capsule", page);
    expect(notes(await getReportChat(user, id))).not.toMatch(/It is not known whether|The report says/);
  });

  it("two names on packs with one batch number are asked about, and “Not known” is told", async () => {
    const page = (name: string) => BOX({ name, batchLot: "AX10001", expiryDate: "2027-08" });
    const { user, id } = await start(known);
    await add(user, id, page("Zorvix 10 mg tablet"));
    await add(user, id, page("Amoxicillin 500 mg capsule"));
    let view = await getReportChat(user, id);
    for (let n = 0; n < 40 && view.question?.kind !== "pair"; n++)
      view = await answer(
        user,
        id,
        view.question?.kind === "suspect" ? Object.keys(view.question.options!)[0] : "Not known",
      );
    expect(view.question?.text).toMatch(/^Are "(?:Zorvix|Amoxicillin).*the same medicine\?$/);
    await answer(user, id, "Not known");
    await untilOwner(user, id);
    expect(await rows(user, id)).toHaveLength(2);
    expect(notes(await getReportChat(user, id))).toMatch(/It is not known whether ".*" and ".*" are the same medicine/);
  });

  it.each([
    ["Amoxicillin", "Amoxicillin 250 mg capsule"],
    ["Amoxicillin 500 mg tablet", "Cap. Amoxicillin 500 mg"],
    ["Amoxicilin 500 mg capsule", "Amoxicillin 500 mg capsule"],
  ])("%s and %s are one entry", async (name, other) => {
    const { user, id } = await typed(name, RX({ name: other, dose: "1 cap" }));
    expect(await rows(user, id)).toHaveLength(1);
    expect((await rows(user, id))[0]).toMatch(/\| 1 cap$/);
  });

  it("the line of its own strength is used when the prescription has both", async () => {
    const { user, id } = await typed(
      "Amoxicillin 500 mg capsule",
      RX({ name: "Amoxicillin 250 mg capsule", dose: "2 cap" }, { name: "Amoxicillin 500 mg capsule", dose: "1 cap" }),
    );
    expect((await rows(user, id)).sort()).toEqual([
      "Amoxicillin 250 mg capsule | 2 cap",
      "Amoxicillin 500 mg capsule | 1 cap",
    ]);
  });
});

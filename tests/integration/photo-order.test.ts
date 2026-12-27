import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The report must not depend on the order in which the photos were taken, and a second photo of the same page adds nothing
// (CX-02, IMG-09).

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

/** Everything the reporter sees and the report holds, without ids and without the number in a photo's name. */
async function shown(user: User, id: string) {
  const view = await getReportChat(user, id);
  const report = await values(user, id);
  const plain = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(plain)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x)
              .filter(([k]) => !/^(id|rowId|lockVersion|updatedAt|documentId|factId)$/.test(k))
              .map(([k, v]) => [k, plain(v)]),
          )
        : typeof x === "string"
          ? x
              .replace(/-\d+\.png/g, ".png")
              .replace(/(\S+\.png)(?:, \1)+/g, "$1")
              .replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\bc[a-z0-9]{24}\b/g, "#")
          : x;
  return plain({
    report: {
      ...report,
      suspectedMedicines: [...report.suspectedMedicines].sort((a, b) => a.name.localeCompare(b.name)),
      concomitantProducts: [...report.concomitantProducts].sort((a, b) => a.name.localeCompare(b.name)),
    },
    question: view.question && { ...view.question },
    notes: view.summary.attention
      .filter((n) => n.kind !== "HELD")
      .map(({ kind, label, value, message }) => `${kind} ${label} | ${value} | ${message}`)
      .sort(),
  });
}

const RX = (...medicines: Shown[]): Page => ({ kind: "PRESCRIPTION", medicines });
const BOX = (...medicines: Shown[]): Page => ({ kind: "MEDICINE_PACK", medicines });
const CASES: Record<string, Page[]> = {
  "prescription, box and strip of one medicine": [
    RX({ name: "T. Cefixime", dose: "1 tab", frequency: "Twice daily" }),
    BOX({ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", manufacturer: "Alpha Labs" }),
    BOX({ name: "Zorvix", batchLot: "ZX101", expiryDate: "2027-05" }),
  ],
  "two medicines and their packs": [
    RX({ name: "T. Cefixime 200 mg", dose: "1 tab" }, { name: "T. Pantoprazole 40 mg", dose: "1 tab" }),
    BOX({ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101", expiryDate: "2027-05" }),
    BOX({ name: "Panfix", composition: "Pantoprazole Tablets IP 40 mg", batchLot: "PF77", expiryDate: "2028-01" }),
  ],
  "a suppository on the prescription, a tablet pack": [
    RX({ name: "Paracetamol suppository 125 mg", dose: "1" }),
    BOX({ name: "Dolofin", composition: "Paracetamol Tablets IP 500 mg", batchLot: "DF5" }),
  ],
  "a plain prescription, a liposomal pack": [
    RX({ name: "Inj. Amphotericin B 50 mg", dose: "50 mg" }),
    BOX({ name: "Fungilip", composition: "Liposomal Amphotericin B Injection 50 mg", batchLot: "LA9" }),
  ],
  "two strengths of one medicine": [
    RX({ name: "T. Amlodipine 5 mg", dose: "1 tab" }),
    BOX({ name: "Amlovex", composition: "Amlodipine Tablets IP 10 mg", batchLot: "AM10" }),
  ],
  "two packs of one medicine": [
    BOX({ name: "Zorvix 200", batchLot: "ZX101", expiryDate: "2027-05" }),
    BOX({ name: "Zorvix 200", batchLot: "ZX955", expiryDate: "2028-02" }),
    RX({ name: "T. Zorvix 200", dose: "1 tab" }),
  ],
  "two prescriptions with different doses": [
    RX({ name: "T. Cefixime 200 mg", dose: "1 tab", frequency: "Once daily" }),
    RX({ name: "T. Cefixime 200 mg", dose: "2 tab", frequency: "Twice daily" }),
  ],
  "two packs without a name": [
    RX({ name: "T. Cefixime 200 mg", dose: "1 tab" }, { name: "T. Pantoprazole 40 mg", dose: "1 tab" }),
    BOX({ batchLot: "ZX101", expiryDate: "2027-05" }),
    BOX({ batchLot: "PF77", expiryDate: "2028-01" }),
  ],
};
/** What the reporter answers when one of these is offered, the first that fits. */
const ANSWERS = [
  /^Two different/,
  /^1 tab, once daily$/i,
  /ZX101/,
  /^1 tab$/,
  /^Recovering$/,
  /^Not serious$/,
  /^Once daily$/,
  /^T\. Cefixime|^T?\.? ?Zorvix/,
  /^Paracetamol/,
  /^Inj\. Amphotericin/,
  /^T\. Amlodipine/,
];
const orders = <T>(list: T[]): T[][] =>
  list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));

describe.skipIf(!hasTestDb)("the order of the photos and photos taken twice", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(Object.entries(CASES))(
    "gives one report in every order: %s",
    async (_, pages) => {
      const [first, ...others] = orders(pages);
      const result = async (list: Page[]) => {
        const { user, id } = await start({
          ...blank,
          reactionTerms: "Rash",
          reactionStartDate: { value: "2026-11-10", approx: false },
        });
        for (const p of list) await add(user, id, p);
        // The reporter gives the same answers, whatever the photos were called and whenever they were taken.
        const asked: string[] = [];
        for (let n = 0; n < 40; n++) {
          const { question, revision, lockVersion } = await getReportChat(user, id);
          const options = Object.values(question?.options ?? {});
          const content = ANSWERS.map((a) => options.find((o) => a.test(o))).find(Boolean) ?? "Not known";
          if (!question) break;
          asked.push(question.field);
          await sendReportChatMessage(user, id, {
            requestId: randomUUID(),
            revision,
            lockVersion,
            // The button sends its code.
            content: Object.entries(question.options ?? {}).find(([, label]) => label === content)?.[0] ?? content,
            questionKey: question.key,
          });
        }
        return { asked: asked.sort(), ...((await shown(user, id)) as object) };
      };
      const expected = await result(first);
      for (const order of others) expect.soft(await result(order)).toEqual(expected);
    },
    60_000,
  );

  it.each(Object.entries(CASES))(
    "adds nothing for a second photo of a page: %s",
    async (_, pages) => {
      const { user, id } = await start(blank);
      for (const p of pages) await add(user, id, p);
      const expected = await shown(user, id);
      for (const p of pages) {
        await add(user, id, p);
        expect.soft(await shown(user, id)).toEqual(expected);
      }
    },
    60_000,
  );

  it("asks about the medicine by its prescribed name when its pack came first", async () => {
    const pages: Page[] = [
      {
        kind: "MEDICINE_PACK",
        medicines: [{ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101" }],
      },
      { kind: "PRESCRIPTION", medicines: [{ name: "T. Cefixime 200 mg" }, { name: "T. Pantoprazole 40 mg" }] },
    ];
    for (const order of [pages, [...pages].reverse()]) {
      const { user, id } = await start({
        ...blank,
        reactionTerms: "Rash",
        reactionStartDate: { value: "2026-11-10", approx: false },
        outcome: "RECOVERING",
        seriousAnswer: "NO",
      });
      for (const page of order) await add(user, id, page);
      const { question } = await getReportChat(user, id);
      expect(question?.kind).toBe("suspect");
      expect(Object.keys(question!.options!).join(" / ")).toMatch(/Cefixime 200 mg.* \/ T\. Pantoprazole 40 mg$/);
    }
  });
});

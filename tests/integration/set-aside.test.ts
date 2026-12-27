import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { checkConsistency } from "@/server/workflow/ai-assist";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, skipChatDocument } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Evidence that is set aside must not reappear (CX-02): with another patient's page held back or left out, the report, the
// question and the notes are exactly those of a report that never saw the page, whichever photo came first.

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
          ? x.replace(/-\d+\.png/g, ".png").replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\bc[a-z0-9]{24}\b/g, "#")
          : x;
  return plain({
    report,
    question: view.question && { ...view.question },
    notes: view.summary.attention
      .filter((n) => n.kind !== "HELD")
      .map(({ kind, label, value, message }) => `${kind} ${label} | ${value} | ${message}`)
      .sort(),
  });
}

const BASE: Record<string, Page[]> = {
  "a prescription": [
    { kind: "PRESCRIPTION", medicines: [{ name: "T. Cefixime 200 mg", dose: "1 tab", frequency: "Twice daily" }] },
  ],
  "a prescription without strength and a pack": [
    { kind: "PRESCRIPTION", medicines: [{ name: "T. Cefixime", dose: "1 tab" }] },
    {
      kind: "MEDICINE_PACK",
      medicines: [{ name: "Zorvix", composition: "Cefixime Tablets IP 200 mg", batchLot: "ZX101" }],
    },
  ],
  "a pack": [{ kind: "MEDICINE_PACK", medicines: [{ name: "Zorvix", batchLot: "ZX101", expiryDate: "2027-05" }] }],
  "a discharge summary": [
    {
      kind: "DISCHARGE_SUMMARY",
      facts: [
        ["reaction.terms", "Rash", "developed rash"],
        ["outcome", "RECOVERED", "recovered fully"],
      ],
    },
  ],
};
const OTHER: Record<string, Page> = {
  "the same medicine in another strength": {
    kind: "PRESCRIPTION",
    medicines: [{ name: "T. Cefixime 400 mg", dose: "2 tab", frequency: "Once daily", startDate: "2026-11-02" }],
  },
  "a similar name": { kind: "PRESCRIPTION", medicines: [{ name: "T. Cefixine 200 mg" }, { name: "Zorvex" }] },
  "the brand with another content": {
    kind: "MEDICINE_PACK",
    medicines: [
      { name: "Zorvix", composition: "Azithromycin Tablets IP 500 mg", batchLot: "ZX102", expiryDate: "2026-01" },
    ],
  },
  "the same batch on another medicine": {
    kind: "MEDICINE_PACK",
    medicines: [
      { name: "Mefdol", composition: "Mefenamic Acid Tablets 500 mg", batchLot: "ZX101", expiryDate: "2027-05" },
    ],
  },
  "another reaction and a death": {
    kind: "DISCHARGE_SUMMARY",
    facts: [
      ["reaction.terms", "Seizure", "had a seizure"],
      ["outcome", "FATAL", "patient died on 04/11/2026"],
      ["medicalHistory", "Epilepsy", "k/c/o epilepsy"],
    ],
    medicines: [{ name: "T. Phenytoin 100 mg", dose: "1 tab" }],
  },
};

describe.skipIf(!hasTestDb)("evidence that was set aside (CX-02)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe.each(Object.entries(BASE))("with %s", (_, pages) => {
    it.each(Object.entries(OTHER))("another patient's page leaves no trace: %s", async (__, page) => {
      const other = { ...page, initials: "A.B." };
      const clean = await start(blank);
      for (const p of pages) await add(clean.user, clean.id, p);
      const expected = await shown(clean.user, clean.id);
      for (const order of [
        [other, ...pages],
        [...pages, other],
      ]) {
        const { user, id } = await start(blank);
        for (const p of order) await add(user, id, p);
        const view = await getReportChat(user, id);
        const held = view.summary.attention.find((n) => n.kind === "HELD");
        expect(held).toBeTruthy();
        expect(await shown(user, id)).toEqual(expected);
        await skipChatDocument(user, id, held!.documentId!);
        expect(await shown(user, id)).toEqual(expected);
      }
    });
  });

  it("another patient's page is not sent along with the consistency check", async () => {
    const { user, id } = await start(blank);
    await add(user, id, { kind: "PRESCRIPTION", medicines: [{ name: "T. Cefixime 200 mg" }] });
    await add(user, id, { ...OTHER["another reaction and a death"], initials: "A.B." });
    const sent: string[] = [];
    vi.spyOn(provider, "generateWithFallback").mockImplementation(async (request) => {
      sent.push(JSON.stringify(request));
      throw new Error("not needed here");
    });
    await checkConsistency(user, id).catch(() => undefined);
    expect(sent.join()).toMatch(/Cefixime/);
    expect(sent.join()).not.toMatch(/Phenytoin|seizure|epilepsy|died/i);
  });
});

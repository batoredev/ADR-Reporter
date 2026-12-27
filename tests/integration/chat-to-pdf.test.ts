import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import fieldMap from "../../docs/reference/adrrf-v1.4-field-map.json";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import * as provider from "@/server/ai/provider";
import { casePdf } from "@/server/api/files";
import { db } from "@/server/db";
import { generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { toFormValues } from "@/lib/domain/case-form";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { approveCase, claimCase, recordChecklistItem, resumeReview, returnCase } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
/** What the reporter wrote about one detail, and the value the AI reads from it. */
type Said = Record<string, [quote: string, value: string]>;

const patient: Said = {
  patientInitials: ["Pt R.K.", "R.K."],
  ageValue: ["34 yrs", "34"],
  ageUnit: ["34 yrs", "YEARS"],
  gender: ["female", "FEMALE"],
  weightKg: ["58.5 kg", "58.5"],
  reactionTerms: ["itchy rash", "Itchy rash"],
  reactionStartDate: ["began 14/10/2026", "2026-10-14"],
  reactionStopDate: ["cleared 20/10/2026", "2026-10-20"],
  reactionDescription: ["red patches on both arms", "red patches on both arms"],
  reactionManagement: ["cold compress applied", "cold compress applied"],
  medicalHistory: ["known hypertension", "known hypertension"],
  seriousAnswer: ["not serious", "NO"],
  outcome: ["has recovered", "RECOVERED"],
  additionalInformation: ["mother had the same rash", "mother had the same rash"],
};
const amoxicillin: Said = {
  name: ["Amoxicillin 500 mg capsule", "Amoxicillin 500 mg capsule"],
  manufacturer: ["made by Sava", "Sava"],
  batchLot: ["lot AMX20261", "AMX20261"],
  expiryDate: ["exp 10/2027", "2027-10"],
  dose: ["0.5 g each", "0.5 g"],
  route: ["by mouth", "Oral"],
  frequency: ["1-0-1", "1-0-1"],
  startDate: ["from 12/10/2026", "2026-10-12"],
  stopDate: ["until 15/10/2026", "2026-10-15"],
  indication: ["sore throat", "Sore throat"],
  actionTaken: ["drug was stopped", "DRUG_WITHDRAWN"],
  rechallenge: ["not given again", "NOT_REINTRODUCED"],
};
/** The dose taken is never the strength in the name, nor the dose of another medicine, so that a mix-up shows. */
const others: [name: string, dose: string, role: "SUSPECTED" | "CONCOMITANT" | "TREATMENT"][] = [
  ["Ibuprofen 400 mg tablet", "800 mg", "SUSPECTED"],
  ["Cefixime 200 mg tablet", "100 mg", "SUSPECTED"],
  ["Diclofenac 50 mg tablet", "75 mg", "SUSPECTED"],
  ["Azithromycin 250 mg tablet", "500 mg", "SUSPECTED"],
  ["Amlodipine 5 mg tablet", "2.5 mg", "CONCOMITANT"],
  ["Metformin 850 mg tablet", "425 mg", "CONCOMITANT"],
  ["Atorvastatin 10 mg tablet", "20 mg", "CONCOMITANT"],
  ["Telmisartan 40 mg tablet", "60 mg", "CONCOMITANT"],
  ["Cetirizine 10 mg tablet", "5 mg", "TREATMENT"],
];

const updatesOf = (entity: "case" | "medicine", entityName: string, said: Said) =>
  Object.entries(said).map(([field, [sourceText, value]]) => ({
    entity,
    entityName,
    field,
    value,
    sourceText,
    approximate: false,
    uncertain: false,
  }));
/** Sends the words as one message, which the AI reads as the given details. */
async function write(user: User, id: string, updates: ReturnType<typeof updatesOf>, roles: object[] = []) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: { updates, roles },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const view = await getReportChat(user, id);
  const content = [...new Set(updates.map((u) => u.sourceText))].join("; ");
  const next = await sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: null,
  });
  spy.mockRestore();
  return next;
}
/** The words that say how each medicine belongs: the app takes no role the reporter did not write. */
const said = {
  SUSPECTED: (name: string, dose: string) => `we suspect ${name}, taken as ${dose}`,
  CONCOMITANT: (name: string, dose: string) => `she is also on ${name} regularly, taken as ${dose}`,
  TREATMENT: (name: string, dose: string) => `${name} was given to treat the rash, taken as ${dose}`,
};
async function wholeStory(user: User, id: string) {
  await write(user, id, updatesOf("case", "", patient));
  const name = amoxicillin.name[1];
  await write(user, id, updatesOf("medicine", name, { ...amoxicillin, name: [`we suspect ${name}`, name] }), [
    { entityName: name, role: "SUSPECTED", sourceText: `we suspect ${name}` },
  ]);
  for (const role of ["SUSPECTED", "CONCOMITANT", "TREATMENT"] as const) {
    const group = others.filter((o) => o[2] === role);
    await write(
      user,
      id,
      group.flatMap(([n, dose]) =>
        updatesOf("medicine", n, {
          name: [said[role](n, dose), n],
          dose: [said[role](n, dose), dose],
          ...(role === "TREATMENT" ? { usedToTreatReaction: [said[role](n, dose), "true"] } : {}),
        }),
      ),
      group.map(([n, dose]) => ({ entityName: n, role, sourceText: said[role](n, dose) })),
    );
  }
}
const submit = async (user: User, id: string) =>
  submitCase(user, id, { lockVersion: (await loadCase(user, id)).c.lockVersion, declaration: true });
const latest = (caseId: string) =>
  db.caseVersion.findFirstOrThrow({ where: { caseId }, orderBy: { versionNo: "desc" } });
async function wordsOf(bytes: Uint8Array) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const words: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++)
      words.push(
        ...(await (await pdf.getPage(i)).getTextContent()).items.flatMap((item) => ("str" in item ? [item.str] : [])),
      );
    return words.join(" ").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

describe.skipIf(!hasTestDb)("a report from the conversation to the approved PDF", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it("holds every detail unchanged at each step, with the reporter's corrections", async () => {
    const reporter = await userFor("pharmacist@demo.test");
    const reviewer = await userFor("hod@demo.test");
    const { id } = await createDraft(reporter);
    await wholeStory(reporter, id);
    const name = amoxicillin.name[1];

    // The first correction, before the report is submitted: a tenth of the dose, and another start date.
    // With ten medicines in the report, a dose that names none of them is asked about, not placed by the AI's guess.
    const doses = async () => {
      const { c: now } = await loadCase(reporter, id);
      return [...now.suspectedMedicines, ...now.concomitantProducts].map((m) => [m.name, m.dose]);
    };
    const before = await doses();
    const unclear = await write(
      reporter,
      id,
      updatesOf("medicine", name, { dose: ["sorry, 0.05 g not that", "0.05 g"] }),
    );
    expect(await doses()).toEqual(before);
    expect(unclear.messages.filter((m) => m.role !== "USER").at(-1)?.content).toContain(
      "Which medicine is this about?",
    );
    await write(reporter, id, updatesOf("medicine", name, { dose: ["sorry, the Amoxicillin was 0.05 g", "0.05 g"] }));
    await write(
      reporter,
      id,
      updatesOf("case", "", { reactionStartDate: ["it really began 13/10/2026", "2026-10-13"] }),
    );

    const { c } = await loadCase(reporter, id);
    expect({
      patientInitials: c.patientInitials,
      age: [c.ageValue, c.ageUnit],
      gender: c.gender,
      weightKg: String(c.weightKg),
      reactionTerms: c.reactionTerms?.toLowerCase(),
      dates: [c.reactionStartDate, c.reactionStopDate, c.reactionOngoing],
      reactionDescription: c.reactionDescription,
      reactionManagement: c.reactionManagement,
      medicalHistory: c.medicalHistory,
      seriousAnswer: c.seriousAnswer,
      outcome: c.outcome,
      additionalInformation: c.additionalInformation,
    }).toEqual({
      patientInitials: "R.K.",
      age: [34, "YEARS"],
      gender: "FEMALE",
      weightKg: "58.5",
      reactionTerms: "itchy rash",
      dates: ["2026-10-13", "2026-10-20", false],
      reactionDescription: "red patches on both arms",
      reactionManagement: "cold compress applied",
      medicalHistory: "known hypertension",
      seriousAnswer: "NO",
      outcome: "RECOVERED",
      additionalInformation: "mother had the same rash",
    });
    const byRole = (role: string) => others.filter((o) => o[2] === role).map(([n, dose]) => [n, dose]);
    expect(c.suspectedMedicines.map((m) => [m.name, m.dose])).toEqual([[name, "0.05 g"], ...byRole("SUSPECTED")]);
    expect(c.suspectedMedicines[0]).toMatchObject({
      manufacturer: "Sava",
      batchLot: "AMX20261",
      expiryDate: "2027-10",
      route: "Oral",
      frequency: "1-0-1",
      startDate: "2026-10-12",
      stopDate: "2026-10-15",
      ongoing: false,
      indication: "Sore throat",
      actionTaken: "DRUG_WITHDRAWN",
      rechallenge: "NOT_REINTRODUCED",
    });
    const listed = (treated: boolean) =>
      c.concomitantProducts.filter((p) => p.usedToTreatReaction === treated).map((p) => [p.name, p.dose]);
    expect(listed(false)).toEqual(byRole("CONCOMITANT"));
    expect(listed(true)).toEqual(byRole("TREATMENT"));

    // The submitted copy is the saved report.
    await submit(reporter, id);
    const submitted = (await latest(id)).snapshot as unknown as CaseSnapshot;
    const same = <T extends object>(rows: T[]) => JSON.parse(JSON.stringify(rows));
    const plain = ({ suspectedMedicines, concomitantProducts }: typeof c) =>
      [suspectedMedicines, concomitantProducts].map((rows) => rows.map(({ caseId: _, ...row }) => row));
    expect([submitted.suspectedMedicines, submitted.concomitantProducts]).toEqual(same(plain(c)));
    expect(submitted.reaction).toMatchObject({ startDate: "2026-10-13", stopDate: "2026-10-20", ongoing: false });

    // Each box of the official form.
    const pdf = await generatePvpiPdf(submitted, {
      mode: "draft",
      caseNumber: c.caseNumber,
      versionLabel: "v1",
      generatedOn: "23/12/2026",
      fictional: true,
    });
    const F = fieldMap.fields;
    const [first] = fieldMap.suspectedMedicines.rows;
    expect(pdf.filledFields).toMatchObject({
      [F["patient.initials"]]: "R.K.",
      [F["patient.ageOrDateOfBirth"]]: "34 years",
      [F["patient.gender.female"]]: "X",
      [F["patient.weightKg"]]: "58.5",
      [F["reaction.startDate"]]: "13/10/2026",
      [F["reaction.stopDate"]]: "20/10/2026",
      [F["seriousness.no"]]: "X",
      [F["outcome.recovered"]]: "X",
      [first.name]: name,
      [first.manufacturer]: "Sava",
      [first.batchLotNo]: "AMX20261",
      [first.expiryDate]: "Oct 2027",
      [first.dose]: "0.05 g",
      [first.route]: "Oral",
      [first.frequency]: "1-0-1",
      [first.dateStarted]: "12/10/2026",
      [first.dateStopped]: "15/10/2026",
      [first.indication]: "Sore throat",
      [fieldMap.actionTakenAfterReaction.rows[0].drugWithdrawn]: "X",
    });
    expect(pdf.filledFields).not.toHaveProperty(first.causalityAssessment);
    // The fifth suspected medicine and the fourth other product do not fit the form: they are on the extra sheet.
    const printed = ({ filledFields, continuation }: typeof pdf) => {
      const filled = filledFields as Record<string, string>;
      const sheet = continuation.map((e) => `${e.label}\n${e.text}`).join("\n");
      return {
        suspected: fieldMap.suspectedMedicines.rows.map((r) => [filled[r.name], filled[r.dose]]),
        other: fieldMap.concomitantProducts.rows.map((r) => [filled[r.name], filled[r.dose]]),
        sheet: others.filter(([n, dose]) => sheet.includes(`${n}\nDose: ${dose}\n`)).map(([n]) => n),
      };
    };
    const onForm = (dose: string) => ({
      suspected: [[name, dose], ...byRole("SUSPECTED").slice(0, 3)],
      other: byRole("CONCOMITANT").slice(0, 3),
      sheet: ["Azithromycin 250 mg tablet", "Telmisartan 40 mg tablet"],
    });
    expect(printed(pdf)).toEqual(onForm("0.05 g"));

    // Returned by the reviewer, corrected in the conversation, submitted again and approved.
    await claimCase(reviewer, id);
    await returnCase(reviewer, id, "Please check the dose of amoxicillin with the ward.");
    await write(reporter, id, updatesOf("medicine", name, { dose: ["the ward says 0.25 g", "0.25 g"] }));
    await submit(reporter, id);
    await resumeReview(reviewer, id);
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
    await approveCase(reviewer, id);
    const approved = await latest(id);
    expect(approved.reason).toBe("APPROVED");
    const final = approved.snapshot as unknown as CaseSnapshot;
    expect(final.suspectedMedicines.map((m) => [m.name, m.dose])).toEqual([[name, "0.25 g"], ...byRole("SUSPECTED")]);
    const approvedPdf = await generatePvpiPdf(final, {
      mode: "draft",
      caseNumber: c.caseNumber,
      versionLabel: "v2",
      generatedOn: "23/12/2026",
      fictional: true,
    });
    expect(printed(approvedPdf)).toEqual(onForm("0.25 g"));
    const text = await wordsOf(
      new Uint8Array(await (await casePdf(reviewer, id, String(approved.versionNo))).arrayBuffer()),
    );
    for (const words of [
      ...["R.K.", "34 years", "58.5", "13/10/2026", "20/10/2026", "red patches on both arms", "cold compress applied"],
      ...["known hypertension", "mother had the same rash", "Sava", "AMX20261", "Oct 2027", "0.25 g", "1-0-1"],
      ...["12/10/2026", "15/10/2026", "Sore throat"],
      ...others.flatMap(([n, dose]) => [n, dose]),
    ])
      expect(text).toContain(words);
    for (const old of ["0.5 g", "0.05 g", "14/10/2026"]) expect(text).not.toContain(old);
    // The first submitted copy is still what the reviewer sent back.
    const v1 = await db.caseVersion.findFirstOrThrow({ where: { caseId: id }, orderBy: { versionNo: "asc" } });
    expect((v1.snapshot as unknown as CaseSnapshot).suspectedMedicines[0].dose).toBe("0.05 g");
  }, 60_000);

  it("prints nothing for a detail the reporter does not know, and never a value", async () => {
    const reporter = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form());
    let view = await getReportChat(reporter, id);
    const asked: string[] = [];
    for (let i = 0; i < 12 && view.question; i++) {
      asked.push(view.question.field);
      view = await sendReportChatMessage(reporter, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content: "not known",
        questionKey: view.question.key,
      });
    }
    // Every question was put once, and none is left.
    expect(view.question).toBeNull();
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked).toEqual(expect.arrayContaining(["actionTaken", "details"]));
    await submit(reporter, id);
    const submitted = (await latest(id)).snapshot as unknown as CaseSnapshot;
    const { c } = await loadCase(reporter, id);
    const { filledFields } = await generatePvpiPdf(submitted, {
      mode: "draft",
      caseNumber: c.caseNumber,
      versionLabel: "v1",
      generatedOn: "23/12/2026",
      fictional: true,
    });
    const [first] = fieldMap.suspectedMedicines.rows;
    const action = fieldMap.actionTakenAfterReaction.rows[0];
    expect(filledFields).toMatchObject({ [first.name]: "Amoxicillin", [action.unknown]: "X" });
    for (const box of [first.dose, first.route, first.frequency, first.batchLotNo, first.expiryDate, first.indication])
      expect([undefined, "", "Unknown"]).toContain((filledFields as Record<string, string>)[box]);
    for (const [name, box] of Object.entries(action))
      if (name !== "unknown" && typeof box === "string") expect(filledFields).not.toHaveProperty(box);
  }, 60_000);

  it("leaves an approved report as it was approved, whatever is sent to it afterwards", async () => {
    const reporter = await userFor("pharmacist@demo.test");
    const reviewer = await userFor("hod@demo.test");
    const { id } = await createDraft(reporter);
    await wholeStory(reporter, id);
    await submit(reporter, id);
    await claimCase(reviewer, id);
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
    await approveCase(reviewer, id);
    const approved = await latest(id);
    expect(approved.reason).toBe("APPROVED");
    const copy = async () =>
      wordsOf(new Uint8Array(await (await casePdf(reviewer, id, String(approved.versionNo))).arrayBuffer()));
    const [before, words] = [(await loadCase(reporter, id)).c, await copy()];

    const name = amoxicillin.name[1];
    const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 9, g: 120, b: 200 } } })
      .png()
      .toBuffer();
    const late = () => new File([new Uint8Array(png)], "late.png", { type: "image/png" });
    // The same picture is taken by a report that is still open.
    const open = (await createDraft(reporter)).id;
    await uploadChatBatch(reporter, open, randomUUID(), [late()]);
    const kept = async () => [
      await db.uploadedDocument.count({ where: { caseId: id } }),
      await db.reportChatMessage.count({ where: { chat: { caseId: id } } }),
    ];
    const stored = await kept();
    const refusals: unknown[] = [];
    const refused = async (attempt: Promise<unknown>) =>
      refusals.push(
        await attempt.then(
          () => "accepted",
          (e) => `${e.code}: ${e.message}`,
        ),
      );
    for (const user of [reporter, reviewer]) {
      await refused(write(user, id, updatesOf("medicine", name, { dose: ["the Amoxicillin was 5 g", "5 g"] })));
      await refused(saveDraft(user, id, before.lockVersion, { ...toFormValues(before), weightKg: "99" }));
      await refused(uploadChatBatch(user, id, randomUUID(), [late()]));
      await refused(submit(user, id));
    }
    const locked = [
      "FORBIDDEN: This report can no longer be edited. Open its report page to review it.",
      "CONFLICT: This report can no longer be edited.",
      "FORBIDDEN: This report can no longer be edited.",
      "CONFLICT: This report cannot be submitted in its current state.",
    ];
    expect(refusals).toEqual([...locked, ...locked]);
    expect(await kept()).toEqual(stored);
    const { c: after } = await loadCase(reporter, id);
    expect(after).toEqual(before);
    expect(await latest(id)).toEqual(approved);
    expect(await copy()).toBe(words);
    expect(words).toContain("0.5 g");
  }, 60_000);
});

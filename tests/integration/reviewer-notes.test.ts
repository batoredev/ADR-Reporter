import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import type { CurrentUser } from "@/server/auth/current-user";
import * as provider from "@/server/ai/provider";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type Medicine = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ ...none, value, sourceText: value });

/**
 * What the app noted while the reporter filled in the report is of use to the one who checks it: above all that a
 * medicine was prescribed which the patient did not take.
 */
describe.skipIf(!hasTestDb)("the notes that a reviewer sees beside the report", () => {
  let reporter: CurrentUser, reviewer: CurrentUser;
  let shade = 0;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    [reporter, reviewer] = await Promise.all(["pharmacist", "hod"].map((name) => userFor(`${name}@demo.test`)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  async function addPhoto(id: string, documentType: "PRESCRIPTION" | "MEDICINE_PACK", details: Partial<Medicine>) {
    const { output } = await provider.configuredProviders({ AI_PROVIDER: "fixture" })[0].generate({
      task: "extract-document",
      system: "",
      prompt: "",
      schema: chatExtractionSchema,
    });
    shade++;
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: shade * 9, g: 90, b: 20 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(reporter, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `photo-${shade}.png`, { type: "image/png" }),
    ]);
    const blank = Object.fromEntries(Object.keys(output.medications[0]).map((key) => [key, none]));
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType,
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: [{ ...blank, ...details }],
        extraFields: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, reporter)).toEqual({ processed: true });
    spy.mockRestore();
  }
  const lockOf = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).lockVersion;
  const submit = async (id: string) => submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  const notesFor = async (user: CurrentUser, id: string) => (await getCaseDetails(user, id)).reviewNotes;

  it("names the prescribed medicine that was not taken, for the reviewer only", async () => {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form({ suspectedMedicines: [] }));
    await addPhoto(id, "PRESCRIPTION", { name: read("Telmisartan 40 mg tablet"), dose: read("1 tablet") });
    await addPhoto(id, "MEDICINE_PACK", { name: read("Telmisartan 80 mg tablet"), batchLot: read("PK77001") });
    const asked = await getReportChat(reporter, id);
    const pack = Object.keys(asked.question?.options ?? {}).find((name) => name.includes("80 mg"));
    expect(pack, asked.question?.text).toBeTruthy();
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: asked.revision,
      lockVersion: asked.lockVersion,
      content: pack!,
      questionKey: asked.question!.key,
    });
    // The rest is filled in by hand.
    const values = toFormValues((await loadCase(reporter, id)).c);
    const complete = form().suspectedMedicines[0];
    const taken = [...values.suspectedMedicines, ...values.concomitantProducts].filter((m) => m.name);
    expect(taken.map((m) => m.name)).toEqual(["Telmisartan 80 mg tablet"]);
    await saveDraft(reporter, id, await lockOf(id), {
      ...values,
      suspectedMedicines: [{ ...complete, name: taken[0].name, batchLot: "PK77001" }],
      concomitantProducts: form().concomitantProducts,
    });
    await submit(id);

    const notes = await notesFor(reviewer, id);
    expect(notes.map((n) => n.message).join("\n")).toMatch(/Telmisartan 40 mg/);
    for (const note of notes) expect([note.label, note.message].every(Boolean), JSON.stringify(note)).toBe(true);
    expect(await notesFor(reporter, id)).toEqual([]);
  }, 30_000);

  it("shows none for a report that was filled in without the conversation", async () => {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form());
    await submit(id);
    expect(await notesFor(reviewer, id)).toEqual([]);
  });
});

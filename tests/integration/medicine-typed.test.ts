import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// The name of the suspected medicine as the reporter types it: stored in full, also when its last letter looks like a
// gender ("Zorvix M"), and whether or not the AI reads it. The medicines here are invented.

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
async function draft(patient = {}) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...patient }));
  return { user, id };
}
const say = (user: User, id: string, view: View, content: string, requestId: string = randomUUID()) =>
  sendReportChatMessage(user, id, {
    requestId,
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
/** Answers with an AI that is away, finds nothing, or reads the name as given here. */
async function answer(user: User, id: string, view: View, content: string, reads: string | "away" | "nothing") {
  const spy = vi.spyOn(provider, "generateWithFallback");
  if (reads === "away") spy.mockRejectedValue(new Error("away"));
  else
    spy.mockResolvedValue({
      output: {
        updates:
          reads === "nothing"
            ? []
            : [
                {
                  entity: "medicine",
                  entityName: reads,
                  field: "name",
                  value: reads,
                  sourceText: reads,
                  approximate: false,
                  uncertain: false,
                },
              ],
        roles: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
  try {
    return await say(user, id, view, content);
  } finally {
    spy.mockRestore();
  }
}
const report = async (user: User, id: string) => {
  const { c } = await loadCase(user, id);
  return { suspected: c.suspectedMedicines.map((m) => m.name), initials: c.patientInitials, gender: c.gender };
};
const RX = { dose: "1 tablet", frequency: "1-0-1" };
const NAMES = [
  "Zorvix M",
  "Volibo M 0.2/500",
  "Volibo-M 0.2/500 mg",
  "Volibo M 0.2/500 tablet",
  "Zorvix F 50",
  "Zorvix 40/12.5",
  "Zorvix H 40/12.5 mg",
  "Zorvix 125 mg/5 ml",
  "Zorvix 500",
  "Janumet 50/500",
  "Telma-AM 40/5",
];
const word = (name: string) => name.split(/[\s-]/)[0];

describe.skipIf(!hasTestDb)("the suspected medicine, typed", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  describe.each([
    ["the AI is away", () => "away"],
    ["the AI finds nothing", () => "nothing"],
    ["the AI reads it", (name: string) => name],
    ["the AI reads only its first word", word],
  ] as const)("when %s", (_, reads) => {
    it.each(NAMES)("is stored in full: %s", async (name) => {
      const { user, id } = await draft();
      const view = await answer(user, id, await getReportChat(user, id), name, reads(name));
      expect((await report(user, id)).suspected).toEqual([name]);
      // The reporter's own words are shown as they were typed.
      expect(view.messages.filter((m) => m.role === "USER").at(-1)?.content).toBe(name);
      expect(view.question?.text).not.toBe("Which medicine is suspected of causing the reaction?");
    });

    it("is taken instead of those on the prescription", async () => {
      const { user, id } = await draft();
      const view = await show(
        user,
        id,
        "prescription",
        { name: "Quenlor 10 mg tablet", ...RX },
        { name: "Mibrant 5 mg tablet", ...RX },
      );
      await answer(user, id, view, "Volibo M 0.2/500", reads("Volibo M 0.2/500"));
      expect((await report(user, id)).suspected).toEqual(["Volibo M 0.2/500"]);
    });
  });

  describe.each([
    ["the AI is away", "away"],
    ["the AI finds nothing", "nothing"],
    ["the AI reads its first word", "Volibo"],
  ])("when %s", (_, reads) => {
    it("is found in a sentence", async () => {
      const { user, id } = await draft();
      await answer(user, id, await getReportChat(user, id), "It was Volibo M 0.2/500", reads);
      expect((await report(user, id)).suspected).toEqual(["Volibo M 0.2/500"]);
    });
    it.each([
      ["Volibo M", "Volibo M 0.2/500", "Volibo M 0.2/500"],
      ["Volibo M", "volibo-m 0.2/500", "Volibo M 0.2/500"],
      // The prescribed name as it is written, and the strength after it.
      ["Volibo M tablet", "Volibo M 0.2/500", "Volibo M tablet 0.2/500"],
      ["Volibo M tablet", "Volibo M 0.2/500 tablet", "Volibo M tablet 0.2/500"],
      ["Volibo M tablet", "Volibo M", "Volibo M tablet"],
      ["Volibo M tablet", "Volibo M 1 tab BD", "Volibo M tablet"],
    ])("adds its strength to the prescribed %s: %s", async (prescribed, typed, name) => {
      const { user, id } = await draft();
      const view = await show(
        user,
        id,
        "prescription",
        { name: prescribed, ...RX },
        { name: "Mibrant 5 mg tablet", ...RX },
      );
      const after = await answer(user, id, view, typed, reads);
      expect((await report(user, id)).suspected).toEqual([name]);
      expect(after.summary.attention.filter((n) => /strength|merged|same medicine/i.test(n.message))).toEqual([]);
      expect(after.question?.kind).not.toBe("pair");
    });
  });

  it("is no patient called V., male", async () => {
    const { user, id } = await draft({ patientInitials: "", gender: "" });
    // The patient is asked about first, and the reporter names the medicine.
    const view = await getReportChat(user, id);
    expect(view.question?.field).toBe("patient");
    await answer(user, id, view, "Volibo M 0.2/500", "nothing");
    expect(await report(user, id)).toMatchObject({ initials: null, gender: null });
  });

  it("keeps an amount out of the name", async () => {
    const { user, id } = await draft();
    await answer(user, id, await getReportChat(user, id), "Zorvix 500 mg 1 tab BD", "Zorvix");
    expect((await report(user, id)).suspected).toEqual(["Zorvix 500 mg"]);
  });

  it("is the same message when it is sent again after a photo showed that medicine", async () => {
    const { user, id } = await draft();
    const requestId = randomUUID();
    const first = await getReportChat(user, id);
    const reaction = { ...first, question: null };
    await say(user, id, reaction as View, "Zorvix M", requestId);
    await show(user, id, "prescription", { name: "Zorvix M", ...RX });
    const view = await getReportChat(user, id);
    await expect(say(user, id, { ...view, question: null } as View, "Zorvix M", requestId)).resolves.toBeTruthy();
  });
});

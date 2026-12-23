import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { buildCaseSnapshot } from "@/lib/domain/snapshot";
import { generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import {
  undoMedicinePair,
  getReportChat,
  sendReportChatMessage,
  type ReportChatView,
} from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med, string>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}-${randomUUID()}.png`, { type: "image/png" });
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
        (fields) => ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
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

async function prepare(withThird = false) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, withThird ? form() : form({ suspectedMedicines: [] }));
  await show(user, id, "prescription", { name: "Flutifer Nasal spray" });
  const view = await show(user, id, "pack", { name: "Flutiler", batchLot: "NND0361A" });
  expect(view.question?.kind).toBe("pair");
  expect(view.pairDetails?.join(" ")).toContain("NND0361A");
  const before = (await loadCase(user, id)).c;
  const merged = await say(user, id, view, "SAME");
  expect(merged.undoPair).toBeTruthy();
  const input = { id: merged.undoPair!.id, revision: merged.revision, lockVersion: merged.lockVersion };
  return { user, id, before, input, merged };
}
describe.skipIf(!hasTestDb)("a reversible medicine pair", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());
  it("hides pair decisions while reading and rejects an older tab before recording an answer", async () => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form({ suspectedMedicines: [] }));
    await show(user, id, "prescription", { name: "Flutifer Nasal spray" });
    const old = await show(user, id, "pack", { name: "Flutiler", batchLot: "NND0361A" });
    expect(old.question?.kind).toBe("pair");
    await uploadChatBatch(user, id, randomUUID(), [await photo("next")]);
    const pending = await getReportChat(user, id);
    expect(pending.processing).toBe(true);
    expect(pending.question?.kind).not.toBe("pair");
    await expect(say(user, id, old, "SAME")).rejects.toMatchObject({ code: "CONFLICT" });
    const after = await getReportChat(user, id);
    expect(after.messages).toEqual(pending.messages);
    expect(after.activeMessage).toBe(false);
    expect(after.undoPair).toBeNull();
    await processChatJob(id, user);
  });
  it.each([true, false])(
    "keeps the two readings apart on reload and later photos, with a third row %s",
    async (third) => {
      const { user, id, before, input } = await prepare(third);
      expect((await getReportChat(user, id)).undoPair?.id).toBe(input.id);
      const results = await Promise.allSettled([1, 2].map(() => undoMedicinePair(user, id, input)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
      const split = await getReportChat(user, id);
      expect(split.undoPair).toBeNull();
      expect(split.question?.kind).not.toBe("pair");
      expect(split.summary.attention.some((n) => n.kind === "PRESUMED")).toBe(false);
      if (split.question?.kind === "suspect") await say(user, id, split, "Flutifer Nasal spray");
      const rows = async () => {
        const { c } = await loadCase(user, id);
        return [...c.suspectedMedicines, ...c.concomitantProducts];
      };
      const restored = await rows();
      const { c } = await loadCase(user, id);
      const { bytes } = await generatePvpiPdf(buildCaseSnapshot(c), {
        caseNumber: c.caseNumber,
        mode: "draft",
        versionLabel: "draft",
        generatedOn: "22/12/2026",
        fictional: true,
      });
      const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
      try {
        const pdf = await task.promise;
        const page = await pdf.getPage(1);
        const text = (await page.getTextContent()).items.flatMap((i) => ("str" in i ? [i.str] : [])).join(" ");
        expect(text).toContain("Flutifer");
        expect(text).toContain("Flutiler");
      } finally {
        await task.destroy();
      }
      expect(restored.map((r) => r.name)).toEqual(expect.arrayContaining(["Flutifer Nasal spray", "Flutiler"]));
      for (const r of [...before.suspectedMedicines, ...before.concomitantProducts]) expect(restored).toContainEqual(r);
      expect(restored.find((r) => r.name === "Flutifer Nasal spray")).not.toMatchObject({ batchLot: "NND0361A" });
      await show(user, id, "pack", { name: "Flutiler", expiryDate: "2027-10" });
      expect((await rows()).map((r) => r.name)).toEqual(restored.map((r) => r.name));
      expect(await db.auditLog.count({ where: { caseId: id, action: "MEDICINE_PAIR_UNDONE" } })).toBe(1);
    },
    30000,
  );
  it("cannot undo across an incoming page or its application", async () => {
    const { user, id, input } = await prepare();
    await uploadChatBatch(user, id, randomUUID(), [await photo("later")]);
    const results = await Promise.allSettled([processChatJob(id, user), undoMedicinePair(user, id, input)]);
    expect(results[0]).toMatchObject({ status: "fulfilled", value: { processed: true } });
    expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
    expect((await getReportChat(user, id)).undoPair).toBeNull();
    expect(await db.auditLog.count({ where: { caseId: id, action: "MEDICINE_PAIR_UNDONE" } })).toBe(0);
  });
  it("refuses a stale undo even if the caller supplies a newer version", async () => {
    const { user, id, input } = await prepare();
    const { c } = await loadCase(user, id);
    const saved = await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), medicalHistory: "Reporter edit" });
    await expect(undoMedicinePair(user, id, { ...input, lockVersion: saved.lockVersion })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await loadCase(user, id)).c.medicalHistory).toBe("Reporter edit");
    expect((await getReportChat(user, id)).undoPair).toBeNull();
  });
});

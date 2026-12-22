import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft, loadCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { autoApply, getReportChat } from "@/server/workflow/report-chat";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState, presumedSuspect } from "@/lib/domain/report-chat";
import { toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { hasTestDb, userFor } from "./helpers";

// MC-09 (image part): a medicine recorded as suspected only because it is the only medicine in the report stays
// provisional. No question is added; the reporter is shown it to check before the one confirmation, and the report
// says which suspected medicine nobody named.

type User = Awaited<ReturnType<typeof userFor>>;

async function setup() {
  const user = await userFor("pharmacist@demo.test");
  return { user, id: (await createDraft(user)).id };
}
async function photo(name: string) {
  const bytes = await readFile("samples/prescriptions/fictional-prescription-scan.jpg");
  return new File([bytes, name], name, { type: "image/jpeg" });
}
async function readWith(user: User, id: string, keep: number) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  (output as ChatExtraction).medications = output.medications.slice(0, keep);
  vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output,
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  await uploadChatBatch(user, id, randomUUID(), [await photo("prescription.jpg")]);
  await processChatJob(id, user);
}
async function stateOf(user: User, id: string) {
  const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
  return { state: chatState(chat.state), values: toFormValues((await loadCase(user, id)).c) };
}

describe.skipIf(!hasTestDb)("a suspected medicine nobody named stays to be checked", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("the only medicine is suspected without a question, and is listed for review, not as done", async () => {
    const { user, id } = await setup();
    await readWith(user, id, 1);
    const view = await getReportChat(user, id);
    expect(view.question?.kind).not.toBe("suspect");
    const { state, values } = await stateOf(user, id);
    const [only] = values.suspectedMedicines.filter((m) => m.name.trim());
    expect(only).toBeDefined();
    const note = view.summary.attention.find((n) => n.kind === "PRESUMED");
    expect(note?.label).toBe(only.name);
    expect(note?.message).toMatch(/only medicine in this report/);
    expect(view.summary.info.some((n) => /only medicine in this report/.test(n.message))).toBe(false);
    expect(presumedSuspect(values, state)).toEqual({ rowId: only.id, name: only.name });
  }, 30_000);

  it("a report filled before this rule shows its presumed medicine for review at the next change", async () => {
    const { user, id } = await setup();
    await readWith(user, id, 1);
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    const old = chatState(chat.state);
    const note = old.notes.find((n) => n.kind === "PRESUMED")!;
    Object.assign(note, {
      kind: "INFERRED",
      message:
        "The only medicine in this report, so it was recorded as the suspected medicine. Change it in the form if that is not right.",
    });
    await db.reportChat.update({ where: { caseId: id }, data: { state: old as never } });
    await autoApply(user, id);
    const view = await getReportChat(user, id);
    expect(view.summary.attention.filter((n) => n.kind === "PRESUMED")).toHaveLength(1);
    expect(view.summary.info.some((n) => /only medicine in this report/.test(n.message))).toBe(false);
  }, 30_000);

  it("with two medicines nothing is presumed: the reporter is asked", async () => {
    const { user, id } = await setup();
    await readWith(user, id, 2);
    const view = await getReportChat(user, id);
    expect(view.summary.attention.some((n) => n.kind === "PRESUMED")).toBe(false);
    const { state, values } = await stateOf(user, id);
    expect(presumedSuspect(values, state)).toBeNull();
  }, 30_000);
});

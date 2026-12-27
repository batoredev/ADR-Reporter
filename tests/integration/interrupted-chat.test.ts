// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import * as audit from "@/server/audit";
import { toFormValues } from "@/lib/domain/case-form";
import { db } from "@/server/db";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;

const WORDS = "She weighs 52 kg and she also took Dolo 650 for fever";
const SAID = {
  updates: [
    { entity: "case", entityName: "", field: "weightKg", value: "52", sourceText: "She weighs 52 kg" },
    { entity: "medicine", entityName: "Dolo 650", field: "name", value: "Dolo 650", sourceText: "also took Dolo 650" },
  ].map((u) => ({ ...u, approximate: false, uncertain: false })),
  roles: [{ entityName: "Dolo 650", role: "CONCOMITANT", sourceText: "she also took Dolo 650" }],
};

/**
 * A slow phone, a second tab or a server that stops halfway: each answer and photo is in the report exactly once, or
 * the reporter is told that it is not.
 */
describe.skipIf(!hasTestDb)("answers and photos that are interrupted or sent twice (CHAT-06)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  async function start() {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form());
    return { user, id };
  }
  /** The AI's reading of WORDS; `meanwhile` happens while the AI is still at work. */
  function understood(meanwhile?: () => Promise<unknown>) {
    let pending = meanwhile;
    return vi.spyOn(provider, "generateWithFallback").mockImplementation(async () => {
      const now = pending;
      pending = undefined;
      await now?.();
      return { output: structuredClone(SAID), provider: "fixture", model: "test", meta: {}, attempts: [] } as never;
    });
  }
  async function message(user: User, id: string, content = WORDS, requestId = randomUUID()) {
    const view = await getReportChat(user, id);
    return { requestId, revision: view.revision, lockVersion: view.lockVersion, content, questionKey: null };
  }
  async function saved(user: User, id: string) {
    const { c } = await loadCase(user, id);
    return {
      weight: c.weightKg === null ? null : Number(c.weightKg),
      medicines: [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => m.name),
    };
  }
  const complete = { weight: 52, medicines: ["Amoxicillin", "Dolo 650"] };
  const messagesOf = async (id: string) =>
    (await db.reportChatMessage.findMany({ where: { chat: { caseId: id } }, orderBy: { createdAt: "asc" } })).map(
      (m) => [m.role, m.status] as const,
    );

  it("records an answer once when it arrives twice at the same moment", async () => {
    const { user, id } = await start();
    understood();
    const input = await message(user, id);
    const results = await Promise.allSettled([
      sendReportChatMessage(user, id, input),
      sendReportChatMessage(user, id, input),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of results)
      if (r.status === "rejected") expect(String(r.reason)).toMatch(/still being processed|conversation changed/);
    expect(await saved(user, id)).toEqual(complete);
    expect(await messagesOf(id)).toEqual([
      ["USER", "COMPLETE"],
      ["ASSISTANT", "COMPLETE"],
    ]);
  }, 30_000);

  it("adds nothing twice when the reporter types an answer again because the reply never came", async () => {
    const { user, id } = await start();
    understood();
    await sendReportChatMessage(user, id, await message(user, id));
    await sendReportChatMessage(user, id, await message(user, id));
    expect(await saved(user, id)).toEqual(complete);
  }, 30_000);

  it("takes one of two answers sent from two tabs at the same moment, and the other when it is sent again", async () => {
    const { user, id } = await start();
    understood();
    const [first, second] = [
      await message(user, id),
      await message(user, id, "She also took Pantoprazole 40 mg tablet for acidity"),
    ];
    const results = await Promise.allSettled([first, second].map((m) => sendReportChatMessage(user, id, m)));
    const refused = results.flatMap((r, i) => (r.status === "rejected" ? [[first, second][i]] : []));
    for (const r of results)
      if (r.status === "rejected") expect(String(r.reason)).toMatch(/still being processed|conversation changed/);
    for (const m of refused) await sendReportChatMessage(user, id, m);
    const { weight, medicines } = await saved(user, id);
    expect(weight).toBe(52);
    expect([...medicines].sort()).toEqual(["Amoxicillin", "Dolo 650", "Pantoprazole 40 mg tablet"]);
  }, 30_000);

  it("saves nothing of an answer that could not be recorded, and takes it once when it is sent again", async () => {
    const { user, id } = await start();
    understood();
    const input = await message(user, id);
    const spy = vi.spyOn(audit, "writeAudit").mockRejectedValueOnce(new Error("connection lost"));
    await expect(sendReportChatMessage(user, id, input)).rejects.toThrow();
    spy.mockRestore();
    expect(await saved(user, id)).toEqual({ weight: null, medicines: ["Amoxicillin"] });
    expect(await messagesOf(id)).toEqual([["USER", "FAILED"]]);
    await sendReportChatMessage(user, id, input);
    expect(await saved(user, id)).toEqual(complete);
    expect(await messagesOf(id)).toEqual([
      ["USER", "COMPLETE"],
      ["ASSISTANT", "COMPLETE"],
    ]);
  }, 30_000);

  it("blocks the next try for seconds only when the server stops, and keeps its claim while it works", async () => {
    const { user, id } = await start();
    understood();
    const reading = vi.mocked(provider.generateWithFallback);
    const read = reading.getMockImplementation()!;
    let goOn = () => {};
    const slow = new Promise<void>((resolve) => (goOn = resolve));
    reading.mockImplementation(async (...args) => {
      await slow;
      return read(...args);
    });
    const answer = sendReportChatMessage(user, id, await message(user, id));
    const until = async () =>
      (await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).leaseUntil?.getTime() ?? 0;
    await expect.poll(until).toBeGreaterThan(0);
    const first = await until();
    expect(first - Date.now()).toBeLessThanOrEqual(30_000);
    await expect.poll(until, { timeout: 10_000 }).toBeGreaterThan(first);
    goOn();
    await answer;
    expect(await until()).toBe(0);
    expect(await saved(user, id)).toEqual(complete);
  }, 30_000);

  it("takes an answer the server stopped working on, once its time is over", async () => {
    const { user, id } = await start();
    understood();
    const input = await message(user, id);
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    await db.reportChatMessage.create({
      data: { chatId: chat.id, requestId: input.requestId, role: "USER", content: input.content, status: "PENDING" },
    });
    await db.reportChat.update({
      where: { id: chat.id },
      data: { leaseToken: randomUUID(), leaseUntil: new Date(Date.now() - 1_000) },
    });
    // The page shows the answer as not finished, so that it can be sent again.
    const shown = await getReportChat(user, id);
    expect(shown.messages.map((m) => m.status)).toEqual(["PENDING"]);
    expect(shown.activeMessage).toBeFalsy();
    await sendReportChatMessage(user, id, input);
    expect(await saved(user, id)).toEqual(complete);
  }, 30_000);

  it.each(["sent again", "followed by another answer"])(
    "puts an answer into the report that was recorded just before the server stopped, when it is %s",
    async (then) => {
      const { user, id } = await start();
      understood();
      const input = await message(user, id);
      // The first entry of the audit records the answer; the next belongs to filling the report, as does any new try.
      const write = audit.writeAudit;
      let calls = 0;
      const spy = vi.spyOn(audit, "writeAudit").mockImplementation(async (...args) => {
        if (++calls >= 2) throw new Error("the server stopped");
        return write(...args);
      });
      await sendReportChatMessage(user, id, input);
      spy.mockRestore();
      // The server stopped, so its reply was never written.
      await db.reportChatMessage.deleteMany({ where: { chat: { caseId: id }, role: "ASSISTANT" } });
      expect(await saved(user, id)).toEqual({ weight: null, medicines: ["Amoxicillin"] });
      if (then === "sent again") await sendReportChatMessage(user, id, input);
      else await sendReportChatMessage(user, id, await message(user, id, "ok"));
      expect(await saved(user, id)).toEqual(complete);
    },
    30_000,
  );

  it("never submits a report that lacks an answer the reporter gave, without saying so", async () => {
    const { user, id } = await start();
    understood();
    const input = await message(user, id);
    const write = audit.writeAudit;
    let calls = 0;
    const spy = vi.spyOn(audit, "writeAudit").mockImplementation(async (...args) => {
      if (++calls >= 2) throw new Error("the server stopped");
      return write(...args);
    });
    const view = await sendReportChatMessage(user, id, input);
    spy.mockRestore();
    const told = [...view.summary.attention.map((n) => n.message), view.messages.at(-1)?.content].join("\n");
    expect(told).toMatch(/could not be added|not (?:yet )?in the report/i);
    const { lockVersion } = await getReportChat(user, id);
    await submitCase(user, id, { lockVersion, declaration: true }).catch(() => undefined);
    const { c } = await loadCase(user, id);
    if (c.status === "SUBMITTED") expect(await saved(user, id)).toEqual(complete);
  }, 30_000);

  it("keeps what another tab saved in the form while an answer was being understood", async () => {
    const { user, id } = await start();
    const before = await loadCase(user, id);
    const other = { ...toFormValues(before.c), medicalHistory: "Asthma", patientInitials: "R.K." };
    understood(() => saveDraft(user, id, before.c.lockVersion, other));
    await sendReportChatMessage(user, id, await message(user, id));
    expect(await saved(user, id)).toEqual(complete);
    const { c } = await loadCase(user, id);
    expect([c.medicalHistory, c.patientInitials]).toEqual(["Asthma", "R.K."]);
    // A form still open from before the answer is not saved over it.
    await expect(saveDraft(user, id, before.c.lockVersion, other)).rejects.toThrow(/another window/);
    expect(await saved(user, id)).toEqual(complete);
  }, 30_000);

  it("does not change a report that was submitted while an answer was being understood", async () => {
    const { user, id } = await start();
    const input = await message(user, id);
    understood(() => submitCase(user, id, { lockVersion: input.lockVersion, declaration: true }));
    await expect(sendReportChatMessage(user, id, input)).rejects.toThrow(/conversation changed|no longer be edited/);
    expect(await saved(user, id)).toEqual({ weight: null, medicines: ["Amoxicillin"] });
    expect(await messagesOf(id)).toEqual([["USER", "FAILED"]]);
  }, 30_000);

  describe("photos", () => {
    let shade = 0;
    async function photo(name: string, red = ++shade) {
      const bytes = await sharp({
        create: { width: 420, height: 300, channels: 3, background: { r: red % 255, g: 120, b: 60 } },
      })
        .png()
        .toBuffer();
      return new File([new Uint8Array(bytes)], name, { type: "image/png" });
    }
    const stored = async (id: string) => ({
      batches: await db.reportUploadBatch.count({ where: { chat: { caseId: id } } }),
      documents: await db.uploadedDocument.count({ where: { caseId: id } }),
      pages: await db.documentExtractionJob.count({ where: { caseId: id } }),
    });

    it("stores an upload once when it arrives twice at the same moment", async () => {
      const { user, id } = await start();
      const [file, requestId] = [await photo("strip.png"), randomUUID()];
      const results = await Promise.all([1, 2].map(() => uploadChatBatch(user, id, requestId, [file])));
      expect(new Set(results.map((r) => r.batchId)).size).toBe(1);
      expect(await stored(id)).toEqual({ batches: 1, documents: 1, pages: 1 });
    }, 30_000);

    it("reads one photo once when two tabs add it at the same moment", async () => {
      const { user, id } = await start();
      const file = await photo("strip.png");
      await Promise.all([1, 2].map(() => uploadChatBatch(user, id, randomUUID(), [file])));
      expect(await stored(id)).toEqual({ batches: 2, documents: 1, pages: 1 });
    }, 30_000);

    it("keeps both photos that two tabs add at the same moment", async () => {
      const { user, id } = await start();
      const files = [await photo("front.png"), await photo("back.png")];
      await Promise.all(files.map((file) => uploadChatBatch(user, id, randomUUID(), [file])));
      expect(await stored(id)).toEqual({ batches: 2, documents: 2, pages: 2 });
    }, 30_000);

    it("stores nothing of an upload cut off halfway, and all of it when it is sent again", async () => {
      const { user, id } = await start();
      const files = [await photo("front.png"), await photo("back.png")];
      const requestId = randomUUID();
      const write = audit.writeAudit;
      let calls = 0;
      const spy = vi.spyOn(audit, "writeAudit").mockImplementation(async (...args) => {
        if (++calls === 2) throw new Error("connection lost");
        return write(...args);
      });
      await expect(uploadChatBatch(user, id, requestId, files)).rejects.toThrow();
      spy.mockRestore();
      expect(await stored(id)).toEqual({ batches: 0, documents: 0, pages: 0 });
      await uploadChatBatch(user, id, requestId, files);
      expect(await stored(id)).toEqual({ batches: 1, documents: 2, pages: 2 });
    }, 30_000);
  });
});

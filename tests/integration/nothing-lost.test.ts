// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import * as audit from "@/server/audit";
import { emptyConcomitantProduct, emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { chatState, FILL_TRIES } from "@/lib/domain/report-chat";
import { db } from "@/server/db";
import { submitView } from "@/server/api/views";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// What the reporter said or photographed is in the report, or the reporter is told that it is not.

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
const LISTED =
  "Paracetamol, Ibuprofen, Cefixime, Azithromycin, Metformin, Glimepiride, Telmisartan, Amlodipine, Atorvastatin, Pantoprazole, Domperidone, Ondansetron, Cetirizine, Montelukast, Salbutamol, Prednisolone, Levothyroxine, Losartan, Metoprolol, Aspirin, Clopidogrel, Warfarin, Digoxin".split(
    ", ",
  );

describe.skipIf(!hasTestDb)("nothing said or photographed is lost without a word", () => {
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

  async function start(change: Partial<ReturnType<typeof form>> = {}) {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form(change));
    return { user, id };
  }
  const others = (names: string[]) => names.map((name) => ({ ...emptyConcomitantProduct(), name }));
  const suspected = (names: string[]) => names.map((name) => ({ ...emptySuspectedMedicine(), name }));

  async function say(user: User, id: string, content: string, updates: object[] = [], roles: object[] = []) {
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        updates: updates.map((u) => ({ entity: "case", entityName: "", approximate: false, uncertain: false, ...u })),
        roles,
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    const view = await getReportChat(user, id);
    const after = await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: null,
    });
    spy.mockRestore();
    return after;
  }
  const weight = { field: "weightKg", value: "52", sourceText: "She weighs 52 kg" };

  let shade = 0;
  /** Uploads a prescription; it is read by the next call of `readPage`. */
  async function upload(user: User, id: string) {
    shade++;
    const bytes = await sharp({
      create: { width: 410, height: 300, channels: 3, background: { r: shade % 255, g: 20, b: 90 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(user, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `rx-${shade}.png`, { type: "image/png" }),
    ]);
  }
  async function readPage(user: User, id: string, names: string[], tests: string[] = []) {
    const { output } = await provider
      .configuredProviders({ AI_PROVIDER: "fixture" })[0]
      .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
    const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: "PRESCRIPTION",
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: tests.map((name) => ({ testName: read(name), result: read("12"), date: none })),
        medications: names.map((name) => ({ ...blank, name: read(name), dose: read("1 tab") })),
        extraFields: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, user)).toEqual({ processed: true });
    spy.mockRestore();
  }
  /** Filling the report fails `times` times, or until the mocks are restored; recording an answer or a page does not. */
  function failFilling(times = Infinity) {
    const write = audit.writeAudit;
    let left = times;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    return vi.spyOn(audit, "writeAudit").mockImplementation(async (entry, client) => {
      if (entry.action === "CHAT_DETAILS_AUTOFILLED" && left-- > 0) throw new Error("connection lost");
      return write(entry, client);
    });
  }
  const stateOf = async (id: string) =>
    chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);
  const submit = async (user: User, id: string) => {
    const { c } = await loadCase(user, id);
    return submitCase(user, id, { lockVersion: c.lockVersion, declaration: true });
  };
  const attention = (view: { summary: { attention: { label: string; message: string }[] } }) =>
    view.summary.attention.map((n) => `${n.label}: ${n.message}`).join("\n");

  describe("an answer that is recorded and could not be put into the report", () => {
    it("is put in by a second try, and the reply says nothing of the first", async () => {
      const { user, id } = await start();
      failFilling(1);
      const view = await say(user, id, "She weighs 52 kg", [weight]);
      expect(Number((await loadCase(user, id)).c.weightKg)).toBe(52);
      expect(view.messages.at(-1)?.content).toContain("Weight (kg): 52");
      expect(view.messages.at(-1)?.content).not.toMatch(/could not be added/);
      expect((await stateOf(id)).unfilled).toBeUndefined();
      expect(attention(view)).not.toMatch(/not in the report yet/i);
    }, 30_000);

    it("is told, holds the report back, and is put in when the chat is opened again", async () => {
      const { user, id } = await start();
      const spy = failFilling();
      const view = await say(user, id, "She weighs 52 kg", [weight]);
      expect(view.messages.at(-1)?.content).toMatch(/saved, but it could not be added to the report just now/);
      expect(attention(view)).toMatch(/not in the report yet/i);
      expect(view.activeMessage).toBe(false);
      spy.mockRestore();
      await expect(submit(user, id)).rejects.toThrow(/last answer in the chat is not in the report yet/);
      const again = await getReportChat(user, id);
      expect(Number((await loadCase(user, id)).c.weightKg)).toBe(52);
      expect(again.messages.at(-1)).toMatchObject({ role: "SYSTEM" });
      expect(again.messages.at(-1)?.content).toContain("Weight (kg): 52");
      expect(attention(again)).not.toMatch(/not in the report yet/i);
      // Once is enough.
      expect((await getReportChat(user, id)).messages).toHaveLength(again.messages.length);
      await submit(user, id);
      expect((await loadCase(user, id)).c.status).toBe("SUBMITTED");
    }, 30_000);

    it("is put in when the page to submit the report is opened", async () => {
      const { user, id } = await start();
      const spy = failFilling();
      await say(user, id, "She weighs 52 kg", [weight]);
      spy.mockRestore();
      const page = await submitView(user, id);
      expect(page).toMatchObject({ editable: true, check: { ready: true } });
      expect(Number((await loadCase(user, id)).c.weightKg)).toBe(52);
    }, 30_000);

    it("never keeps a report back for good: after several tries the reporter is told to compare", async () => {
      const { user, id } = await start();
      failFilling();
      await say(user, id, "She weighs 52 kg", [weight]);
      for (let i = 0; i < FILL_TRIES + 2; i++) await getReportChat(user, id);
      // An open page does not go on trying.
      expect((await stateOf(id)).unfilled).toBe(FILL_TRIES);
      const page = await submitView(user, id);
      expect(page).toMatchObject({ editable: true, check: { ready: true } });
      expect(page.editable && page.review.attention.map((n) => n.message).join()).toMatch(
        /compare the report with the chat/,
      );
      vi.restoreAllMocks();
      await submit(user, id);
      expect((await loadCase(user, id)).c.status).toBe("SUBMITTED");
    }, 60_000);

    it("is left to the request that is putting it in", async () => {
      const { user, id } = await start();
      const chat = await getReportChat(user, id);
      await db.reportChat.update({
        where: { caseId: id },
        data: { state: { unfilled: 0 }, leaseToken: "busy", leaseUntil: new Date(Date.now() + 60_000) },
      });
      const view = await getReportChat(user, id);
      expect((await stateOf(id)).unfilled).toBe(0);
      expect(view.activeMessage).toBe(true);
      expect(attention(view)).toBe(attention(chat));
    }, 30_000);

    it("is not touched for someone who may not change the report", async () => {
      const { user, id } = await start();
      const spy = failFilling();
      await say(user, id, "She weighs 52 kg", [weight]);
      spy.mockRestore();
      const reviewer = await userFor("chief.pharmacist@demo.test");
      await submitView(reviewer, id).catch(() => undefined);
      expect((await loadCase(user, id)).c.weightKg).toBeNull();
    }, 30_000);
  });

  it("holds a report back while a page is read and not yet in it", async () => {
    const { user, id } = await start();
    await upload(user, id);
    const spy = failFilling();
    await readPage(user, id, ["Dolo 650"]);
    spy.mockRestore();
    const job = await db.documentExtractionJob.findFirstOrThrow({ where: { caseId: id } });
    expect([job.status, Boolean(job.leaseToken)]).toEqual(["SUCCEEDED", true]);
    await expect(submit(user, id)).rejects.toThrow(/details of rx-\d+\.png are not in the report yet/);
    // The claim has run out: the page is not read again, and the report is filled.
    await db.documentExtractionJob.update({ where: { id: job.id }, data: { leaseUntil: new Date(Date.now() - 1) } });
    await processChatJob(id, user);
    expect((await loadCase(user, id)).c.concomitantProducts.map((m) => m.name)).toEqual(["Dolo 650"]);
    await submit(user, id);
  }, 30_000);

  it("fills the report from a page given up on its last try, when the chat is opened", async () => {
    const { user, id } = await start();
    await upload(user, id);
    const spy = failFilling();
    await readPage(user, id, ["Dolo 650"]);
    spy.mockRestore();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await db.documentExtractionJob.updateMany({
      where: { caseId: id },
      data: { leaseUntil: new Date(Date.now() - 1), attempts: 5 },
    });
    await processChatJob(id, user);
    expect((await stateOf(id)).unfilled).toBe(0);
    await expect(submit(user, id)).rejects.toThrow(/not in the report yet/);
    await getReportChat(user, id);
    expect((await loadCase(user, id)).c.concomitantProducts.map((m) => m.name)).toEqual(["Dolo 650"]);
  }, 30_000);

  describe("a form that is full", () => {
    const medicine = (name: string) => ({
      entity: "medicine",
      entityName: name,
      field: "name",
      value: name,
      sourceText: name,
    });

    it("names the other medicines left out in the reply, not as recorded, and until they are written down", async () => {
      const { user, id } = await start({ concomitantProducts: others(LISTED.slice(0, 19)) });
      const words = "She also takes Aspirin, Clopidogrel and Warfarin";
      const names = ["Aspirin", "Clopidogrel", "Warfarin"];
      const view = await say(
        user,
        id,
        words,
        names.map(medicine),
        names.map((entityName) => ({ entityName, role: "CONCOMITANT", sourceText: words })),
      );
      const reply = view.messages.at(-1)!.content;
      expect(reply).toContain("Recorded: Aspirin is another medicine the patient was taking.");
      expect(reply).toContain(
        "Clopidogrel and Warfarin are not in the report: the form has room for 20 other medicines.",
      );
      expect(attention(view)).toContain("Clopidogrel and Warfarin are not in the report");
      // The next answer does not repeat it; the list to check still has it.
      const next = await say(user, id, "She weighs 52 kg", [weight]);
      expect(next.messages.at(-1)?.content).not.toContain("Clopidogrel");
      expect(attention(next)).toContain("Clopidogrel and Warfarin");
      const { c } = await loadCase(user, id);
      await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), additionalInformation: "Also took Clopidogrel." });
      const written = attention(await getReportChat(user, id));
      expect(written).toContain("Warfarin is not in the report");
      expect(written).not.toContain("Clopidogrel");
    }, 60_000);

    it("adds what was left out once there is a place for it", async () => {
      const { user, id } = await start({ concomitantProducts: others(LISTED.slice(0, 20)) });
      const words = "She also takes Warfarin";
      await say(
        user,
        id,
        words,
        [medicine("Warfarin")],
        [{ entityName: "Warfarin", role: "CONCOMITANT", sourceText: words }],
      );
      const { c } = await loadCase(user, id);
      const values = toFormValues(c);
      values.concomitantProducts.shift();
      await saveDraft(user, id, c.lockVersion, values);
      const view = await say(user, id, "She weighs 52 kg", [weight]);
      const now = (await loadCase(user, id)).c.concomitantProducts.map((m) => m.name);
      expect(now).toHaveLength(20);
      expect(now).toContain("Warfarin");
      expect(attention(view)).not.toContain("Warfarin is not in the report");
    }, 60_000);

    it("names the medicines and tests of a photo", async () => {
      const { user, id } = await start({ concomitantProducts: others(LISTED.slice(0, 19)) });
      await upload(user, id);
      const tests = Array.from({ length: 22 }, (_, i) => `Test ${String.fromCharCode(65 + i)}`);
      await readPage(user, id, ["Aspirin", "Clopidogrel"], tests);
      const view = await getReportChat(user, id);
      const { c } = await loadCase(user, id);
      expect([c.concomitantProducts.length, c.investigations.length]).toEqual([20, 20]);
      for (const text of [attention(view), view.messages.at(-1)!.content]) {
        expect(text).toContain("Clopidogrel is not in the report: the form has room for 20 other medicines");
        expect(text).toContain("Test U and Test V are not in the report: the form has room for 20 tests");
      }
    }, 60_000);

    it("names a suspected medicine", async () => {
      const { user, id } = await start({ suspectedMedicines: suspected(LISTED.slice(0, 10)) });
      const words = "Warfarin also caused the rash";
      const view = await say(
        user,
        id,
        words,
        [medicine("Warfarin")],
        [{ entityName: "Warfarin", role: "SUSPECTED", sourceText: words }],
      );
      expect((await loadCase(user, id)).c.suspectedMedicines).toHaveLength(10);
      expect(view.messages.at(-1)?.content).toContain(
        "Warfarin is not in the report: the form has room for 10 suspected",
      );
      expect(view.messages.at(-1)?.content).not.toContain("Recorded: Warfarin");
      expect(attention(view)).toContain("Warfarin is not in the report");
    }, 60_000);

    it("keeps a medicine where it is, and says so, when the other list has no place", async () => {
      const { user, id } = await start({
        suspectedMedicines: suspected(LISTED.slice(0, 10)),
        concomitantProducts: others(["Warfarin"]),
      });
      const words = "Warfarin also caused the rash";
      const view = await say(user, id, words, [], [{ entityName: "Warfarin", role: "SUSPECTED", sourceText: words }]);
      const { c } = await loadCase(user, id);
      expect([c.suspectedMedicines.length, c.concomitantProducts.map((m) => m.name)]).toEqual([10, ["Warfarin"]]);
      expect(view.messages.at(-1)?.content).toContain("Warfarin stays among the other medicines");
      expect(view.messages.at(-1)?.content).not.toContain("Recorded: Warfarin");
    }, 60_000);
  });
});

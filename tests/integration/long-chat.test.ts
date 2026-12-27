// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toFormValues } from "@/lib/domain/case-form";
import { db } from "@/server/db";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;

const DAY = 24 * 60 * 60 * 1000;
const fact = { approximate: false, uncertain: false };
const about = (field: string, value: string, sourceText: string) => ({
  ...fact,
  entity: "case",
  entityName: "",
  field,
  value,
  sourceText,
});
const medicine = (entityName: string, field: string, value: string, sourceText: string) => ({
  ...fact,
  entity: "medicine",
  entityName,
  field,
  value,
  sourceText,
});

/** What was said first still counts at the end, and what does not fit is refused or named, never dropped in silence. */
describe.skipIf(!hasTestDb)("very long chats and very long answers (CHAT-07)", () => {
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
  async function send(user: User, id: string, content: string, updates: object[] = [], roles: object[] = []) {
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates, roles },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    const { revision, lockVersion } = await getReportChat(user, id);
    const view = await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision,
      lockVersion,
      content,
      questionKey: null,
    });
    const asked = spy.mock.calls.at(-1)?.[0] as { prompt: string } | undefined;
    return { view, prompt: asked?.prompt ?? "" };
  }
  /** So many answers that brought nothing, as the chat stores them. */
  async function chatter(id: string, count: number) {
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    const from = Date.now() - 60 * 60 * 1000;
    await db.reportChatMessage.createMany({
      data: Array.from({ length: count }, (_, i) => i).flatMap((i) =>
        (["USER", "ASSISTANT"] as const).map((role, n) => ({
          chatId: chat.id,
          requestId: `chatter-${i}`,
          role,
          content: role === "USER" ? `The ward round went on. ${"More words. ".repeat(80)}` : "No report detail found.",
          status: "COMPLETE" as const,
          createdAt: new Date(from + i * 1000 + n),
        })),
      ),
    });
  }

  it("keeps the first answers through ninety more, with their dates, until they are corrected", async () => {
    const { user, id } = await start();
    await send(user, id, "She weighs 52 kg", [about("weightKg", "52", "She weighs 52 kg")]);
    const yesterday = new Date(Date.now() - DAY).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const words = "She also took Dolo 650 since yesterday";
    await send(
      user,
      id,
      words,
      [
        medicine("Dolo 650", "name", "Dolo 650", words),
        medicine("Dolo 650", "startDate", yesterday, "since yesterday"),
      ],
      [{ entityName: "Dolo 650", role: "CONCOMITANT", sourceText: words }],
    );
    await send(user, id, "She has asthma and no allergies", [
      about("medicalHistory", "Asthma, no allergies", "She has asthma and no allergies"),
    ]);
    // Written five days ago: "yesterday" is still the day before it was written.
    const early = await db.reportChatMessage.findMany({ where: { chat: { caseId: id } } });
    for (const m of early)
      await db.reportChatMessage.update({
        where: { id: m.id },
        data: { createdAt: new Date(m.createdAt.getTime() - 5 * DAY) },
      });
    await chatter(id, 90);
    const read = async () => {
      const { c } = await loadCase(user, id);
      const dolo = c.concomitantProducts.map((m) => [m.name, m.dose, m.startDate]);
      return { weight: Number(c.weightKg), history: c.medicalHistory, dolo };
    };
    const { prompt } = await send(user, id, "ok, thank you");
    expect(await read()).toEqual({
      weight: 52,
      history: "Asthma, no allergies",
      dolo: [["Dolo 650", null, yesterday]],
    });
    // What the AI is sent stays short, and names the medicine of the first answers.
    expect(prompt.length).toBeLessThan(20_000);
    expect(prompt).toContain("Dolo 650");
    await send(user, id, "Her weight is 54 kg, not 52 kg", [about("weightKg", "54", "Her weight is 54 kg")]);
    await send(user, id, "Dolo dose was 1 tablet", [
      medicine("Dolo 650", "dose", "1 tablet", "Dolo dose was 1 tablet"),
    ]);
    expect(await read()).toEqual({
      weight: 54,
      history: "Asthma, no allergies",
      dolo: [["Dolo 650", "1 tablet", yesterday]],
    });
  }, 60_000);

  it("says when the conversation is full, and the form still saves", async () => {
    const { user, id } = await start();
    await send(user, id, "She weighs 52 kg", [about("weightKg", "52", "She weighs 52 kg")]);
    await chatter(id, 98);
    await send(user, id, "Her weight is 54 kg, not 52 kg", [about("weightKg", "54", "Her weight is 54 kg")]);
    await expect(
      send(user, id, "She has asthma", [about("medicalHistory", "Asthma", "She has asthma")]),
    ).rejects.toThrow(/conversation is full\. Continue in the form/);
    const { c } = await loadCase(user, id);
    expect([Number(c.weightKg), c.medicalHistory]).toEqual([54, null]);
    await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), medicalHistory: "Asthma" });
    expect((await loadCase(user, id)).c.medicalHistory).toBe("Asthma");
  }, 60_000);

  it("refuses an answer that is too long and saves nothing of it, and takes one of the longest length", async () => {
    const { user, id } = await start();
    const words = "She weighs 52 kg.";
    const reading = [about("weightKg", "52", words)];
    await expect(send(user, id, words.padEnd(4001, "x"), reading)).rejects.toThrow(/up to 4000 characters/);
    expect((await loadCase(user, id)).c.weightKg).toBeNull();
    await send(user, id, words.padEnd(4000, "x"), reading);
    expect(Number((await loadCase(user, id)).c.weightKg)).toBe(52);
  }, 30_000);

  it("names the medicines that found no place in the report", async () => {
    const { user, id } = await start();
    const names =
      "Paracetamol, Ibuprofen, Cefixime, Azithromycin, Metformin, Glimepiride, Telmisartan, Amlodipine, Atorvastatin, Pantoprazole, Domperidone, Ondansetron, Cetirizine, Montelukast, Salbutamol, Prednisolone, Levothyroxine, Losartan, Metoprolol, Aspirin, Clopidogrel, Warfarin, Digoxin".split(
        ", ",
      );
    const words = `She also takes ${names.join(", ")}`;
    await send(
      user,
      id,
      words,
      names.map((name) => medicine(name, "name", name, name)),
      names.map((entityName) => ({ entityName, role: "CONCOMITANT", sourceText: words })),
    );
    const { c } = await loadCase(user, id);
    const inReport = c.concomitantProducts.map((m) => m.name);
    const left = names.filter((name) => !inReport.includes(name));
    // The form has room for twenty.
    expect(left).toHaveLength(names.length - 20);
    // The reply names all of them as recorded: what counts is the list to check before the report is submitted.
    const told = (await getReportChat(user, id)).summary.attention.map((n) => `${n.label}: ${n.message}`).join("\n");
    for (const name of left) expect(told).toContain(name);
  }, 30_000);
});

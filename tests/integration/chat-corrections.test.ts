import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { emptyConcomitantProduct, emptySuspectedMedicine } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// A correction changes the detail it names, of the medicine it names, and nothing else.

type User = Awaited<ReturnType<typeof userFor>>;
type Said = [medicine: string, field: string, value: string, quote: string];
const date = (value: string) => ({ value, approx: false });

async function report() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(
    user,
    id,
    0,
    form({
      suspectedMedicines: [
        { ...emptySuspectedMedicine(), name: "Cefixime 200 mg", dose: "200 mg", startDate: date("2026-10-01") },
        { ...emptySuspectedMedicine(), name: "Cefixime 400 mg", dose: "400 mg", startDate: date("2026-10-02") },
      ],
      concomitantProducts: [{ ...emptyConcomitantProduct(), name: "Metformin 500 mg", dose: "500 mg" }],
    }),
  );
  return { user, id };
}
async function say(
  user: User,
  id: string,
  content: string,
  said: Said[],
  seen?: { revision: number; lockVersion: number },
) {
  const view = await getReportChat(user, id);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      reply: "",
      roles: [],
      updates: said.map(([entityName, field, value, sourceText]) => ({
        entity: entityName ? "medicine" : "case",
        entityName,
        field,
        value,
        sourceText,
        approximate: false,
        uncertain: false,
      })),
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  try {
    return await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: seen?.revision ?? view.revision,
      lockVersion: seen?.lockVersion ?? view.lockVersion,
      content,
      questionKey: null,
    });
  } finally {
    spy.mockRestore();
  }
}
async function saved(user: User, id: string) {
  await getReportChat(user, id);
  const { c } = await loadCase(user, id);
  return [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => [
    m.name,
    m.dose ?? "",
    m.startDate ?? "",
    m.frequency ?? "",
  ]);
}
const before = [
  ["Cefixime 200 mg", "200 mg", "2026-10-01", ""],
  ["Cefixime 400 mg", "400 mg", "2026-10-02", ""],
  ["Metformin 500 mg", "500 mg", "", ""],
];
/** The report as it was, but for these cells. */
const but = (...changes: [row: number, cell: number, value: string][]) =>
  before.map((row, i) => row.map((cell, j) => changes.find((c) => c[0] === i && c[1] === j)?.[2] ?? cell));

describe.skipIf(!hasTestDb)("a correction in the conversation", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("changes the second medicine's dose, then its date, after more replies", async () => {
    const { user, id } = await report();
    const dose = "Cefixime 400 mg dose was 800 mg";
    await say(user, id, dose, [["Cefixime 400 mg", "dose", "800 mg", "dose was 800 mg"]]);
    expect(await saved(user, id)).toEqual(but([1, 1, "800 mg"]));
    await say(user, id, "Metformin 500 mg twice a day", [
      ["Metformin 500 mg", "frequency", "twice a day", "twice a day"],
    ]);
    const start = "Cefixime 400 mg was started on 2026-10-05";
    await say(user, id, start, [["Cefixime 400 mg", "startDate", "2026-10-05", "2026-10-05"]]);
    const [first, second, other] = await saved(user, id);
    expect([first, second]).toEqual(but([1, 1, "800 mg"], [1, 2, "2026-10-05"]).slice(0, 2));
    expect(other.slice(0, 3)).toEqual(before[2].slice(0, 3));
    expect(other[3]).not.toBe("");
  }, 60_000);

  it("puts two answers of one message each on its own entry", async () => {
    const { user, id } = await report();
    await say(user, id, "Cefixime 200 mg once a day, Cefixime 400 mg twice a day", [
      ["Cefixime 200 mg", "frequency", "once a day", "once a day"],
      ["Cefixime 400 mg", "frequency", "twice a day", "twice a day"],
    ]);
    const frequencies = (await saved(user, id)).map((r) => (r[3] ?? "").toLowerCase());
    expect(frequencies[0]).toContain("once");
    expect(frequencies[1]).toMatch(/twice/);
    expect(frequencies[2]).toBe("");
  }, 60_000);

  it("changes neither entry when the name fits both, and says so", async () => {
    const { user, id } = await report();
    const view = await say(user, id, "Cefixime dose was 800 mg", [["Cefixime", "dose", "800 mg", "dose was 800 mg"]]);
    expect(await saved(user, id)).toEqual(before);
    expect(view.messages.at(-1)!.content).toMatch(/Cefixime 200 mg.*Cefixime 400 mg/);
  }, 60_000);

  // A photo read in the background also makes a page out of date, so what the reporter typed there still counts.
  it("takes a correction from a page that is out of date, and changes that field only", async () => {
    const { user, id } = await report();
    const stale = await getReportChat(user, id);
    await say(user, id, "Cefixime 200 mg dose was 100 mg", [["Cefixime 200 mg", "dose", "100 mg", "dose was 100 mg"]]);
    await say(
      user,
      id,
      "Cefixime 400 mg dose was 800 mg",
      [["Cefixime 400 mg", "dose", "800 mg", "dose was 800 mg"]],
      stale,
    );
    expect(await saved(user, id)).toEqual(but([0, 1, "100 mg"], [1, 1, "800 mg"]));
  }, 60_000);

  it("reads a dose written beside the name for the entry of that strength", async () => {
    const { user, id } = await report();
    await say(user, id, "T. Cefixime 400 mg BD", []);
    const [first, second, other] = await saved(user, id);
    expect([first, other]).toEqual([before[0], before[2]]);
    expect(second.slice(0, 3)).toEqual(before[1].slice(0, 3));
    expect(second[3]).not.toBe("");
  }, 60_000);
});

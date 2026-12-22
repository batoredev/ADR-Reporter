// Regression: T-18 — two lines of one prescription that name one ingredient were saved as one medicine, the second
// line overwriting the first (strength, dose and directions lost without a note).
// Found by /qa on 2026-12-22 (case set and photo harness from the Codex session's mcops-rx probe).
// Report: .gstack/qa-reports/run-20261221T022423Z/qa-report-adr-reporter-2026-12-22.md
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";

import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type Med = ChatExtraction["medications"][number];
/** A value read clearly, "?value" for one that was hard to read, or "?value|other" for one read two ways. */
type Shown = Partial<Record<keyof Med | "composition", string>>;

const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (shown: string) => {
  const [value, alternative] = shown.replace(/^\?/, "").split("|");
  return {
    value,
    sourceText: value,
    uncertain: shown.startsWith("?"),
    approximate: false,
    ...(alternative ? { alternative } : {}),
  };
};
let shade = 0;
/** A photo like no other: the same photo added twice is stored once. */
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}.png`, { type: "image/png" });
}

describe.skipIf(!hasTestDb)("two lines of one prescription that name one ingredient", () => {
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

  async function setup(medicines: string[] = []) {
    const user = await userFor("pharmacist@demo.test");
    const id = (await createDraft(user)).id;
    await saveDraft(
      user,
      id,
      0,
      form({ suspectedMedicines: medicines.map((name) => ({ ...emptySuspectedMedicine(), name })) }),
    );
    return { user, id };
  }
  type Photo = [kind: "prescription" | "pack", ...medicines: Shown[]];
  /** Adds photos one after the other that are read as given: "prescription" or "pack", and the medicines on each. */
  async function show(user: User, id: string, ...photos: Photo[]) {
    for (const p of photos) await showTogether(user, id, p);
    return getReportChat(user, id);
  }
  /** Adds the photos in one go; they are read one by one. An empty one is not read. */
  async function showTogether(user: User, id: string, ...photos: Photo[]) {
    const fixture = provider.configuredProviders({ AI_PROVIDER: "fixture" })[0];
    const { output } = await fixture.generate({
      task: "extract-document",
      system: "",
      prompt: "",
      schema: chatExtractionSchema,
    });
    const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
    const files = [];
    for (const [kind] of photos) files.push(await photo(`${kind}-${shade}`));
    await uploadChatBatch(user, id, randomUUID(), files);
    for (const [kind, ...medicines] of photos.filter((p) => p.length > 1)) {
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
    }
    return getReportChat(user, id);
  }
  async function answer(user: User, id: string, content: string) {
    const view = await getReportChat(user, id);
    return sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
  }
  const rowsOf = async (user: User, id: string) => {
    const { c } = await loadCase(user, id);
    return [
      ...c.suspectedMedicines.map((m) => ["suspected", m.name, m.dose ?? "", m.frequency ?? ""]),
      ...c.concomitantProducts.map((m) => ["other", m.name, m.dose ?? "", m.frequency ?? ""]),
    ];
  };

  it.each<[string, Shown, Shown, string, string]>([
    [
      "another concentration",
      { name: "Paracetamol 125 mg/5 mL" },
      { name: "Paracetamol 125 mg/mL" },
      "Paracetamol 125 mg/5 mL",
      "Paracetamol 125 mg/mL",
    ],
    [
      "the same amount in another volume",
      { name: "Paracetamol 125 mg/5 mL" },
      { name: "Paracetamol 250 mg/10 mL" },
      "Paracetamol 125 mg/5 mL",
      "Paracetamol 250 mg/10 mL",
    ],
    ["another percent", { name: "5% Dextrose" }, { name: "25% Dextrose" }, "5% Dextrose", "25% Dextrose"],
    [
      "another dose",
      { name: "Metformin 500 mg", dose: "1 tablet" },
      { name: "Metformin 500 mg", dose: "2 tablets" },
      "Metformin 500 mg (1 tablet)",
      "Metformin 500 mg (2 tablets)",
    ],
    [
      "a dose on one line only",
      { name: "Metformin 500 mg" },
      { name: "Metformin 500 mg", dose: "2 tablets" },
      "Metformin 500 mg (nothing else written)",
      "Metformin 500 mg (2 tablets)",
    ],
    [
      "other directions",
      { name: "Metformin 500 mg", frequency: "BD" },
      { name: "Metformin 500 mg", frequency: "TDS" },
      "Metformin 500 mg (BD)",
      "Metformin 500 mg (TDS)",
    ],
    [
      "another release",
      { name: "Metformin 500 mg" },
      { name: "Metformin XR 500 mg" },
      "Metformin 500 mg",
      "Metformin XR 500 mg",
    ],
    [
      "another amount in the composition",
      { name: "Cefixime", composition: "Cefixime 50 mg/5 mL" },
      { name: "Cefixime", composition: "Cefixime 100 mg/5 mL" },
      "Cefixime 50 mg/5 mL",
      "Cefixime 100 mg/5 mL",
    ],
  ])(
    "keeps both lines when they differ by %s, and asks which one by its own button",
    async (_, a, b, first, second) => {
      const { user, id } = await setup();
      const view = await show(user, id, ["prescription", a, b]);
      expect(view.question?.kind).toBe("suspect");
      expect(Object.keys(view.question?.options ?? {})).toEqual([first, second]);
      await answer(user, id, second);
      const rows = await rowsOf(user, id);
      expect(rows).toHaveLength(2);
      expect(rows.filter((r) => r[0] === "suspected")).toHaveLength(1);
      // The suspected one is the line that was chosen, with its own details.
      const suspected = rows.find((r) => r[0] === "suspected")!;
      expect(second.startsWith(String(suspected[1]))).toBe(true);
      if (b.dose) expect(suspected[2]).toBe(b.dose);
      if (b.frequency) expect(suspected[3]).toBe(b.frequency);
    },
  );

  it("enters a line written twice once, without asking", async () => {
    const { user, id } = await setup();
    const view = await show(user, id, ["prescription", { name: "Diclofenac gel" }, { name: "Diclofenac gel" }]);
    expect(view.question?.kind).not.toBe("suspect");
    expect(await rowsOf(user, id)).toHaveLength(1);
  });

  it("enters both lines as suspected when it is not known which one caused the reaction", async () => {
    const { user, id } = await setup();
    await show(user, id, [
      "prescription",
      { name: "Metformin 500 mg", frequency: "BD" },
      { name: "Metformin 500 mg", frequency: "TDS" },
    ]);
    await answer(user, id, "not known");
    const rows = await rowsOf(user, id);
    expect(rows.map((r) => [r[0], r[1], r[3]])).toEqual([
      ["suspected", "Metformin 500 mg", "BD"],
      ["suspected", "Metformin 500 mg", "TDS"],
    ]);
  });
  // T-17: a pack of another type than the prescription says is not linked to it until the reporter says so.
  describe("a pack of another type than the prescription says", () => {
    const xr = async () => {
      const { user, id } = await setup();
      const view = await show(
        user,
        id,
        ["prescription", { name: "Metformin 500 mg" }],
        ["pack", { name: "Metformin XR 500 mg", batchLot: "XR2026A" }],
      );
      return { user, id, view };
    };
    const batches = async (user: User, id: string) => {
      const { c } = await loadCase(user, id);
      return [
        ...c.suspectedMedicines.map((m) => [m.name, m.batchLot ?? ""]),
        ...c.concomitantProducts.map((m) => [m.name, ""]),
      ];
    };

    it("asks whether they are one medicine before its batch goes anywhere", async () => {
      const { user, id, view } = await xr();
      expect(view.question?.kind).toBe("pair");
      expect(view.question?.text).toContain("Metformin 500 mg");
      expect(view.question?.text).toContain("Metformin XR 500 mg");
      expect((await batches(user, id)).filter(([, batch]) => batch === "XR2026A")).toEqual([]);
    });

    it("links the pack to the prescribed medicine when the reporter says they are one, and asks to check the type", async () => {
      const { user, id } = await xr();
      const view = await answer(user, id, "SAME");
      expect(await batches(user, id)).toEqual([["Metformin 500 mg", "XR2026A"]]);
      expect(view.summary.attention.some((n) => n.kind === "CONFLICT" && /another type/.test(n.message))).toBe(true);
    });

    it("keeps the pack's batch with the pack when the reporter says they are two medicines", async () => {
      const { user, id } = await xr();
      const view = await answer(user, id, "DIFFERENT");
      expect(view.question?.kind).toBe("suspect");
      await answer(user, id, "Metformin XR 500 mg");
      const { c } = await loadCase(user, id);
      expect(c.suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([["Metformin XR 500 mg", "XR2026A"]]);
      expect(c.concomitantProducts.map((m) => m.name)).toEqual(["Metformin 500 mg"]);
    });
  });
});

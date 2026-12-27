import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Two packs of one brand and strength whose labels name different active ingredients are two medicines. The reporter is
// asked which was taken, and the batch, the expiry, the maker and the ingredient in the report are all of that pack.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition" | "unclear", string>>;
type Photo = ["prescription" | "pack", ...Shown[]];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string, uncertain = false) => ({ value, sourceText: value, uncertain, approximate: false });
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
async function show(user: User, id: string, ...photos: Photo[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const [kind, ...medicines] of photos) {
    await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: kind === "pack" ? "MEDICINE_PACK" : "PRESCRIPTION",
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: medicines.map(
          ({ composition: _, unclear: __, ...fields }) =>
            ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
        ),
        extraFields: medicines.flatMap((m, medicationIndex) =>
          m.composition
            ? [
                {
                  entity: "medicine",
                  medicationIndex,
                  field: "composition",
                  reading: read(m.composition, Boolean(m.unclear)),
                },
              ]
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
async function start() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  return { user, id };
}
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
/** Every medicine of the report with its batch, expiry and maker. */
const report = async (user: User, id: string) => {
  const v = toFormValues((await loadCase(user, id)).c);
  return v.suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | "));
};

const RX: Photo = ["prescription", { name: "Zorvix 20 mg tablet" }];
const NORTH: Shown = {
  composition: "Amitriptyline 10 mg",
  batchLot: "AM22222",
  expiryDate: "2027-05",
  manufacturer: "North Labs",
};
const SOUTH: Shown = {
  composition: "Nortriptyline 10 mg",
  batchLot: "NO33333",
  expiryDate: "2028-09",
  manufacturer: "South Labs",
};
/** The choice that a pack is: by its ingredient, its batch or its name. */
const choice = (view: View, says: RegExp) => {
  const [key, ...more] = Object.entries(view.question?.options ?? {}).flatMap(([k, label]) =>
    says.test(`${k} ${label}`) ? [k] : [],
  );
  expect(more).toEqual([]);
  expect(key, JSON.stringify(view.question?.options)).toBeDefined();
  return key;
};

describe.skipIf(!hasTestDb)("two packs of one brand with different ingredients", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  describe.each([
    ["names written differently", "Zorvix 10", "Zorvix 10 mg tablets"],
    ["the same name", "Zorvix 10 mg tablets", "Zorvix 10 mg tablets"],
  ])("%s", (_what, north, south) => {
    const packs: Photo[] = [
      ["pack", { name: north, ...NORTH }],
      ["pack", { name: south, ...SOUTH }],
    ];
    it.each([
      ["first", "Amitriptyline", false],
      ["first", "Amitriptyline", true],
      ["second", "Nortriptyline", false],
      ["second", "Nortriptyline", true],
    ])(
      "are two choices beside another prescription, the %s taken (%s), reversed: %s",
      async (_which, taken, reversed) => {
        const { user, id } = await start();
        const view = await show(user, id, RX, ...(reversed ? [...packs].reverse() : packs));
        expect(view.question?.field).toBe("taken");
        // The prescribed one, the two packs, and "all of them".
        expect(Object.keys(view.question!.options!)).toHaveLength(4);
        const north = taken === "Amitriptyline";
        const after = await say(user, id, view, choice(view, new RegExp(`${taken}|${north ? "AM22222" : "NO33333"}`)));
        const [row, ...others] = await report(user, id);
        expect(others).toEqual([]);
        expect(row).toContain(taken);
        expect(row).toContain(north ? "AM22222 | 2027-05 | North Labs" : "NO33333 | 2028-09 | South Labs");
        // Which pack it was is told: not asked again.
        expect(after.question?.kind).not.toBe("pack");
      },
    );
  });

  it.each([false, true])(
    "fill in nothing of the other pack when one shows no batch, reversed: %s",
    async (reversed) => {
      const { user, id } = await start();
      const packs: Photo[] = [
        ["pack", { name: "Zorvix 10 mg tablets", ...NORTH }],
        ["pack", { name: "Zorvix 10 mg tablets", composition: SOUTH.composition, manufacturer: SOUTH.manufacturer }],
      ];
      const view = await show(user, id, ...(reversed ? packs.reverse() : packs));
      expect(view.question?.kind).toBe("pack");
      await say(user, id, view, choice(view, /Nortriptyline/));
      expect(await report(user, id)).toEqual(["Zorvix 10 mg tablets (Nortriptyline 10 mg) |  |  | South Labs"]);
    },
  );

  it("puts the back of a pack, known by its batch, with the right one", async () => {
    const { user, id } = await start();
    const view = await show(
      user,
      id,
      RX,
      ["pack", { name: "Zorvix 10 mg tablets", ...NORTH, expiryDate: "" }],
      ["pack", { name: "Zorvix 10 mg tablets", ...SOUTH, expiryDate: "" }],
      ["pack", { name: "Zorvix 10 mg tablets", batchLot: "NO33333", expiryDate: "2028-09" }],
    );
    expect(Object.keys(view.question!.options!)).toHaveLength(4);
    await say(user, id, view, choice(view, /Nortriptyline|NO33333/));
    expect((await report(user, id))[0]).toContain("NO33333 | 2028-09 | South Labs");
  });

  it.each<[string, Shown]>([
    ["misspelt", { composition: "Amitriptylne 10 mg" }],
    ["written with its salt", { composition: "Amitriptyline Hydrochloride IP 10 mg" }],
    ["not in the photo", { composition: "" }],
    ["hard to read", { composition: "Nortriptyline 10 mg", unclear: "yes" }],
    ["only partly in the photo", { composition: "Amitrip" }],
  ])("are one choice when the other label is only %s", async (_what, label) => {
    for (const reversed of [false, true]) {
      const { user, id } = await start();
      const packs: Photo[] = [
        ["pack", { name: "Zorvix 10", ...NORTH }],
        ["pack", { name: "Zorvix 10 mg tablets", ...NORTH, batchLot: "AM44444", ...label }],
      ];
      const view = await show(user, id, RX, ...(reversed ? packs.reverse() : packs));
      expect(view.question?.field).toBe("taken");
      expect(Object.keys(view.question!.options!)).toHaveLength(3);
    }
  });

  const Z = "Zorvix 10 mg tablets";
  const [NORTH_PACK, SOUTH_PACK]: Photo[] = [NORTH, SOUTH].map((pack) => ["pack", { name: Z, ...pack }]);
  const NORTH_ROW = `${Z} (Amitriptyline 10 mg) | AM22222 | 2027-05 | North Labs`;
  const SOUTH_ROW = `${Z} (Nortriptyline 10 mg) | NO33333 | 2028-09 | South Labs`;

  it.each([
    [false, "with a batch", NORTH, SOUTH],
    [true, "with a batch", NORTH, SOUTH],
    [false, "without one", { composition: NORTH.composition }, { composition: SOUTH.composition }],
    [true, "without one", { composition: NORTH.composition }, { composition: SOUTH.composition }],
  ])("are asked about once without a prescription, reversed: %s, %s", async (reversed, _what, north, south) => {
    for (const taken of ["Amitriptyline", "Nortriptyline"]) {
      const { user, id } = await start();
      const packs: Photo[] = [
        ["pack", { name: Z, ...north }],
        ["pack", { name: Z, ...south }],
      ];
      const view = await show(user, id, ...(reversed ? packs.reverse() : packs));
      expect(view.question?.kind).toBe("pack");
      const after = await say(user, id, view, choice(view, new RegExp(taken)));
      expect(after.question?.kind).not.toBe("pack");
      expect((await report(user, id))[0]).toContain(`${Z} (${taken} 10 mg)`);
      // Opened again, nothing changes.
      expect((await getReportChat(user, id)).question?.kind).not.toBe("pack");
      expect((await report(user, id))[0]).toContain(`${Z} (${taken} 10 mg)`);
    }
  });

  it("are two choices also when a front without its ingredients was photographed first", async () => {
    const { user, id } = await start();
    const view = await show(user, id, RX, ["pack", { name: Z }], SOUTH_PACK, NORTH_PACK);
    expect(Object.keys(view.question!.options!)).toHaveLength(4);
    await say(user, id, view, choice(view, /Amitriptyline/));
    expect(await report(user, id)).toEqual([NORTH_ROW]);
  });

  it.each([
    ["the same name", Z],
    ["names written differently", "Zorvix 10"],
  ])("can be told apart in the next question when all were taken, %s", async (_what, name) => {
    const { user, id } = await start();
    const view = await show(user, id, RX, ["pack", { name, ...NORTH }], SOUTH_PACK);
    const after = await say(user, id, view, "ALL");
    const offered = Object.values(after.question?.options ?? {});
    expect(offered.filter((o) => /Amitriptyline/.test(o))).toHaveLength(1);
    expect(offered.filter((o) => /Nortriptyline/.test(o))).toHaveLength(1);
  });

  it.each([false, true])("go to the prescription of their own ingredient, reversed: %s", async (reversed) => {
    const { user, id } = await start();
    const packs = reversed ? [SOUTH_PACK, NORTH_PACK] : [NORTH_PACK, SOUTH_PACK];
    await show(user, id, ["prescription", { name: "Amitriptyline 10 mg tablet", dose: "1 tablet" }], ...packs);
    const v = toFormValues((await loadCase(user, id)).c);
    const rows = [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => m.name);
    for (const row of await report(user, id)) {
      expect(/Amitriptyline/.test(row) && /NO33333|South/.test(row)).toBe(false);
      expect(/Nortriptyline/.test(row) && /AM22222|North/.test(row)).toBe(false);
    }
    expect(rows.filter((r) => /Amitriptyline/.test(r) && /Nortriptyline/.test(r))).toEqual([]);
  });

  describe("a prescription photographed after the answer", () => {
    it.each<[string, string, Shown, Shown, string]>([
      ["other ingredients", "Zorvix 20 mg tablet", { name: Z, ...NORTH }, { name: Z, ...SOUTH }, SOUTH_ROW],
      [
        "other ingredients, no batch",
        "Zorvix 20 mg tablet",
        { name: Z, composition: NORTH.composition },
        { name: Z, composition: SOUTH.composition },
        `${Z} (Nortriptyline 10 mg) |  |  | `,
      ],
      [
        "other strengths",
        "Telma 20",
        { name: "Telma 40", composition: "Telmisartan 40 mg", batchLot: "TA11111" },
        { name: "Telma 80", composition: "Telmisartan 80 mg", batchLot: "TB22222" },
        "Telma 80 (Telmisartan 80 mg) | TB22222 |  | ",
      ],
      [
        "other strengths, no batch",
        "Telma 20",
        { name: "Telma 40", composition: "Telmisartan 40 mg" },
        { name: "Telma 80", composition: "Telmisartan 80 mg" },
        "Telma 80 (Telmisartan 80 mg) |  |  | ",
      ],
    ])("does not swap the pack that was taken: %s", async (_what, prescribed, first, second, taken) => {
      for (const reversed of [false, true]) {
        const { user, id } = await start();
        const packs: Photo[] = [
          ["pack", first],
          ["pack", second],
        ];
        const view = await show(user, id, ...(reversed ? packs.reverse() : packs));
        await say(user, id, view, choice(view, /Nortriptyline|Telma 80/));
        expect(await report(user, id)).toEqual([taken]);
        const asked = await show(user, id, ["prescription", { name: prescribed }]);
        expect(await report(user, id)).toEqual([taken]);
        expect(asked.question?.field).toBe("taken");
      }
    });
  });
});

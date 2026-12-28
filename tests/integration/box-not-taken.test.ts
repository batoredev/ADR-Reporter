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

// The prescription says "Metformin 500 mg", the photos show a box of a prolonged-release brand, and the reporter says
// which of the two the patient took. What the sides of the box show goes to the box, and never to the other medicine.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
type Photo = ["prescription" | "pack", ...Shown[]];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 60, b: 190 } },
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
/** Every medicine of the report: its name, batch, expiry and maker. */
async function report(user: User, id: string) {
  const v = toFormValues((await loadCase(user, id)).c);
  return [
    ...v.suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | ")),
    ...v.concomitantProducts.map((m) => m.name),
  ];
}

const SLOW = "Metformin Hydrochloride Prolonged-Release Tablets IP 500 mg";
const PLAIN = "Metformin Hydrochloride Tablets IP 500 mg";
const PAPER: Photo = ["prescription", { name: "Metformin 500 mg", dose: "1", frequency: "BD" }];
const FRONT: Photo = ["pack", { name: "Okamet 500", composition: SLOW }];
const SIDE: Photo = ["pack", { name: "Okamet 500", composition: PLAIN }];
const SIDE_WITH_BATCH: Photo = ["pack", { name: "Okamet 500", composition: PLAIN, batchLot: "BOX-20655" }];
const BACK: Photo = ["pack", { batchLot: "BOX-20655", expiryDate: "2028-04" }];
const MAKER: Photo = ["pack", { manufacturer: "Vedanta Labs" }];
const OTHER_BACK: Photo = ["pack", { batchLot: "OTH-10417", expiryDate: "2027-09" }];

/** Says which one was taken, and gives the questions about a pack without a name that follow. */
async function took(user: User, id: string, which: RegExp, photos: Photo[]) {
  let view = await show(user, id, ...photos);
  expect(view.question?.field).toBe("taken");
  view = await say(
    user,
    id,
    view,
    Object.keys(view.question!.options!).find((o) => which.test(o))!,
  );
  const asked: string[] = [];
  while (view.question?.kind === "owner" && asked.length < 5) {
    asked.push(view.question.text);
    view = await say(user, id, view, "NONE");
  }
  return { asked, medicines: await report(user, id) };
}

describe.skipIf(!hasTestDb)("the box of a medicine that was, or was not, taken", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each<[string, Photo[]]>([
    ["the front and the back", [PAPER, FRONT, BACK]],
    ["the front, the back and the side with the maker", [PAPER, FRONT, BACK, MAKER]],
    ["the front, a side, the side with the maker and the back", [PAPER, FRONT, SIDE, MAKER, BACK]],
    ["a side with the batch, and the front", [PAPER, SIDE_WITH_BATCH, FRONT]],
    ["a side with the batch, the front, and the prescription last", [SIDE_WITH_BATCH, FRONT, PAPER]],
  ])(
    "gives nothing to the prescribed medicine when that one was taken: %s",
    async (_, photos) => {
      const { user, id } = await start();
      expect(await took(user, id, /^Metformin/, photos)).toEqual({
        asked: [],
        medicines: ["Metformin 500 mg |  |  | "],
      });
    },
    60_000,
  );

  it.each<[string, Photo[]]>([
    ["with a side that names it", [PAPER, FRONT, SIDE, OTHER_BACK, BACK]],
    ["with only its front", [PAPER, FRONT, OTHER_BACK, BACK]],
  ])(
    "leaves a second batch without a name to the reporter: %s",
    async (_, photos) => {
      const { user, id } = await start();
      const { asked, medicines } = await took(user, id, /^Metformin/, photos);
      expect(asked).toEqual([expect.stringMatching(/^A pack photo shows batch BOX-20655, .*Which medicine is it\?/)]);
      expect(medicines).toEqual(["Metformin 500 mg |  |  | "]);
    },
    60_000,
  );

  it.each<[string, Photo[]]>([
    ["prescription first", [PAPER, FRONT, SIDE_WITH_BATCH, MAKER]],
    ["prescription last", [FRONT, SIDE_WITH_BATCH, MAKER, PAPER]],
    ["the side with the batch first", [PAPER, SIDE_WITH_BATCH, FRONT, MAKER]],
    ["the side with the batch first, and the prescription last", [SIDE_WITH_BATCH, FRONT, MAKER, PAPER]],
    ["the prescription between them", [SIDE_WITH_BATCH, PAPER, FRONT, MAKER]],
  ])(
    "gives everything to the box when that was taken, and says of what kind it is: %s",
    async (_, photos) => {
      const { user, id } = await start();
      expect(await took(user, id, /^Okamet/, photos)).toEqual({
        asked: [],
        medicines: [`Okamet 500 (${SLOW}) | BOX-20655 |  | Vedanta Labs`],
      });
    },
    60_000,
  );
});

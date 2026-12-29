import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptyConcomitantProduct, toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, photosBlockingSubmit, saveDraft, submitCase } from "@/server/workflow/cases";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// A medicine renamed in the form to another one that was photographed: its batch number, expiry date and maker are on
// the photo of the pack it was before, and must not stay with the new name.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
const contents = "Telmisartan Tablets IP 40 mg";
const PACKS: Record<string, [name: string, composition: string, batch: string, expiry: string, maker: string]> = {
  A: ["Velpran 40", contents, "VP20002", "2028-02", "Vega Labs"],
  F: ["Velpran 40", contents, "VP80008", "2032-08", "Vega Labs"],
  B: ["Zorvix 40", contents, "ZX30003", "2029-03", "Zeni Labs"],
  C: ["Cardomir 40", contents, "CM40004", "2030-04", "Comet Pharma"],
  G: ["Velpran 40", contents, "VP50005", "2030-05", "Merit Labs"],
  // Two sides of one box: the front has the brand, the other one what is in it and the batch number.
  V: ["Zorvix 40", contents, "", "", ""],
  W: [contents, "", "ZX30003", "2029-03", "Zeni Labs"],
  N: ["Nuvix 10", "Amlodipine Tablets IP 10 mg", "NV10001", "2028-06", "Northcross Labs"],
};
let shade = 0;
async function show(user: User, id: string, letters: string) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const letter of letters) {
    const [name, composition, batchLot, expiryDate, manufacturer] = PACKS[letter];
    shade++;
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 70, b: 150 } },
    })
      .png()
      .toBuffer();
    const file = new File([new Uint8Array(bytes)], `pack-${shade}.png`, { type: "image/png" });
    await uploadChatBatch(user, id, randomUUID(), [file]);
    const fields = { name, batchLot, expiryDate, manufacturer };
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: "MEDICINE_PACK",
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: [
          { ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v ? read(v) : none])) } as Med,
        ],
        extraFields: composition
          ? [{ entity: "medicine", medicationIndex: 0, field: "composition", reading: read(composition) }]
          : [],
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
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
const valuesOf = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
const suspected = async (user: User, id: string) =>
  (await valuesOf(user, id)).suspectedMedicines.map((m) =>
    [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | "),
  );
/** Changes the report in the form and saves it, as the browser does. */
async function inForm(user: User, id: string, change: (values: CaseFormValues) => void) {
  const { c } = await loadCase(user, id);
  const values = toFormValues(c);
  change(values);
  await saveDraft(user, id, c.lockVersion, values);
}
const rename = (user: User, id: string, name: string) =>
  inForm(user, id, (v) => {
    v.suspectedMedicines[0].name = name;
  });
const forReviewer = async (user: User, id: string) =>
  (await notesForReviewer(db, id, await valuesOf(user, id))).map((n) => n.message).join("\n");
const stops = async (id: string) => (await photosBlockingSubmit(db, id)).map((f) => f.message).join("\n");
const row = (letter: string, name = PACKS[letter][0]) => [name, ...PACKS[letter].slice(2)].join(" | ");

describe.skipIf(!hasTestDb)("a medicine renamed in the form", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  async function start(photos: string, taken = "B") {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
    const view = await show(user, id, photos);
    const option = Object.keys(view.question?.options ?? {}).find((o) =>
      [PACKS[taken][0], PACKS[taken][2]].includes(o),
    )!;
    expect(option).toBeTruthy();
    const after = await say(user, id, view, option);
    expect((await suspected(user, id))[0]).toBe(row(taken, `${PACKS[taken][0]} (${contents})`));
    return { user, id, view: after };
  }

  describe("to another one that was photographed", () => {
    it.each(["NBA", "NAB", "ABN", "BAN", "AB", "BA"])(
      "gets the details of that pack: %s",
      async (photos) => {
        for (const name of ["Velpran 40", "Velpran 40 mg"]) {
          const { user, id } = await start(photos);
          await rename(user, id, name);
          // Sent in without opening the chat again: it is stopped, and says what to do.
          expect(await stops(id)).toMatch(/ZX30003.*Zorvix 40.*chat/);
          expect(await forReviewer(user, id)).toMatch(/Zorvix 40/);
          const { c } = await loadCase(user, id);
          await expect(
            submitCase(user, id, { lockVersion: c.lockVersion, declaration: true, patient: "ALIVE" }),
          ).rejects.toThrow();

          const view = await getReportChat(user, id);
          expect((await suspected(user, id))[0], name).toBe(row("A", name));
          expect(view.question?.kind, `the name tells which pack: ${name}`).not.toBe("pack");
          expect(await stops(id)).toBe("");
          expect(await forReviewer(user, id)).toMatch(/also show a pack of Zorvix 40, which is not in the report/);
          // Opened again, nothing changes; and named back, it is the first pack again.
          await getReportChat(user, id);
          expect((await suspected(user, id))[0], name).toBe(row("A", name));
          await rename(user, id, "Zorvix 40");
          await getReportChat(user, id);
          expect((await suspected(user, id))[0], name).toBe(row("B"));
        }
      },
      90_000,
    );

    it.each(["BAF", "FBA", "AFB"])(
      "asks which of its two packs was taken: %s",
      async (photos) => {
        const { user, id } = await start(photos);
        await rename(user, id, "Velpran 40");
        const view = await getReportChat(user, id);
        expect(view.question?.kind).toBe("pack");
        expect(Object.keys(view.question!.options!).sort()).toEqual(["VP20002", "VP80008"]);
        expect([row("A"), row("F")]).toContain((await suspected(user, id))[0]);
        await say(user, id, view, "VP80008");
        expect((await suspected(user, id))[0]).toBe(row("F"));
      },
      60_000,
    );

    it("keeps what is then typed by hand, and both people read that it is on the other pack", async () => {
      const { user, id } = await start("NBA");
      await rename(user, id, "Velpran 40");
      await getReportChat(user, id);
      await inForm(user, id, (v) => {
        v.suspectedMedicines[0].batchLot = "ZX30003";
      });
      const view = await getReportChat(user, id);
      expect((await suspected(user, id))[0]).toBe("Velpran 40 | ZX30003 | 2028-02 | Vega Labs");
      expect(await stops(id)).toBe("");
      expect(await forReviewer(user, id)).toMatch(/ZX30003.*Zorvix 40/);
      expect(view.summary.attention.map((n) => n.message).join("\n")).toMatch(/ZX30003.*Zorvix 40/);
    }, 60_000);

    it("keeps details that were typed together with the new name", async () => {
      const { user, id } = await start("NBA");
      await inForm(user, id, (v) => {
        Object.assign(v.suspectedMedicines[0], {
          name: "Velpran 40",
          batchLot: "VP77777",
          manufacturer: "Vesta Labs",
          expiryDate: { value: "2033-01", approx: false },
        });
      });
      expect(await stops(id)).toBe("");
      await getReportChat(user, id);
      expect((await suspected(user, id))[0]).toBe("Velpran 40 | VP77777 | 2033-01 | Vesta Labs");
    }, 60_000);
  });

  it.each(["Zorvix 40 mg", "Zorvix 40", "ZORVIX-40"])(
    "keeps its details when only the writing of the name is corrected: %s",
    async (name) => {
      const { user, id } = await start("NBA");
      await rename(user, id, name);
      expect(await stops(id)).toBe("");
      const view = await getReportChat(user, id);
      expect((await suspected(user, id))[0]).toBe(row("B", name));
      expect(view.question?.kind).not.toBe("pack");
      expect(await stops(id)).toBe("");
      expect(await forReviewer(user, id)).not.toMatch(/report says/);
    },
    60_000,
  );

  // One letter can be a slip that is corrected, or another brand: the details stay, and both people are told.
  it.each(["Losarmo 50", "Zorvix 80", "Zorvit 40"])(
    "to one that was not photographed: both people read what the pack says: %s",
    async (name) => {
      const { user, id } = await start("NBA");
      await rename(user, id, name);
      expect(await stops(id)).toBe("");
      expect((await suspected(user, id))[0]).toBe(row("B", name));
      expect(await forReviewer(user, id)).toMatch(new RegExp(`Zorvix 40.*report says "${name}"`));
      const view = await getReportChat(user, id);
      expect(view.summary.attention.map((n) => n.message).join("\n")).toMatch(
        new RegExp(`Zorvix 40.*report says "${name}"`),
      );
      expect(await forReviewer(user, id)).toMatch(new RegExp(`Zorvix 40.*report says "${name}"`));
    },
    60_000,
  );

  // Suspected by mistake: the two names are swapped, and the batch of the first pack stays behind.
  it.each(["NBA", "BN"])(
    "to another medicine that was photographed: it is not sent with this batch: %s",
    async (photos) => {
      const user = await userFor("pharmacist@demo.test");
      const { id } = await createDraft(user);
      await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
      const view = await show(user, id, photos);
      await say(
        user,
        id,
        view,
        Object.keys(view.question!.options!).find((o) => o.startsWith("Zorvix 40"))!,
      );
      expect((await suspected(user, id))[0]).toBe(row("B", `Zorvix 40 (${contents})`));
      await inForm(user, id, (v) => {
        const other = v.concomitantProducts.find((m) => /Nuvix/.test(m.name));
        if (other) other.name = "Zorvix 40";
        v.suspectedMedicines[0].name = "Nuvix 10";
      });
      for (const opened of [false, true]) {
        if (opened) await getReportChat(user, id);
        const [name, batch] = (await suspected(user, id))[0].split(" | ");
        expect(name).toBe("Nuvix 10");
        if (batch === "ZX30003") expect(await stops(id), `opened: ${opened}`).toMatch(/ZX30003.*Zorvix 40.*form/);
        else expect(["", "NV10001"]).toContain(batch);
        if (batch === "ZX30003") expect(await forReviewer(user, id)).toMatch(/ZX30003.*Zorvix 40/);
      }
      await inForm(user, id, (v) => {
        Object.assign(v.suspectedMedicines[0], {
          batchLot: "NV10001",
          manufacturer: "Northcross Labs",
          expiryDate: { value: "2028-06", approx: false },
        });
      });
      expect(await stops(id)).toBe("");
      expect(await forReviewer(user, id)).not.toMatch(/ZX30003/);
    },
    60_000,
  );

  it("to one that has an entry of its own already: it is not sent with the batch of the other pack", async () => {
    const { user, id } = await start("NBA");
    await inForm(user, id, (v) => {
      v.concomitantProducts.push({ ...emptyConcomitantProduct(), name: "Velpran 40" });
    });
    const view = await getReportChat(user, id);
    await say(user, id, view, "DRUG_WITHDRAWN");
    await rename(user, id, "Velpran 40");
    for (const opened of [false, true]) {
      if (opened) await getReportChat(user, id);
      const [, batch] = (await suspected(user, id))[0].split(" | ");
      if (batch === "ZX30003") expect(await stops(id), `opened: ${opened}`).toMatch(/ZX30003.*Zorvix 40/);
      else expect(["", "VP20002"]).toContain(batch);
    }
  }, 60_000);

  // The names of two medicines changed places, in one save or in several, with the chat opened between them or not.
  describe("while the one it was before stays in the report as another medicine", () => {
    type Step = "open" | "answer" | ((v: CaseFormValues) => void);
    const add = (name: string) => (v: CaseFormValues) => {
      v.concomitantProducts.push({ ...emptyConcomitantProduct(), name });
    };
    const suspect = (name: string) => (v: CaseFormValues) => {
      v.suspectedMedicines[0].name = name;
    };
    const other = (from: string, to: string) => (v: CaseFormValues) => {
      v.concomitantProducts.find((m) => m.name === from)!.name = to;
    };
    const both =
      (...changes: ((v: CaseFormValues) => void)[]) =>
      (v: CaseFormValues) =>
        changes.forEach((change) => change(v));
    const swap = both(other("Velpran 40", "Zorvix 40"), suspect("Velpran 40"));
    const ways: [string, Step[]][] = [
      ["renamed, and the first one added", [both(suspect("Velpran 40"), add("Zorvix 40"))]],
      ["added, and the two changed places", [add("Velpran 40"), "open", swap]],
      ["added, an answer, and the two changed places", [add("Velpran 40"), "open", "answer", swap]],
      [
        "in both lists, and then taken out of the others",
        [
          both(suspect("Velpran 40"), add("Velpran 40")),
          "open",
          (v) => {
            v.concomitantProducts = v.concomitantProducts.filter((m) => m.name !== "Velpran 40");
          },
        ],
      ],
      [
        "in both lists, and the other one renamed to the first",
        [both(suspect("Velpran 40"), add("Velpran 40")), "open", other("Velpran 40", "Zorvix 40")],
      ],
      [
        "in both lists, and the other one renamed to a third",
        [both(suspect("Velpran 40"), add("Velpran 40")), "open", other("Velpran 40", "Losarmo 50")],
      ],
      ["added, renamed, and the two changed places", [add("Velpran 40"), "open", suspect("Velpran 40"), "open", swap]],
    ];
    it.each(
      ways.flatMap(([way, steps]) => ["NAB", "NBA", "ABN", "BAN"].map((photos) => [way, photos, steps] as const)),
    )(
      "%s: %s",
      async (_, photos, steps) => {
        const { user, id } = await start(photos);
        for (const step of steps) {
          if (step === "open") await getReportChat(user, id);
          else if (step === "answer") {
            const view = await getReportChat(user, id);
            if (view.question?.field === "actionTaken") await say(user, id, view, "DRUG_WITHDRAWN");
          } else await inForm(user, id, step);
        }
        // Corrected when the chat was opened on the way, or not sent as it is now, and both people are told why.
        if ((await suspected(user, id))[0] === row("A")) expect(await stops(id)).toBe("");
        else {
          expect(await stops(id)).toMatch(/ZX30003.*Zorvix 40/);
          expect(await forReviewer(user, id)).toMatch(/ZX30003.*Zorvix 40/);
        }
        for (let i = 0; i < 2; i++) {
          await getReportChat(user, id);
          expect((await suspected(user, id))[0]).toBe(row("A"));
          expect(await stops(id)).toBe("");
        }
      },
      60_000,
    );

    it("with only the batch number typed by hand: nothing of the first pack stays beside it", async () => {
      const { user, id } = await start("NBA");
      await inForm(user, id, (v) => {
        Object.assign(v.suspectedMedicines[0], { name: "Velpran 40", batchLot: "VP77777" });
      });
      expect(await stops(id)).toMatch(/Zorvix 40/);
      await getReportChat(user, id);
      // Another box than the one on the photo: its expiry date is not that of the photographed one.
      expect((await suspected(user, id))[0]).toMatch(/^Velpran 40 \| VP77777 \| {2}\| /);
      expect((await suspected(user, id))[0]).not.toMatch(/Zeni/);
      // What is empty now does not name a photo as its source.
      const sources = await db.fieldProvenance.findMany({
        where: { caseId: id, fieldPath: { endsWith: ".expiryDate" } },
      });
      expect(sources).toEqual([]);
      expect(await stops(id)).toBe("");
    }, 60_000);

    it("a report that was sent with such details is not approved", async () => {
      const { user, id } = await start("NBA");
      const { c } = await loadCase(user, id);
      await submitCase(user, id, { lockVersion: c.lockVersion, declaration: true, patient: "ALIVE" });
      const reviewer = await userFor("hod@demo.test");
      await claimCase(reviewer, id);
      for (const item of Object.values(ChecklistItemKey))
        await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
      // As an earlier version of the app could leave it.
      await db.suspectedMedicine.updateMany({ where: { caseId: id }, data: { name: "Velpran 40" } });
      await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Return this report.*Zorvix 40/);
      await db.suspectedMedicine.updateMany({ where: { caseId: id }, data: { name: "Zorvix 40" } });
      await approveCase(reviewer, id, 1);
    }, 60_000);
  });

  it("with its batch number and date typed by hand: both people read that the maker is the other pack's", async () => {
    const { user, id } = await start("AB");
    await inForm(user, id, (v) => {
      Object.assign(v.suspectedMedicines[0], {
        name: "Velpran 40",
        batchLot: "VP77777",
        expiryDate: { value: "2033-01", approx: false },
      });
    });
    for (let i = 0; i < 2; i++) {
      expect(await stops(id)).toBe("");
      expect(await forReviewer(user, id)).toMatch(/Manufacturer Zeni Labs.*Zorvix 40.*Velpran 40/);
      const view = await getReportChat(user, id);
      expect(view.summary.attention.map((n) => n.message).join()).toMatch(/Manufacturer Zeni Labs.*Zorvix 40/);
    }
  }, 60_000);

  // One medicine, two boxes of it: the batch number typed by hand says which box it was, and the date is the other's.
  describe("with the batch number or the date of another box of the same medicine", () => {
    const batch = (batchLot: string) => (v: CaseFormValues) => {
      v.suspectedMedicines[0].batchLot = batchLot;
    };
    const date = (value: string) => (v: CaseFormValues) => {
      v.suspectedMedicines[0].expiryDate = { value, approx: false };
    };
    const now = async (user: User, id: string) =>
      (await suspected(user, id))[0].replace(` (${contents})`, "").split(" | ").slice(1).join(" | ");
    const details = (letter: string) => PACKS[letter].slice(2).join(" | ");
    const alone = async (photos: string) => {
      const user = await userFor("pharmacist@demo.test");
      const { id } = await createDraft(user);
      await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
      return { user, id, view: await show(user, id, photos) };
    };
    const toldBoth = async (user: User, id: string) => [
      await forReviewer(user, id),
      (await getReportChat(user, id, false)).summary.attention.map((n) => n.message).join("\n"),
    ];

    it.each(
      ["BAF", "FAB", "AFB", "BFA"].flatMap((photos) =>
        (
          [
            ["batch number", batch("VP80008"), /Expiry date February 2028.*VP20002/],
            ["date", date("2032-08"), /VP20002/],
          ] as const
        ).map(([what, change, why]) => [what, photos, change, why] as const),
      ),
    )(
      "gets the other details of that box, or is not sent: %s, %s",
      async (what, photos, change, why) => {
        const { user, id } = await start(photos, "A");
        await inForm(user, id, change);
        expect(await stops(id)).toMatch(why);
        for (const said of await toldBoth(user, id)) expect(said).toMatch(why);
        const { c } = await loadCase(user, id);
        await expect(
          submitCase(user, id, { lockVersion: c.lockVersion, declaration: true, patient: "ALIVE" }),
        ).rejects.toThrow();
        for (let i = 0; i < 2; i++) {
          await getReportChat(user, id);
          expect(await now(user, id)).toBe(details("F"));
          expect(await stops(id)).toBe("");
        }
        await inForm(user, id, batch("VP20002"));
        await getReportChat(user, id);
        if (what === "batch number") expect(await now(user, id), "changed back").toBe(details("A"));
        else {
          // Both were typed by hand now: they stay, and both people read that no box shows the two.
          expect(await now(user, id)).toBe("VP20002 | 2032-08 | Vega Labs");
          for (const said of await toldBoth(user, id)) expect(said).toMatch(/August 2032.*VP80008.*VP20002/);
        }
      },
      60_000,
    );

    it.each(["AF", "FA"])(
      "with these two boxes alone: %s",
      async (photos) => {
        const { user, id } = await alone(photos);
        const [is, other] = (await now(user, id)) === details("A") ? ["A", "F"] : ["F", "A"];
        expect(await now(user, id)).toBe(details(is));
        await inForm(user, id, batch(PACKS[other][2]));
        expect(await stops(id)).toContain(PACKS[is][2]);
        await getReportChat(user, id);
        expect(await now(user, id)).toBe(details(other));
      },
      60_000,
    );

    it.each(["BAF", "FAB", "BFA"])(
      "has no date of another box when the batch number is on no photo: %s",
      async (photos) => {
        const { user, id } = await start(photos, "A");
        await inForm(user, id, batch("QK77123"));
        expect(await stops(id)).toMatch(/Expiry date February 2028.*VP20002/);
        await getReportChat(user, id);
        // Both boxes have this maker.
        expect(await now(user, id)).toBe("QK77123 |  | Vega Labs");
        expect(await stops(id)).toBe("");
      },
      60_000,
    );

    it.each([
      ["one character corrected", "BAF", "VP20003"],
      ["the only box of it on the photos", "BA", "QK77123"],
    ])(
      "keeps the date, and both people read which batch the photo shows: %s",
      async (_, photos, typed) => {
        const { user, id } = await start(photos, "A");
        await inForm(user, id, batch(typed));
        expect(await stops(id)).toBe("");
        for (let i = 0; i < 2; i++) {
          expect(await now(user, id)).toBe(`${typed} | 2028-02 | Vega Labs`);
          for (const said of await toldBoth(user, id)) expect(said).toMatch(new RegExp(`VP20002.*${typed}`));
          await getReportChat(user, id);
        }
      },
      60_000,
    );

    /** The reporter says it in the chat; the reading of the sentence is imitated. */
    const correct = (user: User, id: string, view: View, field: string, value: string, sourceText: string) => {
      const update = { entity: "medicine", entityName: "Velpran 40", field, value };
      vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: { updates: [{ ...update, sourceText, approximate: false, uncertain: false }], roles: [] },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      return say(user, id, view, `The Velpran 40 ${sourceText}`);
    };
    it.each(["BAF", "FAB", "AFB", "BFA", "AF"])(
      "has them too when the batch number is corrected in the chat: %s",
      async (photos) => {
        const { user, id, view } = photos === "AF" ? await alone(photos) : await start(photos, "A");
        const first = (await now(user, id)) === details("A") ? "A" : "F";
        const last = first === "A" ? "F" : "A";
        const lot = PACKS[last][2];
        let after = await correct(user, id, view, "batchLot", lot, `batch number is ${lot}`);
        for (let i = 0; i < 2; i++) {
          expect(await now(user, id)).toBe(details(last));
          expect(await stops(id)).toBe("");
          after = await getReportChat(user, id);
        }
        await correct(user, id, after, "batchLot", PACKS[first][2], `batch number is ${PACKS[first][2]}`);
        expect(await now(user, id), "and corrected back").toBe(details(first));
        await correct(user, id, await getReportChat(user, id), "batchLot", "QK77123", "batch number is QK77123");
        await getReportChat(user, id);
        expect(await now(user, id), "to one that is on no photo").toBe("QK77123 |  | Vega Labs");
        expect(await stops(id)).toBe("");
      },
      60_000,
    );

    it.each(["BAF", "FAB"])(
      "never has the date of one box beside the batch number of the other unseen, when the date is said in the chat: %s",
      async (photos) => {
        const { user, id, view } = await start(photos, "A");
        await correct(user, id, view, "expiryDate", "2032-08", "expiry date is 2032-08");
        for (let i = 0; i < 2; i++) {
          if ((await now(user, id)) !== details("F") && (await now(user, id)) !== details("A"))
            for (const said of await toldBoth(user, id)) expect(said).toMatch(/August 2032.*VP80008.*VP20002/);
          await getReportChat(user, id);
        }
      },
      60_000,
    );

    it("keeps what was typed by hand", async () => {
      const { user, id } = await start("BAF", "A");
      await inForm(user, id, (v) => {
        batch("QK77123")(v);
        date("2033-01")(v);
      });
      expect(await stops(id)).toBe("");
      await getReportChat(user, id);
      expect(await now(user, id)).toBe("QK77123 | 2033-01 | Vega Labs");
      await inForm(user, id, date("2033-02"));
      await getReportChat(user, id);
      expect(await now(user, id)).toBe("QK77123 | 2033-02 | Vega Labs");
    }, 60_000);

    it("a report that was sent with them is not approved", async () => {
      const { user, id } = await start("BAF", "A");
      const { c } = await loadCase(user, id);
      await submitCase(user, id, { lockVersion: c.lockVersion, declaration: true, patient: "ALIVE" });
      const reviewer = await userFor("hod@demo.test");
      await claimCase(reviewer, id);
      for (const item of Object.values(ChecklistItemKey))
        await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
      const set = (batchLot: string) => db.suspectedMedicine.updateMany({ where: { caseId: id }, data: { batchLot } });
      const typedByHand = { caseId: id, fieldPath: { endsWith: ".batchLot" } };
      await db.fieldProvenance.deleteMany({ where: typedByHand });
      await set("VP80008");
      await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Return this report.*VP20002/);
      await set("VP20002");
      await approveCase(reviewer, id, 1);
    }, 60_000);
  });

  describe("with the pack changed in the form and in the chat in turn", () => {
    type Detail = "batchLot" | "expiryDate" | "manufacturer";
    const AT: Record<Detail, number> = { batchLot: 2, expiryDate: 3, manufacturer: 4 };
    const WORDS: Record<Detail, string> = {
      batchLot: "batch number",
      expiryDate: "expiry date",
      manufacturer: "manufacturer",
    };
    const inTheForm = async (user: User, id: string, field: Detail, value: string) => {
      await inForm(user, id, (v) => {
        const m = v.suspectedMedicines[0];
        if (field === "expiryDate") m.expiryDate = { value, approx: false };
        else m[field] = value;
      });
      return getReportChat(user, id);
    };
    const inTheChat = async (user: User, id: string, view: View, field: Detail, value: string) => {
      const sourceText = `${WORDS[field]} is ${value}`;
      const update = { entity: "medicine", entityName: "Velpran 40", field, value, sourceText };
      const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
        output: { updates: [{ ...update, approximate: false, uncertain: false }], roles: [] },
        provider: "fixture",
        model: "test",
        meta: {},
        attempts: [],
      } as never);
      const after = await say(user, id, view, `The Velpran 40 ${sourceText}`);
      spy.mockRestore();
      return after;
    };
    const details = async (user: User, id: string) =>
      (await suspected(user, id))[0].replace(` (${contents})`, "").split(" | ").slice(1).join(" | ");
    const asked = (view: View) => view.summary.attention.map((n) => n.message).join("\n");
    type Step = ["form" | "chat", Detail, string];
    /** The photos, what was changed in turn, what the report has then, and what both people read. */
    const cases: [string, Step[], string, RegExp | null][] = [
      // What was said last stays, also when it is on another box than the one typed in the form: both people read it.
      [
        "AF",
        [
          ["form", "batchLot", "F"],
          ["chat", "expiryDate", "A"],
        ],
        "VP80008 | 2028-02 | Vega Labs",
        /VP20002.*VP80008/,
      ],
      [
        "AF",
        [
          ["form", "expiryDate", "F"],
          ["chat", "batchLot", "A"],
        ],
        "VP20002 | 2032-08 | Vega Labs",
        /VP80008.*VP20002/,
      ],
      [
        "AFG",
        [
          ["form", "batchLot", "F"],
          ["chat", "expiryDate", "G"],
        ],
        "VP80008 | 2030-05 | Vega Labs",
        /VP50005.*VP80008/,
      ],
      [
        "GFA",
        [
          ["form", "batchLot", "F"],
          ["chat", "manufacturer", "G"],
        ],
        "VP80008 | 2032-08 | Merit Labs",
        /VP50005.*VP80008/,
      ],
      [
        "AFG",
        [
          ["chat", "batchLot", "F"],
          ["form", "manufacturer", "G"],
        ],
        "VP80008 | 2032-08 | Merit Labs",
        /VP50005.*VP80008/,
      ],
      // A box named later has its own details: nothing is left of what was said about the one before.
      [
        "AF",
        [
          ["chat", "expiryDate", "F"],
          ["form", "batchLot", "A"],
        ],
        "VP20002 | 2028-02 | Vega Labs",
        null,
      ],
      [
        "AFG",
        [
          ["chat", "batchLot", "F"],
          ["form", "batchLot", "G"],
          ["chat", "batchLot", "A"],
        ],
        "VP20002 | 2028-02 | Vega Labs",
        null,
      ],
      // A number that is on no box, and then one that is: its date and maker are read in, from the chat or the form.
      ["GFA", [["chat", "batchLot", "VP20003"]], "VP20003 |  | ", /VP20003.*VP50005, VP80008, VP20002/],
      [
        "GFA",
        [
          ["form", "batchLot", "VP20003"],
          ["chat", "batchLot", "F"],
        ],
        "VP80008 | 2032-08 | Vega Labs",
        null,
      ],
      [
        "GFA",
        [
          ["chat", "batchLot", "VP20003"],
          ["form", "batchLot", "G"],
        ],
        "VP50005 | 2030-05 | Merit Labs",
        null,
      ],
    ];
    it.each(
      cases.map(
        ([photos, steps, ...rest]) => [photos, steps.map((s) => s.join(" ")).join(", "), steps, ...rest] as const,
      ),
    )(
      "%s: %s",
      async (photos, _, steps, expected, note) => {
        const user = await userFor("pharmacist@demo.test");
        const { id } = await createDraft(user);
        await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
        let view = await show(user, id, photos);
        for (const [where, field, from] of steps) {
          const value = PACKS[from]?.[AT[field]] ?? from;
          view = await (where === "form" ? inTheForm(user, id, field, value) : inTheChat(user, id, view, field, value));
        }
        for (const seen of [view, await getReportChat(user, id)]) {
          expect(await details(user, id)).toBe(expected);
          const mixed = /and the report has the|The report has the batch number/;
          if (note) expect(asked(seen)).toMatch(note);
          else expect(asked(seen)).not.toMatch(mixed);
          if (note) expect(await forReviewer(user, id)).toMatch(note);
          else expect(await forReviewer(user, id)).not.toMatch(mixed);
        }
        expect(await stops(id)).toBe("");
      },
      60_000,
    );
  });

  describe("a box photographed side by side", () => {
    it.each(["VW", "WV", "W"])(
      "both people read that its name or its batch number was changed: %s",
      async (photos) => {
        const user = await userFor("pharmacist@demo.test");
        const { id } = await createDraft(user);
        await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
        const about = (view: View) => view.summary.attention.map((n) => n.message).join("\n");
        const nothing = await show(user, id, photos);
        const [name] = (await suspected(user, id))[0].split(" | ");
        expect(about(nothing)).not.toMatch(/Check which/);
        await inForm(user, id, (v) => {
          v.suspectedMedicines[0].batchLot = "AB33444";
        });
        const batch = /expiry date March 2029.*ZX30003.*AB33444/i;
        expect(await forReviewer(user, id)).toMatch(batch);
        expect(about(await getReportChat(user, id))).toMatch(batch);
        // All that the photo shows was typed over: only the number tells that it is another box.
        await inForm(user, id, (v) => {
          v.suspectedMedicines[0].expiryDate = { value: "2031-08", approx: false };
        });
        expect(await forReviewer(user, id)).toMatch(/batch number AB33444.*ZX30003/);
        await inForm(user, id, (v) => {
          Object.assign(v.suspectedMedicines[0], {
            batchLot: "ZX30003",
            expiryDate: { value: "2029-03", approx: false },
          });
        });
        expect(await forReviewer(user, id)).not.toMatch(/Check which/);
        // The ingredient, which every side says, is no other medicine; another brand is.
        await rename(user, id, "Telmisartan 40 mg");
        expect(await forReviewer(user, id)).not.toMatch(/Check which/);
        await rename(user, id, name);
        if (photos === "W") return;
        await rename(user, id, "Velpran 40");
        const other = /The photo of the pack says "Zorvix 40", and the report says "Velpran 40"/;
        expect(await forReviewer(user, id)).toMatch(other);
        expect(about(await getReportChat(user, id))).toMatch(other);
      },
      60_000,
    );
  });

  it("another medicine renamed leaves the suspected one as it is", async () => {
    const { user, id } = await start("NBA");
    await inForm(user, id, (v) => {
      v.concomitantProducts.find((m) => /Nuvix/.test(m.name))!.name = "Velpran 40";
    });
    expect(await stops(id)).toBe("");
    await getReportChat(user, id);
    expect((await suspected(user, id))[0]).toBe(row("B", `Zorvix 40 (${contents})`));
  }, 60_000);

  describe("the note about a photographed pack that is not in the report", () => {
    const NOTE = /also show a pack of Velpran 40, which is not in the report/;
    const add = (user: User, id: string) =>
      inForm(user, id, (v) => {
        v.concomitantProducts.push({ ...emptyConcomitantProduct(), name: "Velpran 40" });
      });
    const away: [string, (v: CaseFormValues) => void][] = [
      [
        "renamed",
        (v) => {
          v.concomitantProducts.find((m) => m.name === "Velpran 40")!.name = "Velpran 80";
        },
      ],
      [
        "taken out",
        (v) => {
          v.concomitantProducts = v.concomitantProducts.filter((m) => m.name !== "Velpran 40");
        },
      ],
    ];
    it.each(away)(
      "comes back when the entry is %s after another answer",
      async (_, change) => {
        const { user, id } = await start("NBA");
        await add(user, id);
        const view = await getReportChat(user, id);
        expect(await forReviewer(user, id)).not.toMatch(NOTE);
        expect(view.summary.attention.map((n) => n.message).join("\n")).not.toMatch(NOTE);
        expect(view.question?.field).toBe("actionTaken");
        await say(user, id, view, "DRUG_WITHDRAWN");
        expect(await forReviewer(user, id)).not.toMatch(NOTE);
        await inForm(user, id, change);
        expect(await forReviewer(user, id)).toMatch(NOTE);
        const again = await getReportChat(user, id);
        expect(again.summary.attention.map((n) => n.message).join("\n")).toMatch(NOTE);
        expect(await forReviewer(user, id)).toMatch(NOTE);
      },
      60_000,
    );

    it("comes back when another pack was photographed meanwhile", async () => {
      const { user, id } = await start("NBA");
      await add(user, id);
      await show(user, id, "C");
      expect(await forReviewer(user, id)).toMatch(/Cardomir 40/);
      await inForm(user, id, away[0][1]);
      expect(await forReviewer(user, id)).toMatch(NOTE);
    }, 60_000);
  });
});

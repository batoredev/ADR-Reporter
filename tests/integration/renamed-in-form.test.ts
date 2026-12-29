import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptyConcomitantProduct, toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, photosBlockingSubmit, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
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
        medications: [{ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) } as Med],
        extraFields: [{ entity: "medicine", medicationIndex: 0, field: "composition", reading: read(composition) }],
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

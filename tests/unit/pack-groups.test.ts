import { describe, expect, it } from "vitest";
import {
  brandOnPacks,
  choosePack,
  groupPacks,
  joinByBatch,
  looksAlike,
  mergeDuplicateRows,
  reportName,
  type MedicineReading,
} from "@/lib/domain/pack-groups";
import { equivalentValues } from "@/lib/domain/report-chat";
import { medicineKey } from "@/lib/domain/medicines";
import { emptyConcomitantProduct, emptySuspectedMedicine } from "@/lib/domain/case-form";
import { form } from "../fixtures/form";

let photos = 0;
const shows = (details: Partial<MedicineReading>): MedicineReading => {
  photos++;
  return {
    key: "m",
    documentId: `photo${photos}`,
    documentName: `photo${photos}.jpg`,
    page: 1,
    pack: true,
    ...details,
  };
};

describe("photos of one pack", () => {
  it("puts the front, the back and the strip of one pack together", () => {
    const packs = groupPacks([
      shows({ name: "Flutifer", documentId: "front", expiry: "2027-10" }),
      shows({ batch: "NND0361A", expiry: "2027-10", documentId: "back", manufacturer: "Sava" }),
      shows({ name: "Flutifer", batch: "nnd 0361a", documentId: "strip" }),
    ]);
    expect(packs).toEqual([
      {
        name: "Flutifer",
        batch: "NND0361A",
        expiry: "2027-10",
        manufacturer: "Sava",
        photos: ["back:1", "strip:1", "front:1"],
      },
    ]);
  });
  it("keeps two packs apart, and never mixes the expiry of one with the batch of the other", () => {
    const packs = groupPacks([
      shows({ batch: "A7AEZ002", expiry: "2027-10" }),
      shows({ batch: "GKH1585A", expiry: "2028-02" }),
    ]);
    expect(packs.map((p) => [p.batch, p.expiry])).toEqual([
      ["A7AEZ002", "2027-10"],
      ["GKH1585A", "2028-02"],
    ]);
    expect(choosePack(packs, { batch: "GKH1585A", expiry: "" })?.expiry).toBe("2028-02");
    // A batch the reporter typed that is on neither pack: neither is chosen.
    expect(choosePack(packs, { batch: "OTHER123", expiry: "" })).toBeNull();
  });
  it("takes one character read two ways as one pack when the expiry agrees, and keeps both readings", () => {
    const one = [shows({ batch: "NND0361A", expiry: "2027-10" }), shows({ batch: "HND0361A", expiry: "2027-10" })];
    expect(groupPacks(one)).toMatchObject([{ batch: "NND0361A", alternative: "HND0361A" }]);
    // The clear photo settles what the unclear one could not.
    expect(groupPacks([{ ...one[0], batchUncertain: true }, one[1]])).toEqual([
      expect.not.objectContaining({ alternative: expect.anything() }),
    ]);
    expect(groupPacks([{ ...one[0], batchUncertain: true }, one[1]])[0].batch).toBe("HND0361A");
    // Without the same expiry they may be two packs.
    expect(groupPacks([one[0], { ...one[1], expiry: "2028-01" }])).toHaveLength(2);
  });
});

describe("the name the packs give", () => {
  it("is the chosen pack's when the packs are two products of one medicine", () => {
    const readings = [
      shows({ name: "Dolo 500", batch: "DL50001", expiry: "2027-08" }),
      shows({ name: "Dolo 650", batch: "DL65002", expiry: "2028-01" }),
    ];
    const packs = groupPacks(readings);
    expect(brandOnPacks(readings, packs[1])).toEqual({ brand: "Dolo 650", several: true });
    expect(brandOnPacks(readings, packs[0])).toEqual({ brand: "Dolo 500", several: true });
  });
  it("is not decided by the chosen pack when two photos of that one pack were read as two products", () => {
    // The back of the box was read without its "XR"; the front, with the contents, says it.
    const composition = "Metformin Hydrochloride Prolonged-release Tablets IP 500 mg";
    for (const front of [{ expiry: "2027-08" }, {}]) {
      const readings = [
        shows({ name: "Metformin XR 500 mg", composition, ...front }),
        shows({ name: "Metformin 500 mg", batch: "MX12345", expiry: "2027-08" }),
      ];
      const packs = groupPacks(readings);
      expect(packs).toHaveLength(1);
      expect(brandOnPacks(readings, packs[0])).toEqual({ brand: "Metformin XR 500 mg", several: false });
    }
  });
});

describe("names of one medicine", () => {
  it("joins a misread name to the right one by the batch number on both photos", () => {
    const { join, ask } = joinByBatch(
      [shows({ name: "Flutiler", batch: "NND0361A" }), shows({ name: "Flutifer", batch: "NND0361A" })],
      ["Flutifer Nasal spray"],
    );
    expect(join).toEqual([["Flutiler", "Flutifer"]]);
    expect(ask).toEqual([]);
  });
  it("never joins two known medicines, short batch numbers or packs with different expiry dates", () => {
    const two = (batch: string, b: string, more: Partial<MedicineReading> = {}) =>
      joinByBatch([shows({ name: "Amoxicillin", batch, expiry: "2027-01" }), shows({ name: b, batch, ...more })], []);
    expect(two("AMX20261", "Ampicillin")).toEqual({ join: [], ask: [["Amoxicillin", "Ampicillin"]] });
    expect(two("001", "Zorvix")).toEqual({ join: [], ask: [] });
    expect(two("AMX20261", "Zorvix", { expiry: "2028-05" })).toEqual({ join: [], ask: [] });
  });
  it("asks about a name that may be a misreading, not about two known medicines", () => {
    expect(looksAlike("Flutifer Nasal spray", "Flutiler")).toBe(true);
    expect(looksAlike("Amoxicillin", "Ampicillin")).toBe(false);
    expect(looksAlike("Flutifer", "Zorvix")).toBe(false);
  });
});

describe("the name in the report", () => {
  const composition = "Fluticasone Furoate Nasal Spray IP 27.5 mcg";
  it("is the prescription's, with what the pack adds", () => {
    expect(
      reportName({ prescribed: "Flutifer Nasal spray", written: "Flutifar", brand: "Flutifer", composition }),
    ).toBe(`Flutifer Nasal spray (${composition})`);
    // A generic on the prescription, a brand on the pack: both are kept.
    expect(reportName({ prescribed: "Fluticasone nasal spray", written: "x", brand: "Flutifer", composition })).toBe(
      "Fluticasone nasal spray (Flutifer)",
    );
    // Nothing is repeated, also when the pack spells it differently.
    expect(
      reportName({
        prescribed: "Amoxicillin 500 mg capsule",
        written: "Amoxycillin",
        brand: "Amoxycillin",
        composition: "Amoxycillin Capsules IP 500 mg",
      }),
    ).toBe("Amoxicillin 500 mg capsule");
    expect(reportName({ prescribed: "Flutifer", written: "Flutifar", brand: "Flutifar" })).toBe("Flutifer");
  });
  it("takes the strength from another clear wording of the same name", () => {
    expect(reportName({ prescribed: "Dolo", written: "Dolo", others: ["Dolo 650 mg tablet"] })).toBe(
      "Dolo 650 mg tablet",
    );
  });
  it("is the pack's for a medicine that is not on the prescription", () => {
    expect(reportName({ written: "flutifer", brand: "Flutifer", composition })).toBe(`Flutifer (${composition})`);
    expect(reportName({ written: "Zorvix 10 mg" })).toBe("Zorvix 10 mg");
  });
});

describe("two entries of one medicine", () => {
  const merge = (values: ReturnType<typeof form>, confirmed = false) =>
    mergeDuplicateRows(values, medicineKey, () => confirmed, equivalentValues);
  const suspected = (details: object) => ({ ...emptySuspectedMedicine(), ...details });
  const other = (details: object) => ({ ...emptyConcomitantProduct(), ...details });

  // Reproduced on 21 December 2026: an answer about the patient removed the second medicine of each pair.
  it.each([
    ["Metformin 500 mg", "Metformin XR 500 mg"],
    ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg"],
    ["Dolo 500", "Dolo 650"],
    ["Dolo-500", "Dolo650"],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 500 mg + Clavulanate 62.5 mg"],
    ["Pantoprazole 40 mg", "Pantoprazole DSR 40 mg"],
    ["Augmentin 625", "Augmentin 1 g"],
    ["Telma-H 40", "Telma-H 80"],
    ["Diclofenac gel", "Diclofenac 50 mg"],
    ["Ciplox eye drops", "Ciplox 500"],
    ["Calpol 500", "Dolo 500"],
    ["Amoxicillin syrup", "Amoxicillin capsule"],
    ["Crocin", "Crocin DS"],
    ["Diclofenac sodium 50 mg", "Diclofenac potassium 50 mg"],
    ["Metformin 500 mg", "Metformin 500 mg sustained release"],
  ])("stay two when their names tell two products: %s and %s", (a, b) => {
    const rows = form({ suspectedMedicines: [suspected({ name: a }), suspected({ name: b })] });
    expect(merge(rows)).toEqual([]);
    expect(rows.suspectedMedicines.map((m) => m.name)).toEqual([a, b]);
    const lists = form({ suspectedMedicines: [suspected({ name: a })], concomitantProducts: [other({ name: b })] });
    expect(merge(lists)).toEqual([]);
  });
  it.each([
    ["Dolo 650", "Dolo 650 mg tablet"],
    ["Amoxycillin 500 mg", "Cap Amoxicillin 500mg"],
    ["Metformin XR 500 mg", "Metformin ER 500 mg"],
    ["Metoprolol 50 mg", "Metoprolol succinate 50 mg"],
    ["Augmentin 625", "Augmentin 625 Duo (Amoxicillin 500 mg + Clavulanate 125 mg)"],
    ["Ciprofloxacin hydrochloride 500 mg", "Ciprofloxacin HCl 500 mg"],
    ["Azithromycin 1 g", "Azithromycin 1000 mg"],
    ["Dolo 650 10 tablets", "Dolo 650"],
    ["Crosin 500", "Crocin 500"],
    ["Paracetamol 650 mg", "Dolo 650"],
    ["Flutifer Nasal spray", "Flutifer"],
    ["Inj Ceftriaxone", "Ceftriaxone 1 g"],
  ])("become one when only the wording differs: %s and %s", (a, b) => {
    const rows = form({ suspectedMedicines: [suspected({ name: a }), suspected({ name: b })] });
    expect(merge(rows)).toHaveLength(1);
  });

  it("become one that holds the details of both", () => {
    const values = form({
      suspectedMedicines: [
        suspected({ id: "a", name: "Crocin 500 mg", dose: "1 tab", unknownFields: ["frequency"] }),
        suspected({ id: "b", name: "Paracetamol 500 mg", frequency: "TDS", batchLot: "PX2201" }),
      ],
    });
    expect(merge(values)).toMatchObject([{ keptId: "a", droppedId: "b", lost: [] }]);
    expect(values.suspectedMedicines).toHaveLength(1);
    expect(values.suspectedMedicines[0]).toMatchObject({
      id: "a",
      dose: "1 tab",
      frequency: "TDS",
      batchLot: "PX2201",
      unknownFields: [],
    });
  });
  it("stay two when they contradict each other, or when one treated the reaction", () => {
    const strengths = form({
      suspectedMedicines: [suspected({ name: "Telma 40 mg" }), suspected({ name: "Telma 80 mg" })],
    });
    expect(merge(strengths)).toEqual([]);
    const batches = form({
      suspectedMedicines: [
        suspected({ name: "Crocin", batchLot: "A1234" }),
        suspected({ name: "Crocin", batchLot: "B9876" }),
      ],
    });
    expect(merge(batches)).toEqual([]);
    const treated = form({
      suspectedMedicines: [suspected({ name: "Crocin" })],
      concomitantProducts: [other({ name: "Crocin", usedToTreatReaction: true })],
    });
    expect(merge(treated)).toEqual([]);
  });
  it("become one when the reporter says they are, and what is not kept is told", () => {
    const values = form({
      suspectedMedicines: [suspected({ name: "Crocin", dose: "1 tab" }), suspected({ name: "Crocin", dose: "2 tabs" })],
    });
    expect(merge(values, true)).toMatchObject([{ lost: [{ field: "dose", value: "2 tabs" }] }]);
    expect(values.suspectedMedicines).toHaveLength(1);
  });
});

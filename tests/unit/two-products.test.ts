import { describe, expect, it } from "vitest";
import { packSaid } from "@/lib/domain/chat-answers";
import { choosePack, groupPacks, packsLeft, type MedicineReading } from "@/lib/domain/pack-groups";
import { packChoices } from "@/lib/domain/report-chat";

// Two packs of one medicine that are two products: "Dolo 500" and "Dolo 650" can carry one batch number, but not be one
// pack.
const shows = (documentId: string, details: Partial<MedicineReading>): MedicineReading => ({
  key: "m",
  documentId,
  documentName: `${documentId}.jpg`,
  page: 1,
  pack: true,
  ...details,
});
const LOT = { batch: "AB12345", expiry: "2029-05" };
const a = shows("a", { name: "Dolo 500", ...LOT });
const b = shows("b", { name: "Dolo 650", ...LOT });
const orders = <T>(all: T[]): T[][] =>
  all.length < 2
    ? [all]
    : all.flatMap((one, i) => orders(all.filter((_, at) => at !== i)).map((rest) => [one, ...rest]));
/** Each pack as "product: its photos", in one order, whatever the order of the photos was. */
const grouped = (readings: MedicineReading[]) =>
  groupPacks(readings)
    .map((p) => `${p.product ?? "-"}: ${p.photos.map((photo) => photo.split(":")[0]).sort()}`)
    .sort();

describe("photos of two products on one batch number", () => {
  it.each([
    ["two clear names", [a, b], ["Dolo 500: a", "Dolo 650: b"]],
    [
      "a third photo of one",
      [a, b, shows("c", { name: "Dolo 650 tablet", ...LOT })],
      ["Dolo 500: a", "Dolo 650 tablet: b,c"],
    ],
    ["a name that fits both", [a, b, shows("c", { name: "Dolo", ...LOT })], ["Dolo 500: a,c", "Dolo 650: b,c"]],
    ["a back without a name", [a, b, shows("c", LOT)], ["Dolo 500: a,c", "Dolo 650: b,c"]],
    [
      "a back of one maker",
      [
        shows("a", { ...a, manufacturer: "Aurora", documentId: "a" }),
        shows("b", { ...b, manufacturer: "Delta", documentId: "b" }),
        shows("c", { ...LOT, manufacturer: "Delta" }),
      ],
      ["Dolo 500: a", "Dolo 650: b,c"],
    ],
    ["a digit that was hard to read", [a, shows("c", { name: "Dolo 600", uncertain: true, ...LOT })], ["-: a,c"]],
    [
      "another strength, hard to read",
      [a, shows("c", { name: "Dolo 1000", uncertain: true, ...LOT })],
      ["Dolo 1000: c", "Dolo 500: a"],
    ],
    [
      "fronts alone",
      [shows("a", { name: "Dolo 500" }), shows("b", { name: "Dolo 650" })],
      ["Dolo 500: a", "Dolo 650: b"],
    ],
    [
      "a back that may be of either front",
      [shows("a", { name: "Dolo 500" }), shows("b", { name: "Dolo 650" }), shows("c", LOT)],
      ["-: c", "Dolo 500: a", "Dolo 650: b"],
    ],
    [
      "a back that the reporter placed",
      [shows("a", { name: "Dolo 500" }), shows("b", { name: "Dolo 650" }), shows("c", { ...LOT, saidOf: "Dolo 650" })],
      ["Dolo 500: a", "Dolo 650: b,c"],
    ],
    ["one name written in two ways", [a, shows("c", { name: "Dolo 500 mg tablet", ...LOT })], ["-: a,c"]],
  ])("%s, in every order", (_, readings, packs) => {
    for (const order of orders(readings)) expect(grouped(order)).toEqual(packs);
  });
});

describe("which of the packs was taken", () => {
  const packs = groupPacks([a, b]);
  const taken = (current: Parameters<typeof choosePack>[1], some = packs) => choosePack(some, current, packs)?.product;

  it("is told by a name, not by the batch number that both have", () => {
    expect(packsLeft(packs, { names: [] })).toHaveLength(2);
    expect(packsLeft(packs, { names: ["Dolo"] })).toHaveLength(2);
    expect(packsLeft(packs, { names: [], batch: "ab 12345" })).toHaveLength(2);
    expect(packsLeft(packs, { names: ["Dolo", "Dolo 650 mg"] }).map((p) => p.product)).toEqual(["Dolo 650"]);
    expect(packsLeft(packs, { names: [], batch: "ZZ99999" })).toEqual([]);
    // A date of no pack with that number contradicts it: the number still says which pack it is.
    expect(packsLeft(packs, { names: [], batch: "ab 12345", expiry: "2039-01" })).toHaveLength(2);
  });
  it("is not told by a name that may leave the XR out", () => {
    const two = groupPacks([
      shows("a", { name: "Metformin 500 mg tablet", ...LOT }),
      shows("b", { name: "Metformin XR 500 mg tablet", ...LOT }),
    ]);
    const left = (name: string) => packsLeft(two, { names: [name] }).map((p) => p.product);
    expect(left("")).toHaveLength(2);
    expect(left("Metformin")).toHaveLength(2);
    expect(left("Tab. Metformin 500")).toHaveLength(2);
    expect(left("Metformin XR")).toEqual(["Metformin XR 500 mg tablet"]);
    expect(left("metformin 500mg Tablet")).toEqual(["Metformin 500 mg tablet"]);
  });
  it("is told by the batch number when each has its own", () => {
    const two = groupPacks([a, shows("b", { ...b, documentId: "b", batch: "CD67890" })]);
    expect(packsLeft(two, { names: [], batch: "CD67890" }).map((p) => p.product)).toEqual(["Dolo 650"]);
  });
  it("is the one of the name, also when the report holds the details of the other", () => {
    const two = groupPacks([a, shows("b", { ...b, documentId: "b", batch: "CD67890", expiry: "2030-01" })]);
    const held = { batch: "AB12345", expiry: "2029-05" };
    expect(choosePack(two, held)?.product).toBe("Dolo 500");
    expect(choosePack(two, { ...held, names: ["Dolo 650"] })?.product).toBe("Dolo 650");
    expect(choosePack(packsLeft(two, { names: ["Dolo 650"] }), held, two)?.product).toBe("Dolo 650");
    // What the reporter typed is on neither pack: it is of none of them.
    expect(choosePack(two, { batch: "ZZ99999", expiry: "", names: ["Dolo 650"] })).toBeNull();
  });
  it("is the one in the report until something tells", () => {
    expect(taken({ batch: "AB12345", expiry: "", names: ["Dolo 650"] })).toBe("Dolo 650");
    expect(taken({ batch: "AB12345", expiry: "", names: ["Dolo 500"] })).toBe("Dolo 500");
  });
});

describe("the choices of the question", () => {
  const keysOf = (...readings: MedicineReading[]) => packChoices(groupPacks(readings));

  it("are the names when the batch number is the same, and choosing one fills in its name", () => {
    expect(keysOf(a, b)).toEqual({
      options: {
        "Dolo 500": "Dolo 500, batch AB12345, expiry May 2029",
        "Dolo 650": "Dolo 650, batch AB12345, expiry May 2029",
      },
      fills: {
        "Dolo 500": { name: "Dolo 500", batchLot: "AB12345", expiryDate: "2029-05" },
        "Dolo 650": { name: "Dolo 650", batchLot: "AB12345", expiryDate: "2029-05" },
      },
    });
  });
  it("are the batch numbers when those differ", () => {
    const { options, fills } = keysOf(a, shows("b", { ...b, documentId: "b", batch: "CD67890" }));
    expect(Object.keys(options)).toEqual(["AB12345", "CD67890"]);
    expect(fills.CD67890).not.toHaveProperty("name");
  });
  it("stay apart for three packs of which two share a batch and two share a name", () => {
    const { options, fills } = keysOf(a, b, shows("c", { name: "Dolo 650", batch: "CD67890", expiry: "2029-05" }));
    expect(new Set(Object.keys(options)).size).toBe(3);
    expect(new Set(Object.values(fills).map((f) => JSON.stringify(f))).size).toBe(3);
  });
});

describe("a pack named in a few words", () => {
  const labels = [
    "Testora 250 mg tablet, batch AB12345, expiry May 2029",
    "Testora 500 mg capsule, batch AB12345, expiry May 2029",
  ];
  it.each([
    ["500", 1],
    ["500 mg", 1],
    ["the 250 one", 0],
    ["it was the capsule", 1],
    ["He took the 250mg tablet", 0],
    ["Testora", null],
    ["AB12345", null],
    ["not the 500", null],
    ["500 or 250", null],
    ["500 mg?", null],
    ["500 mg tablet", null],
    ["650", null],
    ["yes", null],
    ["", null],
  ])("“%s” is choice %s", (said, choice) => expect(packSaid(said, labels)).toBe(choice));
});

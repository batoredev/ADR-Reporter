import { describe, expect, it } from "vitest";
import {
  brandOnPacks,
  choosePack,
  groupPacks,
  joinByBatch,
  labelsOfBox,
  looksAlike,
  mergeDuplicateRows,
  packsNamed,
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
  describe("in whatever order they were added", () => {
    const orders = <T>(all: T[]): T[][] =>
      all.length < 2 ? [all] : all.flatMap((x, i) => orders(all.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));
    it("makes no second pack of a photo that repeats the misread batch number without the expiry", () => {
      const three = [
        shows({ batch: "NND0361A", expiry: "2027-10" }),
        shows({ batch: "HND0361A" }),
        shows({ batch: "HND0361A", expiry: "2027-10" }),
      ];
      for (const order of orders(three))
        expect(groupPacks(order)).toMatchObject([{ batch: "HND0361A", alternative: "NND0361A", expiry: "2027-10" }]);
    });
    it("takes the batch number most photos show, and still keeps the other reading", () => {
      const three = [
        shows({ batch: "NND0361A", expiry: "2027-10" }),
        shows({ batch: "HND0361A", expiry: "2027-10" }),
        shows({ batch: "NND0361A", expiry: "2027-10" }),
      ];
      for (const order of orders(three))
        expect(groupPacks(order)).toMatchObject([{ batch: "NND0361A", alternative: "HND0361A" }]);
    });
    it("takes a clear reading over any number of unclear ones", () => {
      const three = [
        shows({ batch: "NND0361A", expiry: "2027-10", batchUncertain: true }),
        shows({ batch: "NND0361A", expiry: "2027-10", batchUncertain: true }),
        shows({ batch: "HND0361A", expiry: "2027-10" }),
      ];
      for (const order of orders(three)) {
        expect(groupPacks(order)).toMatchObject([{ batch: "HND0361A" }]);
        expect(groupPacks(order)[0].alternative).toBeUndefined();
      }
    });
    it("keeps three batch numbers in a row as three packs: no reading of one is lost", () => {
      const three = ["AX001", "AX002", "AX003"].map((batch) => shows({ batch, expiry: "2027-10" }));
      for (const order of orders(three)) {
        const packs = groupPacks(order);
        expect(packs.map((p) => p.batch).sort()).toEqual(["AX001", "AX002", "AX003"]);
        expect(packs.every((p) => !p.alternative && p.photos.length === 1)).toBe(true);
      }
      // AX001 and AX013 are two characters apart, each one from AX003.
      const chain = ["AX001", "AX003", "AX013"].map((batch) => shows({ batch, expiry: "2027-10" }));
      for (const order of orders(chain)) expect(groupPacks(order)).toHaveLength(3);
    });
    it("gives an unclear reading that fits two clear packs to neither", () => {
      const all = [
        shows({ batch: "AX001", expiry: "2027-10" }),
        shows({ batch: "AX022", expiry: "2027-10" }),
        shows({ batch: "AX002", expiry: "2027-10", batchUncertain: true }),
      ];
      all.push(shows({ batch: "AX021", expiry: "2028-01" }));
      for (const order of orders(all))
        expect(
          groupPacks(order)
            .map((p) => p.batch)
            .sort(),
        ).toEqual(["AX001", "AX002", "AX021", "AX022"]);
    });
    it("keeps two batch numbers one character apart as two packs when their makers differ", () => {
      const cipla = shows({ batch: "AX4417", expiry: "2027-10", manufacturer: "Cipla" });
      const sun = shows({ batch: "AX4418", expiry: "2027-10", manufacturer: "Sun Pharma" });
      const own = [
        ["AX4417", "Cipla"],
        ["AX4418", "Sun Pharma"],
      ];
      // Also when one number was hard to read: its maker was not.
      for (const all of [
        [cipla, sun],
        [cipla, { ...sun, batchUncertain: true }],
        [
          { ...cipla, batchUncertain: true },
          { ...sun, batchUncertain: true },
        ],
      ])
        for (const order of orders(all)) {
          const packs = groupPacks(order);
          expect(packs.map((p) => [p.batch, p.manufacturer]).sort()).toEqual(own);
          expect(packs.every((p) => !p.alternative && p.photos.length === 1)).toBe(true);
        }
    });
    it("gives neither of two makers to a pack that shows none", () => {
      const all = [
        shows({ batch: "AX4417", expiry: "2027-10" }),
        shows({ batch: "AX4418", expiry: "2027-10", manufacturer: "Cipla", batchUncertain: true }),
        shows({ batch: "AX4419", expiry: "2027-10", manufacturer: "Sun Pharma", batchUncertain: true }),
      ];
      for (const order of orders(all))
        expect(
          groupPacks(order)
            .map((p) => [p.batch, p.manufacturer])
            .sort(),
        ).toEqual([
          ["AX4417", undefined],
          ["AX4418", "Cipla"],
          ["AX4419", "Sun Pharma"],
        ]);
    });
    it.each([
      ["Cipla", "CIPLA LTD."],
      ["Sun Pharma", "Sun Pharmaceutical Industries Limited"],
      ["Dr. Reddy's", "Dr Reddys Laboratories Ltd"],
      ["Mankind", "Mfd. by Akums Drugs for Mankind Pharma"],
      ["Copmed", "Copned Pharmaceuticals Pvt. Ltd."],
      ["Cipla", undefined],
      ["Cipla", "Pvt. Ltd."],
    ])("still takes one character read two ways as one pack of %s and %s", (one, two) => {
      const both = [
        shows({ batch: "NND0361A", expiry: "2027-10", manufacturer: one }),
        shows({ batch: "HND0361A", expiry: "2027-10", manufacturer: two }),
      ];
      for (const order of orders(both)) {
        expect(groupPacks(order)).toHaveLength(1);
        expect(groupPacks(order)[0].alternative).toBeTruthy();
      }
    });
    it("is not changed by the same photo added twice", () => {
      const front = shows({ name: "Flutifer", expiry: "2027-10" });
      const strip = shows({ name: "Flutifer", batch: "NND0361A", expiry: "2027-10" });
      const other = shows({ name: "Flutifer", batch: "GKH1585A", expiry: "2028-02" });
      for (const order of orders([front, strip, other, { ...strip, documentId: "again" }])) {
        const packs = groupPacks(order);
        expect(packs.map((p) => [p.batch, p.expiry]).sort()).toEqual([
          ["GKH1585A", "2028-02"],
          ["NND0361A", "2027-10"],
        ]);
      }
    });
  });
});

describe("one batch number with two expiry dates", () => {
  const box = (expiry: string | undefined, more: Partial<MedicineReading> = {}) =>
    shows({ name: "Amoxicillin 500 mg capsule", batch: "AX10001", manufacturer: "Nimbus Pharma", expiry, ...more });
  const dates = (readings: MedicineReading[]) =>
    groupPacks(readings).map((p) => [p.batch, ...[p.expiry, ...(p.otherExpiries ?? [])].sort()]);

  it("is one pack that keeps both dates, whichever photo was added first", () => {
    const [aug, sep] = [box("2027-08"), box("2027-09")];
    expect(dates([aug, sep])).toEqual([["AX10001", "2027-08", "2027-09"]]);
    expect(dates([sep, aug])).toEqual([["AX10001", "2027-08", "2027-09"]]);
    expect(groupPacks([aug, sep])[0].photos).toHaveLength(2);
    // Three photos may show three dates: none is lost.
    expect(dates([sep, box("2028-08"), aug])).toEqual([["AX10001", "2027-08", "2027-09", "2028-08"]]);
  });
  it("has no second date when the photos agree, or one of them shows none", () => {
    for (const other of ["2027-08", "2027-08-31", undefined]) {
      expect(groupPacks([box("2027-08"), box(other)])).toHaveLength(1);
      expect(groupPacks([box("2027-08"), box(other)])[0]).not.toHaveProperty("otherExpiries");
      expect(groupPacks([box(other), box("2027-08")])[0]).not.toHaveProperty("otherExpiries");
    }
  });
  it("is settled by a clear photo when the other date was hard to read", () => {
    const [clear, unclear] = [box("2027-09"), box("2027-08", { expiryUncertain: true })];
    for (const order of [
      [clear, unclear],
      [unclear, clear],
    ]) {
      expect(groupPacks(order)).toMatchObject([{ batch: "AX10001", expiry: "2027-09" }]);
      expect(groupPacks(order)[0]).not.toHaveProperty("otherExpiries");
    }
    // Both hard to read: nobody but the reporter knows.
    expect(dates([unclear, box("2027-09", { expiryUncertain: true })])).toEqual([["AX10001", "2027-08", "2027-09"]]);
  });
  it("gives the date most photos show first, and still keeps the other", () => {
    const three = [box("2027-08"), box("2027-09"), box("2027-09")];
    for (const order of [three, [...three].reverse(), [three[1], three[0], three[2]]])
      expect(groupPacks(order)).toMatchObject([{ expiry: "2027-09", otherExpiries: ["2027-08"] }]);
  });
  it("takes a photo without a batch number that shows either date as this pack", () => {
    for (const expiry of ["2027-08", "2027-09"]) {
      const packs = groupPacks([box("2027-08"), box("2027-09"), box(expiry, { batch: undefined })]);
      expect(packs).toHaveLength(1);
      expect(packs[0].photos).toHaveLength(3);
    }
    // A third date is another pack.
    expect(groupPacks([box("2027-08"), box("2027-09"), box("2029-01", { batch: undefined })])).toHaveLength(2);
  });
  it("still sees a batch number misread by one character, on a photo with either date", () => {
    const [aug, sep, slip] = [box("2027-08"), box("2027-09"), box("2027-09", { batch: "AX10002" })];
    for (const order of [
      [aug, sep, slip],
      [sep, slip, aug],
      [slip, aug, sep],
    ]) {
      const [pack, ...more] = groupPacks(order);
      expect(more).toEqual([]);
      expect([pack.batch, pack.alternative].sort()).toEqual(["AX10001", "AX10002"]);
      expect([pack.expiry, ...(pack.otherExpiries ?? [])].sort()).toEqual(["2027-08", "2027-09"]);
    }
  });
  it("is still the pack in the report when only its other date stands there", () => {
    const packs = groupPacks([box("2027-08"), box("2027-09")]);
    expect(choosePack(packs, { batch: "", expiry: "2027-09" })).toBe(packs[0]);
    expect(choosePack(packs, { batch: "", expiry: "2027-08" })).toBe(packs[0]);
    expect(choosePack(packs, { batch: "", expiry: "2030-01" })).toBeNull();
  });
});

describe("what the photos of one batch say differently", () => {
  const orders = <T>(all: T[]): T[][] =>
    all.length < 2 ? [all] : all.flatMap((x, i) => orders(all.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));
  const box = (more: Partial<MedicineReading>) => shows({ name: "Testora 500 mg tablet", batch: "AX10001", ...more });
  // "~" is print that was hard to read.
  const dated = (raw: string) => box({ expiry: raw.replace("~", ""), expiryUncertain: raw.startsWith("~") });

  it.each([
    [
      ["2028-09", "2028-11", "2028-12"],
      ["2028-09", "2028-11", "2028-12"],
    ],
    [
      ["2028-09-05", "2028-09-23"],
      ["2028-09-05", "2028-09-23"],
    ],
    // The month agrees with both days, and must not hide that they differ.
    [
      ["2028-09", "2028-09-05", "2028-09-23"],
      ["2028-09-05", "2028-09-23"],
    ],
    [["2028-09", "2028-09-05"], ["2028-09-05"]],
    // A day that was hard to read is not made clear by a clear month, nor hidden by an unclear one.
    [["~2028-09-05", "2028-09"], ["2028-09"]],
    [["~2028-09", "2028-09-05"], ["2028-09-05"]],
    [["~2028-09-05", "2028-09-23"], ["2028-09-23"]],
    [["~2028-08", "2028-09"], ["2028-09"]],
    [["~2028-09-05", "~2028-09"], ["2028-09-05"]],
    [
      ["~2028-09-05", "2028-09-05", "2028-09-23"],
      ["2028-09-05", "2028-09-23"],
    ],
  ])("keeps of the dates %j: %j, in every order", (seen, wanted) => {
    for (const order of orders(seen.map(dated))) {
      const [pack, ...more] = groupPacks(order);
      expect(more).toEqual([]);
      expect([pack.expiry, ...(pack.otherExpiries ?? [])].sort()).toEqual(wanted);
    }
  });
  it("finds the pack by the month in the report when a photo shows the day", () => {
    const packs = groupPacks([
      shows({ name: "Testora", expiry: "2028-09" }),
      shows({ name: "Testora", expiry: "2028-09-05" }),
      shows({ name: "Testora", expiry: "2029-01" }),
    ]);
    expect(choosePack(packs, { batch: "", expiry: "2028-09" })?.expiry).toBe("2028-09-05");
    // The very date comes before one that only agrees with it.
    const days = groupPacks([dated("2028-09-05"), shows({ batch: "BY20002", expiry: "2028-09" })]);
    expect(choosePack(days, { batch: "", expiry: "2028-09" })?.batch).toBe("BY20002");
  });
  it.each([
    [
      ["Delta Pharma", "Aurora Labs"],
      ["Aurora Labs", "Delta Pharma"],
    ],
    [
      ["Delta Pharma", "Aurora Labs", "Nimbus Remedies"],
      ["Aurora Labs", "Delta Pharma", "Nimbus Remedies"],
    ],
    [["Delta Pharma", "Delta Pharma"], ["Delta Pharma"]],
    // A name that says nothing joins nobody.
    [
      ["Delta Pharma", "Pvt. Ltd.", "Aurora Labs"],
      ["Aurora Labs", "Delta Pharma"],
    ],
    [["Pvt. Ltd."], ["Pvt. Ltd."]],
  ])("is one pack that keeps the makers %j: %j, in every order", (seen, wanted) => {
    for (const order of orders(seen.map((manufacturer) => box({ manufacturer, expiry: "2028-09" })))) {
      const [pack, ...more] = groupPacks(order);
      expect(more).toEqual([]);
      expect([pack.manufacturer, ...(pack.otherManufacturers ?? [])].sort()).toEqual(wanted);
    }
  });
  it("gives the maker most photos show first", () => {
    const makers = ["Aurora Labs", "Delta Pharma", "Delta Pharma Ltd."].map((manufacturer) => box({ manufacturer }));
    for (const order of orders(makers)) {
      const [pack] = groupPacks(order);
      expect(pack.manufacturer).toMatch(/^Delta Pharma/);
      expect(pack.otherManufacturers).toEqual(["Aurora Labs"]);
    }
  });
  it("has one maker when one photo names the two companies the others name singly", () => {
    const makers = ["Mankind", "Akums", "Mfd. by Akums Drugs for Mankind Pharma"];
    for (const order of orders(makers.map((manufacturer) => box({ manufacturer }))))
      expect(groupPacks(order)[0]).not.toHaveProperty("otherManufacturers");
  });
});

describe("packs of two products, whatever photo comes first", () => {
  const orders = <T>(all: T[]): T[][] =>
    all.length ? all.flatMap((x, i) => orders(all.filter((_, j) => j !== i)).map((rest) => [x, ...rest])) : [[]];
  const told = (readings: MedicineReading[]) =>
    groupPacks(readings)
      .map((p) =>
        [
          p.product ?? "?",
          [p.batch, p.alternative].filter(Boolean).sort().join(" or ") || "-",
          p.expiry ?? "-",
          p.manufacturer ?? "-",
        ].join(" | "),
      )
      .sort();

  it.each<[string, Partial<MedicineReading>[], string[]]>([
    [
      "a back with the date of one front is not of the other",
      [{ name: "Dolo 650", expiry: "2029-05" }, { name: "Dolo 500", batch: "AB12345" }, { expiry: "2029-05" }],
      ["Dolo 500 | AB12345 | - | -", "Dolo 650 | - | 2029-05 | -"],
    ],
    [
      "a maker that fits both tells nothing",
      [{ name: "Dolo 650", batch: "AB12345" }, { name: "Dolo 500" }, { name: "Dolo", manufacturer: "Micro Labs" }],
      ["Dolo 500 | - | - | -", "Dolo 650 | AB12345 | - | -"],
    ],
    [
      "a front that fits two backs is still there",
      [
        { name: "Dolo 650", expiry: "2029-05" },
        { batch: "AB12345", expiry: "2029-05" },
        { name: "Dolo", batch: "CD67890", expiry: "2029-05" },
        { name: "Dolo 500", expiry: "2028-01" },
      ],
      [
        "? | AB12345 | 2029-05 | -",
        "? | CD67890 | 2029-05 | -",
        "Dolo 500 | - | 2028-01 | -",
        "Dolo 650 | - | 2029-05 | -",
      ],
    ],
    [
      "a batch number read one digit off keeps the product it was joined with",
      [
        { name: "Dolo 500", batch: "AB12345", expiry: "2028-01" },
        { name: "Dolo", batch: "AB12346", expiry: "2028-01" },
        { name: "Dolo 650", batch: "CD67890", expiry: "2028-01" },
      ],
      ["Dolo 500 | AB12345 or AB12346 | 2028-01 | -", "Dolo 650 | CD67890 | 2028-01 | -"],
    ],
    [
      "a back that may be a misread one of the first or the own one of the second is of neither",
      [
        { batch: "AB12346", expiry: "2028-01" },
        { name: "Dolo 500", batch: "AB12345", expiry: "2028-01" },
        { name: "Dolo 650", expiry: "2028-01" },
      ],
      ["? | AB12346 | 2028-01 | -", "Dolo 500 | AB12345 | 2028-01 | -", "Dolo 650 | - | 2028-01 | -"],
    ],
    [
      "two dates that could both be of one front are of neither",
      [
        { name: "Dolo 500", manufacturer: "Micro Labs" },
        { name: "Dolo 650", manufacturer: "Cipla" },
        { expiry: "2029-05", manufacturer: "Micro Labs" },
        { expiry: "2028-01", manufacturer: "Micro Labs" },
      ],
      [
        "? | - | 2028-01 | Micro Labs",
        "? | - | 2029-05 | Micro Labs",
        "Dolo 500 | - | - | Micro Labs",
        "Dolo 650 | - | - | Cipla",
      ],
    ],
    [
      "nor of one batch",
      [
        { name: "Dolo 500", batch: "AB12346" },
        { name: "Dolo 650", batch: "CD67890", manufacturer: "Micro Labs" },
        { expiry: "2029-05", manufacturer: "Cipla" },
        { expiry: "2028-01", manufacturer: "Cipla" },
      ],
      [
        "? | - | 2028-01 | Cipla",
        "? | - | 2029-05 | Cipla",
        "Dolo 500 | AB12346 | - | -",
        "Dolo 650 | CD67890 | - | Micro Labs",
      ],
    ],
    [
      "a bare front goes to the pack of its product, not to a back that does not say whose it is",
      [
        { batch: "AB12345", expiry: "2029-05" },
        { name: "Dolo 650", expiry: "2028-01" },
        { name: "Dolo 500" },
        { name: "Dolo 500", expiry: "2028-01" },
      ],
      ["? | AB12345 | 2029-05 | -", "Dolo 500 | - | 2028-01 | -", "Dolo 650 | - | 2028-01 | -"],
    ],
    [
      "a maker that only one front leaves room for is of that one, the other maker of the other",
      [
        { manufacturer: "Micro Labs" },
        { manufacturer: "Cipla" },
        { name: "Dolo 500", expiry: "2028-01" },
        { name: "Dolo 650", expiry: "2029-05", manufacturer: "Micro Labs" },
      ],
      ["Dolo 500 | - | 2028-01 | Cipla", "Dolo 650 | - | 2029-05 | Micro Labs"],
    ],
  ])("%s", (_, photos, expected) => {
    const results = new Set(orders(photos).map((order) => told(order.map((p) => shows(p))).join("\n")));
    expect([...results]).toEqual([expected.join("\n")]);
  });
});

describe("packs of one brand name with different active ingredients", () => {
  const north = { name: "Zorvix 10", composition: "Amitriptyline 10 mg", batch: "AM22222", manufacturer: "North Labs" };
  const south = { name: "Zorvix 10", composition: "Nortriptyline 10 mg", expiry: "2028-02" };
  const each = (readings: Partial<MedicineReading>[]) =>
    groupPacks(readings.map(shows))
      .map((p) => [p.batch, p.expiry, p.manufacturer])
      .sort();
  it("are two, also when one shows no batch number", () => {
    const two = [
      ["AM22222", undefined, "North Labs"],
      [undefined, "2028-02", undefined],
    ].sort();
    expect(each([north, south])).toEqual(two);
    expect(each([south, north])).toEqual(two);
  });
  it.each([
    ["misread", { composition: "Amitriptylne 10 mg" }],
    ["not in the photo", { composition: undefined }],
    ["hard to read", { compositionUncertain: true }],
    // Two photos of one batch are of one pack: one of the labels was read wrongly.
    ["read as another one on the same batch", { batch: "am-22222" }],
  ])("are one when the label is %s", (_what, details) => {
    expect(each([north, { ...south, ...details }])).toEqual([["AM22222", "2028-02", "North Labs"]]);
    expect(each([{ ...south, ...details }, north])).toHaveLength(1);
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

  describe("with a side that only says what is in it", () => {
    const contents = "Paracetamol Tablets IP 500 mg";
    const both = <T>(a: T, b: T) => [
      [a, b],
      [b, a],
    ];
    it("is the brand on the front, whichever photo came first", () => {
      const front = shows({ name: "Calpol 500", composition: contents });
      const back = shows({ name: contents, batch: "PK77001", expiry: "2027-08" });
      for (const readings of both(front, back)) {
        const packs = groupPacks(readings);
        expect(packs).toHaveLength(1);
        expect(brandOnPacks(readings, packs[0])).toEqual({ brand: "Calpol 500", several: false });
      }
    });
    it("stays the name of a pack that has a batch of its own", () => {
      const calpol = shows({ name: "Calpol 500", composition: contents, batch: "CL50001", expiry: "2027-08" });
      const generic = shows({ name: contents, batch: "GN60002", expiry: "2028-01" });
      for (const readings of both(calpol, generic)) {
        const packs = groupPacks(readings);
        expect(packs).toHaveLength(2);
        const name = (batch: string) =>
          brandOnPacks(
            readings,
            packs.find((p) => p.batch === batch)!,
          ).brand;
        expect(name("GN60002")).toBe(contents);
        expect(name("CL50001")).toBe("Calpol 500");
      }
    });
  });
});

describe("the packs of the product that was named", () => {
  const contents = "Telmisartan Tablets IP 40 mg";
  const packs = groupPacks([
    shows({ name: "Velpran 40", composition: contents, batch: "VP20002" }),
    shows({ name: "Zorvix 40", composition: contents, batch: "ZX30003" }),
  ]);
  it.each(["Zorvix 40", "Zorvix 40 mg", "Zorvix 40 tablets", "Zorvix 40 (Telmisartan 40 mg)"])(
    "are not those of another brand with the same contents: %s",
    (name) => {
      expect(packsNamed(packs, [name]).map((p) => p.batch)).toEqual(["ZX30003"]);
    },
  );
  it("are all of them for a name that does not tell the brand", () => {
    expect(packsNamed(packs, ["Telmisartan 40 mg"])).toEqual(packs);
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
  describe("with one batch number on both packs", () => {
    const lot = (name: string, more: Partial<MedicineReading> = {}) =>
      shows({ name, batch: "AB12345", expiry: "2029-05", ...more });
    const both = (a: MedicineReading, b: MedicineReading, prescribed: string[] = []) => [
      joinByBatch([a, b], prescribed),
      joinByBatch([b, a], prescribed),
    ];
    it.each([
      ["Testora 250 mg tablet", "Bexavion 250 mg tablet"],
      ["Testora 250 mg tablet", "Amoxicillin 500 mg capsule"],
      ["Zorvix", "Amoxicillin"],
      // Alike, but of two strengths or forms: a misread name does not change these.
      ["Flutiler 250 mg tablet", "Flutifer 500 mg tablet"],
      ["Flutiler 250 mg tablet", "Flutifer 250 mg syrup"],
    ])("asks about %s and %s, and joins nothing by itself", (a, b) => {
      for (const { join, ask } of both(lot(a), lot(b))) {
        expect(join).toEqual([]);
        expect(ask.map((pair) => [...pair].sort())).toEqual([[a, b].sort()]);
      }
    });
    it("asks when a name almost alike stands beside another maker", () => {
      const [a, b] = [lot("Flutiler", { manufacturer: "Aurora" }), lot("Flutifer", { manufacturer: "Delta" })];
      for (const { join, ask } of both(a, b)) {
        expect(join).toEqual([]);
        expect(ask).toHaveLength(1);
      }
    });
    it("joins a misread name, whichever photo was added first", () => {
      const [a, b] = [lot("Flutiler", { manufacturer: "Sava" }), lot("Flutifer", { manufacturer: "Sava Healthcare" })];
      for (const { join, ask } of both(a, b, ["Flutifer Nasal spray"])) {
        expect(join).toEqual([["Flutiler", "Flutifer"]]);
        expect(ask).toEqual([]);
      }
    });
    it("joins a brand with the medicine its own pack says it contains", () => {
      const front = lot("Zorvix", { composition: "Amoxicillin Capsules IP 500 mg" });
      for (const { join, ask } of both(front, lot("Amoxicillin 500 mg"))) {
        expect(join).toHaveLength(1);
        expect([...join[0]].sort()).toEqual(["Amoxicillin 500 mg", "Zorvix"]);
        expect(ask).toEqual([]);
      }
      // Of another strength it is not that pack.
      for (const { join, ask } of both(front, lot("Amoxicillin 250 mg"))) {
        expect(join).toEqual([]);
        expect(ask).toHaveLength(1);
      }
    });
    it("joins a name that was hard to read, unless something else on the pack speaks against it", () => {
      const blurred = (name: string, more: Partial<MedicineReading> = {}) => lot(name, { uncertain: true, ...more });
      for (const { join, ask } of both(lot("Flutifer", { manufacturer: "Sava" }), blurred("Plutilor"))) {
        expect(join).toEqual([["Plutilor", "Flutifer"]]);
        expect(ask).toEqual([]);
      }
      for (const [clear, unclear] of [
        [lot("Testora 250 mg tablet"), blurred("Bexavion 500 mg tablet")],
        [lot("Testora 250 mg tablet"), blurred("Bexavion 250 mg syrup")],
        [lot("Testora", { manufacturer: "Aurora" }), blurred("Bexavion", { manufacturer: "Delta" })],
        // A real medicine's name, though hard to read, is no slip of an unknown one.
        [lot("Zorvix"), blurred("Amoxicillin")],
      ])
        for (const { join, ask } of both(clear, unclear)) {
          expect(join).toEqual([]);
          expect(ask).toHaveLength(1);
        }
    });
    it("asks once about two names, however many photos show them", () => {
      const photosOfBoth = [lot("Testora"), lot("Bexavion"), lot("Testora"), lot("Bexavion")];
      expect(joinByBatch(photosOfBoth, []).ask).toHaveLength(1);
    });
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

describe("what the sides of one box say is in it", () => {
  const SLOW = "Metformin Hydrochloride Prolonged-Release Tablets IP";
  const PLAIN = "Metformin Hydrochloride IP 500 mg";
  it("is the side that tells the kind, whichever side is in hand", () => {
    expect(labelsOfBox([PLAIN], [SLOW])).toEqual([SLOW]);
    expect(labelsOfBox([SLOW], [PLAIN])).toEqual([SLOW]);
    // A side with only the brand or the maker.
    expect(labelsOfBox([], [PLAIN, SLOW])).toEqual([SLOW]);
  });
  it("is the side in hand when no side tells a kind", () => {
    expect(labelsOfBox([PLAIN], ["Metformin Tablets IP"])).toEqual([PLAIN]);
    expect(labelsOfBox([], [])).toEqual([]);
  });
  it("takes nothing from a label with another ingredient or strength", () => {
    expect(labelsOfBox([PLAIN], ["Gliclazide Prolonged-Release Tablets"])).toEqual([PLAIN]);
    expect(labelsOfBox([PLAIN], ["Metformin Prolonged-Release Tablets 1000 mg"])).toEqual([PLAIN]);
  });
});

describe("two fronts without a number, where only the contents tell the strength", () => {
  const front = (composition: string, more: Partial<MedicineReading> = {}) =>
    shows({ name: "Quelmar", composition, ...more });
  const products = (...readings: MedicineReading[]) => groupPacks(readings).flatMap((p) => p.product ?? []);
  it("are two products, and a name with the strength finds the right one", () => {
    const packs = groupPacks([front("Telmisartan Tablets IP 20 mg"), front("Telmisartan Tablets IP 40 mg")]);
    expect(packs.map((p) => p.product)).toEqual([
      "Quelmar (Telmisartan Tablets IP 20 mg)",
      "Quelmar (Telmisartan Tablets IP 40 mg)",
    ]);
    expect(packsNamed(packs, ["Quelmar 40"])).toEqual([packs[1]]);
    expect(packsNamed(packs, ["Quelmar 20"])).toEqual([packs[0]]);
    expect(packsNamed(packs, ["Quelmar"])).toEqual(packs);
  });
  it("are two products when one of them has its number on the front", () => {
    const numbered = shows({ name: "Quelmar 20", composition: "Telmisartan Tablets IP 20 mg" });
    expect(products(numbered, front("Telmisartan Tablets IP 40 mg"))).toHaveLength(2);
    expect(products(numbered, front("Telmisartan Tablets IP 20 mg"))).toEqual([]);
  });
  it.each(["Quelmar B12", "Quelmar Q10 Plus", "Quelmar D3", "Quelmar 3 Plus"])(
    "are two products when the number on both is no strength: %s",
    (name) => {
      const [ten, twenty] = [10, 20].map((n) => shows({ name, composition: `Felicin Tablets ${n} mg` }));
      expect(products(ten, twenty)).toHaveLength(2);
      expect(products(twenty, ten)).toHaveLength(2);
      expect(products(ten, shows({ name, composition: "Felicin 10 mg" }))).toEqual([]);
    },
  );
  it.each<[string, MedicineReading[]]>([
    ["the same contents", [front("Telmisartan Tablets IP 20 mg"), front("Telmisartan 20 mg")]],
    [
      "one number on both fronts that one label says, and the weight of the salt on the other",
      [
        shows({ name: "Quelcal 500", composition: "Calcium 500 mg" }),
        shows({ name: "Quelcal 500", composition: "Calcium 1250 mg" }),
      ],
    ],
    ["contents hard to read", [front("Telmisartan 20 mg"), front("Telmisartan 40 mg", { compositionUncertain: true })]],
    [
      "one batch number: one of them was read wrongly",
      [front("Telmisartan 20 mg", { batch: "VDX00417" }), front("Telmisartan 40 mg", { batch: "VDX00417" })],
    ],
    [
      "a part of the contents without its amount",
      [front("Telmisartan and Amlodipine Tablets IP"), front("Telmisartan 40 mg + Amlodipine 5 mg")],
    ],
    ["no amount on one side", [front("Telmisartan 40 mg"), front("Telmisartan Tablets IP")]],
    [
      "a number on both fronts, which decides",
      [
        shows({ name: "Quelmar 20", composition: "Telmisartan 20 mg" }),
        shows({ name: "Quelmar 20", composition: "Telmisartan 200 mg" }),
      ],
    ],
  ])("are one product with %s", (_, readings) => expect(products(...readings)).toEqual([]));
});

describe("two fronts of one medicine that may be two products", () => {
  const products = (...readings: MedicineReading[]) => groupPacks(readings).flatMap((p) => p.product ?? []);
  const label = "Telmisartan Tablets IP 40 mg";
  const both = (a: Partial<MedicineReading>, b: Partial<MedicineReading>) => {
    const [x, y] = [a, b].map((r) => shows({ composition: label, ...r }));
    expect(products(y, x)).toHaveLength(products(x, y).length);
    return products(x, y);
  };
  it("are two brands with the same contents, also when no list has them", () => {
    expect(both({ name: "Velpran 40" }, { name: "Zorvix 40" })).toEqual(["Velpran 40", "Zorvix 40"]);
    expect(both({ name: "Velpran" }, { name: "Zorvix" })).toEqual(["Velpran", "Zorvix"]);
    expect(both({ name: "Telma 40" }, { name: "Zorvix 40" })).toEqual(["Telma 40", "Zorvix 40"]);
  });
  it.each<[string, Partial<MedicineReading>, Partial<MedicineReading>]>([
    ["the ingredient on the other side", { name: "Zorvix 40" }, { name: "Telmisartan 40 mg" }],
    ["the brand read with a slip", { name: "Zorvix 40" }, { name: "Zorvlx 40" }],
    ["the brand in two words", { name: "NidraTone 40" }, { name: "Nidra Tone 40" }],
    ["a word before the brand", { name: "New Zorvix 40" }, { name: "Zorvix 40" }],
    ["the maker read as the name", { name: "Zorvix 40" }, { name: "Northcross", manufacturer: "Northcross Labs" }],
    ["a name that was hard to read", { name: "Zorvix 40" }, { name: "Velpran 40", uncertain: true }],
    ["one batch number", { name: "Zorvix 40", batch: "VDX00417" }, { name: "Velpran 40", batch: "VDX00417" }],
  ])("are one product with %s", (_, a, b) => expect(both(a, b)).toEqual([]));
  it("are two products when one label has an ingredient more", () => {
    const two = "Felicin 40 mg + Samtide 5 mg";
    const three = `${two} + Norpide 10 mg`;
    expect(both({ name: "Zorvix", composition: two }, { name: "Zorvix", composition: three })).toEqual([
      `Zorvix (${two})`,
      `Zorvix (${three})`,
    ]);
    const unsure = { name: "Zorvix", composition: three, compositionUncertain: true };
    expect(both({ name: "Zorvix", composition: two }, unsure)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { readCollection } from "../../scripts/collection/sheets";
import { scorePhoto, summary, type Reading } from "../../scripts/collection/score";

const IMAGES = `case_id,filename,document_id,kind,view,challenges,notes
C001,P001_back.jpg,P001,pack,back,clear,
C001,R001_page1.jpg,R001,prescription,page 1,handwritten,fictional
`;
const HEAD =
  "filename,line_id,name_and_variant,product_strength,form,composition_verbatim,manufacturer,batch,mfg,expiry,prescription_line_verbatim,dose,route,frequency,duration,confirmed_pack_id,verification,notes\n";
const NV = "NOT_VISIBLE";
const PACK = `P001_back.jpg,L01,Example Duo,${NV},suspension,Each 5 mL contains Example A 125 mg + Example B 25 mg,Example Labs Pvt. Ltd.,0012,02/26,01/28,${NV},${NV},${NV},${NV},${NV},,single,\n`;
const RX = `R001_page1.jpg,L01,Example Duo,${NV},${NV},${NV},${NV},${NV},${NV},${NV},Example Duo 2 mL BD,2 mL,${NV},BD,${NV},P001,single,\n`;
const PARTS = `filename,line_id,ingredient_as_printed,amount_and_unit,basis_as_printed
P001_back.jpg,L01,Example A,125 mg,Each 5 mL
P001_back.jpg,L01,Example B,25 mg,Each 5 mL
`;
const files = ["P001_back.jpg", "R001_page1.jpg"];
const collection = (medicines = PACK + RX, images = IMAGES, parts = PARTS, present = files) =>
  readCollection({ images, medicines: HEAD + medicines, ingredients: parts }, present);

type Given = Record<string, string | [string, "warned"]>;
/** What the app read of one photo: one entry for each medicine. A value is certain unless "warned" is with it. */
const read = (...medicines: Given[]): Reading => ({
  medicines: medicines.map((m) =>
    Object.fromEntries(
      Object.entries(m).map(([k, v]) => [
        k,
        typeof v === "string" ? { value: v, warned: false } : { value: v[0], warned: true },
      ]),
    ),
  ),
});
const RIGHT: Given = {
  name: "Example Duo Suspension",
  composition: "Example A 125 mg + Example B 25 mg per 5 mL",
  manufacturer: "Example Labs",
  batch: "0012",
  expiry: "2028-01",
};
/** Field -> how it was marked, with "!" when it is wrong and the reporter is not warned. */
const marks = (reading: Reading, medicines?: string, photo = 0) =>
  Object.fromEntries(
    scorePhoto(collection(medicines).photos[photo], reading).items.map((i) => [
      i.field,
      i.mark + (i.silent ? "!" : ""),
    ]),
  );

describe("reading the collection sheets", () => {
  it("takes the kit's own fictional examples without a complaint", () => {
    const { photos, problems } = collection();
    expect(problems).toEqual([]);
    expect(photos.map((p) => [p.filename, p.lines.length])).toEqual([
      ["P001_back.jpg", 1],
      ["R001_page1.jpg", 1],
    ]);
    expect(photos[0].lines[0].ingredients).toHaveLength(2);
  });

  it.each([
    [
      "a photo that is not in the folder",
      collection(undefined, undefined, undefined, [files[0]]),
      /R001_page1\.jpg.*not in the folder/,
    ],
    ["a photo nobody listed", collection(undefined, undefined, undefined, [...files, "x.jpg"]), /x\.jpg.*images\.csv/],
    ["a medicine of an unknown photo", collection(PACK + RX.replace("R001_page1", "R009")), /R009\.jpg.*images\.csv/],
    ["the same line twice", collection(PACK + PACK + RX), /P001_back\.jpg L01.*twice/],
    ["a listed photo without medicines", collection(PACK), /R001_page1\.jpg.*no line/],
    ["a number Excel rewrote", collection(PACK.replace("0012", "1.2E+11") + RX), /1\.2E\+11.*Excel/],
    ["a date that is none", collection(PACK.replace("01/28", "13/28") + RX), /13\/28/],
    [
      "an ingredient of an unknown line",
      collection(undefined, undefined, PARTS.replace("L01,Example B", "L07,Example B")),
      /L07/,
    ],
  ])("names %s", (_, { problems }, words) => {
    expect(problems.join("\n")).toMatch(words);
  });

  it("does not guess when a column is missing", () => {
    expect(() =>
      readCollection({ images: IMAGES, medicines: "filename,line_id\n", ingredients: PARTS }, files),
    ).toThrow(/medicines\.csv.*name_and_variant/);
  });
});

describe("scoring one photo", () => {
  it("marks a perfect reading right in every field", () => {
    expect(marks(read(RIGHT))).toEqual({
      ...{ name: "right", form: "right", composition: "right", manufacturer: "right", batch: "right", expiry: "right" },
    });
  });

  it.each<[string, Given, string, string]>([
    ["a wrong batch shown as certain", { batch: "0072" }, "batch", "wrong!"],
    ["a wrong batch with a warning", { batch: ["0072", "warned"] }, "batch", "wrong"],
    ["a batch without its leading zeros", { batch: "12" }, "batch", "wrong!"],
    ["a right batch with a warning", { batch: ["0012", "warned"] }, "batch", "right"],
    ["the manufacturing date as the expiry", { expiry: "2026-02" }, "expiry", "wrong!"],
    ["an expiry with a day in the right month", { expiry: "2028-01-31" }, "expiry", "right"],
    ["a missing strength in a combination", { composition: "Example A 125 mg + Example B" }, "composition", "wrong!"],
    ["a strength ten times too high", { composition: "Example A 1250 mg + Example B 25 mg" }, "composition", "wrong!"],
    ["another brand", { name: "Example Trio Suspension" }, "name", "wrong!"],
    ["a variant left out", { name: "Example Suspension" }, "name", "wrong!"],
    ["another form", { name: "Example Duo Tablet" }, "form", "wrong!"],
    ["a dose nobody printed", { dose: "5 ml" }, "dose", "invented!"],
    ["a strength nobody printed", { name: "Example Duo 250 mg Suspension" }, "strength", "invented!"],
  ])("%s", (_, change, field, mark) => {
    expect(marks(read({ ...RIGHT, ...change }))[field]).toBe(mark);
  });

  it.each<[string, [string, string][], string, string]>([
    [
      "amounts in a volume",
      [
        ["Thyme extract", "0.325 gm/5ml"],
        ["Primula extract", "0.162 gm/5ml"],
      ],
      "Thyme extract 0.325 gm/5ml Primula extract 0.162 gm/5ml",
      "right",
    ],
    ["the amount in front of the name", [["Carbamide Peroxide", "5%"]], "5% Carbamide Peroxide", "right"],
    ["spaces around the stroke", [["Vitamin C", "100 mg/1 ml"]], "Vitamin C 100 mg / 1 ml", "right"],
    [
      "the salt with its own amount as well",
      [
        ["Amoxicillin", "875 mg"],
        ["Clavulanic acid", "125 mg"],
      ],
      "Amoxicillin 875 mg + Clavulanic acid 125 mg eq. to Potassium clavulanate 148.9 mg",
      "judge",
    ],
    ["words nobody wrote down", [["Hydrocortisone", "0.5%"]], "Hydrocortisone micronized 0.5%", "judge"],
    [
      "the amounts of two ingredients swapped",
      [
        ["Example A", "125 mg"],
        ["Example B", "25 mg"],
      ],
      "Example A 25 mg + Example B 125 mg",
      "wrong!",
    ],
    ["another volume", [["Example A", "125 mg/5 ml"]], "Example A 125 mg/1 ml", "wrong!"],
    ["no percentage", [["Diclofenac Sodium", "5%"]], "Diclofenac Sodium", "wrong!"],
    [
      "one ingredient of two",
      [
        ["Example A", "125 mg"],
        ["Example B", "125 mg"],
      ],
      "Example A 125 mg",
      "wrong!",
    ],
    [
      "an amount for only one of two",
      [
        ["Example A", "125 mg"],
        ["Example B", "125 mg"],
      ],
      "Example A 125 mg + Example B",
      "wrong!",
    ],
  ])("compares a composition with %s", (_, parts, composition, mark) => {
    const head = "filename,line_id,ingredient_as_printed,amount_and_unit,basis_as_printed\n";
    const sheet = head + parts.map(([name, amount]) => `P001_back.jpg,L01,${name},${amount},\n`).join("");
    const { items } = scorePhoto(collection(PACK + RX, IMAGES, sheet).photos[0], read({ composition }));
    const found = items.find((i) => i.field === "composition")!;
    expect(found.mark + (found.silent ? "!" : "")).toBe(mark);
  });

  it.each([
    ["Flagyl 500 mg", "right"],
    ["Flagyl 400 mg", "wrong!"],
    ["Flagyl", "wrong!"],
  ])("takes a strength printed with the brand as given for its one ingredient: %s", (name, mark) => {
    const sheet =
      "filename,line_id,ingredient_as_printed,amount_and_unit,basis_as_printed\nP001_back.jpg,L01,Metronidazole,500 mg,\n";
    const { photos } = collection(PACK.replace("Example Duo", "Flagyl 500 mg") + RX, IMAGES, sheet);
    const found = scorePhoto(photos[0], read({ name, composition: "Metronidazole" })).items.find(
      (i) => i.field === "composition",
    )!;
    expect(found.mark + (found.silent ? "!" : "")).toBe(mark);
  });

  it("counts what was left out as missed, never as a silent error", () => {
    expect(marks(read({ name: "Example Duo Suspension" }))).toMatchObject({ batch: "missed", composition: "missed" });
  });

  it("compares the strength in the printed name when its own column is empty", () => {
    const line = PACK.replace(`Example Duo,${NV}`, "Example Duo 50 mcg,") + RX;
    expect(marks(read({ ...RIGHT, name: "Example Duo 50 mcg Suspension" }), line).strength).toBe("right");
    expect(marks(read({ ...RIGHT, name: "Example Duo 53 mcg Suspension" }), line).strength).toBe("wrong!");
  });

  it("reads the strength from the name or from the composition", () => {
    const line = PACK.replace(`Duo,${NV}`, "Duo,250 mg");
    expect(marks(read({ ...RIGHT, name: "Example Duo 250 mg Suspension" }), line + RX).strength).toBe("right");
    expect(marks(read({ ...RIGHT, name: "Example Duo 500 mg Suspension" }), line + RX).strength).toBe("wrong!");
  });

  it.each([
    ["BD", "right"],
    ["twice daily", "right"],
    ["1-0-1", "right"],
    ["TDS", "wrong!"],
    ["every other day", "judge"],
  ])("compares how often it is taken: %s", (frequency, mark) => {
    expect(marks(read({ name: "Example Duo", dose: "2 ml", frequency }), undefined, 1).frequency).toBe(mark);
  });

  it("leaves blank and doubtful labels out of the score, and gives doubtful ones to a person", () => {
    const line = PACK.replace("0012", "UNCERTAIN").replace("01/28", "UNREADABLE").replace("Example Labs Pvt. Ltd.", "");
    const m = marks(read(RIGHT), line + RX);
    expect([m.batch, m.expiry, m.manufacturer]).toEqual(["judge", "judge", undefined]);
    expect(marks(read({ ...RIGHT, expiry: ["2028-01", "warned"] }), line + RX).expiry).toBeUndefined();
  });

  it("does not score a line two people disagree about", () => {
    expect(scorePhoto(collection(PACK.replace("single", "disputed") + RX).photos[0], read(RIGHT)).items).toEqual([]);
  });

  it("finds the medicines of a prescription in any order, and names the missing and the invented one", () => {
    const line = (id: string, name: string, dose: string) =>
      RX.replace("L01,Example Duo", `${id},${name}`).replace("Example Duo 2 mL BD,2 mL", `${name} ${dose} BD,${dose}`);
    const sheet = PACK + line("L01", "Alpha", "1 tab") + line("L02", "Beta", "2 tab") + line("L03", "Gamma", "3 tab");
    const { items } = scorePhoto(
      collection(sheet).photos[1],
      read(
        { name: "Beta", dose: "2 tab", frequency: "BD" },
        { name: "Alpha", dose: "1 tab", frequency: "BD" },
        { name: "Delta" },
      ),
    );
    const of = (line: string) => items.filter((i) => i.line === line).map((i) => `${i.field}:${i.mark}`);
    expect(of("L01")).toEqual(["name:right", "dose:right", "frequency:right"]);
    expect(of("L02")).toEqual(["name:right", "dose:right", "frequency:right"]);
    expect(of("L03")).toEqual(["name:missed", "dose:missed", "frequency:missed"]);
    expect(items.filter((i) => i.line === "").map((i) => [i.field, i.mark, i.silent, i.actual])).toEqual([
      ["name", "invented", true, "Delta"],
    ]);
  });

  it("counts a refused photo apart: the reporter is asked for a better one", () => {
    const scored = scorePhoto(collection().photos[0], { medicines: [], refused: "too blurred" });
    expect(scored.refused).toBe("too blurred");
    expect(scored.items).toEqual([]);
  });
});

describe("the summary", () => {
  const photo = collection().photos[0];
  it("puts silent errors first, by field and by how hard the photo was", () => {
    const text = summary([scorePhoto(photo, read({ ...RIGHT, batch: "0072", expiry: ["2026-02", "warned"] }))]);
    expect(text).toMatch(/Wrong or invented, without a warning: 1 of 6/);
    expect(text).toMatch(/\| batch \| 0 of 1 \| 1 \| 0 \| 0 \|/);
    expect(text).toMatch(/\| expiry \| 0 of 1 \| 0 \| 1 \| 0 \|/);
    expect(text).toMatch(/\| clear \| 1 \| 4 of 6 \| 1 \|/);
  });
  it("says how little a small set proves", () => {
    expect(summary([scorePhoto(photo, read(RIGHT))])).toMatch(/0 of 6.*up to 39%/);
  });
  it("says so when nothing could be scored", () => {
    expect(summary([])).toMatch(/Nothing to score/);
  });
});

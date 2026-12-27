import { describe, expect, it } from "vitest";
import {
  checkBatch,
  checkExpiry,
  checkName,
  labelledBatch,
  labelledExpiry,
  oneSlip,
  brandWithStrength,
  printedSpelling,
  unprintedStrengths,
  unprintedWords,
  type TextViews,
} from "@/server/ai/printed-check";
import { compositionPrinted, printedIngredients } from "@/server/ai/two-step";

// Lines the text engine read on real pack photos (19 December 2026).
const view = (...lines: (string | [string, number])[]) =>
  lines.map((l) => (typeof l === "string" ? { text: l, score: 0.97 } : { text: l[0], score: l[1] }));
const BOX: TextViews = [
  view(
    "Flutifer",
    "Mfg. Lic. No.: G/25/536",
    "Batch No.:",
    "NND0361A",
    "11/2025",
    "Mfg. Date:",
    "10/2027",
    "Expiry Date:",
  ),
];

describe("checking a reading against the printed text", () => {
  it("finds a batch read one character apart, missing a character or with one too many", () => {
    expect(checkBatch("HND0361A", BOX)).toMatchObject({ found: "OTHER", value: "NND0361A" });
    expect(checkBatch("DB103008AS", [view("B.No.DSB103008AS")])).toMatchObject({ value: "DSB103008AS" });
    expect(checkBatch("CP211124", [view("B.No.CP21124 MFD.AUG.22EXP.JUL.25 M.R.P.")])).toMatchObject({
      value: "CP21124",
    });
    expect(checkBatch("BT-197", [view("B. No. BT-197 J MFG. 10/2022 EXP. 09/2024")])).toMatchObject({
      value: "BT-197 J",
    });
  });

  it("agrees on the same batch however it is spaced, and when the next label is printed close to it", () => {
    for (const [batch, line] of [
      ["NND0361A", "Batch No.: NND0361A"],
      ["LPL22262", "BATCHNo.LPL 22262 M.R.P.Rs.240.00"],
      ["22390045", "B.No.22390045M.R.P.Rs.86.50"],
      ["ACZ-22201", "B.No.ACZ-22201N"],
      ["CPZD 3001E", "BATCH NO.CPZD 3001E"],
    ])
      expect(checkBatch(batch, [view(line)]), line).toEqual({ found: "SAME" });
  });

  it("does not doubt a batch because the engine saw part of it, was unsure, or saw nothing", () => {
    expect(checkBatch("K2300629", [view("2300629 MFD.APR.2023")])).toEqual({ found: "ABSENT" });
    expect(checkBatch("245122001", [view(["B.MO.2451220019Rs.240.00", 0.89])])).toEqual({ found: "ABSENT" });
    expect(checkBatch("STC23196", [view("MFG.APR.2023", "EXP.MAR.2025")])).toEqual({ found: "ABSENT" });
    // Part of a longer batch is not the same batch.
    expect(checkBatch("CP2111", [view("B.No.CP211124")])).toEqual({ found: "ABSENT" });
  });

  it("reads a labelled batch on the same line or the next, never a price, a date or a licence", () => {
    expect(labelledBatch(BOX)?.value).toBe("NND0361A");
    expect(labelledBatch([view("B.No.ASF22009 MFG.JAN-2022")])?.value).toBe("ASF22009");
    expect(labelledBatch([view("Batch No.:", "11/2025")])).toBeNull();
    expect(labelledBatch([view("Batch No.:", "389.06")])).toBeNull();
    expect(labelledBatch([view("Mfg. Lic. No.: G/25/536")])).toBeNull();
  });

  it("confirms an expiry, and offers a labelled one only when it fits the manufacturing date", () => {
    expect(checkExpiry("2027-10", BOX)).toEqual({ found: "SAME" });
    expect(labelledExpiry([view("MFG.DATENOV.2022 PER 4 TABS.", "EXPIRYDATE OCT.2024 INCL.")])?.value).toBe("2024-10");
    expect(labelledExpiry([view("B.No.CP21124 MFD.AUG.22EXP.JUL.25 M.R.P.")])?.value).toBe("2025-07");
    // "2020" misread for 2025, and "05/28" for 05/2024 with no manufacturing date to hold it against.
    expect(labelledExpiry([view("MFG.APR.2023", "EXP.MAR.2020")])).toBeNull();
    expect(labelledExpiry([view("MFG.DATE:06/202", "EXPIRY DATE:05/28")])).toBeNull();
  });

  it("counts one changed, lost or added character as one slip", () => {
    expect([oneSlip("HND1", "NND1"), oneSlip("AB1", "AB12"), oneSlip("AB12", "BA12"), oneSlip("A1", "A1")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("names and ingredients against the printed text", () => {
  const one = (text: string, score = 0.99): TextViews => [[{ text, score }]];

  it("confirms, joins or offers the other spelling of a brand", () => {
    expect(checkName("Apidone syrup", "Apidone\nSyrup", one("Apidone"))).toMatchObject({ found: "SAME" });
    expect(checkName("Clarínase", "Clarínase", one("Clarinase"))).toMatchObject({ found: "SAME" });
    // A box the model read as "ACRETTINO" in both of its readings.
    expect(checkName("ACRETTINO 0.05%", "ACRETTINO 0.05%", one("ACRETIN 0.05%", 0.944))).toEqual({
      found: "OTHER",
      value: "ACRETIN 0.05%",
      score: 0.944,
    });
    expect(checkName("Ciprodi azole", "Ciprodi azole", one("Ciprodiazole"))).toMatchObject({
      found: "SAME",
      value: "Ciprodiazole",
    });
    // The strength printed against the name is not part of it.
    const stuck = checkName("Augmentin 1g", "Augmentin 1g", one("Augmentin1g"));
    expect(stuck).toMatchObject({ found: "SAME" });
    expect(stuck).not.toHaveProperty("value");
  });

  it("does not doubt a name because of another word on the pack, or an unclear one", () => {
    const transcript = "Prednisone\nPrednisolone Sodium Phosphate";
    expect(checkName("Prednisone", transcript, one("Prednisolone Sodium Phosphate"))).toEqual({ found: "ABSENT" });
    expect(checkName("Bronchicum", "Bronchicum", one("Bronchlcun", 0.7))).toEqual({ found: "ABSENT" });
    expect(checkName("Zifi 200", "Zifi 200", one("Zift 200"))).toEqual({ found: "ABSENT" });
  });

  it("spells an ingredient the app does not know as it is printed, and leaves a known one alone", () => {
    const views = one("Acephylline piperazine 100 mg/5ml");
    const text = "Acephyllyne piperazine 100 mg/5ml";
    expect(printedSpelling(text, text, views, new Set())).toBe("Acephylline piperazine 100 mg/5ml");
    // A word the text engine cut off corrects nothing.
    expect(printedSpelling("slow release", "slow release", one("elease"), new Set())).toBe("slow release");
    expect(printedSpelling("Cefixime 200 mg", "Cefixime", one("Cefixine 200 mg"), new Set(["cefixime"]))).toBe(
      "Cefixime 200 mg",
    );
  });
});

describe("strips read on 20 December 2026", () => {
  const read = (...text: (string | [string, number])[]): TextViews => [view(...text)];

  it("spells an ingredient as the engine clearly read it, even when the transcript has both spellings", () => {
    const transcript = "Glimepiride Tablets IP\nGlimipride IP 2mg";
    const known = new Set(["glimepiride", "serratiopeptidase", "prednisone", "prednisolone"]);
    const fixed = (text: string, ...lines: Parameters<typeof read>) =>
      printedSpelling(text, transcript, read(...lines), known);
    expect(fixed("Glimipride IP 2mg", ["Glimepiride IP", 0.99])).toBe("Glimepiride IP 2mg");
    expect(fixed("Serratiopepidase IP 10mg", ["Serratiopeptidase IP", 1])).toBe("Serratiopeptidase IP 10mg");
    // Not from a line the engine was unsure of, and never from one ingredient to another.
    expect(fixed("Glimipride IP 2mg", ["Glimepiride IP", 0.91])).toBe("Glimipride IP 2mg");
    expect(fixed("Prednisone 5 mg", ["Prednisolone 5 mg", 0.99])).toBe("Prednisone 5 mg");
  });

  it("uses the pack's spelling of an ingredient the app lists under another one", () => {
    // A real strip prints "Amoxycillin" throughout; the app's list has "amoxicillin".
    const text = "Amoxycillin Trihydrate IP eq. to Amoxyccilin 875 mg";
    expect(printedIngredients(text, text, read(["eq. to Amoxycillin", 0.99]))).toBe(
      "Amoxycillin Trihydrate IP eq. to Amoxycillin 875 mg",
    );
    // Two drugs, not two spellings of one.
    const other = "Prednisone 5 mg";
    expect(printedIngredients(other, other, read(["Prednisolone 5 mg", 0.99]))).toBe(other);
  });

  it("finds a brand printed with the composition's strength, and only then", () => {
    const brand = (composition: string, ...lines: Parameters<typeof read>) =>
      brandWithStrength(composition, read(...lines), (word) => word === "paracetamol")?.value ?? null;
    expect(brand("Paracetamol 500 mg", ["PARACIP-500", 1], "Paracetamol Tablets IP")).toBe("PARACIP-500");
    expect(brand("Cefadroxil 500 mg", ["Cefaprime-500 1I", 0.97], ["Cefaprime-500", 0.99])).toBe("Cefaprime-500");
    expect(brand("Paracetamol 500 mg", ["PARACIP-650", 1])).toBeNull(); // another strength
    expect(brand("Paracetamol 500 mg", ["PARACIP-500", 0.8])).toBeNull(); // not read clearly
    expect(brand("Paracetamol 500 mg", ["Paracetamol-500", 1], ["BATCH-500", 1])).toBeNull(); // not brands
    expect(brand("Paracetamol 500 mg", ["PARACIP-500", 1], ["DOLOPAR-500", 1])).toBeNull(); // two of them
    expect(brand("Paracetamol 500 mg", ["PARACIP-500 Tablets IP", 1])).toBe("PARACIP-500");
    expect(brand("Paracetamol 500 mg", ["PARACIP-500®", 1])).toBe("PARACIP-500");
  });

  it("never takes a city and its PIN code for a brand", () => {
    const brand = (strength: string, ...lines: string[]) =>
      brandWithStrength(`Paracetamol ${strength} mg`, read(...lines), () => false)?.value ?? null;
    expect(brand("500", "Banjara Hills, Hyderabad-500 034.")).toBeNull();
    expect(brand("400", "Kandivli (W), Mumbai-400 067.")).toBeNull();
    expect(brand("110", "New Delhi-110 020")).toBeNull();
    expect(brand("173", "Parwanoo, Dist Solan-173")).toBeNull(); // cut off at the end of the line
    expect(brand("500", "Hyderabad-500")).toBeNull();
    expect(brand("500", "Sector-500")).toBeNull();
    expect(brand("500", "PARACIP-500", "Hyderabad-500 034")).toBe("PARACIP-500");
  });
});

describe("a composition the print does not support", () => {
  const lines = (...text: string[]): TextViews => [text.map((t) => ({ text: t, score: 0.97 }))];
  const never = () => false;

  it("doubts an ingredient the model filled in where glare covers the print", () => {
    // Read on a real box (20 December 2026): both model readings said hydrocortisone, the engine read "isolone".
    const glare = lines("PREDSOL", "isolone SodiunPhosphate", "eye/ear drops");
    expect(compositionPrinted("Hydrocortisone Sodium Phosphate", glare)).toBe(false);
    expect(compositionPrinted("Prednisolone Sodium Phosphate", glare)).toBe(true);
  });

  it("does not let a look-alike ingredient support another", () => {
    expect(compositionPrinted("Prednisone 5 mg", lines("Prednisolone 5 mg"))).toBe(false);
    expect(compositionPrinted("Prednisolone 4 mg", lines("Methylprednisolone 4 mg"))).toBe(false);
    expect(compositionPrinted("Prednisolone 5 mg", lines("Prednisolone 5 mg"))).toBe(true);
    // The same ingredient spelled the other way is support.
    expect(compositionPrinted("Amoxicillin 500 mg", lines("AMOXYCILLIN 500 mg"))).toBe(true);
  });

  it("accepts a word the engine slipped on, broke over lines or ran together, and ignores salts and forms", () => {
    expect(unprintedWords("Cefixime Tablets", lines("Cefixine"), never)).toEqual([]);
    expect(unprintedWords("Ciprofloxacin", lines("Cipro", "floxacin"), never)).toEqual([]);
    expect(unprintedWords("Domperidone maleate", lines("Domperidonemaleate10mg"), never)).toEqual([]);
    expect(unprintedWords("Hydrochloride capsules", lines("Zifi"), never)).toEqual([]);
  });

  it("doubts a strength whose number is nowhere on the pack", () => {
    const pack = lines("Benfotiamine 40mg", "Vitamin B12", "Cholecalciferol 2,800 I.U./ml", "0,5%");
    expect(unprintedStrengths("Benfotiamine 40 mg + Vitamin B12 250 mcg", pack)).toEqual(["250 mcg"]);
    expect(unprintedStrengths("Cholecalciferol 2800 I.U./ml, 0.5%", pack)).toEqual([]);
    // A comma after a nought is a decimal point.
    expect(unprintedStrengths("Digoxin 0.125 mg", lines("Digoxin 0,125 mg"))).toEqual([]);
    expect(unprintedStrengths("Digoxin 125 mg", lines("Digoxin 0,125 mg"))).toEqual(["125 mg"]);
    expect(unprintedStrengths("Vitamin A 1000000 IU", lines("Vitamin A 10,00,000 IU"))).toEqual([]);
  });

  it("proves nothing when the engine read nothing", () => {
    expect(compositionPrinted("Hydrocortisone 10 mg", [])).toBe(true);
    expect(compositionPrinted("Hydrocortisone 10 mg", [[]])).toBe(true);
  });
});

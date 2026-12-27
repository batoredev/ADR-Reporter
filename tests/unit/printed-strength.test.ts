import { describe, expect, it } from "vitest";
import { withPrintedStrength } from "@/lib/domain/amounts";

// A prescription often gives only the name ("T. Dolo"); the strength is then on the pack, and belongs in the report.
describe("a name without a strength takes the one its pack prints", () => {
  it.each([
    ["T. Dolo", ["Dolo 650"], "T. Dolo 650"],
    ["Tab. Dolo", ["DOLO-650"], "Tab. Dolo 650"],
    ["T. Zorvix", ["Zorvix 10 mg"], "T. Zorvix 10 mg"],
    ["T. Paracetamol", ["Paracetamol Tablets IP 650 mg"], "T. Paracetamol 650 mg"],
    ["T. Paracetamol (Calpol)", ["Calpol", "Paracetamol Tablets IP 500 mg"], "T. Paracetamol 500 mg (Calpol)"],
    ["T. Zorvix (Quelaxin Tablets)", ["Zorvix 10", "Quelaxin Tablets"], "T. Zorvix 10 (Quelaxin Tablets)"],
    ["Syp. Zorvix", ["Zorvix syrup 125 mg/5 ml"], "Syp. Zorvix 125 mg/5 ml"],
    ["Syp. Paracetamol", ["Each 5 ml contains: Paracetamol IP 125 mg"], "Syp. Paracetamol 125 mg/5 ml"],
    ["Inj. Amikacin", ["Amikacin Sulphate Injection IP 500 mg / 2 ml"], "Inj. Amikacin 500 mg/2 ml"],
    ["Ciprofloxacin eye drops", ["Ciprofloxacin Eye Drops IP 0.3% w/v"], "Ciprofloxacin eye drops 0.3% w/v"],
    ["Cap. Amoxicillin", ["Amoxycillin Capsules IP 500 mg"], "Cap. Amoxicillin 500 mg"],
    ["Syp. Zorvix", ["Zorvix 125", "Zorvix syrup 125 mg/5 ml"], "Syp. Zorvix 125 mg/5 ml"],
    ["T. Janumet", ["Janumet 50 mg/1000 mg"], "T. Janumet 50 mg/1000 mg"],
    ["T. Telma-H", ["Telma-H 80/12.5"], "T. Telma-H 80/12.5"],
    ["T. Thyronorm", ["Thyronorm 50 mcg tablets"], "T. Thyronorm 50 mcg"],
    ["T. Augmentin", ["Augmentin 625 Duo"], "T. Augmentin 625"],
    ["Inj. Heparin", ["Heparin Injection IP 5,000 IU/ml"], "Inj. Heparin 5,000 IU/ml"],
    ["5-FU injection", ["5-FU 500 mg"], "5-FU injection 500 mg"],
    // The bare number and the one with its unit are one strength.
    ["T. Paracetamol", ["Paracetamol 650", "Paracetamol Tablets IP 650 mg"], "T. Paracetamol 650 mg"],
    [
      "T. Telmisartan + Hydrochlorothiazide",
      ["Telmisartan 40 mg + Hydrochlorothiazide 12.5 mg Tablets"],
      "T. Telmisartan + Hydrochlorothiazide (Telmisartan 40 mg + Hydrochlorothiazide 12.5 mg Tablets)",
    ],
    // Two ingredients of the same strength are still two.
    ["T. Alphadrine", ["Alphadrine 5 mg, Betadrine 5 mg"], "T. Alphadrine (Alphadrine 5 mg, Betadrine 5 mg)"],
    [
      "T. Cefixime",
      ["Each film coated tablet contains: Cefixime Trihydrate IP eq. to Cefixime 200 mg"],
      "T. Cefixime 200 mg",
    ],
  ])("%s, pack %j: %s", (name, printed, expected) => expect(withPrintedStrength(name, printed)).toBe(expected));

  it.each([
    ["has one already", "T. Dolo 500", ["Dolo 650"]],
    ["has one in brackets", "T. Paracetamol (Dolo 650)", ["Paracetamol Tablets IP 650 mg"]],
    ["two strengths are printed", "T. Dolo", ["Dolo 650", "Dolo 500"]],
    ["the number belongs to another name", "T. Zorvix", ["Plimota 5"]],
    ["the strength belongs to another name", "T. Dolo", ["Zorvix 20 mg"]],
    ["it is the strength of other ingredients", "T. Zorvix", ["Alphadrine 5 mg + Betadrine 5 mg"]],
    ["one number has two units", "T. Zorvix", ["Zorvix 10 mg", "Zorvix 10 mcg"]],
    ["only the size of the pack is printed", "Syp. Zorvix", ["Zorvix syrup 60 ml", "Zorvix 10 tablets"]],
    ["the number is part of the name", "T. Calcirol", ["Calcirol D3"]],
    ["nothing is printed", "T. Zorvix", ["Zorvix"]],
    ["there is no pack", "T. Zorvix", []],
  ])("not when %s", (_, name, printed) => expect(withPrintedStrength(name, printed)).toBe(name));
});

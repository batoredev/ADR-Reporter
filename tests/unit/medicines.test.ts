import { describe, expect, it } from "vitest";
import {
  dosageForm,
  bestMedicineName,
  compareMedicines,
  differentIngredients,
  findMedicineMentions,
  foodOf,
  frequencyCode,
  inferRoute,
  isFormWord,
  medicineKey,
  medicinesNotTaken,
  normalizeRoute,
  sameMedicine,
  tidyMedicineName,
  correctMedicineSpelling,
  differentProducts,
  prescriptionDetails,
  packDifference,
  productDifference,
  strengthDifference,
  strengthOf,
} from "@/lib/domain/medicines";

describe("two names of one medicine that tell two products", () => {
  it.each([
    ["Diclofenac gel", "Diclofenac 50 mg", "form"],
    ["Amoxicillin syrup", "Amoxicillin capsule", "form"],
    ["Calpol 500", "Dolo 500", "brand"],
    ["Metformin 500 mg", "Metformin XR 500 mg", "kind"],
    ["Crocin", "Crocin DS", "kind"],
    ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg", "salt"],
    ["Dolo 500", "Dolo 650", "strength"],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 500 mg + Clavulanate 62.5 mg", "strength"],
    // Where it goes, what it is made as, and how much there is in what.
    ["Ciprofloxacin eye drops 0.3%", "Ciprofloxacin ear drops 0.3%", "form"],
    ["Diclofenac 1% gel", "Diclofenac 1% cream", "form"],
    ["Cefixime 100 mg tablet", "Cefixime 100 mg dispersible tablet", "kind"],
    ["Ondansetron 4 mg", "Ondansetron MD 4 mg", "kind"],
    ["Paracetamol 120 mg/5 mL", "Paracetamol 120 mg/mL", "strength"],
    // The same concentration written another way is still kept apart: only every detail the same is one product.
    ["Paracetamol 125 mg/5 ml", "Paracetamol 250 mg/10 ml", "strength"],
    ["Amoxicillin 0.25 g/5 ml", "Amoxicillin 125 mg/2.5 ml", "strength"],
    // Units and decimal points are part of the strength.
    ["Folic acid .5 mg", "Folic acid 5 mg", "strength"],
    ["Cyanocobalamin 5 µg", "Cyanocobalamin 5 g", "strength"],
    ["Cyanocobalamin 5 μg", "Cyanocobalamin 5 mg", "strength"],
    ["Adrenaline 1:1000", "Adrenaline 1:10000", "strength"],
    ["Amoxicillin 250 mg", "Amoxicillin 250 mg/5 ml", "strength"],
    ["Insulin 100 IU/mL", "Insulin 100 mg/mL", "strength"],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 125 mg + Clavulanate 500 mg", "strength"],
    // A separator in a large number is not a decimal point, in Indian or western grouping.
    ["Heparin 5,000 IU", "Heparin 25,000 IU", "strength"],
    ["Benzylpenicillin 5,00,000 units", "Benzylpenicillin 10,00,000 units", "strength"],
    ["Adrenaline 1:1,000", "Adrenaline 1:10,000", "strength"],
    ["Potassium chloride 10 mEq", "Potassium chloride 10 mg", "strength"],
    // But a comma after a nought, or before one or two digits, is a decimal point: never a thousand times the dose.
    ["Digoxin 0,125 mg", "Digoxin 125 mg", "strength"],
    ["Digoxin 0,25 mg", "Digoxin 25 mg", "strength"],
    ["Warfarin 2,5 mg", "Warfarin 5 mg", "strength"],
    ["Warfarin 2,5 mg", "Warfarin 25 mg", "strength"],
    ["Warfarin 2,5", "Warfarin 5", "strength"],
    ["Levothyroxine 12,5 mcg", "Levothyroxine 5 mcg", "strength"],
    // Three digits after a comma are thousands: what may be 1.125 mg is not taken for it.
    ["Zorvix 1,125 mg", "Zorvix 1.125 mg", "strength"],
    ["Heparin 5,000 IU", "Heparin 5 IU", "strength"],
    ["Benzylpenicillin 10,00,000 units", "Benzylpenicillin 1,00,000 units", "strength"],
    // The amounts of a combination the other way round, however its parts are joined.
    ["Glimepiride 1 mg and Metformin 500 mg", "Glimepiride 500 mg and Metformin 1 mg", "strength"],
    ["Amoxicillin 500 mg & Clavulanate 125 mg", "Amoxicillin 125 mg & Clavulanate 500 mg", "strength"],
    ["Amoxicillin 500 mg/Clavulanate 125 mg", "Amoxicillin 125 mg/Clavulanate 500 mg", "strength"],
    // Forms that are neither swallowed, injected nor rubbed in.
    ["Paracetamol 250 mg suppository", "Paracetamol 250 mg tablet", "form"],
    ["Diclofenac patch", "Diclofenac gel", "form"],
    ["Nitroglycerin patch", "Nitroglycerin tablet", "form"],
    ["Clotrimazole pessary", "Clotrimazole cream", "form"],
    ["Clotrimazole dusting powder", "Clotrimazole cream", "form"],
    ["Mesalamine enema", "Mesalamine tablet", "form"],
    ["Choline salicylate mouthwash", "Choline salicylate gel", "form"],
    ["Paracetamol sachet", "Paracetamol tablet", "form"],
    // Carried in fat, bound to albumin or kept in a depot: the dose is another one.
    ["Amphotericin B 50 mg", "Liposomal Amphotericin B 50 mg", "kind"],
    ["Doxorubicin 20 mg", "Pegylated liposomal Doxorubicin 20 mg", "kind"],
    ["Paclitaxel 100 mg", "Nab-paclitaxel 100 mg", "kind"],
    ["Paclitaxel 100 mg", "Paclitaxel (albumin bound) 100 mg", "kind"],
    ["Haloperidol 50 mg", "Haloperidol depot 50 mg", "kind"],
    // What only one name leaves out is no difference.
    ["Metoprolol 50 mg", "Metoprolol succinate 50 mg", null],
    ["Augmentin 625", "Augmentin 625 Duo (Amoxicillin 500 mg + Clavulanate 125 mg)", null],
    // The same product written another way.
    ["Amoxicillin 250mg/5ml", "Amoxicillin 250 mg per 5 ml", null],
    ["Amoxicillin 0.25 g/5 ml", "Amoxicillin 250 mg/5 mL", null],
    ["Folic acid 0.5 mg", "Folic acid .5 mg", null],
    ["Cyanocobalamin 500 µg", "Cyanocobalamin 500 mcg", null],
    ["Syp Amoxicillin 250 mg", "Amoxicillin 250 mg/5 ml oral suspension", null],
    ["Ciprofloxacin 0.3% w/v eye drops", "Ciprofloxacin eye drops 0.3%", null],
    ["Ciplox eye/ear drops", "Ciprofloxacin eye drops 0.3%", null],
    ["Insulin 100 IU/ml", "Insulin 100 units/mL", null],
    ["Cefixime 200 mg tablets", "Cefixime 200 mg film coated tablets", null],
    ["Methylcobalamin 1500 mcg", "Methylcobalamin 1.5 mg", null],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Clavulanate 125 mg + Amoxicillin 500 mg", null],
    ["Salbutamol 100 mcg/puff", "Salbutamol inhaler 100 mcg per actuation", null],
    ["Diclofenac gel", "Diclofenac 1% w/w gel", null],
    ["Cholecalciferol 60,000 IU", "Cholecalciferol 60000 IU", null],
    ["Benzylpenicillin 10,00,000 units", "Benzylpenicillin 1000000 units", null],
    ["Ceftriaxone 1,000 mg", "Ceftriaxone 1 g", null],
    ["Benzathine penicillin 1,200,000 units", "Benzathine penicillin 12,00,000 units", null],
    ["Digoxin 0,125 mg", "Digoxin 0.125 mg", null],
    ["Warfarin 2,5 mg", "Warfarin 2.5 mg", null],
    ["Telmisartan 40,12.5 mg", "Telmisartan 40 mg + 12.5 mg", null],
    ["Fentanyl patch 25 mcg/hr", "Fentanyl patch 25 mcg/hour", null],
    ["Amoxicillin and Clavulanate 625 mg", "Amoxicillin 500 mg + Clavulanate 125 mg", null],
    ["Amoxicillin + Clavulanate 625 mg", "Amoxicillin 500 mg + Clavulanate 125 mg", null],
    ["Ceftriaxone powder for injection 1 g", "Inj Ceftriaxone 1 g", null],
    ["Amoxicillin dry powder for oral suspension", "Amoxicillin syrup", null],
    ["Budesonide dry powder inhaler 200 mcg", "Budesonide inhaler 200 mcg", null],
    ["Clotrimazole vaginal tablet 100 mg", "Clotrimazole pessary 100 mg", null],
    ["ORS powder", "ORS sachet", null],
    ["Inj Meropenem 1 g", "Meropenem sterile powder 1 g", null],
    ["Inj Pantoprazole 40 mg", "Pantoprazole lyophilised powder 40 mg", null],
  ] as const)("%s and %s: %s", (a, b, reason) => {
    expect(productDifference(a, b)).toBe(reason);
    expect(productDifference(b, a)).toBe(reason);
    expect(differentProducts(a, b)).toBe(reason !== null);
  });
});

describe("two strengths of one medicine, whatever else the names say", () => {
  it.each([
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 500 mg + Clavulanate 62.5 mg"],
    ["Amoxicillin 500 mg + Clavulanic Acid 125 mg tablet", "Amoxycillin 875 mg + Clavulanic Acid 125 mg"],
    ["Augmentin 625 Duo", "Augmentin 1000 Duo Amoxycillin 875 mg + Clavulanic Acid 125 mg"],
    ["Clavulanate 28.5 mg per 5 ml", "Clavulanate 28.5 mg per 1 ml"],
    [
      "Telmisartan 40 mg + Amlodipine 5 mg + Hydrochlorothiazide 12.5 mg",
      "Telmisartan 40 mg + Amlodipine 12.5 mg + Hydrochlorothiazide 5 mg",
    ],
    // The amounts of two ingredients exchanged, whatever is not said of the third.
    [
      "Telmisartan 40 mg + Amlodipine 5 mg + Hydrochlorothiazide 12.5 mg",
      "Telmisartan 5 mg + Amlodipine 40 mg + Hydrochlorothiazide",
    ],
    [
      "Telmisartan 40 mg + Amlodipine 5 mg + Hydrochlorothiazide",
      "Telmisartan 5 mg + Amlodipine 40 mg + Hydrochlorothiazide",
    ],
    ["Telmisartan 40 mg + Amlodipine", "Telmisartan 5 mg + Amlodipine 40 mg"],
    ["Telmisartan 40 + Amlodipine 5", "Telmisartan 5 + Amlodipine 40"],
    ["Amoxicillin 200 mg/5 ml + Clavulanate 28.5 mg/5 ml", "Amoxicillin 28.5 mg/5 ml + Clavulanate 200 mg/5 ml"],
    // The form, the brand and the release differ too, and hide nothing.
    ["Amoxicillin 500 mg tablet", "Amoxicillin 250 mg capsule"],
    ["Crocin 500 mg", "Dolo 650 mg"],
    ["Metformin 500 mg", "Metformin XR 1000 mg"],
  ])("tells %s from %s", (a, b) => {
    expect(strengthDifference(a, b)).toBe(true);
    expect(strengthDifference(b, a)).toBe(true);
  });

  it.each([
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Clavulanate 125 mg + Amoxicillin 500 mg"],
    ["Augmentin 625 Duo", "Augmentin 625 Duo Amoxycillin 500 mg + Clavulanic Acid 125 mg"],
    // One amount after all of them is their total.
    ["Amoxicillin + Clavulanate 625 mg", "Amoxicillin 500 mg + Clavulanate 125 mg"],
    ["Telmisartan 40 mg + Amlodipine 5 mg + Hydrochlorothiazide", "Telmisartan 40 mg + Amlodipine 5 mg"],
    ["Telmisartan 40 mg + Amlodipine", "Telmisartan 40 mg + Amlodipine 5 mg"],
    ["Amoxicillin 500 mg", "Amoxicillin 0.5 g"],
    ["Levothyroxine 50 mcg", "Levothyroxine 0.05 mg"],
    ["Digoxin 0,25 mg", "Digoxin 0.25 mg"],
    // Another form, brand, release or salt of the same strength is no other strength.
    ["Amoxicillin 500 mg tablet", "Amoxicillin 500 mg capsule"],
    ["Crocin 500 mg", "Calpol 500 mg"],
    ["Metformin 500 mg", "Metformin XR 500 mg"],
    ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg"],
    // Nothing to compare.
    ["Amoxicillin", "Amoxicillin 500 mg"],
    ["Amoxicillin", "Amoxicillin"],
  ])("finds one strength in %s and %s", (a, b) => {
    expect(strengthDifference(a, b)).toBe(false);
    expect(strengthDifference(b, a)).toBe(false);
  });
});

describe("a strength printed without its unit before the form", () => {
  it.each([
    // Most strips say it so: the number is the strength, not how many tablets there are.
    ["Ecosprin 75 tablet", "Ecosprin 150 tablet"],
    ["Dolo 650 tablet", "Dolo 500"],
    ["Dolo 650 tablets", "Dolo 500 mg"],
    ["Omez 20 capsule", "Omez 40 capsule"],
    ["Augmentin 625 Duo tablet", "Augmentin 375 tablet"],
    ["Calcirol D3 60000 capsule", "Calcirol D3 1000 capsule"],
    ["Dolo 650 strip", "Dolo 500 strip"],
    ["Alprax 0.25 tablet", "Alprax 0.5 tablet"],
    ["Stamlo 2.5 tablet", "Stamlo 5 tablet"],
    ["Emeset 4 MD tablet", "Emeset 8 MD tablet"],
    // The last amount of a combination.
    ["Janumet 50/500 tablet", "Janumet 50/1000 tablet"],
    ["Glycomet GP 500/1 tablet", "Glycomet GP 500/2 tablet"],
    ["Ecosprin AV 75/10 capsule", "Ecosprin AV 75/20 capsule"],
  ])("tells %s from %s", (a, b) => {
    expect(strengthDifference(a, b)).toBe(true);
    expect(strengthDifference(b, a)).toBe(true);
  });
  it.each([
    ["Dolo 650 tablet", "Dolo 650 mg tablet"],
    ["Dolo 650 tab", "Dolo 650"],
    ["Telma AM 40/5 tablet", "Telma AM 40/5"],
    ["Ecosprin AV 75/10 capsule", "Ecosprin AV 75 mg/10 mg capsule"],
    ["Augmentin 625 tablet", "Amoxicillin 500 mg + clavulanic acid 125 mg tablet"],
    // How many were taken, or are in the strip.
    ["Paracetamol 2 tablets", "Paracetamol 500 mg"],
    ["Paracetamol 1/2 tab", "Paracetamol 650 mg"],
    ["Telma 40, 10 tablets", "Telma 40"],
    ["Telma 40 tablet 10 tablets", "Telma 40"],
    ["Dolo 650 15 tablets", "Dolo 650 mg"],
    ["Dolo strip of 15 tablets", "Dolo 650"],
    ["Dolo 650 tablet 15's", "Dolo 650"],
    ["Dolo 10 x 15 tablets", "Dolo 650"],
    ["Dolo 650 tablet 1 strip", "Dolo 650"],
    ["Dolo 650 tablet 1-0-1", "Dolo 650 mg"],
  ])("takes %s and %s as one strength", (a, b) => {
    expect(strengthDifference(a, b)).toBe(false);
    expect(strengthDifference(b, a)).toBe(false);
  });
});

describe("a strength written without its unit", () => {
  // The front of a pack often says only "Thyronorm 50"; the back or the strip says 50 mcg.
  const both = (pairs: [string, string][]) =>
    pairs.flatMap(
      ([a, b]) =>
        [
          [a, b],
          [b, a],
        ] as [string, string][],
    );
  it.each(
    both([
      ["Thyronorm 50", "Thyronorm 50 mcg"],
      ["Thyronorm 50", "Thyroxine Sodium Tablets IP 50 mcg"],
      ["Eltroxin 100", "Eltroxin 100 \u00b5g tablets"],
      ["Digoxin 0.25", "Digoxin 250 mcg"],
      ["Foracort 200", "Budesonide 200 mcg & Formoterol 6 mcg"],
      ["Seroflo 250", "Salmeterol 50 mcg and Fluticasone 250 mcg"],
      ["Avamys 27.5", "Avamys Nasal Spray 27.5 mcg"],
      ["Foracort 200", "Foracort Rotacaps 200"],
      ["Budecort 200", "Budecort inhaler 200 mcg"],
      ["Monocef 1", "Monocef 1 g"],
      ["Shelcal 500", "Calcium 500 mg with Vitamin D3 250 IU"],
      ["Janumet 50/1000", "Sitagliptin 50 mg + Metformin 1 g"],
      ["Glycomet GP 1", "Glimepiride 1 mg + Metformin 500 mg"],
      // "K" is a thousand and a lakh a hundred thousand.
      ["Calcirol 60K", "Cholecalciferol Granules 60000 IU"],
      ["D-Rise 60K", "D-Rise 60,000 IU capsules"],
      ["Uprise-D3 60K", "Uprise D3 60000 IU"],
      ["Penidure LA 12", "Penidure LA 12 lakh units"],
      ["Penidure LA 12 lac", "Penidure LA 1200000 IU"],
      // How much liquid there is, is no strength.
      ["Duolin Respules", "Duolin 2.5 ml"],
      ["Calpol syrup 60 ml", "Calpol syrup 100 ml"],
      ["Calpol syrup 60 ml", "Paracetamol Oral Suspension 250 mg/5 ml"],
      ["Ciplox eye drops 5 ml", "Ciprofloxacin 0.3% w/v"],
      ["Monocef 1 g injection", "Monocef injection 10 ml"],
      ["Volini gel 30 g", "Diclofenac 1% w/w"],
      ["Clexane 40 mg", "Clexane 40 mg/0.4 ml injection"],
      ["Clexane 40", "Enoxaparin 40 mg/0.4 ml"],
      ["Human Mixtard 30/70", "Human Mixtard 40 IU/ml"],
      ["Mixtard 30", "Human Mixtard 30/70 40 IU/ml"],
      ["Humalog Mix 25", "Humalog Mix25 100 IU/ml"],
      ["Mixtard 30", "Human Mixtard 40 IU/ml"],
      ["Humulin 70/30", "Humulin 30/70 100 IU/ml"],
      ["Lantus 100 IU", "Lantus 100 IU/ml"],
      // Two salts of valproate: the front gives their total, rounded.
      ["Encorate Chrono 300", "Sodium valproate 200 mg valproic acid 87 mg CR"],
      ["Encorate Chrono 500", "Sodium valproate 333 mg and valproic acid 145 mg controlled release"],
    ]),
  )("is the same strength: %s / %s", (a, b) => expect(productDifference(a, b)).toBeNull());

  it.each(
    both([
      ["Thyronorm 50", "Thyronorm 100 mcg"],
      ["Thyronorm 12.5", "Thyronorm 125 mcg"],
      ["Thyronorm 25 mcg", "Thyronorm 50 mcg"],
      // Both say their unit, so the units count.
      ["Thyronorm 50 mg", "Thyronorm 50 mcg"],
      ["Testora 5 mg", "Testora 5 g"],
      ["Testora 0.5 mg", "Testora 0.5 mcg"],
      ["Seroflo 125", "Salmeterol 50 mcg and Fluticasone 250 mcg"],
      ["Foracort 100", "Foracort 200"],
      ["Foracort 100", "Budesonide 200 mcg & Formoterol 6 mcg"],
      // One number on the front is that of the main part, not of the one beside it that has another unit.
      ["Glycomet GP 1", "Glimepiride 2 mg + Metformin 1 g"],
      ["Shelcal 250", "Calcium 500 mg with Vitamin D3 250 IU"],
      ["Testora 500", "Metformin 1000 mg + Mecobalamin 500 mcg"],
      ["D-Rise 2K", "D-Rise 60K"],
      ["D-Rise 60", "D-Rise 2000 IU"],
      ["Penidure LA 6 lakh", "Penidure LA 12 lakh"],
      ["Dolo 500", "Dolo 650"],
      ["Janumet 50/500", "Janumet 50/1000"],
      ["Lantus 100 IU/ml", "Lantus 300 IU/ml"],
      ["Clexane 40 mg", "Clexane 60 mg/0.6 ml injection"],
      ["Mixtard 30", "Mixtard 50"],
      ["Human Mixtard 30/70", "Human Mixtard 50/50"],
      ["Humalog Mix 25", "Humalog Mix 50"],
      ["Humalog Mix 25 100 IU/ml", "Humalog Mix 50 100 IU/ml"],
      ["Human Mixtard 30/70 40 IU/ml", "Human Mixtard 50/50 40 IU/ml"],
      ["Human Mixtard 30/70", "Insulin human 40 IU/ml"],
      ["Lantus 100 IU", "Lantus 300 IU/ml"],
      ["Testora D3 400 IU", "Testora D3 400 IU/ml"],
      ["Encorate Chrono 300", "Sodium valproate 333 mg valproic acid 145 mg CR"],
      // A mix is not the plain insulin.
      ["Novomix 30", "Insulin aspart 100 IU/ml"],
      // A syrup and a tablet, an ampoule and a tablet.
      ["Amoxil 250 mg", "Amoxil 250 mg/5 ml suspension"],
      ["Dexona 4 mg", "Dexona 4 mg/ml injection"],
      ["Calpol 500 mg", "Calpol syrup 60 ml"],
      ["Calpol 500", "Calpol syrup 60 ml"],
      // In whatever order they come.
      ["Testora 50/50", "Testora 50/500"],
    ]),
  )("is another strength: %s / %s", (a, b) => expect(productDifference(a, b)).toBe("strength"));

  it.each(
    both([
      ["Ciplox 500", "Ciplox eye drops"],
      ["Ciplox 500", "Ciplox eye drops 5 ml"],
      ["Flonase 50 mg", "Flonase nasal spray 50 mcg"],
      // 20 g is the size of the tube.
      ["Betnovate 20", "Betnovate cream 20 g"],
      ["Betnovate 2", "Betnovate cream 20 g"],
      // A solution and a gel, both of 1%.
      ["Clotrimazole 1% w/v", "Clotrimazole gel 1% w/w"],
      ["Clotrimazole 1% w/v", "Clotrimazole cream"],
    ]),
  )("is another form: %s / %s", (a, b) => expect(productDifference(a, b)).toBe("form"));

  it("knows a chrono tablet as slow release", () =>
    expect(productDifference("Encorate Chrono 300", "Encorate 300")).toBe("kind"));
});

describe("the strength typed with a name", () => {
  const found = (text: string) => findMedicineMentions(text).map((m) => m.name);
  it.each([
    // Two strengths of a combination, and what an insulin is mixed of.
    ["Janumet 50/500", "Janumet 50/500"],
    ["took Janumet 50/1000 twice daily", "Janumet 50/1000"],
    ["Telma-AM 40/5", "Telma-AM 40/5"],
    ["Telma AM 40/5 mg OD", "Telma AM 40/5 mg"],
    ["Telma AM 40 mg/5 mg OD", "Telma AM 40 mg/5 mg"],
    ["Olmezest AM 20/5", "Olmezest AM 20/5"],
    ["Losar H 50/12.5", "Losar H 50/12.5"],
    ["Glycomet GP 1/500", "Glycomet GP 1/500"],
    ["Seroflo 250/50", "Seroflo 250/50"],
    ["Mixtard 30/70 10 units before food", "Mixtard 30/70"],
    // Parts of a milligram, and one digit where the medicine comes in that strength.
    ["Alprax 0.25 at night", "Alprax 0.25"],
    ["Alprazolam .25", "Alprazolam .25"],
    ["Nebicard 2.5", "Nebicard 2.5"],
    ["Carvedilol 3.125 BD", "Carvedilol 3.125"],
    ["Eltroxin 12.5", "Eltroxin 12.5"],
    ["Amlong 5", "Amlong 5"],
    ["Amlodipine 5 for BP", "Amlodipine 5"],
    ["Stamlo 5 once daily", "Stamlo 5"],
    ["Warfarin 2", "Warfarin 2"],
    ["Ondem 4", "Ondem 4"],
    ["Medrol 8", "Medrol 8"],
    ["Tab Zorvix 5 OD", "Tab Zorvix 5"],
    ["T. Zorvix 2.5 OD", "T. Zorvix 2.5"],
    // Thousands and lakhs.
    ["Calcirol 60K", "Calcirol 60K"],
    ["Uprise D3 60K weekly", "Uprise D3 60K"],
    ["Inj Zorvix 12 lakh units IM", "Inj Zorvix 12 lakh units"],
    // After the form.
    ["Dolo tablet 650", "Dolo tablet 650"],
    ["Telma tablet 40", "Telma tablet 40"],
    ["Omez capsule 20", "Omez capsule 20"],
    ["Foracort Rotacaps 200", "Foracort Rotacaps 200"],
    ["Amoxicillin capsule 500 mg TDS", "Amoxicillin capsule 500 mg"],
    ["Avamys Nasal Spray 27.5 mcg", "Avamys Nasal Spray 27.5 mcg"],
    ["Moxifloxacin eye drops 0.5% 1 drop", "Moxifloxacin eye drops 0.5%"],
    // With what it is in: "120 mg/5 ml" and "120 mg/ml" are two products.
    ["Syp Calpol 250 mg/5 ml TDS", "Syp Calpol 250 mg/5 ml"],
    ["Calpol 120 mg per 5 ml", "Calpol 120 mg per 5 ml"],
    ["Zorvix syrup 125 mg/5 ml BD", "Zorvix syrup 125 mg/5 ml"],
    ["Budecort Respules 0.5 mg/2 ml", "Budecort Respules 0.5 mg/2 ml"],
    ["Lantus 100 IU/ml 10 units HS", "Lantus 100 IU/ml"],
    ["Asthalin 100 mcg/puff 2 puffs", "Asthalin 100 mcg/puff"],
  ])("is kept: %s", (text, name) => expect(found(text)).toEqual([name]));

  it.each([
    // Dates and times.
    ["took crocin 10/12/2026", "crocin"],
    ["crocin 10/12", "crocin"],
    ["Pan D 10/12/26", "Pan D"],
    ["Telma AM 10/12", "Telma AM"],
    ["Dolo 10.12.2026", "Dolo"],
    ["Dolo 8.30", "Dolo"],
    ["Amlong 5/12/2026", "Amlong"],
    ["Amlong 5th day", "Amlong"],
    ["Dolo tablet 10/12", "Dolo tablet"],
    // How many, how often and how long.
    ["took crocin 2 daily", "crocin"],
    ["Dolo 1 od", "Dolo"],
    ["Dolo 2 tablets", "Dolo"],
    ["Amlong 5 tablets", "Amlong"],
    ["Warfarin 1 tab OD", "Warfarin"],
    ["Dolo tablets 10", "Dolo tablets"],
    ["Dolo 1/2 tablet", "Dolo"],
    ["Amlodipine 5 days", "Amlodipine"],
    ["Amlodipine 5-6 months", "Amlodipine"],
    ["Warfarin 1-0-0", "Warfarin"],
    ["Glimepiride 1-0-1", "Glimepiride"],
    ["Ondem 4 times", "Ondem"],
    ["Salbutamol inhaler 2 puffs", "Salbutamol inhaler"],
    ["Insulin injection 10 units", "Insulin injection"],
    // Readings and results.
    ["Telma 130/80", "Telma"],
    ["on Telma-H 150/90 mmHg", "Telma-H"],
    ["Digoxin 2.1 ng/ml", "Digoxin"],
    ["Digoxin 2.1", "Digoxin"],
    ["Dolo 650 mg/day", "Dolo 650 mg"],
    ["paracetamol 15 mg/kg", "paracetamol 15 mg"],
    ["Warfarin INR 2.5", "Warfarin"],
    ["Amlong 5 or 10 daily", "Amlong"],
  ])("is not taken from another number: %s", (text, name) => expect(found(text)).toEqual([name]));

  it("is not the number of the next line of a list", () =>
    expect(found("4. Amlong 5. Dolo 650 6. Pan 40")).toEqual(["Amlong", "Dolo 650", "Pan 40"]));
});

describe("what a pack says that the prescribed name does not", () => {
  type Difference = ReturnType<typeof packDifference>;
  it.each<[string, string, string | undefined, Difference]>([
    // The names alone, whatever the brand.
    ["Glycomet SR 500", "Obimet 500", "Metformin Hydrochloride Tablets 500 mg", "kind"],
    ["Glycomet SR 500", "Obimet 500", undefined, "kind"],
    ["Glycomet 500", "Glycomet SR 500", undefined, "kind"],
    ["Glycomet 500", "Obimet SR 500", undefined, "kind"],
    ["Ciplox eye drops", "Ciplox ear drops", undefined, "form"],
    ["Ciplox eye drops", "Cifran ear drops", undefined, "form"],
    ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg", undefined, "salt"],
    // Strength and brand are told elsewhere.
    ["Dolo 500", "Dolo 650", "Paracetamol Tablets IP 650 mg", null],
    ["Crocin 500", "Calpol 500", "Paracetamol Tablets IP 500 mg", null],
    // "Forte", "Plus" and "DS" are words of one brand: they do not compare with another.
    ["Crocin DS", "Calpol", "Paracetamol Paediatric Oral Suspension IP 240 mg/5 ml", null],
    ["Crocin DS", "Crocin", "Paracetamol Paediatric Oral Suspension IP 120 mg/5 ml", "kind"],
  ])("compares the names: %s / %s + %s", (prescribed, name, composition, difference) => {
    expect(packDifference(prescribed, { name, composition })).toBe(difference);
  });

  it.each<[string, string, string, Difference]>([
    ["Paracetamol syrup", "Calpol", "Paracetamol Tablets IP 500 mg", "form"],
    ["Paracetamol syrup", "Calpol", "Paracetamol Paediatric Oral Suspension IP 250 mg/5 ml", null],
    ["Paracetamol tablet", "Calpol suspension", "Paracetamol Tablets IP 500 mg", "form"],
    ["Ciprofloxacin ear drops", "Ciplox", "Ciprofloxacin Eye Drops IP 0.3% w/v", "form"],
    ["Ciprofloxacin ear drops", "Ciplox drops", "Ciprofloxacin Eye Drops IP 0.3% w/v", "form"],
    ["Ciprofloxacin ear drops", "Ciplox", "Ciprofloxacin Eye/Ear Drops IP 0.3% w/v", null],
    ["Clotrimazole cream", "Candid", "Clotrimazole Gel 1% w/w", "form"],
    // A tablet of 500 mg is not the eye drops; the number of a spray is in micrograms.
    ["Ciplox 500", "Ciplox", "Ciprofloxacin Eye Drops IP 0.3% w/v", "form"],
    ["Avamys 27.5", "Avamys 27.5", "Fluticasone Furoate Nasal Spray 27.5 mcg", null],
    ["Fluticasone nasal spray", "Avamys 27.5", "Fluticasone Furoate Nasal Spray 27.5 mcg", null],
    // What one unit is, and not what is inside it.
    ["Omeprazole capsule", "Omez", "Each capsule contains: Omeprazole IP (as enteric coated granules) 20 mg", null],
    ["Omeprazole capsule", "Omez", "Omeprazole Capsules IP 20 mg (as enteric coated granules)", null],
    ["Omeprazole capsule", "Omez", "Each capsule contains: Omeprazole IP enteric coated granules 20 mg", null],
    ["Omeprazole capsule", "Omez IV", "Each vial contains Omeprazole Sodium 40 mg as lyophilised powder", "form"],
    // The words of other labels.
    [
      "Moxifloxacin eye drops",
      "Moxicip",
      "Moxifloxacin 5 mg, Benzalkonium chloride 0.01%, Water for injection q.s.",
      null,
    ],
    ["Prednisolone eye drops", "Predmet", "Prednisolone Acetate Ophthalmic Suspension USP 1% w/v", null],
    ["Prednisolone ear drops", "Predmet", "Prednisolone Acetate Ophthalmic Suspension USP 1% w/v", "form"],
    ["Aciclovir eye ointment", "Zovirax", "Aciclovir Ophthalmic Ointment 3% w/w", null],
    [
      "Medroxyprogesterone inj",
      "Depo-Provera",
      "Medroxyprogesterone Acetate Injectable Suspension USP 150 mg/ml",
      null,
    ],
    ["Medroxyprogesterone tablet", "Provera", "Medroxyprogesterone Acetate Suspension for Injection 150 mg/ml", "form"],
    ["Budecort inhaler 200", "Budecort 200", "Budesonide Inhalation IP 200 mcg per puff", null],
    ["Budesonide respules 0.5 mg", "Budecort", "Budesonide Nebuliser Suspension BP 0.5 mg/2 ml", null],
    ["Mometasone nasal spray", "Nasonex", "Mometasone Furoate Aqueous Nasal Suspension 50 mcg", null],
    // What is breathed in comes in capsules too.
    [
      "Foracort rotacaps",
      "Foracort Rotacaps 200",
      "Powder for Inhalation. Each capsule contains Budesonide 200 mcg",
      null,
    ],
    ["Foracort rotacaps", "Foracort 200", "Powder for Inhalation. Each capsule contains Budesonide 200 mcg", null],
    ["Budesonide capsule", "Foracort 200", "Powder for Inhalation. Each capsule contains Budesonide 200 mcg", "form"],
    // The name of the pack fits, and its composition says another: the pack contradicts itself.
    ["Paracetamol 500 mg tablet", "Paracetamol 500 mg tablet", "Paracetamol Oral Suspension 250 mg/5 ml", "form"],
    ["Ciplox eye drops", "Ciplox eye drops", "Ciprofloxacin Ear Drops IP 0.3% w/v", "form"],
    ["Clotrimazole cream", "Candid cream", "Clotrimazole Gel 1% w/w", "form"],
    ["Omeprazole capsule", "Omez capsule", "Omeprazole IP (as enteric coated granules) 20 mg", null],
    ["Omeprazole capsule", "Omez capsule", "Omeprazole gastro-resistant granules 20 mg", null],
    ["Domperidone SR capsule", "Zorvane SR capsule", "Domperidone (prolonged release granules) 30 mg", null],
    ["Domperidone SR capsule", "Zorvane SR capsule", "Domperidone (as sustained-release pellets) 30 mg", null],
    ["Inj. Pantoprazole 40 mg", "Pan 40 injection", "Pantoprazole Sodium freeze-dried powder 40 mg", null],
    ["Paracetamol drops", "Calpol drops", "Paracetamol Paediatric Oral Suspension IP 100 mg/ml", null],
    // Drops for a child are sold as a suspension.
    ["Paracetamol drops", "Calpol", "Paracetamol Paediatric Oral Suspension IP 100 mg/ml", null],
    ["Paracetamol 500 mg", "Calpol", "Paracetamol 500 mg", null],
    // A brand spelt almost like its ingredient does not say "not extended release"; the ingredient itself does.
    ["Gliclazin 60 mg", "Gliclazin GRX - 60", "Gliclazide Extended Release Tablets", null],
    ["Gliclazin 60 mg", "Gliclazin 60", "Gliclazide Extended Release Tablets", null],
    ["Gliclazide 60 mg", "Gliclazin GRX - 60", "Gliclazide Extended Release Tablets", "kind"],
    ["Gliclazide 60 mg", "Gliclazide 60", "Gliclazide Extended Release Tablets", "kind"],
    ["Metformin 500 mg", "Metformin 500", "Metformin Prolonged-Release Tablets IP", "kind"],
  ])("takes the form from the composition: %s / %s + %s", (prescribed, name, composition, difference) => {
    expect(packDifference(prescribed, { name, composition })).toBe(difference);
  });

  it.each<[string, string, string, Difference]>([
    ["Metoprolol XR 50", "Metolar XR 50", "Metoprolol Succinate Tablets 50 mg", null],
    ["Metoprolol XR 50", "Seloken 50", "Metoprolol Succinate Extended Release Tablets 50 mg", null],
    ["Seloken 50", "Seloken 50", "Metoprolol Succinate Extended Release Tablets 50 mg", null],
    ["Seloken XL 50", "Seloken 50", "Metoprolol Succinate Tablets 50 mg", "kind"],
    ["Inj. Amphotericin B 50 mg", "Ambisome", "Liposomal Amphotericin B 50 mg", "kind"],
    ["Inj. Amphotercin B 50 mg", "Ambisome", "Liposomal Amphotericin B 50 mg", "kind"],
    ["Inj. Liposomal Amphotericin B 50 mg", "Ambisome", "Liposomal Amphotericin B 50 mg", null],
    ["Inj. Liposomal Amphotericin B 50 mg", "Fungizone", "Amphotericin B 50 mg", "kind"],
    ["Taxim-O 200", "Zifi 200", "Cefixime Dispersible Tablets 200 mg", null],
    ["Taxim-O (Cefixime) 200", "Zifi 200", "Cefixime Dispersible Tablets 200 mg", null],
    ["Cefixime 200", "Zifi 200", "Cefixime Dispersible Tablets 200 mg", "kind"],
    ["Cefixime 200", "Zifi 200", "Cefixime Tablets IP 200 mg", null],
    ["Metoprolol 50", "Metoprolol 50", "Metoprolol Succinate Extended Release Tablets 50 mg", "kind"],
    ["Ondansetron 4 mg", "Emeset 4", "Ondansetron Orally Disintegrating Tablets IP 4 mg", "kind"],
    ["Ondansetron MD 4 mg", "Emeset 4", "Ondansetron Orally Disintegrating Tablets IP 4 mg", null],
    ["Vomistop 4", "Emeset 4", "Ondansetron Orally Disintegrating Tablets IP 4 mg", null],
    // DSR is domperidone in slow release.
    ["Pantoprazole DSR", "Pan D", "Pantoprazole 40 mg + Domperidone (sustained release) 30 mg", null],
    ["Pan DSR", "Pantocid DSR", "Pantoprazole and Domperidone Prolonged-release Capsules IP", null],
    // For children is a strength, which is compared elsewhere.
    ["Paracetamol syrup", "Calpol", "Paracetamol Paediatric Oral Suspension IP 120 mg/5 ml", null],
    // A name in no list of ours.
    ["Zorvix 50", "Zorvix 50", "Zorvixamab Prolonged Release Tablets 50 mg", null],
    ["Qeltrazine 50", "Zorvix 50", "Qeltrazine Prolonged Release Tablets 50 mg", "kind"],
  ])("takes the kind from name and composition together: %s / %s + %s", (prescribed, name, composition, difference) => {
    expect(packDifference(prescribed, { name, composition })).toBe(difference);
  });

  it.each<[string, string, string, Difference]>([
    ["Metoprolol tartrate 50 mg", "Betaloc 50", "Metoprolol Succinate Tablets 50 mg", "salt"],
    ["Metoprolol tartrate 50 mg", "Betaloc 50", "Metoprolol Tartrate Tablets IP 50 mg", null],
    ["Metoprolol 50 mg", "Betaloc 50", "Metoprolol Tartrate Tablets IP 50 mg", null],
    // The name of the pack fits, and its composition says another: the pack contradicts itself.
    ["Metoprolol tartrate 50 mg", "Metoprolol tartrate 50 mg", "Metoprolol Succinate 50 mg", "salt"],
    ["Metoprolol tartrate 50 mg", "Metoprolol tartrate 50 mg", "Metoprolol Tartrate Tablets IP 50 mg", null],
    // What the amount is equal to is not what is in it.
    ["Metoprolol tartrate 50 mg", "Starpress", "Metoprolol Succinate 47.5 mg eq. to Metoprolol Tartrate 50 mg", "salt"],
    ["Amlodipine besylate 5 mg", "Amlong", "Amlodipine Besilate IP equivalent to Amlodipine 5 mg", null],
    // Each ingredient with its own salt.
    ["Amlodipine besylate + Losartan", "Losar A", "Losartan Potassium 50 mg + Amlodipine 5 mg", null],
    ["Diclofenac sodium + Paracetamol", "Dynapar", "Paracetamol 325 mg, Diclofenac Potassium 50 mg", "salt"],
    ["Diclofenac sodium + Paracetamol", "Dynapar", "Diclofenac Potassium 50 mg Paracetamol 325 mg", "salt"],
    [
      "Diclofenac potassium 50 mg",
      "Voveran",
      "Diclofenac Potassium 50 mg, Colour: Titanium Dioxide, Sodium benzoate",
      null,
    ],
    ["Diclofenac potassium 50 mg", "Voveran", "Diclofenac Sodium 50 mg, Potassium sorbate q.s.", "salt"],
  ])("takes the salt from the composition: %s / %s + %s", (prescribed, name, composition, difference) => {
    expect(packDifference(prescribed, { name, composition })).toBe(difference);
  });

  it("finds without a composition what the names alone tell", () => {
    const names = [
      ...[
        "Dolo 650",
        "Dolo 500",
        "Crocin DS",
        "Crocin",
        "Paracetamol syrup",
        "Paracetamol 500 mg tablet",
        "Calpol Plus",
      ],
      ...[
        "Metoprolol tartrate 50 mg",
        "Metoprolol succinate 50 mg",
        "Seloken XL 50",
        "Metoprolol + Amlodipine besylate",
      ],
      ...["Ciplox eye drops", "Ciplox 500", "Diclofenac gel", "Diclofenac potassium", "Pan DSR", "Pantoprazole SR"],
      ...["Avamys 27.5", "Avamys nasal spray", "Zorvix", "Zorvix Forte", "Inj. Liposomal Amphotericin B"],
    ];
    for (const a of names)
      for (const b of names) {
        const known = productDifference(a, b);
        const found = packDifference(a, { name: b });
        expect(packDifference(a, { name: b, composition: " " })).toBe(found);
        if (known !== "brand") expect([a, b, found]).toEqual([a, b, known === "strength" ? null : known]);
      }
  });
});

describe("the strength written in a name", () => {
  it.each([
    ["Cholecalciferol 60,000 IU", "60000 iu"],
    ["Benzylpenicillin 10,00,000 units", "1000000 units"],
    ["Heparin 5,000 IU/ml", "5000 iu/ml"],
    ["Paracetamol 500 mg", "500 mg"],
    ["Digoxin 0,125 mg", "0.125 mg"],
    ["Digoxin 0,25 mg", "0.25 mg"],
    ["Warfarin 2,5 mg", "2.5 mg"],
  ])("%s: %s", (name, strength) => {
    expect(strengthOf(name)).toBe(strength);
  });
  it("is one medicine whether the hour of a patch is written out or not", () => {
    expect(sameMedicine("Fentanyl patch 25 mcg/hr", "Fentanyl patch 25 mcg/hour")).toBe(true);
    expect(sameMedicine("Fentanyl patch 25 mcg/h", "Fentanyl patch 25 mcg/hour")).toBe(true);
  });
});

describe("recognising the same medicine", () => {
  it("ignores strength, dosage form, salts, spelling variants and common brand names", () => {
    for (const name of [
      "Cap. Amoxycillin 500mg",
      "AMOXICILLIN 500 MG CAPSULE",
      "amoxicillin",
      "Amoxicillin trihydrate",
    ])
      expect(medicineKey(name)).toBe("amoxicillin");
    expect(medicineKey("Dolo 650")).toBe("paracetamol");
    expect(medicineKey("Crocin")).toBe("paracetamol");
    expect(medicineKey("Fluticasone propionate nasal spray 50 mcg")).toBe("fluticasone");
    expect(medicineKey("Amlodipine besylate 5 mg")).toBe("amlodipine");
    // What a strength is measured in is no ingredient.
    expect(medicineKey("Ciprofloxacin 0.3% w/v eye drops")).toBe("ciprofloxacin");
    expect(medicineKey("Diclofenac 1% w/w gel")).toBe("diclofenac");
    expect(medicineKey("Salbutamol 100 mcg/puff")).toBe("salbutamol");
    expect(medicineKey("Salbutamol inhaler 100 mcg per actuation")).toBe("salbutamol");
  });
  it("keeps combination products as their own medicine", () => {
    expect(medicineKey("Augmentin 625 mg")).toBe("amoxicillin+clavulanate");
    expect(medicineKey("Amoxicillin and Clavulanic acid")).toBe("amoxicillin+clavulanate");
    expect(sameMedicine("Augmentin", "Amoxicillin")).toBe(false);
  });
  it("merges a one-letter typo but never look-alike drugs", () => {
    expect(compareMedicines("cetrizine", "Cetirizine 10 mg")).toBe("SAME");
    expect(sameMedicine("amoxicilin", "Amoxicillin")).toBe(true);
    expect(compareMedicines("Amoxicillin", "Ampicillin")).toBe("SIMILAR");
    expect(compareMedicines("Prednisone", "Prednisolone")).toBe("SIMILAR");
    expect(sameMedicine("Prednisone", "Prednisolone")).toBe(false);
    expect(compareMedicines("Metformin", "Atorvastatin")).toBe("DIFFERENT");
  });
  it("keeps the most informative name", () => {
    expect(bestMedicineName(["amoxicillin", "Amoxicillin 500 mg capsule", "Cap. Amoxycillin"])).toBe(
      "Amoxicillin 500 mg capsule",
    );
  });
});

describe("what a tablet or capsule is covered with is no part of its name", () => {
  // The box says "film coated tablets", the strip in it only "tablets".
  it.each([
    "Testora 250 mg film coated tablets",
    "Testora 250 mg film-coated tablet",
    "Testora 250 mg tablets (film coated)",
    "Testora Film Coated Tablets IP 250 mg",
    "Testora 250 mg F.C. tablets",
    "Testora 250 mg sugar coated tablets",
    "Testora 250 mg coated tablets",
    "Testora 250 mg uncoated tablets",
    "Testora 250 mg scored tablets",
    "Testora 250 mg bilayered tablets",
    "Testora 250 mg caplets",
  ])("a tablet: %s", (name) => {
    expect(compareMedicines("Testora 250 mg tablet", name)).toBe("SAME");
    expect(productDifference("Testora 250 mg tablet", name)).toBeNull();
  });

  it.each(["Testora 250 mg hard gelatin capsules", "Testora 250 mg soft gelatin capsule", "Testora 250 mg softgels"])(
    "a capsule: %s",
    (name) => {
      expect(compareMedicines("Testora 250 mg capsule", name)).toBe("SAME");
      expect(productDifference("Testora 250 mg capsule", name)).toBeNull();
      expect(productDifference("Testora 250 mg tablet", name)).toBe("form");
    },
  );

  it.each(["Testora 250 mg enteric coated tablets", "Testora 250 mg gastro-resistant tablets"])(
    "given off elsewhere, so still asked about: %s",
    (name) => expect(compareMedicines("Testora 250 mg tablet", name)).toBe("SIMILAR"),
  );

  it.each(["Softovac powder", "Coatedin 5 mg", "Hardex 10 mg", "Scoredol 5 mg", "Testora sugar free syrup"])(
    "leaves names that only begin like it: %s",
    (name) => expect(medicineKey(name)).toContain(name.toLowerCase().split(" ")[0]),
  );
});

describe("routes from dosage forms", () => {
  it.each([
    ["Fluticasone nasal spray", "Nasal"],
    ["Moxifloxacin eye drops", "Ophthalmic"],
    ["Ciprofloxacin ear drops", "Otic"],
    ["Salbutamol inhaler 2 puffs", "Inhalation"],
    ["Paracetamol 500 mg tablet", "Oral"],
    ["Amoxicillin syrup", "Oral"],
    ["Clobetasol cream", "Topical"],
    ["Nitroglycerin sublingual", "Sublingual"],
    ["Inj. Ceftriaxone 1 g IV", "Intravenous"],
    ["Insulin glargine 10 units SC", "Subcutaneous"],
  ])("%s → %s", (text, route) => expect(inferRoute([text])?.route).toBe(route));
  it("does not guess when the form does not decide the route", () => {
    expect(inferRoute(["Inj. Ceftriaxone 1 g"])).toBeNull();
    expect(inferRoute(["Throat spray"])).toBeNull();
    expect(inferRoute(["Ceftriaxone"])).toBeNull();
  });
  it("standardises how a route is written", () => {
    expect(normalizeRoute("orally")).toBe("Oral");
    expect(normalizeRoute("PO")).toBe("Oral");
    expect(normalizeRoute("i.v.")).toBe("Intravenous");
    expect(normalizeRoute("applied twice to the rash")).toBe("applied twice to the rash");
  });
});

// Reported by the reporter on 1 November 2026: "it is given as flutifer nassal spary, but the chatbot still asks the route".
describe("misspelt and misread dosage forms", () => {
  it("reads the route from a misspelt or misread form", () => {
    expect(inferRoute(["flutifer nassal spary"])?.route).toBe("Nasal");
    expect(inferRoute(["Flutifer Nanal spry"])?.route).toBe("Nasal");
    expect(inferRoute(["2 sprays every nostril for 2 weeks"])?.route).toBe("Nasal");
    expect(inferRoute(["moxifloxacin opthalmic drops"])?.route).toBe("Ophthalmic");
    expect(inferRoute(["budesonide inhailer"])?.route).toBe("Inhalation");
    expect(inferRoute(["paracetamol tablat"])?.route).toBe("Oral");
    expect(inferRoute(["fusidic acid oinment"])?.route).toBe("Topical");
  });

  it("never takes a real look-alike word for a form", () => {
    for (const text of [
      "basal insulin",
      "patchy rash",
      "chest infection",
      "loose motions",
      "a typical rash",
      "Flutifer spray",
    ])
      expect(inferRoute([text])).toBeNull();
    expect(isFormWord("stray", "spray")).toBe(false);
    expect(isFormWord("infection", "injection")).toBe(false);
  });

  it("treats a misspelt form as the same medicine and corrects only the form words in the name", () => {
    expect(sameMedicine("flutifer nassal spary", "Flutifer Nasal spray")).toBe(true);
    // Flutifer is a fluticasone furoate nasal spray, so its brand, composition and misreadings are one medicine.
    expect(medicineKey("Flutifer Nanal spry")).toBe("fluticasone");
    expect(sameMedicine("Flutifer", "Fluticasone Furoate Nasal Spray IP 27.5 mcg")).toBe(true);
    // "Moxikind CV" is amoxicillin with clavulanate, as its pack's composition says, not clavulanate alone.
    expect(medicineKey("Moxikind CV 1 gm")).toBe(medicineKey("Amoxycillin & Potassium Clavulanate Tablets IP"));
    expect(medicineKey("Syp. Meftal-P (100/5)")).toBe(medicineKey("Mefenamic Acid Dispersible Tablets"));
    expect(tidyMedicineName("flutifer nassal spary")).toBe("flutifer nasal spray");
    expect(tidyMedicineName("Moxifloxacin eye drps")).toBe("Moxifloxacin eye drops");
    expect(tidyMedicineName("Amoxicillin 500 mg capsule")).toBe("Amoxicillin 500 mg capsule");
  });
});

describe("medicines written in a message", () => {
  it("finds every medicine written with a form or strength, or a listed name on its own, as in the reporter's live test", () => {
    const names = findMedicineMentions(
      "She was taking Amoxycillin 500mg caps three times a day and Dolo 650 for fever. She also used Fluticasone nasal spray, Salbutamol inhaler 2 puffs, Moxifloxacin eye drops and Inj. Ceftriaxone 1 g. She had Ampicillin last year. She was given cetirizine tablets for it.",
    ).map((m) => m.name);
    expect(names).toEqual([
      "Amoxycillin 500mg caps",
      "Dolo 650",
      "Fluticasone nasal spray",
      "Salbutamol inhaler",
      "Moxifloxacin eye drops",
      "Inj. Ceftriaxone 1 g",
      "Ampicillin",
      "cetirizine tablets",
    ]);
  });

  it("finds misspelt and handwritten forms and keeps the quote as written", () => {
    expect(findMedicineMentions("she uses flutifer nassal spary at night")).toEqual([
      { name: "flutifer nasal spray", quote: "flutifer nassal spary" },
    ]);
    expect(findMedicineMentions("Rx Flutifer Nanal spry — 0-0-1")[0]?.name).toBe("Flutifer Nasal spray");
    expect(findMedicineMentions("moxifloxacin opthalmic drops")[0]?.name).toBe("moxifloxacin ophthalmic drops");
    expect(findMedicineMentions("Sodium valproate 200 mg and insulin glargine 10 units").map((m) => m.name)).toEqual([
      "Sodium valproate 200 mg",
      "insulin glargine 10 units",
    ]);
    expect(findMedicineMentions("Iron sucrose injection")[0]?.name).toBe("Iron sucrose injection");
  });

  it("ignores lab values, negations and words that are not medicine names", () => {
    expect(
      findMedicineMentions(
        "Hb 9 g/dl, creatinine 1.2 mg/dL, weighs 54 kg. No paracetamol tablets were given. She takes blood pressure tablets, 2 tablets daily. Basal insulin, chest infection, loose motions.",
      ),
    ).toEqual([]);
  });
});

describe("frequencies in different words", () => {
  it("recognises the same frequency however it is written", () => {
    expect(new Set(["TDS", "tid", "three times a day", "1-1-1", "thrice daily"].map(frequencyCode))).toEqual(
      new Set(["3/day"]),
    );
    expect(frequencyCode("0-0-1")).toBe(frequencyCode("at night"));
    expect(frequencyCode("BD")).toBe("2/day");
    expect(frequencyCode("when the itch is bad")).toBeNull();
  });
  it.each([
    ["1-0-0 A/F", "1/day"],
    ["1-0-0 B-F", "1/day"],
    ["OD B/F", "1/day"],
    ["A/F 1-0-1", "2/day"],
    ["TDS (after food)", "3/day"],
    ["three times a day, before meals", "3/day"],
    ["1-0-1 p.c.", "2/day"],
    ["HS with food", "night"],
    // Food alone does not say how often, and neither does another note.
    ["A/F", null],
    ["after food", null],
    ["1-0-0 if BP is high", null],
    ["OD x 5 days", null],
  ])("reads %s without the note about food", (text, code) => {
    expect(frequencyCode(text)).toBe(code);
  });
  it.each([
    ["1-0-0 A/F", "after"],
    ["OD B-F", "before"],
    ["TDS before meals", "before"],
    ["BD p.c.", "after"],
    ["with food", "with"],
    ["1-0-0", null],
    ["once a day", null],
  ])("knows whether %s is before or after food", (text, food) => {
    expect(foodOf(text)).toBe(food);
  });
});

// From the hospital-style note tested live on 24 November 2026.
describe("medicine identity and prescription shorthand", () => {
  it("treats reading slips, brands, short forms and abbreviations as one medicine, never look-alikes", () => {
    const same: [string, string][] = [
      ["Crocin", "Crosin"],
      ["Crosin", "Paracetamol"],
      ["Cefixime", "Cefixim"],
      ["Zifi", "Cefixime"],
      ["Zifi", "Zify"],
      ["Avil", "Avel"],
      ["Avil", "Pheniramine"],
      ["Azee", "Azithromycin"],
      ["T. Azithro", "Azithromycin 500 mg"],
      ["Inj Monocef", "Ceftriaxone"],
      ["Pan 40", "Pan-40"],
      ["Pan D", "Pantoprazole + Domperidone"],
      ["Mox CV 625", "Augmentin"],
      ["Augmentin 625 Duo", "Augmentin"],
      ["Amoxicillin", "Amoxycilin"],
      ["Metformin", "Metformen"],
      ["Ondansetron", "Ondensetron"],
      ["Zerodol", "Zerodal"],
      ["Montair", "Montiar"],
      ["Allegra", "Alegra"],
    ];
    for (const [a, b] of same) expect(sameMedicine(a, b), `${a} / ${b}`).toBe(true);
    const lookAlikes: [string, string][] = [
      ["Amoxicillin", "Ampicillin"],
      ["Amoxicilin", "Ampicilin"],
      ["Prednisone", "Prednisolone"],
      ["Cefixime", "Cefuroxime"],
      ["Cefixime", "Cefpodoxime"],
      ["Hydroxyzine", "Hydralazine"],
      ["Cetirizine", "Levocetirizine"],
      ["Omeprazole", "Esomeprazole"],
      ["Ofloxacin", "Levofloxacin"],
      ["Carbamazepine", "Oxcarbazepine"],
      ["Glimepiride", "Glipizide"],
      ["Diclofenac", "Aceclofenac"],
      ["Clindamycin", "Clarithromycin"],
    ];
    for (const [a, b] of lookAlikes) expect(sameMedicine(a, b), `${a} / ${b}`).toBe(false);
  });

  it("corrects reading slips to the listed spelling, and leaves unlisted names alone", () => {
    expect(correctMedicineSpelling("Crosin 500").name).toBe("Crocin 500");
    expect(correctMedicineSpelling("T. Cetrizine 10mg").name).toBe("T. Cetirizine 10mg");
    expect(correctMedicineSpelling("Ampicilin").name).toBe("Ampicillin");
    expect(correctMedicineSpelling("Flutifer nasal spray").name).toBe("Flutifer nasal spray");
    expect(correctMedicineSpelling("Amoxicillin").changes).toEqual([]);
  });

  it("reads dose, route and frequency written prescription style", () => {
    expect(
      prescriptionDetails(
        "k/c/o DM on T. Metformin 500 BD. Azithro stopped, given Inj. Avil 1 amp IM stat + T. Cetrizine 10mg HS.",
      ),
    ).toEqual([
      { name: "T. Metformin 500", frequency: "BD" },
      { name: "Inj. Avil", dose: "1 amp", route: "IM", frequency: "stat" },
      { name: "T. Cetrizine 10mg", dose: "10mg", frequency: "HS" },
    ]);
  });

  it.each([
    ["Tab Digoxin 0,125 mg once daily", "Tab Digoxin 0,125 mg", "0,125 mg"],
    ["Tab Digoxin 0,25 mg OD", "Tab Digoxin 0,25 mg", "0,25 mg"],
    ["Tab Digoxin .25 mg OD", "Tab Digoxin .25 mg", ".25 mg"],
    ["Tab Warfarin 2,5 mg HS", "Tab Warfarin 2,5 mg", "2,5 mg"],
    ["Tab Warfarin 2.5 mg HS", "Tab Warfarin 2.5 mg", "2.5 mg"],
    ["Inj Heparin 5,000 IU SC", "Inj Heparin 5,000 IU", "5,000 IU"],
    ["Inj Benzylpenicillin 10,00,000 units IM", "Inj Benzylpenicillin 10,00,000 units", "10,00,000 units"],
    ["Inj Benzylpenicillin 1,200,000 units IM", "Inj Benzylpenicillin 1,200,000 units", "1,200,000 units"],
    ["T. Dolo 650 1/2 tab BD", "T. Dolo 650", "1/2 tab"],
    ["T. Dolo 650 1 1/2 tab BD", "T. Dolo 650", "1 1/2 tab"],
    ["T. Dolo 650 \u00bd tab BD", "T. Dolo 650", "\u00bd tab"],
    ["T. Dolo 650 1-2 tabs SOS", "T. Dolo 650", "1-2 tabs"],
    ["Syp. Flutifer 5 to 10 ml BD", "Syp. Flutifer", "5 to 10 ml"],
    ["Tab. Pan-40 mg OD", "Tab. Pan-40 mg", "40 mg"],
    ["T. Dolo 650,2 tabs", "T. Dolo 650", undefined],
    ["Tab. Pan 40,1 tab BD", "Tab. Pan 40", undefined],
    ["Tab. Telma 40/12.5 mg OD", "Tab. Telma 40/12.5 mg", undefined],
    ["Syp Calpol 250 mg/5 ml 7.5 ml TDS", "Syp Calpol 250 mg/5 ml", "7.5 ml"],
    ["Tab. Metolar 25 mg 1-0-1", "Tab. Metolar 25 mg", "25 mg"],
  ])("reads the whole amount of %s, never its last digits", (line, name, dose) => {
    const [read] = prescriptionDetails(line);
    expect(read?.dose).toBe(dose);
    expect(findMedicineMentions(line).map((m) => m.name)).toEqual([name]);
  });

  // A part of an amount is another dose: half a tablet must never become two.
  it.each([
    ["T. Dolo 650 1 / 2 tablet BD", "1 / 2 tablet"],
    ["T. Dolo 650 1/ 2 tablet BD", "1/ 2 tablet"],
    ["T. Dolo 650 1 1 / 2 tablet BD", "1 1 / 2 tablet"],
    ["T. Digoxin 1 / 4 tab OD", "1 / 4 tab"],
    ["T. Digoxin 3 / 4 tab OD", "3 / 4 tab"],
    ["T. Pan 40 1/2 tab OD", "1/2 tab"],
    ["T. Amlodipine 5 mg 1/2 tab OD", "1/2 tab"],
    ["T. Dolo 650 1 \u00bd tab BD", "1 \u00bd tab"],
    ["T. Dolo 650 1 - 2 tabs SOS", "1 - 2 tabs"],
    ["T. Dolo 650 1 or 2 tabs SOS", "1 or 2 tabs"],
    ["T Dolo 650 0.5 - 1 tab SOS", "0.5 - 1 tab"],
    ["Inj Insulin 10 - 12 units SC", "10 - 12 units"],
    ["Inj Insulin 10-12 units SC", "10-12 units"],
    ["Syp. Flutifer 7 1/2 ml BD", "7 1/2 ml"],
    ["T. Dolo 650 mg 1 and 1/2 tab BD", "1 and 1/2 tab"],
    ["T. Dolo 650 mg one and a half tab BD", "one and a half tab"],
    ["T. Dolo 650 mg half tab BD", "half tab"],
    ["T. Dolo 650 mg two tabs BD", "two tabs"],
    ["T. Dolo 650 mg half to 1 tab SOS", "half to 1 tab"],
    // A dash between the strength and the dose is no range.
    ["T. Dolo 650 - 1 tab BD", "1 tab"],
    ["T. Dolo 650 - 1/2 tab BD", "1/2 tab"],
    ["T. Cetrizine 10 mg - 1 tab HS", "1 tab"],
    ["T. Lasix 12.5 - 1 tab OD", "1 tab"],
    ["T. Amlong 5 - 1 tab OD", "1 tab"],
    ["Cap. Vitamin D3 60000 - 1 cap weekly", "1 cap"],
    ["T. Wysolone 5 - 4 tabs OD", "4 tabs"],
    ["Syp. Calpol 250 - 5 ml TDS", "5 ml"],
    ["Inj. Mixtard 30 - 10 units SC BD", "10 units"],
    ["Inj. Humalog Mix 25 - 12 units SC BD", "12 units"],
    ["Syp. Flutifer 5 ml or 1 tsp OD", "5 ml"],
    ["T. Dolo 650 mg - 1 - 2 tabs SOS", "1 - 2 tabs"],
    ["T. Dolo 650 mg 1 tab - one tab BD", "1 tab"],
    // How strong a syrup is, is not how much of it is given.
    ["Syp Calpol 250 mg/5 ml 7.5 ml TDS", "7.5 ml"],
    ["Syp Calpol 250 mg / 5 ml 7.5 ml TDS", "7.5 ml"],
    ["Syp Calpol 250 mg per 5 ml 7.5 ml TDS", "7.5 ml"],
    ["Syp Calpol 250/5 ml 7.5 ml TDS", "7.5 ml"],
    ["T. Wysolone 10 mg 2-1-1 tab", "10 mg"],
    // Nor is the strength of each part of a combination.
    ["Tab. Telma 40/12.5 mg 1 tab OD", "1 tab"],
    ["Tab. Telma 40 / 12.5 mg 1/2 tab OD", "1/2 tab"],
    ["Tab. Telma 40/5 1/2 tab OD", "1/2 tab"],
    ["Tab. Telma 40/5 1 tab OD", "1 tab"],
    ["Tab. Telma 40/12.5 mg 1 1/2 tab OD", "1 1/2 tab"],
    ["Tab. Telma 40 mg/12.5 mg 1 tab OD", "1 tab"],
    ["Inj. Mixtard 30/70 20 units SC BD", "20 units"],
    // The same amount in the morning and at night.
    ["Inj. Insulin 10 units - 0 - 10 units SC", "10 units"],
    ["T. Dolo 650 1 tab - 0 - 1 tab", "1 tab"],
    ["T. Dolo 650 1 tab - 1 tab - 1 tab", "1 tab"],
    // What it is mixed with, and the most that may be taken, are no dose.
    ["Inj Vancomycin 1 gm in 100 ml NS over 1 hr BD", "1 gm"],
    ["T. Dispirin 1 tab in 50 ml water OD", "1 tab"],
    ["Tab Dolo 650mg SOS (max 3 tabs/day)", "650mg"],
    ["Tab Dolo 650 mg SOS, upto 4 tabs/day", "650 mg"],
    ["Tab Dolo 650 mg 1 tab SOS (maximum 4 tabs/day)", "1 tab"],
  ])("reads the whole dose of %s", (line, dose) => {
    expect(prescriptionDetails(line)[0]?.dose).toBe(dose);
  });

  it.each([
    "T. Dolo 650 mg 12 and a half tab BD",
    "T. Dolo 650 mg four to 2 tabs SOS",
    "T. Dolo 650 mg 2 x 1 tab BD",
    "Syp. Flutifer 10 1/2 ml BD",
    // Half a tablet of 5 mg, or five and a half tablets.
    "T. Amlodipine 5 1/2 tab OD",
    "T. Amlodipine 5 1 / 2 tab OD",
    "T. Glimepiride 1 1/2 tab OD",
    "T. Dolo 650 mg 11/2 tab BD",
    "Tab. Telma 40 / 12.5 mg OD",
    "Tab. Telma 40 mg/12.5 mg OD",
    "Tab Augmentin 500 / 125 mg BD",
    "Tab Aldactone 25 / 50 mg OD",
    "Syp Ibugesic 100 mg / 5 ml TDS",
    "Syp Ibugesic 100 mg/5 ml TDS",
    "Syp Calpol 15 mg/kg TDS",
    // Another amount at another time of the day.
    "Inj. Insulin 10 units - 0 - 8 units SC BD",
    "Inj. Insulin 10 units - 8 units SC BD",
    "Inj. Insulin 10 units - 4 - 10 units SC BD",
    "Inj. Insulin 10 units - 10 units - 8 units SC BD",
    "Inj. Insulin 10/12 units SC BD",
    "Inj. Insulin 10 - 6 units SC BD",
    "Inj. Insulin 30 - 10 units SC BD",
    "Inj. Mixtard 12 - 8 units SC BD",
    "T. Wysolone 40 - 20 mg OD",
    "T. Wysolone 10 - 5 mg OD",
    "T. Folitrax 10 - 6 tabs weekly BD",
    "Syp. Flutifer 10 - 5 ml BD",
    // Take it or do not: no dose either.
    "T. Dolo 650 mg 1 tab or 0 tabs BD",
    "T. Dolo 650 mg 1 tablet or 0 tablets BD",
    "Inj. Insulin 10 units to 0 units SC BD",
    "T. Zorvix 2 - 1 tab OD",
    "T. Zorvix 5 mg 2 - 1 tabs OD",
    "T. Wysolone 10 mg 5 - 1 tab OD",
    "T. Dolo 650 mg 1-2 tabs - 1 tab BD",
    "T. Dolo 650 mg 1 tab - 1/2 tab BD",
    "T. Dolo 650 mg 1 tab or two tabs BD",
    "T. Dolo 650 mg 2 tabs - 1 tab BD",
    "T. Zorvix 5 mg to 10 mcg OD",
    "T. Zorvix 5 mg - 5 mcg OD",
    "Syp. Flutifer 5 ml or 1 sachet OD",
    "Tab. Wysolone 5 mg to 10 mg OD",
    "Syp. Flutifer 5 ml to 10 ml BD",
  ])("gives no dose where it cannot be read whole: %s", (line) => {
    const [read] = prescriptionDetails(line);
    expect(read?.dose).toBeUndefined();
    expect(read?.frequency).toBeDefined();
  });

  // How fast a patch or a drip gives it is how strong it is, not how much of it was given.
  it.each([
    ["Fentanyl patch 25 mcg/hour stat", undefined],
    ["Fentanyl patch 25 mcg/hr stat", undefined],
    ["Fentanyl patch 25 mcg per hour stat", undefined],
    ["Fentanyl patch 25 mcg / h stat", undefined],
    ["Fentanyl patch 25 mcg/hour 1 patch stat", undefined],
    ["Inj. Noradrenaline 5 mcg/min IV stat", undefined],
    ["Inj. Heparin 1000 units/hour IV 5000 units stat", "5000 units"],
    ["T. Metformin 500 mg/day stat", "500 mg"],
  ])("does not take the rate in %s for a dose", (line, dose) => {
    const [read] = prescriptionDetails(line);
    expect(read?.dose).toBe(dose);
    expect(read?.frequency).toBe("stat");
  });

  it("accepts any medicine, listed or not, and keeps its name exactly as written", () => {
    // Not in the reference list: found from its form or strength, never renamed.
    expect(findMedicineMentions("Started Syp. Flutifer 5 ml BD and Tab. Zorvix 250 mg OD").map((m) => m.name)).toEqual([
      "Syp. Flutifer 5 ml",
      "Tab. Zorvix 250 mg",
    ]);
    expect(prescriptionDetails("Syp. MEFTAL-P (100/5) 5 ml TDS")[0]).toMatchObject({ dose: "5 ml", frequency: "TDS" });
    expect(sameMedicine("Zorvix 250 mg", "Zorvix")).toBe(true);
    expect(sameMedicine("Zorvix", "Zovirax")).toBe(false);
  });

  // Real Indian brands whose spelling is close to a listed name, with what they contain. Found by checking the rules
  // against a list of 253,973 products on 19 December 2026.
  it("never takes one real brand for another with a similar name", () => {
    for (const [brand, listed, contains] of [
      ["Zetel 40", "Zentel", "telmisartan"],
      ["Procin 500 mg Injection", "Crocin", "amikacin"],
      ["Among 6", "Amlong", "pantoprazole"],
      ["Ozee 200", "Azee", "ofloxacin"],
      ["Cefuxime 500 mg", "Cefixime", "cefuroxime"],
      ["Atraline 50", "Atropine", "sertraline"],
      ["Midazole Tablet", "Midazolam", "albendazole"],
      ["Voricort 200", "Foracort", "voriconazole"],
      ["Xynal Nasal Spray", "Xyzal", "xylometazoline"],
      ["Zoflox", "Oflox", "norfloxacin"],
      ["Olsertain 20", "Losartan", "olmesartan"],
      ["Forpan 40", "Forcan", "pantoprazole"],
      ["Olsar 20", "Losar", "olmesartan"],
      ["Jovastatin 10", "Lovastatin", "atorvastatin"],
      ["Ezee 10", "Azee", "ezetimibe"],
      ["Oflic 200", "Folic acid", "ofloxacin"],
      ["Minicycline", "Minocycline", "doxycycline"],
      ["Cyclosorin", "Cycloserine", "cyclosporine"],
    ]) {
      expect(sameMedicine(brand, listed), `${brand} (${contains}) is not ${listed}`).toBe(false);
      expect(correctMedicineSpelling(brand).changes, brand).toEqual([]);
    }
    // Close names are shown to the reporter for checking.
    expect(compareMedicines("Cefuxime 500 mg", "Cefixime")).toBe("SIMILAR");
    // A far more common medicine misspelt is still that medicine, even where some small brand has the misspelt name.
    for (const [written, meant] of [
      ["corcin", "Crocin"],
      ["burfen 400", "Brufen"],
      ["cetirzin", "Cetirizine"],
      ["sinorest", "Sinarest"],
    ])
      expect(sameMedicine(written, meant), `${written} is ${meant}`).toBe(true);
    // "Among" is also an ordinary word.
    expect(findMedicineMentions("fever was among the symptoms, ezee was not")).toEqual([]);
  });

  it("reads a brand's variant however it is joined, and knows when a variant adds a medicine", () => {
    for (const [brand, ingredients] of [
      ["Telma AM40", "Amlodipine + Telmisartan"],
      ["Telma H40", "Telmisartan + Hydrochlorothiazide"],
      ["Glycomet GP1", "Glimepiride + Metformin"],
      ["Gluconorm G2", "Glimepiride + Metformin"],
      ["Trajenta Duo", "Linagliptin + Metformin"],
      ["Mifegest Kit", "Mifepristone + Misoprostol"],
      ["Mifegest 200", "Mifepristone"],
      ["Monocef-O CV 325", "Cefpodoxime + Clavulanic Acid"],
      ["Mox CV 625", "Amoxycillin + Clavulanic Acid"],
      ["GTN Sorbitrate CR 2.6", "Nitroglycerin"],
      ["Glyciphage G 1 Forte", "Glimepiride + Metformin"],
      // Names of two or three words are read wherever they stand.
      ["Acetyl Salicylic Acid 75 mg", "Aspirin"],
      ["Amphotericin B 50 mg", "Amphotericin"],
      ["Calcium carbonate Vitamin D3", "Shelcal 500"],
      ["Methylcobalamin Folic acid Vitamin B6", "Folic acid + Pyridoxine + Mecobalamin"],
    ])
      expect(sameMedicine(brand, ingredients), `${brand} is ${ingredients}`).toBe(true);
    // The letter after a generic name or after the strength counts too.
    for (const [a, b] of [
      ["Telmisartan H 40", "Telma 40"],
      ["Pantoprazole D", "Pan 40"],
      ["Pregabalin M 75", "Pregabalin 75 mg"],
      ["Telma 80-H", "Telma 80"],
      ["Cipro T", "Ciprofloxacin"],
    ])
      expect(compareMedicines(a, b), `${a} / ${b}`).not.toBe("SAME");
    for (const [a, b] of [
      ["Aspirin low dose", "Ecosprin 75"],
      ["Paracetamol IV", "Paracetamol"],
      ["Metformin SR 500", "Glycomet 500"],
      ["Paracetamol DS", "Dolo 650"],
      ["Crocin 650 mg", "Dolo"],
    ])
      expect(sameMedicine(a, b), `${a} / ${b}`).toBe(true);
  });

  it("shows two products of one brand for checking, as one may be the other written short", () => {
    expect(compareMedicines("Telma 40", "Telma AM 40")).toBe("SIMILAR");
    expect(compareMedicines("Ceftriaxone", "Ceftriaxone + Sulbactam 1.5 g")).toBe("SIMILAR");
    expect(compareMedicines("Vitamin C", "Vitamin D3")).toBe("DIFFERENT");
    expect(compareMedicines("Tab Dolo 650", "Tab Pan 40")).toBe("DIFFERENT");
  });

  // Found by comparing what the rules say of real product names with what the products contain.
  it("never says what is in a brand it does not know", () => {
    // "CV" is clavulanate, but with which antibiotic is not in the name.
    for (const [a, b] of [
      ["Trimox CV 625", "Cefdox CV 325"],
      ["Trimox CV 625", "Clavulanic acid"],
      // Beside a statin CV is clopidogrel.
      ["Rosuvas CV 10", "Rosuvastatin + Clavulanate"],
      ["Rosuvas CV 10", "Rosuvas 10"],
      // C Flox is ciprofloxacin, G Flox gatifloxacin, L Flox levofloxacin.
      ["G Flox 400", "Ofloxacin"],
      ["Olmezest Beta 40", "Olmezest 40"],
    ])
      expect(sameMedicine(a, b), `${a} / ${b}`).toBe(false);
    expect(sameMedicine("Trimox CV 625", "Tab. Trimox-CV")).toBe(true);
  });

  it("still recognises the slips reporters and photo readings make", () => {
    for (const [written, meant] of [
      ["Crosin", "Crocin"],
      ["Zify", "Zifi"],
      ["Flutifar", "Flutifer"],
      ["Azitromycin", "Azithromycin"],
      ["Azithromicin", "Azithromycin"],
      ["Ceftriaxon", "Ceftriaxone"],
      ["Ciprofloxacine", "Ciprofloxacin"],
      ["Ranitdine", "Ranitidine"],
      ["Pantaprazole", "Pantoprazole"],
      ["Dexametasone", "Dexamethasone"],
      ["Diclofenec", "Diclofenac"],
      ["Salbutmol", "Salbutamol"],
      ["Phenytion", "Phenytoin"],
      ["Paracitamol", "Paracetamol"],
      ["Paracetmol", "Paracetamol"],
      ["Ibubrofen", "Ibuprofen"],
      ["Metforin", "Metformin"],
      ["Asprin", "Aspirin"],
      ["Levocetrizine", "Levocetirizine"],
      ["Chlorpheniramin", "Chlorpheniramine"],
      ["Ceftriazone", "Ceftriaxone"],
      ["Clopidrogel", "Clopidogrel"],
      ["Atorvastin", "Atorvastatin"],
      ["Amoxcillin", "Amoxicillin"],
      ["Ciprofoxacin", "Ciprofloxacin"],
      ["Gentamycin", "Gentamicin"],
      ["Dexamethazone", "Dexamethasone"],
      ["Tazobactum", "Tazobactam"],
    ])
      expect(sameMedicine(written, meant), `${written} is ${meant}`).toBe(true);
  });

  it("keeps a brand's combination apart from the plain one", () => {
    for (const [combination, plain] of [
      ["Telma AM 40", "Telma 40"],
      ["Telma-H", "Telmisartan 40 mg"],
      ["Zerodol SP", "Zerodol"],
      ["Montair LC", "Montelukast"],
      ["Glycomet GP 1", "Metformin"],
      ["Ecosprin AV 75", "Ecosprin 75"],
      ["Omez D", "Omeprazole"],
      ["Ciplox TZ", "Ciplox 500"],
    ])
      expect(sameMedicine(combination, plain), `${combination} / ${plain}`).toBe(false);
    for (const [a, b] of [
      ["Telma AM 40", "Telma-AM"],
      ["Zerodol-SP", "Tab. Zerodol SP"],
      ["Azithral 500 Tablet", "Azithral"],
      ["Glycomet SR 500", "Metformin"],
      ["Crocin Advance", "Crocin"],
      ["Augmentin 625 Duo", "Augmentin 625"],
    ])
      expect(sameMedicine(a, b), `${a} / ${b}`).toBe(true);
  });

  it("never merges different salts of one mineral, different vitamins, or a brand's other product", () => {
    for (const [a, b] of [
      ["Potassium chloride", "Sodium chloride"],
      ["Sodium bicarbonate", "Sodium chloride"],
      ["Vitamin C", "Vitamin D3"],
      ["Calcium gluconate", "Calcium carbonate"],
      ["Iron sucrose", "Iron dextran"],
      ["Magnesium sulphate", "Zinc sulphate"],
      ["Insulin regular", "Insulin glargine"],
      ["Ibugesic Plus", "Ibugesic"],
      // Monocef O is cefpodoxime and Taxim O cefixime.
      ["Monocef O 200", "Monocef 1 g"],
      ["Taxim O 200", "Taxim 1 g"],
      ["Ceftriaxone + Sulbactam", "Ceftriaxone"],
      ["Chlorpromazine", "Chlorpheniramine"],
      ["Vinblastine", "Vincristine"],
      ["Dopamine", "Dobutamine"],
      ["Metoprolol", "Metoclopramide"],
      ["Clotrimazole", "Cotrimoxazole"],
    ])
      expect(sameMedicine(a, b), `${a} / ${b}`).toBe(false);
    for (const [a, b] of [
      ["Potassium chloride syrup", "Syp Potassium Chloride"],
      ["Magnesium sulphate 1 g", "Inj. Magnesium Sulfate"],
      ["Vitamin C 500 mg", "Ascorbic acid"],
      ["Vitamin D3 60000 IU", "Cholecalciferol"],
      ["Iron sucrose 200 mg", "Inj. Iron Sucrose"],
      ["Insulin glargine 10 units", "Lantus"],
      ["Human insulin", "Insulin"],
      ["Diclofenac potassium 50", "Voveran"],
      ["Sodium valproate 200 mg", "Valparin"],
      ["Tab. Folic acid 5mg", "folic acid"],
      ["Povidone-Iodine 5%", "Betadine ointment"],
      ["Co-trimoxazole", "Septran"],
      ["Dolo650", "Paracetamol"],
      ["Dolo-650", "Dolo 650"],
    ])
      expect(sameMedicine(a, b), `${a} / ${b}`).toBe(true);
  });

  it("knows the brands India sells most, with everything they contain", () => {
    for (const [brand, ingredients] of [
      ["Telma AM 40", "Amlodipine + Telmisartan"],
      ["Zerodol SP", "Aceclofenac + Paracetamol + Serratiopeptidase"],
      ["Glycomet GP 1", "Metformin and Glimepiride"],
      ["Sinarest New", "Paracetamol + Phenylephrine + Chlorpheniramine maleate"],
      ["Montek LC", "Levocetirizine + Montelukast"],
      ["Augmentin Duo 625", "Amoxycillin + Clavulanic Acid"],
      ["Pantop D SR", "Domperidone + Pantoprazole"],
      ["T-Bact ointment", "Mupirocin"],
      ["Meronem 1 g", "Meropenem"],
      ["Brilinta 90", "Ticagrelor"],
    ])
      expect(sameMedicine(brand, ingredients), `${brand} is ${ingredients}`).toBe(true);
  });

  it("does not stumble over words that mean something to the program", () => {
    for (const word of ["constructor", "toString", "valueOf", "__proto__"]) {
      expect(sameMedicine(word, "Paracetamol")).toBe(false);
      expect(findMedicineMentions(`rash after ${word}`)).toEqual([]);
    }
  });

  it("never takes how a medicine was given, or what it looked like, for its name", () => {
    for (const text of [
      "200 mg intravenous infusion once",
      "given as intramuscular injection",
      "1 g slow intravenous injection",
      "subcutaneous injection in the thigh",
      "given by intravenus drip",
      "for iron deficiency anaemia",
      "vitamin B12 deficiency",
      "unknown injection given at clinic",
      "white tablets from a local shop",
      "some coloured capsules",
      "depot injection",
      "a loading dose of 1 g",
      "potassium 5.8 and sodium 130",
    ])
      expect(findMedicineMentions(text), text).toEqual([]);
  });

  it("finds the short names written most often in Indian hospitals", () => {
    for (const [text, name] of [
      ["Dolo-650 tds", "Dolo-650"],
      ["Tab Pan 40 OD", "Tab Pan 40"],
      ["on pan 40 since a week", "pan 40"],
      ["took pcm for fever", "pcm"],
      ["PCM 500 sos", "PCM 500"],
      ["amoxyclav 625 bd", "amoxyclav 625"],
      ["given hydrocort stat", "hydrocort"],
      ["Mox 500 tds", "Mox 500"],
      // How long it was taken is not part of the name.
      ["took crocin 10 days back", "crocin"],
      ["Tab Azee 5 days", "Tab Azee"],
    ])
      expect(findMedicineMentions(text)[0]?.name, text).toBe(name);
    // "Pan" alone is also betel leaf, and "inh" an inhaler.
    expect(findMedicineMentions("chews pan, uses inh at night")).toEqual([]);
  });

  const found = (text: string) => findMedicineMentions(text).map((m) => m.name);

  // A medicine found here goes into the report and is asked about, so a wrong one costs the reporter a question.
  it("never takes a measurement, a test result or an action for a medicine", () => {
    for (const text of [
      "saturation 88% on room air",
      "eosinophils 12 %, neutrophils 80%",
      "SGPT 240 IU, SGOT 120 IU",
      "calcium 8 mg%",
      "potassium 5.8 mg/L",
      "urine output 500 ml in 24 hours",
      "blood loss 500 ml",
      "received 500 mg stat",
      "administered 1 g over 30 minutes",
      "ejection fraction 55 %",
      "burns 20 % of body",
      "burning after applying cream",
      "on antihypertensive tablets",
      "given antihistamine injection",
    ])
      expect(found(text), text).toEqual([]);
    expect(found("Betnovate 0.1% cream")).toEqual(["Betnovate 0.1% cream"]);
    expect(found("Zorvix 2% cream")).toEqual(["Zorvix 2% cream"]);
  });

  it("names a medicine with everything that belongs to its name", () => {
    for (const [text, ...names] of [
      ["on Telma AM 40 since 2020", "Telma AM 40"],
      ["Tab Pan D OD", "Tab Pan D"],
      ["took Zerodol SP twice", "Zerodol SP"],
      ["Telma CT 40 od", "Telma CT 40"],
      ["Telma AM40 once daily", "Telma AM40"],
      ["on Telma 40-H", "Telma 40-H"],
      ["Tab Telmisartan H 40 od", "Tab Telmisartan H 40"],
      ["Tab Glycomet GP 1 bd", "Tab Glycomet GP 1"],
      ["Amaryl 2 mg od", "Amaryl 2 mg"],
      ["Amoxycillin CV 625 tds", "Amoxycillin CV 625"],
      ["Olmezest Beta 40", "Olmezest Beta 40"],
      ["Inj Amphotericin B 50 mg", "Inj Amphotericin B 50 mg"],
      ["Inj. Magnesium sulphate 4 g IV", "Inj. Magnesium sulphate 4 g"],
      ["potassium chloride infusion given", "potassium chloride infusion"],
      ["Fluticasone propionate nasal spray", "Fluticasone propionate nasal spray"],
      ["Tab. Folic acid 5mg OD", "Tab. Folic acid 5mg"],
      ["Tab Metoprolol succinate 50 mg", "Tab Metoprolol succinate 50 mg"],
      ["Vitamin D3 60,000 IU weekly", "Vitamin D3 60,000 IU"],
      ["Inj Vit B12 1000 mcg", "Inj Vit B12 1000 mcg"],
      ["Inj MgSO4 4 g", "Inj MgSO4 4 g"],
      ["Inj KCl 20 meq", "Inj KCl"],
      ["on ATT for 2 months", "ATT"],
      ["Tab Amoxicillin + Clavulanate 625 mg BD", "Tab Amoxicillin + Clavulanate 625 mg"],
      ["Paracetamol/Tramadol tablets", "Paracetamol/Tramadol tablets"],
      ["given piperacillin-tazobactam", "piperacillin-tazobactam"],
      // Two medicines given together stay two.
      ["inj avil + inj hydrocort given", "inj avil", "inj hydrocort"],
      ["avil + cetirizine given", "avil", "cetirizine"],
      ["paracetamol and ibuprofen", "paracetamol", "ibuprofen"],
    ])
      expect(found(text), text).toEqual(names);
  });

  it("reads a list line by line", () => {
    expect(found("Pantoprazole\nInjection ceftriaxone\nDolo 650\n10 days\nTelma\nAM and PM")).toEqual([
      "Pantoprazole",
      "Injection ceftriaxone",
      "Dolo 650",
      "Telma",
    ]);
  });

  it("leaves out the medicines that were not taken, and only those", () => {
    for (const [text, ...names] of [
      ["no paracetamol but gave ibuprofen", "ibuprofen"],
      ["fever did not subside with Dolo 650", "Dolo 650"],
      ["pain not relieved by Combiflam tablets", "Combiflam tablets"],
      ["Crocin not working so took Brufen", "Crocin", "Brufen"],
      ["no allergies. on metformin", "metformin"],
      ["No known drug allergy\nOn metformin", "metformin"],
      // Taken this time, for the first or the last time.
      ["never had Augmentin before", "Augmentin"],
      ["Augmentin was not given again", "Augmentin"],
      ["No paracetamol, ibuprofen or aspirin was given"],
      ["Paracetamol was not given"],
      ["paracetamol and ibuprofen were not given"],
      ["not taking any metformin"],
      ["denies use of aspirin tablets"],
      ["not allergic to penicillin"],
      ["no history of aspirin use"],
      ["did not receive Inj. Ceftriaxone 1 g"],
      ["cetirizine was advised but not given, known diabetic"],
      ["cetirizine was refused by the patient"],
      ["Paracetamol prescribed but the patient did not take it"],
      ["cetirizine advised, but she never took it"],
      ["told not to take aspirin"],
      // Said of the next medicine, or of a later dose.
      ["gave cetirizine but not given avil", "cetirizine"],
      ["paracetamol advised, refused cetirizine", "paracetamol"],
      ["cetirizine was advised but not given again", "cetirizine"],
      ["Amoxicillin was prescribed and taken for 3 days", "Amoxicillin"],
    ])
      expect(found(text), text).toEqual(names);
  });

  it("names the medicines that were not taken", () => {
    for (const [text, ...names] of [
      ["patient refused cetirizine, no allergies", "cetirizine"],
      ["cetirizine was advised but not given, known diabetic", "cetirizine"],
      ["No paracetamol, ibuprofen or aspirin was given", "paracetamol", "ibuprofen", "aspirin"],
      ["no cetirizine, Avil 1 amp IM given", "cetirizine"],
      ["not allergic to penicillin", "penicillin"],
      ["Avil given"],
      ["Augmentin was not given again"],
      ["never had Augmentin before"],
      ["refused cetirizine at first, cetirizine given at night"],
    ])
      expect(medicinesNotTaken(text), text).toEqual(names);
    // A name no list knows is looked for where the AI found it.
    expect(medicinesNotTaken("patient refused Zorvix", ["Zorvix"])).toEqual(["Zorvix"]);
    expect(medicinesNotTaken("Zorvix was advised but not given", ["Zorvix"])).toEqual(["Zorvix"]);
    expect(medicinesNotTaken("Zorvix given", ["Zorvix"])).toEqual([]);
    expect(medicinesNotTaken("refused", [""])).toEqual([]);
    expect(medicinesNotTaken("refused cetirizine, gave Zorvix", ["Zorvix", "cetirizine"])).toEqual(["cetirizine"]);
  });

  it("reads a long message at once", () => {
    const letters = (n: number) =>
      [n % 26, (n * 7) % 26, (n * 11) % 25, n % 23].map((c) => String.fromCharCode(97 + c));
    const text = Array.from({ length: 3000 }, (_, i) => `qu${letters(i).join("")}ost`).join(" ");
    const start = performance.now();
    expect(found(text)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2500);
  });

  it("finds a listed medicine named on its own, but not ordinary words", () => {
    expect(findMedicineMentions("rash after taking crosin").map((m) => m.name)).toEqual(["crosin"]);
    expect(findMedicineMentions("the evil eye, iron deficiency, on regular insulin, no paracetamol given")).toEqual([]);
  });
});

describe("labels of two packs that name different active ingredients", () => {
  it.each<[string, string, boolean]>([
    ["Amitriptyline 10 mg", "Nortriptyline 10 mg", true],
    ["Cefixime 200 mg", "Cefuroxime 200 mg", true],
    ["Prednisone 10 mg", "Prednisolone 10 mg", true],
    ["Hydroxyzine 10 mg", "Hydralazine 10 mg", true],
    ["Iron Sucrose 100 mg", "Iron Dextran 100 mg", true],
    ["Aspirin 75 mg + Atorvastatin 10 mg", "Aspirin 75 mg + Rosuvastatin 10 mg", true],
    // Two the app has never seen.
    ["Zorvixinib 10 mg", "Betafoxinib 10 mg", true],
    // One label, read or written in two ways.
    ["Amitriptyline Hydrochloride IP 10 mg", "Amitriptyline 10 mg", false],
    ["Amitryptiline 10 mg", "Amitriptyline Tablets IP 10 mg", false],
    ["Zorvixinib 10 mg", "Zorvixanib 10 mg", false],
    ["Telmisartan IP 40 mg, Amlodipine IP 5 mg", "Amlodipine 5 mg + Telmisartan 40 mg", false],
    ["Each film coated tablet contains: Telmisartan IP 40 mg Excipients q.s.", "Telmisartan 40 mg", false],
    ["Paracetamol 500 mg", "Acetaminophen 500 mg", false],
    // Only a part of it was in the photo.
    ["Telmisar", "Telmisartan 40 mg", false],
    ["Telmisartan 40 mg", "Telmisartan 40 mg and Hydrochlorothiazide 12.5 mg", false],
    ["", "Telmisartan 40 mg", false],
    // One word more on one of them.
    ["0.25% W/W beta-sitosterol ointment", "Sitosterol 0.25%", false],
  ])("%s and %s: %s", (a, b, two) => {
    expect(differentIngredients(a, b)).toBe(two);
    expect(differentIngredients(b, a)).toBe(two);
  });
});

describe("DSR, which is domperidone in slow release", () => {
  const LABEL =
    "Rabeprazole 20 mg (gastro-resistant granules) with Domperidone 25 mg (Prolonged release granules) in a capsule";
  it.each([
    ["Nidrapan DSR", LABEL],
    ["Nidrapan DSR OD", LABEL],
    ["Nidrapan DSR", "Rabeprazole + Domperidone SR"],
    ["Nidrapan DSR (Rabeprazole & Domperidone Sustained Release Capsules)", "Nidrapan DSR"],
    ["Nidrapan DSR (Rabeprazole & Domperidone Sustained Release Capsules)", LABEL],
  ])("is what the label says in words: %s / %s", (name, label) => {
    expect(productDifference(name, label)).toBeNull();
    expect(productDifference(label, name)).toBeNull();
    expect(packDifference(name, { name: label, composition: label })).toBeNull();
    expect(packDifference(label, { name, composition: LABEL })).toBeNull();
  });
  it.each([
    ["Nidrapan DSR", "Rabeprazole 20 mg + Domperidone 10 mg capsule"],
    ["Nidrapan DSR", "Rabeprazole SR 20 mg"],
    ["Nidrapan DSR", "Nidrapan D"],
    ["Rabeprazole + Domperidone", LABEL],
    ["Domperidone 10 mg", "Domperidone SR 30 mg"],
  ])("is not every medicine with domperidone or slow release: %s / %s", (a, b) => {
    expect(productDifference(a, b)).toBe("kind");
    expect(productDifference(b, a)).toBe("kind");
    expect(packDifference(a, { name: b })).toBe("kind");
  });
});

describe("a kind written with full stops", () => {
  it.each([
    ["Norvamet S.R. 500", "Norvamet SR 500"],
    ["Norvamet-850 X.R.", "Norvamet-850 XR"],
    ["norvamet x.r 850", "Norvamet XR 850"],
    ["Metformin C. R. 500 mg", "Metformin CR 500 mg"],
    ["Nidrapan D.S.R.", "Nidrapan DSR"],
    ["Crolin D.S. syrup", "Crolin DS syrup"],
  ])("is the same product: %s / %s", (dotted, plain) => {
    expect(productDifference(dotted, plain)).toBeNull();
    expect(packDifference(dotted, { name: plain })).toBeNull();
    expect(packDifference(plain, { name: dotted })).toBeNull();
    expect(medicineKey(dotted)).toBe(medicineKey(plain));
  });
  it("is still another product than the one without it", () => {
    expect(productDifference("Norvamet S.R. 500", "Norvamet 500")).toBe("kind");
    expect(productDifference("Nidrapan D.S.R.", "Nidrapan D")).toBe("kind");
  });
  it.each([
    // The price, the rectum, a doctor's degree, and initials are no kinds.
    ["Norvamet 500 M.R.P. 120", "Norvamet 500"],
    ["Paracetamol 170 mg P.R.", "Paracetamol 170 mg"],
    ["Norvamet 500 (Dr. S.R.Mehta)", "Norvamet 500"],
  ])("is not found in: %s", (text, name) => expect(productDifference(text, name)).not.toBe("kind"));
});

describe("the strength on the front of a pack that also shows its contents", () => {
  it.each([
    ["Telma 40 (Telmisartan Tablets IP 40 mg)", "Telma 80"],
    ["Telma 40 (Telmisartan Tablets IP 40 mg)", "Telma 20"],
    ["Telma 40 (Telmisartan Tablets IP 40 mg)", "Telmisartan 80 mg"],
    ["Norvamet 500 (Metformin 500 mg)", "Norvamet 1000"],
    ["Rozavel EZ 10 (Rosuvastatin 10 mg + Ezetimibe 10 mg)", "Rozavel EZ 20"],
    ["Rozavel EZ 20 (Rosuvastatin 20 mg + Ezetimibe 10 mg)", "Rozavel EZ 10"],
    ["Rozavel EZ 20 (Rosuvastatin 20 mg + Ezetimibe 10 mg)", "Rozavel EZ 10 mg"],
    ["Telma 40 mg (Telmisartan 40 mg)", "Telma 80"],
    ["Augmentin 625 (Amoxycillin 500 mg + Clavulanic acid 125 mg)", "Augmentin 1250"],
    ["Shelcal 500 (Calcium 500 mg + Vitamin D3 250 IU)", "Shelcal 1000"],
    ["Encorate Chrono 300 (Sodium Valproate 200 mg + Valproic acid 87 mg)", "Encorate Chrono 600"],
    ["Encorate Chrono 300 (Sodium Valproate 200 mg + Valproic acid 87 mg)", "Encorate Chrono 500"],
  ])("is not added to them: %s / %s", (label, name) => {
    expect(productDifference(label, name)).toBe("strength");
    expect(productDifference(name, label)).toBe("strength");
  });
  it.each([
    ["Telma 40 (Telmisartan Tablets IP 40 mg)", "Telma 40"],
    ["Telma 40 (Telmisartan Tablets IP 40 mg)", "Telmisartan 40 mg"],
    ["Rozavel EZ 10 (Rosuvastatin 10 mg + Ezetimibe 10 mg)", "Rozavel EZ 10"],
    ["Augmentin 625 (Amoxycillin 500 mg + Clavulanic acid 125 mg)", "Augmentin 625"],
    ["Augmentin (Amoxycillin 500 mg + Clavulanic acid 125 mg)", "Augmentin 625"],
    ["Augmentin 500/125 mg", "Augmentin 625"],
    ["Encorate Chrono 300 (Sodium Valproate 200 mg + Valproic acid 87 mg)", "Encorate Chrono 300"],
    ["Encorate Chrono (Sodium Valproate 200 mg + Valproic acid 87 mg)", "Encorate Chrono 300"],
    ["Shelcal 500 (Calcium 500 mg + Vitamin D3 250 IU)", "Shelcal 500"],
  ])("is the same product: %s / %s", (label, name) => {
    expect(productDifference(label, name)).toBeNull();
    expect(productDifference(name, label)).toBeNull();
  });
});

describe("granules inside a capsule or tablet", () => {
  it.each([
    ["Rabeprazole 20 mg (gastro-resistant granules) in a capsule", "capsule"],
    ["Omeprazole Capsules IP 20 mg (as enteric coated granules)", "capsule"],
    ["Zorvane tablet, 20 mg as coated granules", "tablet"],
    ["Racecadotril granules 15 mg", "powder"],
    ["Fosfomycin granules, 3 g sachet", "powder"],
    ["Protein powder with a scoop", "powder"],
  ])("are not its form: %s", (text, form) => expect(dosageForm(text)).toBe(form));
});

describe("a salt after the name of a medicine", () => {
  const found = (text: string) => findMedicineMentions(text).map((m) => m.quote);

  it.each([
    "Diclofenac sodium 50 mg",
    "Diclofenac potassium 50 mg",
    "Losartan potassium 50 mg tablet",
    "Pantoprazole sodium 40",
    "Felicin sodium 10 mg",
    "Felicin potassium 10 mg",
    "Metformin hydrochloride 500 mg",
    "Sodium valproate 200 mg",
    "Potassium chloride 600 mg",
  ])("belongs to it, and is no medicine of its own: %s", (text) => {
    expect(found(text)).toEqual([text]);
  });

  it.each([
    ["Diclofenac sodium valproate 200 mg", ["Diclofenac", "sodium valproate 200 mg"]],
    ["Telmisartan potassium chloride 600 mg", ["Telmisartan", "potassium chloride 600 mg"]],
    ["Amoxicillin 500 mg, potassium citrate 5 mg", ["Amoxicillin 500 mg", "potassium citrate 5 mg"]],
  ])("starts the next medicine when that is its name: %s", (text, names) => {
    expect(found(text)).toEqual(names);
  });

  it.each([
    ["Telmisartan sodium 130", ["Telmisartan"]],
    ["Telmisartan sodium 128 mmol/l", ["Telmisartan"]],
    ["Telmisartan potassium 5.9", ["Telmisartan"]],
    ["Telmisartan potassium 6", ["Telmisartan"]],
    ["Telmisartan potassium 5.9 mEq/L", ["Telmisartan"]],
  ])("is a test result beside a number that only a test gives: %s", (text, names) => {
    expect(found(text)).toEqual(names);
  });

  it.each(
    "took with then daily given also extra patient received high yesterday today later because brother iron".split(" "),
  )("does not make a medicine of an ordinary word before it: %s", (word) => {
    expect(found(`${word} potassium 600 mg`)).toEqual(["potassium 600 mg"]);
  });

  it.each(["today 650 mg", "his brother 500 mg", "later 40 mg", "above 10 mg", "because 500 mg was too much"])(
    "nor of an ordinary word with an amount: %s",
    (text) => {
      expect(found(text)).toEqual([]);
    },
  );
});

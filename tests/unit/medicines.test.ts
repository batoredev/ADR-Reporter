import { describe, expect, it } from "vitest";
import {
  bestMedicineName,
  compareMedicines,
  findMedicineMentions,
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
  productDifference,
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
  ] as const)("%s and %s: %s", (a, b, reason) => {
    expect(productDifference(a, b)).toBe(reason);
    expect(productDifference(b, a)).toBe(reason);
    expect(differentProducts(a, b)).toBe(reason !== null);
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

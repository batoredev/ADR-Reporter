import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { chatExtractionSchema } from "@/lib/domain/chat-extraction";
import { initialsOf } from "@/lib/domain/extraction-quality";
import { readOllamaReply } from "@/server/ai/ollama";
import { AiError } from "@/server/ai/provider";
import {
  AGREEMENT_CLEAR,
  AGREEMENT_LOW,
  cleanTranscript,
  combineReadings,
  confirmedBy,
  confirmedByPrint,
  createTwoStepProvider,
  flagEverything,
  sharedWords,
  expandReading,
  ingredientsIn,
  isoDate,
  isStuck,
  makersIn,
  reviseReading,
  strengthMissing,
  sourceLine,
  type CompactReading,
} from "@/server/ai/two-step";

// Transcripts the local vision model produced from the reporter's photos (25 November 2026), shortened.
const FLUTIFER_BOX = `Flutifer
Mfg. Lic. No.: G/25/536
Batch No.: HND0361A
11/2025
Mfg. Date: 10/2027
389.06
Expiry Date:
Marketed by:
SWARES PHARMA
Manufactured by :
SAVA HEALTHCARE LIMITED`;
const FLUTIFER_RX = `22/10/2026. 54kg
A. Kumar, 24, M. 111/69 mmHg.
Rx
Platifier Nand spray - 0-0-1
2 sprays every nostril for 2 weeks`;

const blank = (parts: Partial<CompactReading>): CompactReading => ({
  documentType: "PRESCRIPTION",
  documentDate: null,
  patientName: null,
  age: null,
  ageUnit: null,
  gender: null,
  weightKg: null,
  diagnosis: null,
  reaction: null,
  reactionStartDate: null,
  reactionStopDate: null,
  reactionDetails: null,
  reactionTreatment: null,
  medicalHistory: null,
  medicines: [],
  tests: [],
  ...parts,
});
const medicine = (m: Partial<CompactReading["medicines"][number]>) => ({
  name: null,
  composition: null,
  dose: null,
  route: null,
  frequency: null,
  duration: null,
  indication: null,
  startDate: null,
  stopDate: null,
  manufacturer: null,
  batch: null,
  mfgDate: null,
  expiryDate: null,
  ...m,
});

describe("two-step local reading: the fixed part", () => {
  it("drops looping repeats and non-English lines from a transcript", () => {
    const raw = `Rx Mefenamic Acid Dispersible Tablets\nMEFTAL-P\n${"MEFTAL-P\n".repeat(80)}(கொடுமை விளையாட்டு)\nMfg. Lic. No.: 271`;
    expect(cleanTranscript(raw).split("\n")).toEqual([
      "Rx Mefenamic Acid Dispersible Tablets",
      "MEFTAL-P",
      "Mfg. Lic. No.: 271",
    ]);
  });

  it("reads a pack as a careful person would: brand with strength, full composition, the real maker", () => {
    const pack = (m: Partial<CompactReading["medicines"][number]>, transcript: string) =>
      reviseReading(blank({ documentType: "MEDICINE_PACK", medicines: [medicine(m)] }), transcript).medicines[0];
    // Brand and generic read the wrong way round.
    expect(
      pack(
        { name: "Thyroxine Sodium Tablets IP", composition: "Thyronorm 50 mcg" },
        "Rx Thyroxine Sodium Tablets IP\nThyronorm® 50 mcg\n100 Tablets",
      ),
    ).toMatchObject({ name: "Thyronorm 50 mcg", composition: "Thyroxine Sodium Tablets IP" });
    // The strength printed beside the brand belongs to it; the brand line again is not a composition.
    expect(
      pack({ name: "Dolo", composition: "Dolo 650" }, "Paracetamol Tablets IP\nDolo 650\n15 Tablets"),
    ).toMatchObject({
      name: "Dolo 650",
      composition: "Paracetamol Tablets IP",
    });
    // A back panel without the brand: no name; the whole ingredient block, not one line of it.
    const back =
      "Each tablet contains:\nMontelukast Sodium IP\neq. to Montelukast 10 mg\nExcipients q.s.\nB.No. KZ4417A";
    expect(pack({ name: "Montelukast Sodium IP", composition: "eq. to Montelukast 10 mg" }, back)).toMatchObject({
      name: null,
      composition: "Montelukast Sodium IP eq. to Montelukast 10 mg tablet",
    });
    // The maker, never the marketer; "Manufactured for X by Y" is made by Y; no maker printed, none given.
    const makers = "Marketed by:\nDr. Reddy's Laboratories Ltd.\nMfd. by:\nAlkem Laboratories Ltd.\nPlot No. 12, Baddi";
    expect(pack({ name: "Zifi 200", manufacturer: "Dr. Reddy's Laboratories Ltd." }, makers).manufacturer).toBe(
      "Alkem Laboratories Ltd.",
    );
    const forBy = "Manufactured for: Abbott Healthcare Pvt. Ltd.\nby: Micro Labs Ltd.\nBaddi (HP)";
    expect(pack({ name: "Zifi 200", manufacturer: "Abbott Healthcare Pvt. Ltd." }, forBy).manufacturer).toBe(
      "Micro Labs Ltd.",
    );
    expect(
      pack({ name: "Dolo 650", manufacturer: "Mankind Pharma Ltd." }, "Dolo 650\nMankind Pharma Ltd.\n15 Tablets")
        .manufacturer,
    ).toBeNull();
    // A pack line that names no maker ("Mfg. Lic. No.") is not a maker label.
    expect(pack({ name: "Zifi 200" }, "Mfg. Lic. No.: G/25/536\nMade in India by:\nCipla Ltd.").manufacturer).toBe(
      "Cipla Ltd.",
    );
  });

  it("keeps the English of a pack line that also carries Hindi", () => {
    expect(
      cleanTranscript(
        "Rx Amoxycillin & Potassium Clavulanate Tablets IP Moxikind® CV 1 gm मोक्सीकाइन्ड-सी वी 1 ग्राम 3 x 6 Tablets",
      ),
    ).toBe("Rx Amoxycillin & Potassium Clavulanate Tablets IP Moxikind® CV 1 gm - 1 3 x 6 Tablets");
    expect(cleanTranscript("Store below 30°C. 10 µg")).toBe("Store below 30°C. 10 µg");
  });

  it("joins a brand to its strength or variant, quickly even for a hostile line", () => {
    const nameOf = (name: string, transcript: string) =>
      reviseReading(blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name })] }), transcript).medicines[0]
        .name;
    expect(nameOf("Glycomet", "Glycomet SR 500\nMetformin Hydrochloride IP 500 mg")).toBe("Glycomet SR 500");
    expect(nameOf("Amlokind", "Amlokind-5")).toBe("Amlokind-5");
    expect(nameOf("Telma", "Telma® 40")).toBe("Telma 40");
    // A line built to make a pattern backtrack: rejected at once, the name unchanged.
    const started = performance.now();
    expect(nameOf("Dolo", `Dolo ${"1".repeat(5000)}x`)).toBe("Dolo");
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("fills a course or dose unit the model left out from the medicine's own Rx line, and nothing else", () => {
    const rx = reviseReading(
      blank({
        medicines: [
          medicine({ name: "syp DELCON", dose: "3", frequency: "TDS" }),
          medicine({ name: "syp CALPOL (250/5)", dose: "4ML", frequency: "Q6H", duration: "x 3d" }),
          medicine({ name: "Tab Dolo 650", dose: "1", frequency: "SOS" }),
        ],
      }),
      "syp DELCON 3 ML TDS x sd\nsyp CALPOL (250/5) 4ML Q6H x 3d\nTab Dolo 650 1 SOS",
    );
    expect(rx.medicines.map((m) => [m.dose, m.duration])).toEqual([
      ["3 ML", "x 5d"],
      ["4ML", "x 3d"],
      ["1", null],
    ]);
  });

  it("finds the brand on packs that print it in unusual ways", () => {
    const pack = (transcript: string, ...medicines: Parameters<typeof medicine>[0][]) =>
      reviseReading(
        blank({ documentType: "MEDICINE_PACK", medicines: medicines.map((m) => medicine(m)) }),
        cleanTranscript(transcript),
      ).medicines.map((m) => [m.name, m.composition]);
    // A brand of initials, with a list of what it is for below it.
    const bbc =
      "B.B.C.\nBenzocaine 15 mg/ml\nSpray Solution\nAntiseptic, Anti-inflammatory,\nAnalgesic & Local Anesthetic";
    expect(pack(bbc, { name: "B.B.C.", composition: "Benzocaine 15 mg/ml" })[0][0]).toBe("B.B.C.");
    expect(pack(bbc, { name: "Antiseptic, Anti-inflammatory", composition: "Benzocaine 15 mg/ml" })[0][0]).toBe(
      "B.B.C.",
    );
    expect(pack("Paracetamol\nU.S.P.", { name: "U.S.P.", composition: "Paracetamol" })[0][0]).toBeNull();
    // A price label is not the name.
    expect(
      pack("PRICE: 8.00 LE\nPanthenol 2%\nCream", { name: "PRICE: 8.00 LE", composition: "Panthenol 2% Cream" }),
    ).toEqual([[null, "Panthenol 2% cream"]]);
    expect(
      pack("PRICE: 8.00 LE\nPanax\nPanthenol 2% Cream\nD-Panthenol\n20 g. cream\npanax pharma - egypt", {
        name: "panax pharma - egypt",
        composition: "Panthenol 2% Cream",
      }),
    ).toEqual([["D-Panthenol", "Panthenol 2% Cream"]]);
    // The pack size beside the strength: the "g" of "per 1 g" stays.
    expect(
      pack("Daktarin®\ngel oral\nmiconazol 20 mg para 1 g\n40 g de gel\njanssen", {
        name: "Daktarin gel",
        composition: "miconazol 20 mg para 1 g de gel oral",
      })[0][1],
    ).toMatch(/^miconazol 20 mg para 1 g /);
    // The ingredient taken as the name, and the brand read into the composition.
    expect(
      pack("Pfizer\nDIFLUCAN*\n150mg FLUCONAZOLE\n1 Capsule", {
        name: "FLUCONAZOLE",
        composition: "DIFLUCAN 150mg FLUCONAZOLE capsules",
      }),
    ).toEqual([["DIFLUCAN", "150mg FLUCONAZOLE capsules"]]);
    // A picture of the tablet is not a second medicine.
    expect(
      pack(
        "Round Yellow Night Tablet\nNight & Day N\nSustained-Release White Day Tablet\nFast Relief from Cold and Flu",
        { name: "Night & Day N" },
        { name: "Sustained-Release White Day Tablet" },
      ),
    ).toEqual([["Night & Day N", null]]);
    // A Greek letter is part of the ingredient's name; a slogan is not.
    expect(cleanTranscript("0.25% W/W β-sitosterol")).toBe("0.25% W/W beta-sitosterol");
    expect(
      pack("MEBO\n0.25% W/W β-sitosterol\nHerbal and Natural\nOintment\n30 grams", {
        name: "MEBO",
        composition: "0.25% W/W beta-sitosterol Herbal and Natural Ointment",
      })[0][1],
    ).toMatch(/^0\.25% W\/W beta-sitosterol ointment$/i);
  });

  it("takes a frequency or dose the model left out from the medicine's own lines, never from another medicine's", () => {
    const read = (transcript: string, ...names: string[]) =>
      reviseReading(
        blank({ patientName: "A Kumar", medicines: names.map((name) => medicine({ name })) }),
        transcript,
      ).medicines.map((m) => [m.dose, m.frequency]);
    expect(read("syp DELCON 3 ML TDS x 5d\nTab Dolo 650 1 tab SOS", "syp DELCON", "Tab Dolo 650")).toEqual([
      ["3 ML", "TDS"],
      ["1 tab", "SOS"],
    ]);
    expect(read("Flutifer Nasal spray - 0-0-1\n2 sprays every nostril for 2 weeks", "Flutifer Nasal spray")).toEqual([
      ["2 sprays", "0-0-1"],
    ]);
    // Typed prescriptions put the dosing under the medicine.
    expect(
      read(
        "1. Tab Augmentin 625\n1 tablet twice daily for 5 days\n2. Cap Omez 20\n1 capsule once daily\nReview after 5 days",
        "Tab Augmentin 625",
        "Cap Omez 20",
      ),
    ).toEqual([
      ["1 tablet", "twice daily"],
      ["1 capsule", "once daily"],
    ]);
    // The next medicine's dosing is not this one's, two different frequencies are not chosen between, a strength is
    // not a dose, and OD on an eye drop is the right eye.
    expect(read("Tab Pan 40\nTab Dolo 650 TDS", "Tab Pan 40", "Tab Dolo 650")[0]).toEqual([null, null]);
    expect(read("Tab Pan 40 mg OD / BD", "Tab Pan 40 mg")).toEqual([[null, null]]);
    expect(read("Moxiflox eye drops 1 drop OD", "Moxiflox eye drops")).toEqual([["1 drop", null]]);
    // How much to buy is not how much to take.
    expect(read("Tab Dolo 650 TDS 10 tablets\nSyp Calpol 100 ml 5 ml BD", "Tab Dolo 650", "Syp Calpol")).toEqual([
      [null, "TDS"],
      ["5 ml", "BD"],
    ]);
    // What the model read is kept.
    const kept = reviseReading(
      blank({ patientName: "A", medicines: [medicine({ name: "Tab Dolo 650", frequency: "SOS", dose: "1" })] }),
      "Tab Dolo 650 1 tab SOS TDS",
    );
    expect(kept.medicines[0]).toMatchObject({ dose: "1 tab", frequency: "SOS" });
    // A pack never gives a schedule: "Dose for adults 25 drops" stays off it.
    const pack = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Corasore" })] }),
      "Corasore 25 drops TDS",
    );
    expect(pack.medicines[0]).toMatchObject({ dose: null, frequency: null });
  });

  it("treats a 'pack' that says how to take the medicine as a prescription", () => {
    const typed = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ name: "Amoxicillin 250 mg tablets", frequency: "T.i.d.", route: "p.o." })],
      }),
      "Rx Amoxicillin 250 mg tablets # 42\nT T tablets p.o. T.i.d. X 7 days\nDo Not Refill",
    );
    expect(typed.documentType).toBe("PRESCRIPTION");
    const box = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Zifi 200", batch: "KZ4417A" })] }),
      "Zifi 200\nDosage: As directed by the Physician.\nB.No. KZ4417A",
    );
    expect(box.documentType).toBe("MEDICINE_PACK");
    // A pack size in a dosing field, or "For I.M./I.V. use only" as a route, does not make a pack a prescription.
    const front = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Dolo 650", duration: "15 Tablets" })] }),
      "Rx Paracetamol Tablets IP\nDolo 650\n15 Tablets",
    );
    expect(front.documentType).toBe("MEDICINE_PACK");
    const vial = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Monocef 1 g", route: "I.M./I.V." })] }),
      "Monocef 1 g\nFor I.M./I.V. use only",
    );
    expect(vial.documentType).toBe("MEDICINE_PACK");
    // Packaging text is never the name.
    const back = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ name: "Excipients q.s.", composition: "Aspirin IP 75 mg" })],
      }),
      "Each film coated tablet contains:\nAspirin IP 75 mg\nExcipients q.s.",
    );
    expect(back.medicines[0]).toMatchObject({ name: null, composition: "Aspirin IP 75 mg tablet" });
    // "equivalent to Clavulanic Acid" (the reporter's Moxikind back, 30 November 2026): not a name either.
    const moxikind = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "equivalent", batch: "A7AEZ002" })] }),
      "Each film coated tablet contains :\nAmoxycillin Trihydrate IP\neq. to Amoxyccilin\n875 mg\nPotassium Clavulanate Diluted IP\nequivalent to Clavulanic Acid\n125 mg\nBatch No.: A7AEZ002",
    );
    expect(moxikind.medicines[0].name).toBeNull();
  });

  // Text the reader really produced from the reporter's photos (19 December 2026).
  it("gives the whole company when its name is printed over two lines", () => {
    const strip = [
      "BLUE CROSS",
      "LABORATORIES PVT LTD.",
      "L-17, Verna Industrial",
      "MEFTAL®-P",
      "Each Dispersible Uncoated Tablet Contains:",
      "Mefenamic Acid IP ……………… 100 mg",
      "Excipients ……………………… q.s.",
      "Mfg. Lic. No.: 271",
      "BLUE MADE IN INDIA BY BLUE CROSS",
      "CROSS LABORATORIES PVT LTD.",
    ].join("\n");
    const read = (manufacturer: string | null) =>
      reviseReading(
        blank({
          documentType: "MEDICINE_PACK",
          medicines: [medicine({ name: "MEFTAL®-P", composition: "Mefenamic Acid IP ……………… 100 mg", manufacturer })],
        }),
        strip,
      ).medicines[0];
    expect(read("BLUE CROSS").manufacturer).toBe("BLUE CROSS LABORATORIES PVT LTD.");
    expect(read(null).manufacturer).toBe("BLUE CROSS LABORATORIES PVT LTD.");
    // The strip says it is a tablet, which tells it from the syrup of the same brand.
    expect(read("BLUE CROSS").composition).toBe("Mefenamic Acid IP 100 mg tablet");
    // An address, a licence line or a second company under a whole name is never joined to it.
    for (const [maker, next] of [
      ["Copmed Pharmaceuticals Pvt. Ltd.", "Unit-II, Plot No. 50, Industrial Area"],
      ["SAVA HEALTHCARE LIMITED", "Pharma Estate, Wadhwan City"],
      ["Cipla", "Verna Industrial Estate"],
    ])
      expect(makersIn(["Manufactured by :", maker, next])).toEqual([maker]);
  });

  it("reads a handwritten 'Nasal spray' when the dosing line says nostril, and shows it for checking", () => {
    const read = (name: string, dosing: string) => {
      const text = `A Kumar, 24, M.\nRx\n${name} - 0-0-1\n${dosing}`;
      const compact = reviseReading(blank({ patientName: "A Kumar", medicines: [medicine({ name })] }), text);
      return expandReading(compact, text).medications[0].name;
    };
    for (const word of ["Nard", "Nand", "Nasel"])
      expect(read(`Flutifer ${word} spray`, "2 sprays every nostril for 2 weeks")).toMatchObject({
        value: "Flutifer Nasal spray",
        uncertain: true,
      });
    expect(read("Flutifer Nasal spray", "2 sprays every nostril")).toMatchObject({ uncertain: false });
    // Without the nostrils it is left as written, and so is another kind of spray.
    expect(read("Flutifer Nard spray", "2 sprays daily").value).toBe("Flutifer Nard spray");
    expect(read("Volini spray", "apply near the nostril").value).toBe("Volini spray");
  });

  it("never takes a pack size, PIN code or licence number as the batch", () => {
    const batchOf = (batch: string, transcript: string) =>
      reviseReading(
        blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Zifi 200", batch })] }),
        transcript,
      ).medicines[0].batch;
    expect(batchOf("20 g", "Zifi 200\n20 g")).toBeNull();
    expect(batchOf("173 205", "Plot No. 12, Baddi (HP) 173 205")).toBeNull();
    expect(batchOf("G/25/536", "Mfg. Lic. No.: G/25/536")).toBeNull();
    expect(batchOf("KZ4417A", "B.No. KZ4417A")).toBe("KZ4417A");
    // The label read into the value (seen on a real strip), and labels that are part of the code are kept.
    expect(batchOf("B.NO.KO30267", "B.NO.KO30267 MFD.MAY 23")).toBe("KO30267");
    expect(batchOf("Batch No: AT2201080A", "Batch No: AT2201080A")).toBe("AT2201080A");
    expect(batchOf("LOT LN646K43", "LOT LN646K43")).toBe("LN646K43");
    expect(batchOf("BN12345", "BN12345")).toBe("BN12345");
    expect(batchOf("PTA/02-03", "B.No.PTA/02-03")).toBe("PTA/02-03");
    expect(batchOf("B..STC23196", "B..STC23196 M.R.P.Rs.67.65")).toBe("STC23196");
    // The manufacturing date and pack count read as the batch (real strip, 58-strip test): no batch, not a wrong one.
    expect(batchOf("MFG.11/2022 PER 10 CAPS.", "MFG.11/2022 PER 10 CAPS.\nEXP.10/2024")).toBeNull();
    expect(batchOf("EXP 10/2024", "EXP 10/2024")).toBeNull();
    expect(batchOf("M.R.P. Rs. 45.00", "M.R.P. Rs. 45.00")).toBeNull();
    expect(batchOf("MFG123A", "B.No. MFG123A")).toBe("MFG123A");
  });

  it("reads dates day first, month-year on packs, and month first only on a US form", () => {
    expect(isoDate("22/10/2026")).toEqual({ value: "2026-10-22", uncertain: false });
    expect(isoDate("20-9-2022")).toEqual({ value: "2022-09-20", uncertain: false });
    expect(isoDate("10/2027")).toEqual({ value: "2027-10", uncertain: false });
    expect(isoDate("10/3/00", true)).toEqual({ value: "2000-10-03", uncertain: true });
    // Every way a pack prints a manufacturing or expiry month.
    const packDates = [
      "MAY.2026",
      "MAY-26",
      "MAY'26",
      "May/2026",
      "MAY 2026",
      "05/26",
      "05/2026",
      "05-2026",
      "05.2026",
    ];
    expect(packDates.map((d) => isoDate(d)?.value)).toEqual(Array(packDates.length).fill("2026-05"));
    expect(isoDate("SEP.27")?.value).toBe("2027-09");
    expect(["DEC 28", "DEC-28", "Dec/28", "EXP DEC 28"].map((d) => isoDate(d)?.value)).toEqual(
      Array(4).fill("2028-12"),
    );
    // As the date something happened, "SEP 27" is as likely a day: it is left for the reporter.
    expect(isoDate("SEP 27", false, true)).toBeNull();
    expect(isoDate("22/10/2026", false, true)?.value).toBe("2026-10-22");
  });

  it("forms initials from a name and never keeps the name", () => {
    expect(initialsOf("A. Kumar")).toBe("A.K.");
    expect(initialsOf("ASHVIKA")).toBe("A.");
    expect(initialsOf("John Smith")).toBe("J.S.");
    const reading = expandReading(
      blank({ patientName: "A. Kumar", age: "24", ageUnit: "YEARS", gender: "MALE", weightKg: "54kg" }),
      FLUTIFER_RX,
    );
    expect(JSON.stringify(reading)).not.toMatch(/Kumar/);
    expect(reading.patient.initials.value).toBe("A.K.");
    expect([reading.patient.age.value, reading.patient.weightKg.value]).toEqual(["24", "54"]);
    expect(reading.patient.age.sourceText).toBe("A. K., 24, M. 111/69 mmHg.");
  });

  it("reads a pack date with the next column still attached to it", () => {
    // A real strip: the price column stands beside the dates.
    const text = "B.No. HCL2221 M.R.P. Rs. 86.46\nMFG.AUG.22 PER 15 TABS.\nEXP.JUL.25 (INCLUSIVE OF ALL TAXES)";
    const expiry = (expiryDate: string, mfgDate: string | null = null) =>
      expandReading(
        blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Ajapride M2", mfgDate, expiryDate })] }),
        text,
      ).medications[0].expiryDate;
    expect(expiry("JUL.25 (INCLUSIVE OF ALL TAXES)", "AUG.22 PER 15 TABS.")).toMatchObject({
      value: "2025-07",
      uncertain: false,
    });
    // Two dates in one value: which is the expiry is not known.
    expect(expiry("AUG.22 JUL.25").value).toBeNull();
  });

  it("stops a reading that only repeats itself, and waits for one that still finds something new", async () => {
    const block = ["Yees-D", "Each capsule contains:", ...Array.from({ length: 8 }, (_, i) => `Line ${i}`)];
    const copies = (n: number) => `${Array(n).fill(block.join("\n")).join("\n")}\n`;
    expect(isStuck(copies(3))).toBe(false);
    expect(isStuck(copies(4))).toBe(true);
    expect(isStuck(`${copies(3)}B.No.23441154\n${block[0]}\n`)).toBe(false);
    // The connection is closed, so the model stops too, and what was read is kept.
    let sent = 0;
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        const content = `${block[sent++ % block.length]}\n`;
        c.enqueue(new TextEncoder().encode(`${JSON.stringify({ message: { content }, done: false })}\n`));
      },
      cancel: cancelled,
    });
    const reply = await readOllamaReply(new Response(body), isStuck);
    expect(cancelled).toHaveBeenCalled();
    expect(sent).toBeLessThan(45);
    expect(cleanTranscript(reply.message!.content!)).toBe(block.join("\n"));
  });

  it("takes the later of a pack's two dates as its expiry when the columns were read out of order", () => {
    const reading = expandReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [
          medicine({
            name: "Flutifer",
            batch: "HND0361A",
            mfgDate: "10/2027",
            expiryDate: null,
            manufacturer: "SAVA HEALTHCARE LIMITED",
          }),
        ],
      }),
      FLUTIFER_BOX,
    );
    const m = reading.medications[0];
    expect([m.batchLot.value, m.expiryDate.value, m.manufacturer.value]).toEqual([
      "HND0361A",
      "2027-10",
      "SAVA HEALTHCARE LIMITED",
    ]);
    // Worked out, so it is shown for a check.
    expect(m.expiryDate.uncertain).toBe(true);
    expect(m.batchLot.sourceText).toBe("Batch No.: HND0361A");
  });

  it("gives each prescribed medicine the document's diagnosis as its indication, with source lines", () => {
    const transcript = `Date: 20-9-2022\nClinical Description:\nURTl RR-22/min\nsyp CALPOL (250/5) 4ML Q6H x 3d\nsyp DELCON 3 ML TDS x 5d`;
    const reading = expandReading(
      blank({
        documentDate: "20-9-2022",
        diagnosis: "URTl",
        medicines: [
          medicine({ name: "syp CALPOL (250/5)", dose: "4ML", frequency: "Q6H", duration: "x 3d" }),
          medicine({ name: "syp DELCON", dose: "3 ML", frequency: "TDS", duration: "x 5d" }),
        ],
      }),
      transcript,
    );
    expect(reading.documentDate?.value).toBe("2022-09-20");
    expect(reading.medications.map((m) => m.indication.value)).toEqual(["URTl", "URTl"]);
    expect(reading.medications[0].frequency.sourceText).toBe("syp CALPOL (250/5) 4ML Q6H x 3d");
    expect(chatExtractionSchema.safeParse(reading).success).toBe(true);
  });

  it("corrects the small model's predictable slips the way a careful reader would", () => {
    // US practice script: the dosing line is not a second medicine; "# 42" is a quantity.
    const script = reviseReading(
      blank({
        patientName: "John Smith",
        medicines: [
          medicine({ name: "Amoxicillin 250 mg tablets", dose: "# 42" }),
          medicine({
            name: "T T tablets",
            dose: "2 tablets",
            route: "p.o.",
            frequency: "T.i.d.",
            duration: "X 7 days",
          }),
        ],
      }),
      "Rx Amoxicillin 250 mg tablets # 42\nT T tablets p.o. T.i.d. X 7 days",
    );
    expect(script.medicines).toHaveLength(1);
    expect(script.medicines[0]).toMatchObject({ dose: "2 tablets", frequency: "T.i.d.", duration: "X 7 days" });

    // Moxikind front: a box that says "Rx" is still a pack; the brand is split from the generic text.
    const front = reviseReading(
      blank({
        medicines: [
          medicine({ name: "Amoxycillin & Potassium Clavulanate Tablets IP Moxikind® CV 1 gm", dose: "3 x 6 Tablets" }),
        ],
      }),
      "Rx Amoxycillin & Potassium Clavulanate Tablets IP\nMoxikind® CV 1 gm\n3 x 6 Tablets\nMankind",
    );
    expect(front.documentType).toBe("MEDICINE_PACK");
    expect(front.medicines[0]).toMatchObject({
      name: "Moxikind CV 1 gm",
      composition: "Amoxycillin & Potassium Clavulanate Tablets IP",
      dose: null,
    });

    // Meftal-P strip: the brand on its own line is the name, not the generic text.
    const strip = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ name: "Mefenamic Acid Dispersible Tablets", composition: "Mefenamic Acid IP 100 mg" })],
      }),
      "Rx Mefenamic Acid Dispersible Tablets\nMEFTAL-P\nMfg. Lic. No.: 271\nBLUE\nCROSS",
    );
    expect(strip.medicines[0]).toMatchObject({ name: "MEFTAL-P", composition: "Mefenamic Acid IP 100 mg" });

    // Moxikind back: both ingredient lines of the composition block.
    const back = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ composition: "Potassium Clavulanate Diluted IP equivalent to Clavulanic Acid" })],
      }),
      "Composition:\nEach film coated tablet contains :\nAmoxycillin Trihydrate IP\neq. to Amoxycillin\nPotassium Clavulanate Diluted IP\nequivalent to Clavulanic Acid\nExcipients",
    );
    expect(ingredientsIn(back.medicines[0].composition).sort()).toEqual(["amoxicillin", "clavulanate"]);

    // Four syrups: diagnosis without the vital signs, SOS and "x 5d" despite the handwriting.
    const syrups = reviseReading(
      blank({
        medicines: [
          medicine({ name: "syp DELCON", duration: "x sd" }),
          medicine({ name: "syp MEFTAL-P (100/5)", frequency: "50S" }),
          medicine({ name: "syp CALPOL (250/5)", frequency: "SDS" }),
        ],
      }),
      cleanTranscript(
        "Clinical Description:\nURTl RR-22/min\nsyp DELCON 3 ML TDS x sd\nsyp MEFTAL-P (100/5) 3 ML 50s\nsyp CALPOL (250/5) 4 ML SDS",
      ),
    );
    expect(syrups.diagnosis).toBe("URTI");
    expect(syrups.medicines.map((m) => [m.duration, m.frequency])).toEqual([
      // "TDS" is written on its line; the model had left it out.
      ["x 5d", "TDS"],
      [null, "SOS"],
      [null, "SOS"],
    ]);
  });

  it("hides a name found in the text even when the model did not report it, in every value and quote", () => {
    const transcript =
      "Patient Name: Ramesh Iyer Age: 40\nDate: 12/11/2026\nRamesh Iyer complains of rash\nTab Cefixime 200mg BD x 5d";
    const reading = expandReading(
      blank({
        patientName: null,
        documentDate: "12/11/2026",
        reactionDetails: "Ramesh Iyer complains of rash",
        medicines: [medicine({ name: "Tab Cefixime 200mg", frequency: "BD" })],
      }),
      transcript,
    );
    expect(JSON.stringify(reading)).not.toMatch(/Ramesh|Iyer/i);
    expect(reading.patient.initials.value).toBe("R.I.");
    expect(reading.reaction.description.value).toBe("R. I. complains of rash");
    // "c/o" in an address means "care of": it is never read as a diagnosis.
    const address = reviseReading(
      blank({ medicines: [medicine({ name: "Tab Cefixime 200mg" })] }),
      "c/o Suresh Nair\nRx\nTab Cefixime 200mg",
    );
    expect(address.diagnosis).toBeNull();
  });

  it("marks a value no transcript line supports as uncertain", () => {
    expect(sourceLine(["Batch No.: A7AEZ002"], "ZZ999")).toBeNull();
    const reading = expandReading(blank({ medicines: [medicine({ name: "Augmentin 625" })] }), FLUTIFER_RX);
    expect(reading.medications[0].name.uncertain).toBe(true);
  });
});

describe("two-step local reading: the double-read check", () => {
  // Two real readings of the same handwritten prescription: the brand was misread differently each time.
  const FIRST =
    "22/10/2026. 54kg\nA. Kumar, 24, M. 111/69 mmHg.\nRx\nPlutifer Nand spray - 0-0-1\n2 sprays every nostril for 2 weeks";
  const SECOND =
    "22/10/2026. 54kg.\nA. Kumar, 24, M. 111/69 mmHg.\nRx\nPlatifier Nand spray -0-0-1\n2 sprays every nostril for 2 weeks";

  it("measures agreement by words, ignoring line breaks and punctuation", () => {
    expect(
      sharedWords("Each tablet contains:\nMefenamic Acid IP 100 mg", "Each tablet contains: Mefenamic Acid IP 100 mg"),
    ).toBe(1);
    expect(sharedWords(FIRST, SECOND)).toBeGreaterThan(0.9);
    expect(sharedWords("Tab Dexamethasone 100 mg daily", SECOND)).toBeLessThan(0.3);
  });

  it("marks only the value the second reading does not confirm", () => {
    const reading = expandReading(
      blank({
        documentDate: "22/10/2026",
        medicines: [medicine({ name: "Plutifer Nand spray", frequency: "0-0-1", dose: "2 sprays every nostril" })],
      }),
      FIRST,
      confirmedBy(SECOND),
    );
    const m = reading.medications[0];
    expect([m.name.uncertain, m.frequency.uncertain, m.dose.uncertain]).toEqual([true, false, false]);
    expect(reading.documentDate?.uncertain).toBe(false);
  });

  const compactReply = JSON.stringify(
    blank({ medicines: [medicine({ name: "Plutifer Nand spray", frequency: "0-0-1" })] }),
  );
  function ollama(...contents: (string | Error)[]) {
    const fetchImpl = vi.fn(async () => {
      const next = contents.shift();
      if (next instanceof Error) throw next;
      return new Response(JSON.stringify({ message: { content: next }, eval_count: 10 }), { status: 200 });
    });
    const provider = createTwoStepProvider({
      baseUrl: "http://localhost:11434",
      visionModel: "vision",
      textModel: "text",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const read = () =>
      provider.generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
        schema: chatExtractionSchema,
      });
    return { fetchImpl, read };
  }

  it("reads the photo twice and keeps a reading both agree on", async () => {
    const { fetchImpl, read } = ollama(FIRST, SECOND, compactReply);
    const { output, meta } = await read();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(output.readability).toBe("CLEAR");
    expect(output.medications[0].name.uncertain).toBe(true);
    expect(output.medications[0].frequency.uncertain).toBe(false);
    expect(meta).toMatchObject({ steps: 3 });
  });

  it("flags every value when the two readings only partly agree", async () => {
    const partly =
      "22/10/2026. 54kg\nA. Kumar, 24, M. 111/69 mmHg.\nRx\nPlutifer Nand spray - 0-0-1\nTwo puffs daily x 10 days";
    const { output, meta } = await ollama(FIRST, partly, compactReply).read();
    const agreement = (meta as { agreement: number }).agreement;
    expect(agreement).toBeGreaterThanOrEqual(AGREEMENT_LOW);
    expect(agreement).toBeLessThan(AGREEMENT_CLEAR);
    expect(output.readability).toBe("PARTIAL");
    // The frequency is in both readings, but neither reading can be trusted as it is.
    expect(output.medications[0].frequency).toMatchObject({ value: "0-0-1", uncertain: true });
  });

  it("flags only values that are there", () => {
    const reading = flagEverything({ a: { value: "x", uncertain: false }, b: [{ value: null, uncertain: false }] });
    expect(reading).toEqual({ a: { value: "x", uncertain: true }, b: [{ value: null, uncertain: false }] });
  });

  it("fills nothing in when the two readings disagree: the model was inventing", async () => {
    const invented = "Drug interaction: long acting\nDosage form: oral tablet\nDate of last visit: 20/05/2023";
    const { fetchImpl, read } = ollama(FIRST, invented, compactReply);
    await expect(read()).rejects.toThrow(AiError);
    await expect(ollama(FIRST, invented, compactReply).read()).rejects.toThrow(/two readings of it disagree/);
    // Refused before the structuring step: no time spent on a reading that cannot be trusted.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("sends chat answers to the chat model, documents to the structurer, and the access key with every call", async () => {
    const bodies: { model: string; auth: string | null }[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { model: string };
      bodies.push({ model: body.model, auth: new Headers(init.headers).get("authorization") });
      const content =
        body.model === "vision" ? FIRST : body.model === "text" ? compactReply : '{"updates":[],"roles":[]}';
      return new Response(JSON.stringify({ message: { content }, eval_count: 1 }), { status: 200 });
    });
    const provider = createTwoStepProvider({
      baseUrl: "https://models.example.test",
      visionModel: "vision",
      textModel: "text",
      chatModel: "chat",
      apiKey: "test-token",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await provider.generate({ task: "chat", system: "", prompt: "rash on 2/11", schema: z.object({}).passthrough() });
    await provider.generate({
      task: "extract-document",
      system: "",
      prompt: "",
      document: { bytes: new Uint8Array([1]), mimeType: "image/jpeg" },
      schema: chatExtractionSchema,
    });
    expect(bodies.map((b) => b.model)).toEqual(["chat", "vision", "vision", "text"]);
    expect(bodies.every((b) => b.auth === "Bearer test-token")).toBe(true);
  });

  it("uses the first reading as before when the check reading fails", async () => {
    const { read } = ollama(FIRST, new Error("timeout"), compactReply);
    const { output, meta } = await read();
    expect(output.medications[0].name.value).toBe("Plutifer Nasal spray");
    expect(output.medications[0].dose.uncertain).toBe(false);
    expect(meta).toMatchObject({ steps: 2 });
  });
});

describe("two-step local reading: the close-up of a pack's batch/date block", () => {
  const v = (value: string | null, uncertain = false) => ({ value, sourceText: value, uncertain, approximate: false });
  const same = (a: string, b: string) => a === b;

  it("trusts what the whole photo and the close-up agree on, and flags everything else", () => {
    expect(combineReadings(v("2028-02"), v("2028-02"), same)).toMatchObject({ value: "2028-02", uncertain: false });
    expect(combineReadings(v("2028-02", true), v("2028-02", true), same).uncertain).toBe(true);
    expect(combineReadings(v(null), v("2028-02"), same)).toMatchObject({ value: "2028-02", uncertain: true });
    expect(combineReadings(v("2028-02"), v(null), same)).toMatchObject({ value: "2028-02", uncertain: true });
    // They differ: neither is more often right, so the whole-photo value stays, shown for checking.
    expect(combineReadings(v("HND0361A"), v("NNB0361A"), same)).toMatchObject({ value: "HND0361A", uncertain: true });
  });

  it("shows the vision model a smaller copy only when one is set, and the whole photo when the helper has none", async () => {
    const full = Buffer.from([1, 2, 3]).toString("base64");
    const text = "Zifi 200\nCefixime Tablets IP\nMfd. by: Cipla Ltd.";
    const reading = JSON.stringify(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Zifi 200" })] }),
    );
    async function read(readingPixels: number | undefined, copy: () => Response) {
      const helperBodies: Record<string, number[]> = {};
      const images: string[] = [];
      const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
        const { pathname, search } = new URL(url);
        if (pathname !== "/api/chat") helperBodies[pathname + search] = [...(init.body as Uint8Array)];
        if (pathname === "/reading-copy") return copy();
        if (pathname === "/read-text")
          return Response.json({ views: [text.split("\n").map((t) => ({ text: t, score: 1 }))] });
        if (pathname === "/date-crops") return Response.json({ found: false, score: 0, crops: [] });
        const image = JSON.parse(init.body as string).messages[0].images?.[0];
        if (image) images.push(image);
        return Response.json({ message: { content: image ? text : reading }, eval_count: 5 });
      });
      const { output } = await createTwoStepProvider({
        baseUrl: "http://localhost:11434",
        visionModel: "vision",
        textModel: "text",
        detectorUrl: "http://127.0.0.1:11500/",
        readingPixels,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }).generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
        schema: chatExtractionSchema,
      });
      expect(output.medications).toHaveLength(1);
      return { images: new Set(images), helperBodies };
    }
    const small = () => Response.json({ jpeg: "c21hbGw=" });

    const off = await read(undefined, small);
    expect(off.images).toEqual(new Set([full]));
    expect(Object.keys(off.helperBodies).some((k) => k.startsWith("/reading-copy"))).toBe(false);

    const on = await read(2_000_000, small);
    expect(on.images).toEqual(new Set(["c21hbGw="]));
    // The helper's own reading and the close-up of the batch/date block keep the full photo.
    expect(on.helperBodies).toEqual({
      "/reading-copy?pixels=2000000": [1, 2, 3],
      "/read-text": [1, 2, 3],
      "/date-crops": [1, 2, 3],
    });

    for (const none of [
      () => Response.json({ jpeg: null }), // already small
      () => Response.json({ error: "Not found." }, { status: 404 }), // an older helper
      () => new Response("not json"),
      () => {
        throw new TypeError("fetch failed");
      },
    ])
      expect((await read(2_000_000, none)).images).toEqual(new Set([full]));
  });

  // Fictional pack: the whole photo misses the expiry; the close-up of the stamped block has it.
  const WHOLE = "Zifi 200\nCefixime Tablets IP\nB.No. KZ4417A\nMfd. by: Cipla Ltd.";
  const BLOCK = "B.No. KZ4417A\nMFG. 03/2026\nEXP. 02/2028";
  const pack = (m: Partial<CompactReading["medicines"][number]>) =>
    JSON.stringify(blank({ documentType: "MEDICINE_PACK", medicines: [medicine(m)] }));
  function service(helper: unknown, ...ollama: string[]) {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/read-text")) return new Response("{}", { status: 501 }); // no text engine installed
      if (url.endsWith("/date-crops")) {
        if (helper instanceof Error) throw helper;
        return new Response(JSON.stringify(helper), { status: 200 });
      }
      return new Response(JSON.stringify({ message: { content: ollama.shift() }, eval_count: 5 }), { status: 200 });
    });
    const provider = createTwoStepProvider({
      baseUrl: "http://localhost:11434",
      visionModel: "vision",
      textModel: "text",
      detectorUrl: "http://127.0.0.1:11500",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const read = () =>
      provider.generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
        schema: chatExtractionSchema,
      });
    return { fetchImpl, read };
  }

  it("reads the block close up, keeps the orientation that has the dates, and combines the two readings", async () => {
    const helper = {
      found: true,
      score: 0.93,
      crops: [
        { angle: 0, jpeg: "QUJD" },
        { angle: 180, jpeg: "QUJD" },
      ],
    };
    const { read } = service(
      helper,
      WHOLE,
      WHOLE,
      pack({ name: "Zifi 200", composition: "Cefixime Tablets IP", batch: "KZ4417A", manufacturer: "Cipla Ltd." }),
      BLOCK,
      BLOCK,
      pack({ batch: "KZ4417A", mfgDate: "03/2026", expiryDate: "02/2028" }),
      "8Z0 VZ", // the upside-down turn reads as nothing: not used
    );
    const { output, meta } = await read();
    const m = output.medications[0];
    expect(m.batchLot).toMatchObject({ value: "KZ4417A", uncertain: false });
    expect(m.expiryDate).toMatchObject({ value: "2028-02", uncertain: true });
    expect(m.name.value).toBe("Zifi 200");
    expect(meta).toMatchObject({ zoom: { found: true, score: 0.93, angle: 0 } });
  });

  it("keeps the whole-photo reading as it is when the helper is not running or finds no block", async () => {
    for (const helper of [new Error("connection refused"), { found: false, score: 0, crops: [] }]) {
      const { read } = service(helper, WHOLE, WHOLE, pack({ name: "Zifi 200", batch: "KZ4417A" }));
      const { output, meta } = await read();
      expect(output.medications[0].batchLot).toMatchObject({ value: "KZ4417A", uncertain: false });
      expect(meta).toMatchObject({ zoom: { found: false } });
    }
  });
});

describe("the independent text check", () => {
  const compact = (batch: string | null, expiryDate: string | null) =>
    blank({
      documentType: "MEDICINE_PACK",
      medicines: [
        medicine({ name: "Flutifer", batch, expiryDate, mfgDate: "11/2025", manufacturer: "Sava Healthcare Limited" }),
      ],
    });
  const TRANSCRIPT = [
    "Flutifer",
    "Batch No.: HND0361A",
    "Mfg. Date: 11/2025",
    "Expiry Date: 10/2027",
    "Manufactured by : SAVA HEALTHCARE LIMITED",
    "Plot No. 507-B to 512, G.I.D.C. Estate, Wadhwan City",
  ].join("\n");
  const PRINT = TRANSCRIPT.replace("HND0361A", "NND0361A")
    .split("\n")
    .map((text) => ({ text, score: 0.96 }));
  const service = (views: unknown, ...models: unknown[]) => {
    const calls: string[] = [];
    const fetchImpl = async (input: string) => {
      const url = String(input);
      calls.push(url.slice(url.lastIndexOf("/") + 1));
      if (url.endsWith("/read-text"))
        return views ? new Response(JSON.stringify({ views })) : new Response("{}", { status: 501 });
      if (url.endsWith("/date-crops")) return new Response(JSON.stringify({ found: false, score: 0, crops: [] }));
      const next = models.shift();
      const content = typeof next === "string" ? next : JSON.stringify(next);
      return new Response(JSON.stringify({ message: { content }, eval_count: 5 }));
    };
    const provider = createTwoStepProvider({
      baseUrl: "http://localhost:11434",
      visionModel: "vision",
      textModel: "text",
      detectorUrl: "http://127.0.0.1:11500",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const read = () =>
      provider.generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
        schema: chatExtractionSchema,
      });
    return { calls, read };
  };

  it("offers both readings of a batch they disagree on, and reads clear print once", async () => {
    const { calls, read } = service([PRINT], TRANSCRIPT, compact("HND0361A", "10/2027"));
    const m = (await read()).output.medications[0];
    expect(m.batchLot).toMatchObject({ value: "NND0361A", alternative: "HND0361A", uncertain: true });
    expect(m.expiryDate).toMatchObject({ value: "2027-10", uncertain: false });
    // One look by the vision model and one structuring call: no second look and no close-up.
    expect(calls.filter((c) => c === "chat")).toHaveLength(2);
    expect(calls).not.toContain("date-crops");
  });

  it("is certain of a batch both read, and fills in one only the engine read", async () => {
    const same = service([PRINT], TRANSCRIPT.replace("HND", "NND"), compact("NND0361A", "10/2027"));
    expect((await same.read()).output.medications[0].batchLot).toMatchObject({ value: "NND0361A", uncertain: false });
    const lost = TRANSCRIPT.replace("Batch No.: HND0361A\n", "");
    const missed = service([PRINT], lost, compact(null, "10/2027"));
    expect((await missed.read()).output.medications[0].batchLot).toMatchObject({ value: "NND0361A", uncertain: true });
  });

  it("reads the photo twice, as before, when the engine is missing or cannot read the writing", async () => {
    for (const views of [null, [[{ text: "Flubifer Nwnd spany", score: 0.6 }]]]) {
      const { calls, read } = service(views, TRANSCRIPT, TRANSCRIPT, compact("HND0361A", "10/2027"));
      const m = (await read()).output.medications[0];
      expect(m.batchLot).toMatchObject({ value: "HND0361A", uncertain: false });
      expect(calls.filter((c) => c === "chat")).toHaveLength(3);
    }
  });

  it("flags a number the print does not have, even on a line that otherwise agrees", () => {
    const line = "Each film coated tablet contains Amoxycillin 815 mg";
    const printed = "Each film coated tablet contains Amoxycillin 875 mg";
    expect(confirmedBy(printed)("815 mg", line)).toBe(true);
    expect(confirmedByPrint(printed)("815 mg", line)).toBe(false);
    expect(confirmedByPrint(printed)("875 mg", printed)).toBe(true);
  });
});

describe("pack names: what a reader never takes for the name", () => {
  // Transcripts the 8B vision model wrote for real phone photos of boxes (pack-names benchmark), with the name the
  // trained structurer picked.
  const named = (picked: string, transcript: string, extra: Partial<CompactReading["medicines"][number]> = {}) => {
    const revised = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: picked, ...extra })] }),
      transcript,
    );
    const m = expandReading(revised, transcript).medications[0];
    return { name: m.name.value, flagged: m.name.uncertain, composition: revised.medicines[0].composition };
  };

  const contents = (name: string | null, composition: string, transcript: string) =>
    reviseReading(blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name, composition })] }), transcript)
      .medicines[0];

  it("keeps an ingredient the app has never heard of, when the pack prints it", () => {
    expect(contents("Corasore", "heptaminol", "Corasore®\nheptaminol\nFor\nhypotension").composition).toBe(
      "heptaminol",
    );
    expect(contents("GENGIGEL", "Hyaluronic Acid", "GENGIGEL®\nHyaluronic Acid").composition).toBe("Hyaluronic Acid");
    expect(
      contents(
        "Bronchicum",
        "Thyme fluid extract 0.325 gm/5ml Primula fluid extract 0.162 gm/5ml SANOFI",
        "Bronchicum®\nFor productive cough\nThyme fluid extract 0.325 gm/5ml\nPrimula fluid extract 0.162 gm/5ml\nSANOFI",
      ).composition,
    ).toBe("Thyme fluid extract 0.325 gm/5ml Primula fluid extract 0.162 gm/5ml");
    // A slogan, the size or the brand again is still not a composition.
    for (const text of ["help in the healthiness of joints", "Rapid Relief", "20 g", "LA-VIE gel"])
      expect(contents("LA-VIE gel", text, `LA-VIE gel\n${text}\n50 g`).composition).toBeNull();
  });

  it("takes the words printed around a composition out of it", () => {
    expect(
      contents(
        "AMRIZOLE 500 mg",
        "Metronidazole 500 mg Antiprotozoal | Anaerobicidal",
        "AMRIZOLE 500 mg\nMetronidazole 500 mg\nAntiprotozoal | Anaerobicidal\n20\nFilm Coated Tablets",
      ).composition,
    ).toBe("Metronidazole 500 mg");
    expect(
      contents(
        "LAMISIL 1%",
        "Terbinafine hydrochloride LAMISIL 1% Broad spectrum antifungal Cream 15 g",
        "Terbinafine hydrochloride\nLAMISIL 1%\nBroad spectrum antifungal Cream\n15 g Cream",
      ).composition,
    ).toBe("Terbinafine hydrochloride 1% cream");
    expect(
      contents(
        "Megamox Amoxicillin",
        "Amoxicillin + Clavulanic Acid Broad Spectrum Antibiotic 625 mg Film coated tablets",
        "Megamox Amoxicillin +\nClavulanic Acid\n625 mg\nBroad Spectrum Antibiotic\n14 Film coated tablets\nhikma.",
      ),
    ).toMatchObject({ name: "Megamox", composition: "Amoxicillin + Clavulanic Acid 625 mg tablets" });
  });

  it("adds a strength printed on a line of its own, and never a pack size", () => {
    expect(
      contents("Fenistil", "DIMETHINDENE MALEATE", "15ml\n1mg / 1ml\nDIMETHINDENE MALEATE\nDrops\nFenistil")
        .composition,
    ).toBe("DIMETHINDENE MALEATE 1mg / 1ml");
    expect(contents("Diclac", "Diclofenac Sodium", "Diclac\nDiclofenac Sodium\n30 gm").composition).toBe(
      "Diclofenac Sodium",
    );
    // "C-VIT" names no ingredient itself, so it is the brand of the vitamin C printed below it.
    expect(contents("C-VIT", "Vitamin C", "C-VIT\nOral Drops\nVitamin C\n100 mg / 1 ml\n15 ml")).toMatchObject({
      name: "C-VIT",
      composition: "Vitamin C 100 mg / 1 ml",
    });
  });

  it("puts back a strength the transcript prints right after its ingredient", () => {
    const of = (composition: string, transcript: string) =>
      reviseReading(
        blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Rabiwok DSR", composition })] }),
        `Rabiwok DSR\nEach hard gelatin capsule contains:\n${transcript}\nExcipients .... q.s.`,
      ).medicines[0].composition;
    // A real strip (20 December 2026): the text model left both strengths out.
    const printed =
      "Rabeprazole Sodium IP ........ 20mg\n(as enteric coated pellets)\nDomperidone IP ............. 30mg\n(as sustained release pellets)";
    const read = "Rabeprazole Sodium IP (as enteric coated pellets) & Domperidone IP (as sustained release pellets)";
    expect(of(read, printed)).toMatch(
      /^Rabeprazole Sodium IP 20 ?mg \(as enteric coated pellets\) & Domperidone IP 30 ?mg \(as sustained release pellets\)/,
    );
    // A mineral is also part of the fillers: "Magnesium 150 mg Stearate" was the first try on a real strip.
    const filler = "Nicotinamide, Magnesium, Magnesium Stearate";
    expect(of(filler, "Nicotinamide 18 mg\nMagnesium 150 mg\nMagnesium Stearate")).toMatch(
      /^Nicotinamide 18 mg, Magnesium, Magnesium Stearate/,
    );
    // A mineral salt stands between, and one amount written two ways is one amount.
    const twice = "Novastat\nRosuvastatin Calcium IP 10 mg\nROSUVASTATIN CALCIUM IP 10.0 MG";
    expect(contents("Novastat", "Rosuvastatin Calcium IP", twice).composition).toBe("Rosuvastatin Calcium IP 10 mg");
    // Two different strengths on the pack: neither is chosen.
    const two = "Vomidon\nDomperidone IP 10 mg\nDomperidone IP 30 mg";
    expect(contents("Vomidon", "Domperidone IP", two).composition).toBe("Domperidone IP");
    // The strength belongs to the base it is "equivalent to", and is there once.
    const salt = "Esomeprazole Magnesium Trihydrate IP equivalent to Esomeprazole 40 mg";
    expect(contents("Neksium", salt, `Neksium\n${salt}\nEsomeprazole 40 mg`).composition).toBe(salt);
  });

  it("doubts a composition where one ingredient has a strength and another has none", () => {
    // A real strip prints "Glimepiride IP 2mg"; the 2 mg was not read (20 December 2026).
    expect(strengthMissing("Metformin Hydrochloride IP 500 mg Glimepiride IP tablet")).toBe(true);
    expect(strengthMissing("Metformin Hydrochloride IP 500 mg Glimepiride IP 2 mg tablet")).toBe(false);
    expect(strengthMissing("Metformin and Glimepiride tablets")).toBe(false); // the pack may print none here
    expect(strengthMissing("Cefixime Trihydrate IP eq. to Cefixime 200 mg, Magnesium Stearate")).toBe(false);
  });

  it("leaves a company's certificates out of its name", () => {
    const printed = "Indo Rama Engineers (WHO-GMP & ISO 9001 : 2015 Certified Co.)";
    // Whether the model picked the company, with its certificates, or left it out.
    for (const manufacturer of [printed, null]) {
      const reading = blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ name: "Innovfol", composition: "Mecobalamin 1500 mcg", manufacturer })],
      });
      const transcript = `Innovfol\nMecobalamin 1500 mcg\nMfd. by: ${printed}`;
      expect(reviseReading(reading, transcript).medicines[0].manufacturer).toBe("Indo Rama Engineers");
    }
  });

  it("never turns micrograms into grams", () => {
    const transcript = cleanTranscript(
      "Foradil® 12 mcg\nEach capsule contains:\n12 \u03bcg formoterol fumarate dihydrate",
    );
    expect(transcript).toContain("12 \u00b5g formoterol");
    expect(contents("Foradil 12 mcg", "12 g formoterol fumarate dihydrate", transcript).composition).toMatch(
      /^12 (?:mcg|µg) formoterol fumarate dihydrate capsule$/,
    );
    // A strength really printed in grams stays as it is.
    expect(contents("Monocef", "Ceftriaxone 1 g", "Monocef\nCeftriaxone 1 g").composition).toBe("Ceftriaxone 1 g");
  });

  it("gives one medicine for one pack when the company or the range was listed as another", () => {
    const revised = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [
          medicine({ name: "Mucophylline", composition: "Bromohexine hydrochloride 4mg/5ml" }),
          medicine({ name: "Misr Company for Pharmaceuticals", composition: "360 ml Syrup", batch: "K4417" }),
        ],
      }),
      "Mucophylline\nMucolytic\nBromohexine hydrochloride 4mg/5ml\n360 ml Syrup\nMisr Company for Pharmaceuticals\nB.No. K4417",
    );
    expect(revised.medicines.map((m) => [m.name, m.batch])).toEqual([["Mucophylline", "K4417"]]);
    const zantac = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [
          medicine({ name: "Zantac®", composition: "Ranitidine 150 mg" }),
          medicine({ name: "ClaxoSmithKline", composition: "GSK" }),
        ],
      }),
      "Zantac®\nRanitidine 150 mg\n20 film coated tablets\nClaxoSmithKline\nGSK",
    );
    expect(zantac.medicines).toHaveLength(1);
    // Two packs in one photo are still two medicines.
    const two = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [medicine({ name: "Dolo 650", batch: "DL1" }), medicine({ name: "Zifi 200", batch: "ZF2" })],
      }),
      "Dolo 650\nB.No. DL1\nZifi 200\nB.No. ZF2",
    );
    expect(two.medicines.map((m) => m.batch)).toEqual(["DL1", "ZF2"]);
  });

  it("takes the brand, not the company printed on the box, and shows it for checking", () => {
    expect(
      named(
        "DIAMOND EGYPT",
        "BENOGEN\nhelp in the healthiness of joints\nWeight of Package 100g\n10 Sachet\nDIAMOND EGYPT\nPHARMA",
      ),
    ).toMatchObject({ name: "BENOGEN", flagged: true });
    expect(
      named(
        "MINAPHARM",
        "MINAPHARM\nCiprofloxacin HCI—500 mg\nMetronidazole — 500 mg\nCiprodi azole\n20 film coated tablets\nManufactured by\nFor Pharmaceuticals & Chemical Industries",
        { composition: "Ciprofloxacin HCI—500 mg; Metronidazole — 500 mg; Ciprodi azole" },
      ),
    ).toEqual({
      name: "Ciprodi azole",
      flagged: true,
      composition: "Ciprofloxacin HCl—500 mg; Metronidazole — 500 mg",
    });
    // The word marked ® is the brand.
    expect(
      named(
        "LEO",
        "LEO\nFucidin®\nPRESCRIPTION MEDICINE (NZ)\nEach g contains:\nFusidic acid Ph.Eur. 20 mg\nAntibiotic",
      ),
    ).toMatchObject({ name: "Fucidin", flagged: true });
  });

  it("never cuts a brand at an accented letter", () => {
    const transcript = "BAYER\nClarínase™\nLORATADINE AND PSEUDOEPHEDRINE\n• Long-Acting\n14 Repetabs™";
    expect(named("Clarínase™", transcript).name).toBe("Clarinase");
    expect(named("BAYER", transcript)).toMatchObject({ name: "Clarinase", flagged: true });
  });

  it("takes the brand, not a volume or strength", () => {
    expect(
      named(
        "15ml",
        "15ml\nOral administration\n1mg / 1ml\nDIMETHINDENE MALEATE\nAntipruritic,\nAntihistaminic,\nAntiallergic.\nDrops\nFenistil",
      ),
    ).toMatchObject({ name: "Fenistil", flagged: true });
  });

  it("takes the brand, not a category, a range or a company named on another line", () => {
    expect(
      named(
        "Nerve Tonic",
        "Milga\nNerve Tonic\n40\nFilm coated tablets\nBenfotiamine 40 mg + Vitamin B12 250 mcg\nEVA\nGROUP LIMITED",
      ),
    ).toMatchObject({ name: "Milga", flagged: true });
    // "Orchidia" above "Pharmaceutical Ind." is the maker; the brand is printed one word to a line.
    expect(
      named(
        "Orchidia",
        "Tears\nGuard\nHydroxypropyl methyl-\ncellulose 0.3%\nArtificial Tears & Lubricant\nSterile Ophthalmic Solution\n15 ml\nOrchidia\nPharmaceutical Ind.",
      ),
    ).toMatchObject({ name: "Tears Guard", flagged: true });
    // "DERMA" is the range; "GLOBAL NAPI" is the company, printed in full further down.
    expect(
      named(
        "DERMA",
        "15 g Cream\nDERMA\nGLOBAL NAPI\nPridocaine\nLidocaine/Prilocaine\nGLOBAL NAPI PHARMACEUTICALS\nwww.globalnapi.com\nGNP",
        { composition: "Lidocaine/Prilocaine Pridocaine" },
      ),
    ).toEqual({ name: "Pridocaine", flagged: true, composition: "Lidocaine/Prilocaine" });
  });

  it("finds a brand printed in front of the generic name when none was picked", () => {
    expect(
      named(
        "",
        "Megamox Amoxicillin +\nClavulanic Acid\n625 mg\nBroad Spectrum Antibiotic\n14 Film coated tablets\nhikma.",
        { name: null, composition: "Amoxicillin + Clavulanic Acid 625 mg" },
      ),
    ).toMatchObject({ name: "Megamox", flagged: true });
    // A face with only the generic text still has no brand.
    expect(
      named("", "Paracetamol Tablets IP\n500 mg\nEach uncoated tablet contains:\nParacetamol IP 500 mg", {
        name: null,
        composition: "Paracetamol IP 500 mg",
      }).name,
    ).toBeNull();
  });

  it("takes the brand off a price sticker as the box prints it", () => {
    expect(
      named(
        "VISERALGINE SYRUP 120 ML 11.25",
        "120 ml\nSyrup\nVISCERALGINE\nTiemonium methyl sulfate\nSpasmolytic\nVISERALGINE SYRUP 120 ML 11.25\n03/2024 996",
      ),
    ).toMatchObject({ name: "VISCERALGINE", flagged: true });
    // A strength after the form is part of the name, not a sticker.
    expect(named("Augmentin Tablets 625", "Augmentin Tablets 625\nAmoxycillin and Potassium Clavulanate").name).toBe(
      "Augmentin Tablets 625",
    );
  });

  it("drops a 'medicine' that is only what the pack is for", () => {
    const transcript =
      "Bronchodilator\n2 - adrenergic stimulant\n30 capsules of 12 g with\n1 inhaler\nNOVARTIS\nFOradil® 12 mcg\nformoterol fumarate dihydrate";
    const revised = reviseReading(
      blank({
        documentType: "MEDICINE_PACK",
        medicines: [
          medicine({ name: "Bronchodilator", composition: "adrenergic stimulant" }),
          medicine({ name: "Foradil 12 mcg", composition: "formoterol fumarate dihydrate" }),
        ],
      }),
      transcript,
    );
    expect(revised.medicines.map((m) => m.name)).toEqual(["Foradil 12 mcg"]);
  });

  it("keeps a good brand as the model read it, unflagged", () => {
    expect(named("All-Vent Syrup", "All-Vent\nSyrup\n125 ml\nMucolytic")).toMatchObject({ flagged: false });
    expect(named("AMRIZOLE 500 mg", "AMRIZOLE 500 mg\nMetronidazole 500 mg\n20 Tablets")).toMatchObject({
      name: "AMRIZOLE 500 mg",
      flagged: false,
    });
  });
});

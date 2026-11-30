import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { chatExtractionSchema } from "@/lib/domain/chat-extraction";
import { AiError } from "@/server/ai/provider";
import {
  AGREEMENT_CLEAR,
  AGREEMENT_LOW,
  cleanTranscript,
  combineReadings,
  confirmedBy,
  createTwoStepProvider,
  flagEverything,
  sharedWords,
  expandReading,
  ingredientsIn,
  initialsOf,
  isoDate,
  reviseReading,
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
      composition: "Montelukast Sodium IP eq. to Montelukast 10 mg",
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
    expect(back.medicines[0]).toMatchObject({ name: null, composition: "Aspirin IP 75 mg" });
    // "equivalent to Clavulanic Acid" (the reporter's Moxikind back, 30 November 2026): not a name either.
    const moxikind = reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "equivalent", batch: "A7AEZ002" })] }),
      "Each film coated tablet contains :\nAmoxycillin Trihydrate IP\neq. to Amoxyccilin\n875 mg\nPotassium Clavulanate Diluted IP\nequivalent to Clavulanic Acid\n125 mg\nBatch No.: A7AEZ002",
    );
    expect(moxikind.medicines[0].name).toBeNull();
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
      ["x 5d", null],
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
    expect(output.medications[0].name.value).toBe("Plutifer Nand spray");
    expect(output.medications[0].name.uncertain).toBe(false);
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

  // Fictional pack: the whole photo misses the expiry; the close-up of the stamped block has it.
  const WHOLE = "Zifi 200\nCefixime Tablets IP\nB.No. KZ4417A\nMfd. by: Cipla Ltd.";
  const BLOCK = "B.No. KZ4417A\nMFG. 03/2026\nEXP. 02/2028";
  const pack = (m: Partial<CompactReading["medicines"][number]>) =>
    JSON.stringify(blank({ documentType: "MEDICINE_PACK", medicines: [medicine(m)] }));
  function service(helper: unknown, ...ollama: string[]) {
    const fetchImpl = vi.fn(async (url: string) => {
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
      composition: "Ciprofloxacin HCI—500 mg; Metronidazole — 500 mg",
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

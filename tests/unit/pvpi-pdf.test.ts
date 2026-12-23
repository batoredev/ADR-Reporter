import { PDFDocument, PDFTextField } from "pdf-lib";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import fieldMap from "../../docs/reference/adrrf-v1.4-field-map.json";
import { generatePvpiPdf, setFormTemplateLoader, type PdfOptions } from "@/server/pdf/pvpi-form";
import { setIndicFontLoader } from "@/server/pdf/indic-text";
import { concomitant, medicine, snapshot } from "../fixtures/snapshot";

const F = fieldMap.fields;
const row = fieldMap.suspectedMedicines.rows[0];
const options: PdfOptions = {
  mode: "approved",
  caseNumber: "ADR-900",
  versionLabel: "v1",
  generatedOn: "25/10/2026",
  fictional: true,
  flatten: false,
};

const PROTECTED = [
  ...Object.values(fieldMap.neverFillAutomatically),
  F["reporter.signature"],
  ...fieldMap.suspectedMedicines.rows.map((r) => r.causalityAssessment),
];

describe("PvPI PDF generation", () => {
  it("rejects a changed template and can retry with the original without caching the failure", async () => {
    const original = await readFile("docs/reference/ADRRF_2.pdf");
    const changed = new Uint8Array(original);
    changed[100] ^= 1;
    let hits = 0;
    setFormTemplateLoader(async () => (++hits === 1 ? changed : original));
    try {
      await expect(generatePvpiPdf(snapshot({}), options).then(() => "unexpected success")).rejects.toThrow(
        /reviewed template/,
      );
      await expect(generatePvpiPdf(snapshot({}), options)).resolves.toHaveProperty("bytes");
      expect(hits).toBe(2);
    } finally {
      setFormTemplateLoader(async () => original);
    }
  });
  it("never fills AMC/NCC identifiers, causality, receiving personnel or the signature", async () => {
    const full = snapshot({
      suspectedMedicines: [0, 1, 2, 3].map((i) => medicine({ name: `Medicine ${i + 1}`, position: i })),
    });
    const result = await generatePvpiPdf(full, options);
    for (const name of PROTECTED) expect(result.filledFields).not.toHaveProperty(name);

    // Read the produced PDF back: the protected text boxes are still empty.
    const form = (await PDFDocument.load(result.bytes)).getForm();
    for (const name of PROTECTED) {
      const field = form.getFieldMaybe(name);
      if (field instanceof PDFTextField) expect(field.getText() ?? "").toBe("");
    }
  });

  it("leaves the Initial Case and Follow-up Case boxes unticked", async () => {
    const { filledFields } = await generatePvpiPdf(snapshot(), options);
    expect(filledFields).not.toHaveProperty(F["caseType.initial"]);
    expect(filledFields).not.toHaveProperty(F["caseType.followUp"]);
  });

  it.each(["draft", "approved"] as const)(
    "generates a %s PDF when pasted cell values contain line breaks",
    async (mode) => {
      const result = await generatePvpiPdf(
        snapshot({
          reporter: { ...snapshot().reporter, address: "Demo Hospital\r\nWard 2" },
          suspectedMedicines: [medicine({ name: "Amoxicillin\n500 mg", indication: "Chest\ninfection" })],
        }),
        { ...options, mode, flatten: true },
      );
      expect(result.filledFields[row.name]).toBe("Amoxicillin 500 mg");
      expect(result.filledFields[row.indication]).toBe("Chest infection");
      expect(result.filledFields[F["reporter.nameAndAddressLine2"]]).toBe("Demo Hospital Ward 2");
      expect((await PDFDocument.load(result.bytes)).getPageCount()).toBeGreaterThanOrEqual(2);
    },
  );

  it("writes partial and approximate dates without placeholders", async () => {
    const s = snapshot({
      reaction: {
        ...snapshot().reaction,
        startDate: "2026-10",
        startDateApprox: false,
        stopDate: "2026-10-23",
        stopDateApprox: true,
      },
      suspectedMedicines: [medicine({ startDate: "2025", stopDate: "2026-10-21" })],
    });
    const { filledFields } = await generatePvpiPdf(s, options);
    expect(filledFields[F["reaction.startDate"]]).toBe("Oct 2026");
    expect(filledFields[F["reaction.stopDate"]]).toBe("approx. 23/10/2026");
    expect(filledFields[row.dateStarted]).toBe("2025");
    expect(filledFields[row.dateStopped]).toBe("21/10/2026");
    expect(Object.values(filledFields).join(" ")).not.toMatch(/\b01\/10\/2026\b|01\/01\/2025/);
  });

  it("prints Unknown only where the reporter marked a field unknown", async () => {
    const marked = await generatePvpiPdf(
      snapshot({
        unknownFields: ["reactionStopDate"],
        suspectedMedicines: [medicine({ unknownFields: ["batchLot"] })],
      }),
      options,
    );
    expect(marked.filledFields[F["reaction.stopDate"]]).toBe("Unknown");
    expect(marked.filledFields[row.batchLotNo]).toBe("Unknown");

    const blank = await generatePvpiPdf(snapshot(), options);
    expect(blank.filledFields).not.toHaveProperty(F["reaction.stopDate"]);
    expect(blank.filledFields).not.toHaveProperty(row.batchLotNo);
  });

  it("ticks every selected seriousness criterion and never ticks No alongside them", async () => {
    const s = snapshot({
      seriousness: {
        answer: "YES",
        criteria: ["HOSPITALISATION", "OTHER_MEDICALLY_IMPORTANT"],
        deathDate: null,
        deathDateApprox: false,
        isPotentiallySerious: true,
      },
    });
    const { filledFields } = await generatePvpiPdf(s, options);
    expect(filledFields[F["seriousness.yes"]]).toBe("X");
    expect(filledFields[F["seriousness.hospitalization"]]).toBe("X");
    expect(filledFields[F["seriousness.otherMedicallyImportant"]]).toBe("X");
    expect(filledFields).not.toHaveProperty(F["seriousness.no"]);
    expect(filledFields).not.toHaveProperty(F["seriousness.death"]);
  });

  it("keeps full medicine names and moves anything that does not fit to the continuation sheet", async () => {
    const s = snapshot({
      suspectedMedicines: [
        medicine({ name: "Amoxicillin and potassium clavulanate 625 mg film-coated tablet" }),
        ...[1, 2, 3, 4].map((i) => medicine({ name: `Medicine ${i + 1}`, position: i })),
      ],
    });
    const { filledFields, continuation } = await generatePvpiPdf(s, options);
    expect(filledFields[row.name]).toMatch(/^See cont/);
    expect(continuation).toContainEqual({
      label: "8 (i) Name",
      text: "Amoxicillin and potassium clavulanate 625 mg film-coated tablet",
    });
    expect(continuation.some((c) => c.label === "8. Suspected medicine 5" && c.text.startsWith("Medicine 5"))).toBe(
      true,
    );
  });

  it("keeps all fields including unknowns on continuation rows", async () => {
    const s = snapshot({
      suspectedMedicines: [
        ...Array.from({ length: 4 }, () => medicine()),
        medicine({
          manufacturer: "Example maker",
          batchLot: "B-5",
          expiryDate: "2028-10",
          stopDate: "2026-10-21",
          actionTaken: "DRUG_WITHDRAWN",
          rechallenge: "YES",
          rechallengeDose: "10 mg",
          indication: null,
          unknownFields: ["indication"],
        }),
      ],
      concomitantProducts: [
        ...Array.from({ length: 3 }, () => concomitant()),
        concomitant({ startDate: "2025-02", ongoing: true }),
      ],
    });
    const { continuation } = await generatePvpiPdf(s, options);
    const fifth = continuation.find((x) => x.label.endsWith("medicine 5"))?.text;
    for (const value of [
      "Example maker",
      "B-5",
      "Oct 2028",
      "21/10/2026",
      "drug withdrawn",
      "reintroduction: yes",
      "10 mg",
      "Indication: Unknown",
    ])
      expect(fifth).toContain(value);
    expect(continuation.find((x) => x.label.endsWith("product 4"))?.text).toMatch(/Feb 2025[\s\S]*Ongoing/);
  });

  it("does not silently replace unsupported text on the form or a continuation row", async () => {
    for (const s of [
      snapshot({ additionalInformation: "未対応" }),
      snapshot({
        suspectedMedicines: [...Array.from({ length: 4 }, () => medicine()), medicine({ manufacturer: "未対応" })],
      }),
    ])
      await expect(generatePvpiPdf(s, options)).rejects.toThrow(/cannot display/);
  });

  it("preserves shaped scripts, strengths, headings and overflow rows in a flattened PDF", async () => {
    const sentence = "ಕನ್ನಡ ಪರೀಕ್ಷೆ ಔಷಧಿ ಕ್ಷೀ 125 mg/5 mL";
    const samples = ["हिन्दी परीक्षण", "தமிழ் மருந்து", "తెలుగు ఔషధం", "മലയാളം മരുന്ന്"];
    const { bytes, continuation, filledFields } = await generatePvpiPdf(
      snapshot({
        reaction: { ...snapshot().reaction, terms: "ಕನ್ನಡ ಪರೀಕ್ಷೆ", description: sentence },
        additionalInformation: samples.join("\n"),
        suspectedMedicines: [
          medicine({ name: "ಔಷಧಿ 125 mg/5 mL" }),
          ...Array.from({ length: 3 }, () => medicine()),
          medicine({ name: "ಐದನೇ", manufacturer: "ಬೆಂಗಳೂರು" }),
        ],
      }),
      { ...options, flatten: true },
    );
    expect(filledFields[row.name]).toMatch(/cont/);
    expect(continuation.some((e) => e.text.includes("ಬೆಂಗಳೂರು"))).toBe(true);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
    try {
      const document = await task.promise;
      const pages: string[] = [];
      for (let n = 1; n <= document.numPages; n++) {
        const page = await document.getPage(n);
        const { items } = await page.getTextContent({ disableNormalization: true });
        pages.push(items.flatMap((i) => ("str" in i ? [i.str] : [])).join(""));
      }
      const text = pages.join("").replace(/\s/g, "");
      for (const sample of [sentence, "ಬೆಂಗಳೂರು", "ಐದನೇ", ...samples])
        expect(text).toContain(sample.replace(/\s/g, ""));
    } finally {
      await task.destroy();
    }
  }, 30000);

  it("keeps digits separated across pasted carriage returns", async () => {
    const s = snapshot({ suspectedMedicines: [medicine({ name: "A 1\r25 mg" })] });
    const { filledFields } = await generatePvpiPdf(s, options);
    expect(filledFields[row.name]).toBe("A 1 25 mg");
  });

  it("fails closed on a missing or changed font and retries without affecting English reports", async () => {
    const original = (name: string) => readFile("public/indic/" + name + ".ttf");
    const example = snapshot({ additionalInformation: "ಕನ್ನಡ" });
    let calls = 0;
    setIndicFontLoader(async (name) => {
      calls++;
      if (calls === 1) throw new Error("Unavailable");
      const bytes = await original(name);
      if (calls === 2) bytes[0] ^= 1;
      return bytes;
    });
    try {
      await generatePvpiPdf(snapshot(), options);
      expect(calls).toBe(0);
      for (let i = 0; i < 2; i++) await expect(generatePvpiPdf(example, options)).rejects.toThrow(/cannot display/);
      const results = await Promise.all([generatePvpiPdf(example, options), generatePvpiPdf(example, options)]);
      expect(results.every((result) => result.bytes.length > 0)).toBe(true);
      expect(calls).toBe(3);
    } finally {
      setIndicFontLoader(original);
    }
  }, 30000);

  it("preserves an unbroken sequence of conjuncts over wrapped lines and multiple sheets", async () => {
    const value = "ಕ್ಷೀ".repeat(3500);
    const { bytes } = await generatePvpiPdf(snapshot({ additionalInformation: value }), { ...options, flatten: true });
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
    try {
      const document = await task.promise;
      expect(document.numPages).toBeGreaterThan(3);
      const words: string[] = [];
      for (let i = 3; i <= document.numPages; i++) {
        const page = await document.getPage(i);
        const { items } = await page.getTextContent({ disableNormalization: true });
        for (const item of items)
          if ("str" in item) {
            const text = item.str.replace(/[^\u0c80-\u0cff]/g, "");
            if (text) {
              expect(text).toMatch(/^(?:ಕ್ಷೀ)+$/);
              words.push(text);
            }
          }
      }
      expect(words.join("")).toBe(value);
    } finally {
      await task.destroy();
    }
  }, 30000);

  it("splits a very long entry over multiple continuation pages", async () => {
    const { bytes } = await generatePvpiPdf(snapshot({ additionalInformation: "Unbroken".repeat(1800) }), options);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(4);
  });

  it("retains explicit unknowns and indication for medicines used to treat the reaction", async () => {
    const s = snapshot({
      concomitantProducts: [
        concomitant({
          name: "Alpha",
          usedToTreatReaction: true,
          dose: null,
          indication: "Itching",
          unknownFields: ["dose", "startDate"],
        }),
      ],
    });
    const { filledFields } = await generatePvpiPdf(s, options);
    const text = filledFields[F["reaction.descriptionAndManagement"]].replace(/\s+/g, " ");
    expect(text).toContain("dose unknown");
    expect(text).toContain("start date unknown");
    expect(text).toContain("indication: Itching");
  });

  it("keeps ten different strengths in the flattened PDF even with a multiline heading", async () => {
    const names = Array.from({ length: 10 }, (_, i) => "Test " + (i + 1) + " mg/" + (i + 2) + " mL");
    const s = snapshot({
      reaction: { ...snapshot().reaction, terms: "A" + "\n".repeat(110) + "B" },
      suspectedMedicines: names.map((name, position) =>
        medicine({ name, position, batchLot: "LOT-" + (100 + position) }),
      ),
    });
    const { bytes } = await generatePvpiPdf(s, { ...options, flatten: true });
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
    try {
      const pdf = await task.promise;
      const pages: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const { items } = await page.getTextContent();
        pages.push(items.flatMap((item) => ("str" in item ? [item.str] : [])).join(" "));
      }
      const text = pages.join(" ").replace(/\s+/g, " ");
      for (const [position, name] of names.entries()) {
        expect(text.split(name)).toHaveLength(2);
        expect(text.split("LOT-" + (100 + position))).toHaveLength(2);
      }
      expect(pages.length).toBeLessThan(10);
    } finally {
      await task.destroy();
    }
  }, 30000);

  it("lists products given to treat the reaction under item 7, not item 11", async () => {
    const s = snapshot({
      concomitantProducts: [
        concomitant({ name: "Cetirizine", dose: "10 mg", usedToTreatReaction: true }),
        concomitant({ name: "Pantoprazole", dose: "40 mg" }),
      ],
    });
    const { filledFields } = await generatePvpiPdf(s, options);
    expect(filledFields[F["reaction.descriptionAndManagement"]]).toContain("Given for the reaction: Cetirizine, 10 mg");
    expect(filledFields[F["reaction.descriptionAndManagement"]]).toContain("Reaction: Urticarial rash\nItchy wheals");
    expect(filledFields[fieldMap.concomitantProducts.rows[0].name]).toBe("Pantoprazole");
  });
});

import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont } from "pdf-lib";
import fieldMap from "../../../docs/reference/adrrf-v1.4-field-map.json";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import { formatForOfficialForm } from "@/lib/domain/partial-date";
import { WorkflowError } from "@/server/workflow/errors";
import { needsShaping, prepareIndic } from "./indic-text";

// Fills the official PvPI Suspected ADR Reporting Form v1.4 (ADRRF_2.pdf) using
// the verified field map. Rules (docs/ARCHITECTURE_PLAN.md, sections 2 and 9):
// - partial dates in words, approximate dates prefixed "approx.", never a placeholder
// - "Unknown" only where the reporter marked a field unknown
// - AMC/NCC identifiers, receiving personnel, causality and reporter signature never filled
// - anything that does not fit goes on a continuation sheet; nothing is cut off

export interface PdfOptions {
  mode: "draft" | "approved";
  caseNumber: string;
  versionLabel: string;
  generatedOn: string; // dd/mm/yyyy
  fictional: boolean;
  /** Tests read the filled fields back; real output is flattened. */
  flatten?: boolean;
}

export interface PdfResult {
  bytes: Uint8Array;
  filledFields: Record<string, string>;
  continuation: { label: string; text: string }[];
  replacedCharacters: boolean;
}

type FieldMap = typeof fieldMap;
const F = fieldMap.fields as FieldMap["fields"];
const PROTECTED = new Set<string>([
  ...Object.values(fieldMap.neverFillAutomatically),
  F["reporter.signature"],
  ...fieldMap.suspectedMedicines.rows.map((r) => r.causalityAssessment),
]);

// The blank official form. Node.js (tests, local API) reads it from docs/reference;
// the Edge Function installs a loader that fetches it from the website.
let template: Uint8Array | null = null;
// This form and the protected-field map must be reviewed and updated together.
const FORM_SHA256 = "40af4962d6dd65ce538ff4791805b0632085159623c5a4beeb755442f6c0ed0b";
let loader: () => Promise<Uint8Array> = async () =>
  new Uint8Array(await readFile(path.join(process.cwd(), "docs/reference/ADRRF_2.pdf")));

export function setFormTemplateLoader(load: () => Promise<Uint8Array>) {
  loader = load;
  template = null;
}

async function loadTemplate(): Promise<Uint8Array> {
  if (template) return template;
  const bytes = new Uint8Array(await loader());
  if (createHash("sha256").update(bytes).digest("hex") !== FORM_SHA256)
    throw new WorkflowError(
      "The reporting form does not match the reviewed template. Contact the administrator.",
      "CONFLICT",
    );
  template = bytes;
  return bytes;
}

const AGE_UNITS: Record<string, string> = { YEARS: "years", MONTHS: "months", WEEKS: "weeks", DAYS: "days" };
const HISTORY: Record<string, string> = {
  ALLERGY: "allergy",
  PREGNANCY: "pregnancy",
  ADDICTION: "addiction",
  HEPATIC_DYSFUNCTION: "hepatic dysfunction",
  RENAL_DYSFUNCTION: "renal dysfunction",
};
const CRITERIA: Record<string, keyof FieldMap["fields"]> = {
  DEATH: "seriousness.death",
  LIFE_THREATENING: "seriousness.lifeThreatening",
  HOSPITALISATION: "seriousness.hospitalization",
  CONGENITAL_ANOMALY: "seriousness.congenitalAnomaly",
  DISABILITY: "seriousness.disability",
  OTHER_MEDICALLY_IMPORTANT: "seriousness.otherMedicallyImportant",
};
const OUTCOMES: Record<string, keyof FieldMap["fields"]> = {
  RECOVERED: "outcome.recovered",
  RECOVERING: "outcome.recovering",
  NOT_RECOVERED: "outcome.notRecovered",
  FATAL: "outcome.fatal",
  RECOVERED_WITH_SEQUELAE: "outcome.recoveredWithSequelae",
  UNKNOWN: "outcome.unknown",
};
const ACTION_COLUMNS: Record<string, keyof FieldMap["actionTakenAfterReaction"]["rows"][number]> = {
  DRUG_WITHDRAWN: "drugWithdrawn",
  DOSE_INCREASED: "doseIncreased",
  DOSE_REDUCED: "doseReduced",
  DOSE_NOT_CHANGED: "doseNotChanged",
  NOT_APPLICABLE: "notApplicable",
  UNKNOWN: "unknown",
};
const RECHALLENGE_COLUMNS: Record<string, "yes" | "no" | "effectUnknown"> = {
  YES: "yes",
  NO: "no",
  EFFECT_UNKNOWN: "effectUnknown",
};
const ROMAN = ["i", "ii", "iii", "iv"];

/** Preserve common clinical symbols using equivalent printable notation. */
function printable(font: PDFFont, text: string, flag: { replaced: boolean }) {
  const replacements: Record<string, string> = {
    "≤": "<=",
    "≥": ">=",
    "→": "->",
    "×": "x",
    "≈": "~",
    "\t": " ",
    μ: "µ",
    "−": "-",
  };
  let out = "";
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    if (ch === "\n" || needsShaping(ch)) {
      out += ch;
      continue;
    }
    const candidate = replacements[ch] ?? ch;
    try {
      font.encodeText(candidate);
      out += candidate;
    } catch {
      out += "?";
      flag.replaced = true;
    }
  }
  return out;
}

export async function generatePvpiPdf(s: CaseSnapshot, options: PdfOptions): Promise<PdfResult> {
  const pdf = await PDFDocument.load(await loadTemplate());
  const form = pdf.getForm();
  const helv = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const flag = { replaced: false };
  const filled: Record<string, string> = {};
  const continuation: { label: string; text: string }[] = [];
  const clean = (t: string) => printable(helv, t, flag);
  const rectOf = (name: string) => form.getField(name).acroField.getWidgets()[0].getRectangle();

  const guard = (name: string) => {
    if (PROTECTED.has(name)) throw new Error(`Refusing to fill protected box ${name}`);
  };

  function wrap(text: string, size: number, width: number) {
    const lines: string[] = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (helv.widthOfTextAtSize(next, size) <= width) line = next;
        else {
          if (line) lines.push(line);
          line = "";
          // Split even unbroken identifiers so no part falls outside a sheet.
          for (const ch of word) {
            if (line && helv.widthOfTextAtSize(line + ch, size) > width) {
              lines.push(line);
              line = "";
            }
            line += ch;
          }
        }
      }
      lines.push(line);
    }
    return lines;
  }

  /**
   * One-line box: 8 pt, shrinking to 5.5 pt to fit; longer text goes to the
   * continuation sheet. Tall boxes (such as weight) get their text at the top,
   * next to the printed label, instead of floating in the middle.
   */
  const cell = (name: string, raw: string | null | undefined, label: string) => {
    if (!raw) return;
    guard(name);
    // Pasted addresses and medicine names can contain newlines. A single-line
    // PDF cell must flatten whitespace before the WinAnsi font measures it.
    const text = clean(raw).replace(/\s+/g, " ").trim();
    const field = form.getTextField(name);
    const { width, height } = rectOf(name);
    let size = 8;
    const shaped = needsShaping(text);
    while (!shaped && size > 5.5 && helv.widthOfTextAtSize(text, size) > width - 3) size -= 0.5;
    let shown = text;
    if (shaped || helv.widthOfTextAtSize(text, size) > width - 3) {
      continuation.push({ label, text });
      size = 6;
      shown = helv.widthOfTextAtSize("See cont. sheet", size) <= width - 3 ? "See cont. sheet" : "See cont.";
    }
    if (height > 16) field.enableMultiline();
    else field.disableMultiline();
    field.setText(shown);
    field.setFontSize(size);
    filled[name] = shown;
  };

  /**
   * Multi-line box: 8 pt, shrinking to 6.5 pt so the entry stays on the form;
   * lines that still do not fit continue on the continuation sheet.
   */
  const box = (name: string, raw: string, label: string) => {
    if (!raw.trim()) return;
    guard(name);
    const text = clean(raw);
    const field = form.getTextField(name);
    const { width, height } = rectOf(name);
    field.enableMultiline();
    if (needsShaping(text)) {
      continuation.push({ label, text });
      field.setFontSize(7);
      field.setText("See continuation sheet");
      filled[name] = "See continuation sheet";
      return;
    }
    const capacity = (size: number) => Math.max(1, Math.floor((height - 4) / (size * 1.17)));
    let size = 8;
    let lines = wrap(text, size, width - 6);
    while (size > 6.5 && lines.length > capacity(size)) {
      size -= 0.5;
      lines = wrap(text, size, width - 6);
    }
    const maxLines = capacity(size);
    let shown = lines;
    if (lines.length > maxLines) {
      shown = [...lines.slice(0, maxLines - 1), "(continued on the continuation sheet)"];
      continuation.push({ label, text });
    }
    field.setText(shown.join("\n"));
    field.setFontSize(size);
    filled[name] = shown.join("\n");
  };

  const tick = (name: string) => {
    guard(name);
    form.getCheckBox(name).check();
    filled[name] = "X";
  };

  const unknownCase = new Set(s.unknownFields ?? []);
  const orUnknown = (value: string | null | undefined, unknown: boolean) => (value ? value : unknown ? "Unknown" : "");
  const date = (v: string | null | undefined, approx?: boolean | null) =>
    formatForOfficialForm(v ?? null, Boolean(approx));

  // A. Patient
  cell(F["patient.initials"], s.patient.initials, "1. Patient initials");
  cell(
    F["patient.ageOrDateOfBirth"],
    s.patient.ageValue != null
      ? `${s.patient.ageValue} ${s.patient.ageUnit ? AGE_UNITS[s.patient.ageUnit] : "(unit missing)"}`
      : date(s.patient.dateOfBirth, s.patient.dateOfBirthApprox),
    "2. Age or date of birth",
  );
  if (s.patient.gender === "MALE") tick(F["patient.gender.male"]);
  if (s.patient.gender === "FEMALE") tick(F["patient.gender.female"]);
  if (s.patient.gender === "OTHER") tick(F["patient.gender.other"]);
  if (!s.patient.gender && unknownCase.has("gender")) continuation.push({ label: "3. Gender", text: "Unknown" });
  cell(
    F["patient.weightKg"],
    orUnknown(s.patient.weightKg != null ? String(s.patient.weightKg) : null, unknownCase.has("weightKg")),
    "4. Weight (kg)",
  );

  // B. Reaction
  cell(F["reaction.startDate"], date(s.reaction.startDate, s.reaction.startDateApprox), "5. Reaction start date");
  cell(
    F["reaction.stopDate"],
    s.reaction.ongoing
      ? "Ongoing"
      : orUnknown(date(s.reaction.stopDate, s.reaction.stopDateApprox), unknownCase.has("reactionStopDate")),
    "6. Reaction stop date",
  );
  const treated = s.concomitantProducts.filter((p) => p.usedToTreatReaction);
  const item7 = [
    s.reaction.terms ? `Reaction: ${s.reaction.terms}` : "",
    s.reaction.description ?? "",
    s.reaction.management ? `Management: ${s.reaction.management}` : "",
    ...treated.map((p) => {
      const unknown = new Set(p.unknownFields ?? []);
      const value = (field: string, label: string, text: string | null) =>
        text || (unknown.has(field) ? label + " unknown" : "");
      const details = [
        p.name,
        value("dose", "dose", p.dose),
        value("route", "route", p.route),
        value("frequency", "frequency", p.frequency),
        value("startDate", "start date", p.startDate && "from " + date(p.startDate, p.startDateApprox)),
        p.ongoing
          ? "ongoing"
          : value("stopDate", "stop date", p.stopDate && "to " + date(p.stopDate, p.stopDateApprox)),
        value("indication", "indication", p.indication && "indication: " + p.indication),
      ];
      return "Given for the reaction: " + details.filter(Boolean).join(", ") + ".";
    }),
  ].filter(Boolean);
  box(F["reaction.descriptionAndManagement"], item7.join("\n"), "7. Event/reaction and management");
  box(
    F["investigations"],
    s.investigations
      .map((i) => {
        const when = i.date
          ? ` (${date(i.date, i.dateApprox)})`
          : i.unknownFields?.includes("date")
            ? " (date unknown)"
            : "";
        return `${i.testName ?? "Test"}: ${i.result ?? "result not recorded"}${when}`;
      })
      .join("\n"),
    "12. Relevant investigations",
  );
  const flags = (s.history.flags ?? []).map((f) => HISTORY[f]);
  box(
    F["medicalHistory"],
    unknownCase.has("medicalHistory")
      ? "Unknown"
      : [s.history.text ?? "", flags.length ? `Relevant: ${flags.join(", ")}.` : ""].filter(Boolean).join("\n"),
    "13. Medical/medication history",
  );
  const criteria = s.seriousness.criteria ?? [];
  if (s.seriousness.answer === "NO" && criteria.length === 0) tick(F["seriousness.no"]);
  if (s.seriousness.answer === "YES" || criteria.length) tick(F["seriousness.yes"]);
  for (const c of criteria) tick(F[CRITERIA[c]]);
  cell(F["seriousness.deathDate"], date(s.seriousness.deathDate, s.seriousness.deathDateApprox), "14. Date of death");
  if (s.outcome) tick(F[OUTCOMES[s.outcome]]);

  function overflowMedicine(
    m: CaseSnapshot["concomitantProducts"][number] | CaseSnapshot["suspectedMedicines"][number],
  ) {
    const unknown = new Set(m.unknownFields ?? []);
    const detail = (field: string, label: string, value?: string | null) => {
      const shown = orUnknown(value, unknown.has(field));
      return shown ? `${label}: ${shown}` : "";
    };
    const enumLabel = (value?: string | null) => value?.replaceAll("_", " ").toLowerCase();
    return clean(
      [
        m.name,
        detail("dose", "Dose", m.dose),
        detail("route", "Route", m.route),
        detail("frequency", "Frequency", m.frequency),
        detail("startDate", "Started", date(m.startDate, m.startDateApprox)),
        detail("stopDate", "Stopped", m.ongoing ? "Ongoing" : date(m.stopDate, m.stopDateApprox)),
        detail("indication", "Indication", m.indication),
        ...("manufacturer" in m
          ? [
              detail("manufacturer", "Manufacturer", m.manufacturer),
              detail("batchLot", "Batch/lot", m.batchLot),
              detail("expiryDate", "Expiry", date(m.expiryDate, m.expiryDateApprox)),
              detail("actionTaken", "Action taken", enumLabel(m.actionTaken)),
              detail("rechallenge", "Reaction on reintroduction", enumLabel(m.rechallenge)),
              detail("rechallengeDose", "Reintroduced dose", m.rechallengeDose),
            ]
          : []),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  // C. Suspected medicines (items 8-10)
  s.suspectedMedicines.forEach((m, i) => {
    const u = new Set(m.unknownFields ?? []);
    if (i >= 4) {
      continuation.push({ label: `8. Suspected medicine ${i + 1}`, text: overflowMedicine(m) });
      return;
    }
    const row = fieldMap.suspectedMedicines.rows[i];
    const r = ROMAN[i];
    cell(row.name, m.name, `8 (${r}) Name`);
    cell(row.manufacturer, orUnknown(m.manufacturer, u.has("manufacturer")), `8 (${r}) Manufacturer`);
    cell(row.batchLotNo, orUnknown(m.batchLot, u.has("batchLot")), `8 (${r}) Batch/lot`);
    cell(
      row.expiryDate,
      orUnknown(date(m.expiryDate, m.expiryDateApprox), u.has("expiryDate")),
      `8 (${r}) Expiry date`,
    );
    cell(row.dose, orUnknown(m.dose, u.has("dose")), `8 (${r}) Dose`);
    cell(row.route, orUnknown(m.route, u.has("route")), `8 (${r}) Route`);
    cell(row.frequency, orUnknown(m.frequency, u.has("frequency")), `8 (${r}) Frequency`);
    cell(row.dateStarted, orUnknown(date(m.startDate, m.startDateApprox), u.has("startDate")), `8 (${r}) Date started`);
    cell(
      row.dateStopped,
      m.ongoing ? "Ongoing" : orUnknown(date(m.stopDate, m.stopDateApprox), u.has("stopDate")),
      `8 (${r}) Date stopped`,
    );
    cell(row.indication, orUnknown(m.indication, u.has("indication")), `8 (${r}) Indication`);
    if (m.actionTaken) cell(fieldMap.actionTakenAfterReaction.rows[i][ACTION_COLUMNS[m.actionTaken]], "X", `9 (${r})`);
    const rechallenge = m.rechallenge ? RECHALLENGE_COLUMNS[m.rechallenge] : undefined;
    if (rechallenge) cell(fieldMap.reactionReappearedOnReintroduction.rows[i][rechallenge], "X", `10 (${r})`);
    if (m.rechallengeDose)
      cell(fieldMap.reactionReappearedOnReintroduction.rows[i].reintroducedDose, m.rechallengeDose, `10 (${r}) Dose`);
  });

  // Item 11: concomitant products, excluding those used to treat the reaction
  s.concomitantProducts
    .filter((p) => !p.usedToTreatReaction)
    .forEach((p, i) => {
      const u = new Set(p.unknownFields ?? []);
      if (i >= 3) {
        continuation.push({
          label: `11. Concomitant product ${i + 1}`,
          text: overflowMedicine(p),
        });
        return;
      }
      const row = fieldMap.concomitantProducts.rows[i];
      const r = ROMAN[i];
      cell(row.name, p.name, `11 (${r}) Name`);
      cell(row.dose, orUnknown(p.dose, u.has("dose")), `11 (${r}) Dose`);
      cell(row.route, orUnknown(p.route, u.has("route")), `11 (${r}) Route`);
      cell(row.frequency, orUnknown(p.frequency, u.has("frequency")), `11 (${r}) Frequency`);
      cell(
        row.dateStarted,
        orUnknown(date(p.startDate, p.startDateApprox), u.has("startDate")),
        `11 (${r}) Date started`,
      );
      cell(
        row.dateStopped,
        p.ongoing ? "Ongoing" : orUnknown(date(p.stopDate, p.stopDateApprox), u.has("stopDate")),
        `11 (${r}) Date stopped`,
      );
      cell(row.indication, orUnknown(p.indication, u.has("indication")), `11 (${r}) Indication`);
    });

  box(F["additionalInformation"], s.additionalInformation ?? "", "Additional information");

  // D. Reporter (snapshot taken at submission). The signature stays blank for handwriting.
  cell(F["reporter.nameAndAddressLine1"], s.reporter.name, "16. Name");
  cell(F["reporter.nameAndAddressLine2"], s.reporter.address, "16. Address");
  cell(F["reporter.pin"], s.reporter.pin, "16. PIN");
  cell(F["reporter.email"], s.reporter.email, "16. Email");
  cell(F["reporter.contactNo"], s.reporter.phone, "16. Contact number");
  cell(F["reporter.occupation"], s.reporter.occupation, "16. Occupation");
  cell(F["reporter.dateOfReport"], date(s.reporter.reportDate), "17. Date of this report");

  form.updateFieldAppearances(helv);
  if (options.flatten !== false) form.flatten();

  const grey = rgb(0.35, 0.39, 0.45);
  const red = rgb(0.71, 0.05, 0.05);
  if (continuation.length) {
    // Identifies the report on every sheet, as the form asks ("# Use separate page for more information").
    const ident = clean(
      [
        s.patient.initials &&
          `Patient initials: ${needsShaping(s.patient.initials) ? "see item 1" : s.patient.initials}`,
        s.reaction.terms && `Reaction: ${needsShaping(s.reaction.terms) ? "see item 7" : s.reaction.terms}`,
        s.reaction.startDate && `Onset: ${date(s.reaction.startDate, s.reaction.startDateApprox)}`,
        s.reporter.reportDate && `Date of report: ${date(s.reporter.reportDate)}`,
      ]
        .filter(Boolean)
        .join("   |   "),
    );
    const sheets: ReturnType<typeof pdf.addPage>[] = [];
    let page = pdf.addPage([595.2, 841.92]);
    let y = 0;
    const heading = () => {
      sheets.push(page);
      y = 806;
      page.drawRectangle({ x: 36, y: y - 6, width: 523.2, height: 22, color: red });
      page.drawText("SUSPECTED ADVERSE DRUG REACTION REPORTING FORM: CONTINUATION SHEET", {
        x: 44,
        y: y + 1,
        size: 10,
        font: bold,
        color: rgb(1, 1, 1),
      });
      y -= 24;
      // Preserve the full terms in item 7. Pasted line breaks in a repeated
      // heading must never push the continuation text off the page.
      for (const line of wrap(ident.replace(/\s+/g, " "), 8.5, 515)) {
        page.drawText(line, { x: 40, y, size: 8.5, font: helv });
        y -= 11;
      }
      page.drawText(
        `Entries that did not fit their box on page 1 of the form, in form order. Internal ref ${options.caseNumber}.`,
        {
          x: 40,
          y,
          size: 8,
          font: helv,
          color: grey,
        },
      );
      y -= 8;
      page.drawLine({ start: { x: 36, y }, end: { x: 559.2, y }, thickness: 0.6, color: grey });
      y -= 18;
    };
    heading();
    const indic = continuation.some((e) => needsShaping(e.text)) ? await prepareIndic(pdf, helv, continuation) : null;
    for (const entry of continuation) {
      const lines = indic?.prepared.get(entry) ?? wrap(entry.text, 9, 505);
      if (y < 85) {
        page = pdf.addPage([595.2, 841.92]);
        heading();
      }
      page.drawText(entry.label, { x: 40, y, size: 9, font: bold });
      y -= 13;
      for (const line of lines) {
        if (y < 60) {
          page = pdf.addPage([595.2, 841.92]);
          heading();
          page.drawText(entry.label + " (continued)", { x: 40, y, size: 9, font: bold });
          y -= 13;
        }
        if (typeof line === "string") {
          page.drawText(line, { x: 52, y, size: 9, font: helv });
          y -= 12;
        } else {
          indic!.draw(page, line, 52, y);
          y -= 19;
        }
      }
      y -= 7;
    }
    sheets.forEach((sheet, i) =>
      sheet.drawText(`Continuation sheet ${i + 1} of ${sheets.length}`, {
        x: 470,
        y: 28,
        size: 8,
        font: helv,
        color: grey,
      }),
    );
  }

  const reference = clean(
    `Internal ref ${options.caseNumber} · ${options.versionLabel} · generated ${options.generatedOn} · ADR Reporter${options.fictional ? " (fictional prototype)" : ""}`,
  );
  if (flag.replaced || needsShaping(reference)) {
    throw new WorkflowError(
      "This PDF cannot display some characters in the report. The original text is preserved. Contact the reporting team for a supported format before forwarding.",
    );
  }
  const marks = [
    ...(options.mode === "draft" ? ["DRAFT - NOT FOR SUBMISSION"] : []),
    ...(options.fictional ? ["FICTIONAL - DEMONSTRATION ONLY"] : []),
  ];
  const angle = (40 * Math.PI) / 180;
  for (const page of pdf.getPages()) {
    page.drawText(reference, { x: 30, y: 14, size: 7, font: helv, color: grey });
    const { width: pw, height: ph } = page.getSize();
    marks.forEach((text, i) => {
      const w = bold.widthOfTextAtSize(text, 34);
      const offset = (i - (marks.length - 1) / 2) * 52;
      page.drawText(text, {
        x: pw / 2 + offset * Math.sin(angle) - (w / 2) * Math.cos(angle),
        y: ph / 2 - offset * Math.cos(angle) - (w / 2) * Math.sin(angle),
        size: 34,
        font: bold,
        color: rgb(0.75, 0.1, 0.1),
        opacity: 0.1,
        rotate: degrees(40),
      });
    });
  }

  pdf.setTitle(`Suspected ADR report ${options.caseNumber} (${options.versionLabel})`);
  pdf.setProducer("ADR Reporter prototype");
  return { bytes: await pdf.save(), filledFields: filled, continuation, replacedCharacters: flag.replaced };
}

/** dd/mm/yyyy for the margin reference. */
export function ddmmyyyy(isoDate: string) {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

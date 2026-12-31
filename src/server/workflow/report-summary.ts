import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import type { CaseFormValues } from "@/lib/domain/case-form";
import { AGE_UNIT_LABELS } from "@/lib/domain/labels";
import { formatForDisplay } from "@/lib/domain/partial-date";
import {
  ATTENTION_KINDS,
  NO_ROOM_NOTE,
  TAKEN_NOTE,
  WAITING_NOTE,
  noRoomMessage,
  UNLISTED_NOTE,
  notListed,
  unlistedMessage,
  type RowList,
  CASE_FIELDS,
  chatState,
  MED_FIELDS,
  TEST_FIELDS,
  displayValue,
  writtenIn,
  type ChatNote,
  type ChatState,
} from "@/lib/domain/report-chat";
import { openContradictions } from "@/lib/domain/contradictions";
import { changedAgainstPacks } from "@/lib/domain/pack-details";
import { detailSources } from "@/server/workflow/pack-sources";
import { sameWording } from "@/lib/domain/pack-groups";
import { db } from "@/server/db";
import { writeAudit } from "@/server/audit";
import { PAGE_MESSAGES } from "@/lib/domain/page-messages";

export interface SummaryRow {
  path: string;
  label: string;
  value: string;
  /** Where the value came from, in plain words. */
  source: string;
  notes: ChatNote[];
}
export interface SummarySection {
  title: string;
  rows: SummaryRow[];
}
export interface ReportSummary {
  sections: SummarySection[];
  /** Details worth a second look before confirming. */
  attention: ChatNote[];
  /** What the app filled in or merged by itself. */
  info: ChatNote[];
  /** How many values came from documents or answers. */
  autoFilled: number;
}

type Client = Pick<typeof db, "fieldProvenance">;

const raw = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length ? JSON.stringify(v) : "";
  if (typeof v === "object" && "value" in v) return String((v as { value: string }).value ?? "");
  return String(v);
};

/**
 * Everything in the report with its source and any notes the app made while
 * filling it. Used for the assistant's "Report so far" panel and for the single
 * confirmation before the report is submitted.
 */
export async function buildReportSummary(
  caseId: string,
  values: CaseFormValues,
  state: ChatState,
  client: Client = db,
): Promise<ReportSummary> {
  const provenance = await client.fieldProvenance.findMany({
    where: { caseId },
    include: {
      document: { select: { originalName: true } },
      extractedItem: { select: { run: { select: { sourcePage: true } } } },
    },
  });
  const byPath = new Map(provenance.map((p) => [p.fieldPath, p]));
  const sourceOf = (path: string, notes: ChatNote[]) => {
    if (notes.some((n) => n.kind === "INFERRED")) return "Filled in from the other details";
    const p = byPath.get(path);
    if (!p) return "Entered in the form";
    if (p.document) {
      const page = p.extractedItem?.run.sourcePage;
      return `${p.document.originalName}${page ? `, page ${page}` : ""}`;
    }
    return "Your answer";
  };

  // A note only applies while the field still holds the value it was made about.
  const rows = new Map<string, string>();
  const used = new Set<ChatNote>();
  const notesFor = (path: string, current: string) =>
    state.notes.filter((n) => {
      if (n.key !== path) return false;
      // The unit taken for an age with none is about both: "6 YEARS".
      const keep = n.value === current || (path === "age" && n.value === `${values.ageValue} ${values.ageUnit}`);
      if (keep) used.add(n);
      return keep;
    });

  const sections: SummarySection[] = [];
  const row = (path: string, label: string, field: string, value: unknown, shown?: string): SummaryRow | null => {
    const r = raw(value);
    rows.set(path, r);
    const notes = notesFor(path, r);
    if (!r && !notes.length) return null;
    // The age itself was read or typed, also when its unit was not.
    const about = notes.filter((n) => n.value === r);
    return { path, label, value: shown ?? displayValue(field, r), source: sourceOf(path, about), notes };
  };
  const keep = (list: (SummaryRow | null)[]) => list.filter((r): r is SummaryRow => r !== null);

  const age = values.ageValue
    ? `${values.ageValue} ${AGE_UNIT_LABELS[values.ageUnit as keyof typeof AGE_UNIT_LABELS]?.toLowerCase() ?? ""}`.trim()
    : values.dateOfBirth.value
      ? `Born ${formatForDisplay(values.dateOfBirth.value, values.dateOfBirth.approx)}`
      : "";
  sections.push({
    title: "Patient",
    rows: keep([
      row("patientInitials", CASE_FIELDS.patientInitials, "patientInitials", values.patientInitials),
      row("age", "Age", "ageValue", age ? values.ageValue || values.dateOfBirth.value : "", age),
      row("gender", CASE_FIELDS.gender, "gender", values.gender),
      row(
        "weightKg",
        CASE_FIELDS.weightKg,
        "weightKg",
        values.weightKg,
        values.weightKg ? `${values.weightKg} kg` : "",
      ),
    ]),
  });
  const date = (d: { value: string; approx: boolean }) => (d.value ? formatForDisplay(d.value, d.approx) : "");
  sections.push({
    title: "Reaction",
    rows: keep([
      row("reactionTerms", CASE_FIELDS.reactionTerms, "reactionTerms", values.reactionTerms),
      row(
        "reactionStartDate",
        CASE_FIELDS.reactionStartDate,
        "reactionStartDate",
        values.reactionStartDate,
        date(values.reactionStartDate),
      ),
      values.reactionOngoing
        ? row("reactionOngoing", "Reaction stop date", "reactionOngoing", true, "Still ongoing")
        : row(
            "reactionStopDate",
            CASE_FIELDS.reactionStopDate,
            "reactionStopDate",
            values.reactionStopDate,
            date(values.reactionStopDate),
          ),
      row("reactionDescription", CASE_FIELDS.reactionDescription, "reactionDescription", values.reactionDescription),
      row("reactionManagement", CASE_FIELDS.reactionManagement, "reactionManagement", values.reactionManagement),
      row("seriousAnswer", CASE_FIELDS.seriousAnswer, "seriousAnswer", values.seriousAnswer),
      row("seriousnessCriteria", CASE_FIELDS.seriousnessCriteria, "seriousnessCriteria", values.seriousnessCriteria),
      row("deathDate", CASE_FIELDS.deathDate, "deathDate", values.deathDate, date(values.deathDate)),
      row("outcome", CASE_FIELDS.outcome, "outcome", values.outcome),
      row("medicalHistory", CASE_FIELDS.medicalHistory, "medicalHistory", values.medicalHistory),
      row("historyFlags", CASE_FIELDS.historyFlags, "historyFlags", values.historyFlags),
      row(
        "additionalInformation",
        CASE_FIELDS.additionalInformation,
        "additionalInformation",
        values.additionalInformation,
      ),
    ]),
  });
  const medicineRows = (
    list: "suspectedMedicines" | "concomitantProducts",
    r: Record<string, unknown> & { id?: string },
  ) => {
    const base = `${list}.${r.id}`;
    const fields =
      list === "suspectedMedicines"
        ? [
            "name",
            "dose",
            "route",
            "frequency",
            "startDate",
            "stopDate",
            "indication",
            "actionTaken",
            "rechallenge",
            "rechallengeDose",
            "manufacturer",
            "batchLot",
            "expiryDate",
          ]
        : ["name", "dose", "route", "frequency", "startDate", "stopDate", "indication"];
    const out = fields.map((field) =>
      field === "stopDate" && r.ongoing
        ? row(`${base}.ongoing`, "Date stopped", "ongoing", true, "Still being taken")
        : row(
            `${base}.${field}`,
            MED_FIELDS[field],
            field,
            r[field],
            typeof r[field] === "object" && r[field] ? date(r[field] as { value: string; approx: boolean }) : undefined,
          ),
    );
    if (list === "concomitantProducts" && r.usedToTreatReaction)
      out.push(row(`${base}.usedToTreatReaction`, MED_FIELDS.usedToTreatReaction, "usedToTreatReaction", true));
    return keep(out);
  };
  for (const m of values.suspectedMedicines.filter((m) => m.name))
    sections.push({ title: `Suspected medicine: ${m.name}`, rows: medicineRows("suspectedMedicines", m as never) });
  for (const m of values.concomitantProducts.filter((m) => m.name))
    sections.push({
      title: `${m.usedToTreatReaction ? "Given for the reaction" : "Other medicine"}: ${m.name}`,
      rows: medicineRows("concomitantProducts", m as never),
    });
  for (const t of values.investigations.filter((t) => t.testName || t.result)) {
    const base = `investigations.${t.id}`;
    sections.push({
      title: `Test: ${t.testName || "Investigation"}`,
      rows: keep([
        row(`${base}.testName`, TEST_FIELDS.testName, "testName", t.testName),
        row(`${base}.result`, TEST_FIELDS.result, "result", t.result),
        row(`${base}.date`, TEST_FIELDS.date, "date", t.date, date(t.date)),
      ]),
    });
  }

  // Notes about documents and medicine pairs are not tied to one field.
  const medicines = [...values.suspectedMedicines, ...values.concomitantProducts];
  /** What found no place in the form, and was not written elsewhere in it since. */
  const missingFrom = (n: ChatNote) => {
    // A test is no medicine, and an old allergy in the medical history does not say that it is taken now.
    const tests = n.key === `${NO_ROOM_NOTE}investigations`;
    const listed = tests ? values.investigations.map((t) => t.testName) : medicines.map((m) => m.name);
    return n.value
      .split("\n")
      .filter((name) => !listed.some((l) => sameWording(l, name)) && !writtenIn(values.additionalInformation, name));
  };
  const general = state.notes.filter(
    (n) =>
      !rows.has(n.key) &&
      (["HELD", "SIMILAR", "MERGED"].includes(n.kind) ||
        /^(?:strength|placed|packs?|label|unlisted|entry|form|product|typed|shared|taken):/.test(n.key)) &&
      // Settled in the form: only one suspected medicine is left.
      (n.key.startsWith(NO_ROOM_NOTE)
        ? missingFrom(n).length > 0
        : n.key.startsWith(UNLISTED_NOTE)
          ? notListed(n.value.split("\n"), medicines).length > 0
          : n.key === WAITING_NOTE
            ? // Until each of them is in the report, also when it was added in the form.
              n.value.split("\n").some((name) => !medicines.some((m) => sameWording(m.name, name)))
            : /^(?:shared|typed|taken):/.test(n.key)
              ? // Until it, or one of the two, is taken out or renamed in the form.
                n.value
                  .split("\n")
                  .filter(Boolean)
                  .every((name) => medicines.some((m) => sameWording(m.name, name)))
              : n.kind !== "UNDECIDED" || values.suspectedMedicines.filter((m) => m.name.trim()).length > 1),
  );
  const typedRows = values.suspectedMedicines;
  const changed = changedAgainstPacks(typedRows, state, detailSources(provenance, typedRows, state))
    // Said already beside the value itself: the photo reads another batch number.
    .filter(({ path }) => !path || ![...used].some((n) => n.key === path && n.kind === "CONFLICT"))
    .map(({ index, name, message }, at): ChatNote => ({
      key: `changed:${typedRows[index].id ?? index}:${at}`,
      kind: "CONFLICT",
      label: name,
      value: "",
      message,
    }));
  const unfilled: ChatNote[] =
    state.unfilled === undefined
      ? []
      : [
          {
            key: "unfilled",
            kind: "INVALID",
            label: "Not in the report yet",
            value: "",
            message:
              "Something from your last answer or photo is saved in the chat, but could not be added to the report. The app tries again when the chat is opened. If this stays, compare the report with the chat and add what is missing in the form.",
          },
        ];
  const current = [
    ...unfilled,
    ...changed,
    ...used,
    ...general.map((n) =>
      n.key.startsWith(NO_ROOM_NOTE)
        ? { ...n, message: noRoomMessage(n.key.slice(NO_ROOM_NOTE.length) as RowList, missingFrom(n)) }
        : n.key.startsWith(UNLISTED_NOTE)
          ? { ...n, message: unlistedMessage(notListed(n.value.split("\n"), medicines)) }
          : n,
    ),
  ];
  // The app's own description repeats what the report has, also what is still marked for a look.
  const written = current.find((n) => n.key === "reactionDescription" && n.kind === "INFERRED");
  if (written) {
    const text = written.value.toLowerCase();
    const unsure = sections
      .flatMap((s) => s.rows)
      .filter((r) => r.notes.some((n) => n.kind === "UNCLEAR") && text.includes(r.value.toLowerCase()))
      .map((r) => r.label);
    if (unsure.length)
      current[current.indexOf(written)] = {
        ...written,
        message: `${written.message} It repeats what is marked to check: ${[...new Set(unsure)].join(", ")}.`,
      };
  }
  return {
    sections: sections.filter((s) => s.rows.length),
    attention: current.filter((n) => ATTENTION_KINDS.includes(n.kind)),
    info: current.filter((n) => !ATTENTION_KINDS.includes(n.kind)),
    autoFilled: provenance.length,
  };
}

/** What only the reporter can do, in the form or in the chat. */
const FOR_THE_REPORTER = /\bin the form\b|\bSay which\b|\badd (?:a|another) (?:closer )?photo\b|\bType (?:its|the)\b/i;
/** About death or seriousness: when these contradict each other, the reviewer has that in a list of its own. */
const DEATH_AND_SERIOUSNESS = new Set(["outcome", "seriousAnswer", "seriousnessCriteria", "deathDate"]);

/**
 * What the reviewer should compare with the documents: the notes still open for these values, and which product was not
 * taken where the prescription and the pack differ. Without what only the reporter can act on, and without anything of
 * another patient's document. Only reads.
 */
export async function notesForReviewer(
  client: Prisma.TransactionClient | typeof db,
  caseId: string,
  values: CaseFormValues,
): Promise<{ label: string; message: string }[]> {
  const chat = await client.reportChat.findUnique({ where: { caseId }, select: { state: true } });
  if (!chat) return [];
  const leftOut = await client.documentExtractionJob.findMany({
    where: { caseId, status: "FAILED", errorMessage: PAGE_MESSAGES.SKIPPED },
    select: { documentId: true },
  });
  try {
    const state = chatState(chat.state);
    const { attention, info } = await buildReportSummary(caseId, values, state, client);
    const apart = openContradictions(values, state).length > 0;
    return [...attention, ...info.filter((n) => n.key.startsWith(TAKEN_NOTE))]
      .filter(
        (n) =>
          n.kind !== "HELD" &&
          n.key !== "unfilled" &&
          !leftOut.some((d) => d.documentId === n.documentId) &&
          !(apart && DEATH_AND_SERIOUSNESS.has(n.key)),
      )
      .flatMap(({ label, message }) => {
        const said = message
          .split(/(?<=[.!?])\s+(?=[A-Z“"])/)
          .filter((sentence) => !FOR_THE_REPORTER.test(sentence))
          .join(" ");
        return said ? [{ label, message: said }] : [];
      });
  } catch (error) {
    // The page of the reviewer opens all the same, and says that something is missing.
    console.error("The notes of the conversation could not be read", error);
    return [{ label: "Notes", message: "The notes made while this report was filled in could not be read." }];
  }
}

/** Preserve the single declaration separately from any reviewer's check against a document. */
export async function confirmAutoFilledDetails(tx: Prisma.TransactionClient, user: CurrentUser, caseId: string) {
  const chat = await tx.reportChat.findUnique({ where: { caseId } });
  const state = chatState(chat?.state);
  const used = Object.entries(state.decisions)
    .filter(([id, decision]) => decision === "USED" && !id.startsWith("message:"))
    .map(([id]) => id);
  const provisional = state.inferredSuspect ? state.entities[state.inferredSuspect]?.rowId : null;
  const fields = await tx.fieldProvenance.findMany({
    where: { caseId, verifiedById: null },
    select: { id: true, fieldPath: true, extractedItemId: true },
  });
  const pending = fields.filter(
    (f) =>
      state.inferredSuspect &&
      f.fieldPath.startsWith(provisional ? "suspectedMedicines." + provisional + "." : "suspectedMedicines."),
  );
  const heldIds = new Set(pending.map((f) => f.id));
  const heldItems = new Set(pending.map((f) => f.extractedItemId));
  const declared = fields.filter((f) => !heldIds.has(f.id)).map((f) => f.id);
  const now = new Date();
  const readings = used.length
    ? await tx.extractedItem.updateMany({
        where: {
          id: { in: used.filter((id) => !heldItems.has(id)) },
          status: "PENDING",
          run: {
            status: "SUCCEEDED",
            document: { caseId, extractionJobs: { none: { status: "FAILED", errorMessage: PAGE_MESSAGES.SKIPPED } } },
          },
        },
        data: { status: "ACCEPTED", decidedById: user.id, decidedAt: now },
      })
    : { count: 0 };
  const provenance = declared.length
    ? await tx.fieldProvenance.updateMany({
        where: { caseId, id: { in: declared }, verifiedById: null },
        data: { verifiedById: user.id, verifiedAt: now },
      })
    : { count: 0 };
  if (fields.length || readings.count) {
    const { currentVersion } = await tx.adrCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { currentVersion: true },
    });
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId,
        action: "REPORT_DECLARATION_RECORDED",
        details: {
          versionNo: currentVersion,
          scope: "WHOLE_REPORT",
          provenanceIds: declared,
          provisionalIds: [...heldIds],
          readings: readings.count,
        },
      },
      tx,
    );
  }
  return { readings: readings.count, fields: provenance.count };
}

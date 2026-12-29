import type { CaseFormValues } from "./case-form";
import { medicineKey, strengthDifference } from "./medicines";
import { namesProduct, packCode, packsCalled, sameExpiry, sameWording, type MedicinePack } from "./pack-groups";
import { displayValue, expiriesOf, medicineDisplayName, recordOf, type ChatState } from "./report-chat";

type Row = Pick<
  CaseFormValues["suspectedMedicines"][number],
  "id" | "name" | "batchLot" | "expiryDate" | "manufacturer"
>;
const DETAILS = { batchLot: "batch number", expiryDate: "expiry date", manufacturer: "manufacturer" } as const;
export type PackDetail = keyof typeof DETAILS;
const valueOf = (row: Row, field: PackDetail) => (field === "expiryDate" ? row.expiryDate.value : row[field]).trim();
/** The pack shows this detail of the row. */
function shows(pack: MedicinePack, row: Row, field: PackDetail) {
  const value = valueOf(row, field);
  if (!value) return false;
  if (field === "batchLot") return [pack.batch, pack.alternative].some((b) => b && packCode(b) === packCode(value));
  if (field === "expiryDate") return expiriesOf(pack).some((d) => sameExpiry(d, value));
  return [pack.manufacturer, ...(pack.otherManufacturers ?? [])].some((m) => m?.toLowerCase() === value.toLowerCase());
}
const listed = (row: Row, fields: PackDetail[]) => {
  const all = fields.map((f) => `${DETAILS[f]} ${displayValue(f, valueOf(row, f))}`);
  const text = all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0];
  return text[0].toUpperCase() + text.slice(1);
};

/** Details of a medicine that only the photo of another product's pack shows: it was renamed since they were read. */
export interface OtherPackDetails {
  row: Row;
  index: number;
  product: string;
  fields: PackDetail[];
  /** The packs of both are photos of this medicine: the chat reads in the details of the right one when it is opened. */
  readIn: boolean;
}
const renamed = (record: { name: string; edited?: boolean }, row: Row) =>
  Boolean(record.edited) || record.name.trim() !== row.name.trim();
export function detailsOfOtherPacks(rows: Row[], state: Pick<ChatState, "medicines" | "entities">) {
  return rows.flatMap((row, index): OtherPackDetails[] => {
    const record = recordOf(state as ChatState, row);
    if (!record || !row.name.trim()) return [];
    const isOwn = (p: MedicinePack) => Boolean(p.product ?? p.name) && namesProduct(row.name, (p.product ?? p.name)!);
    let own = packsCalled(record.packs, row.name);
    const readIn = own.length > 0;
    // Renamed to a medicine whose pack was photographed as another one of this report.
    if (!readIn && renamed(record, row) && !record.packs.some(isOwn))
      own = Object.values(state.medicines).flatMap((m) => (m === record ? [] : m.packs.filter(isOwn)));
    if (!own.length) return [];
    const others = record.packs.filter((p) => (p.product ?? (readIn ? undefined : p.name)) && !own.includes(p));
    const fields = (Object.keys(DETAILS) as PackDetail[]).filter(
      (f) => !own.some((p) => shows(p, row, f)) && others.some((p) => shows(p, row, f)),
    );
    const from = others.find((p) => fields.some((f) => shows(p, row, f)));
    return from ? [{ row, index, product: medicineDisplayName((from.product ?? from.name)!), fields, readIn }] : [];
  });
}
export const otherPackBlocks = ({ row, product, fields, readIn }: OtherPackDetails) =>
  `${listed(row, fields)} of ${row.name} ${fields.length > 1 ? "are" : "is"} from the photo of another pack, ${product}. ${readIn ? `Open the chat, so that the details of ${row.name} are filled in, or correct them in the form` : "Correct them in the form"}`;

/** A suspected medicine was renamed in the form to another photographed product, and its pack was not read in yet. */
export const renamedToPack = (rows: Row[], state: Pick<ChatState, "medicines" | "entities">) =>
  rows.some((row) => {
    const record = recordOf(state as ChatState, row);
    return record && record.name.trim() !== row.name.trim() && packsCalled(record.packs, row.name).length > 0;
  });

/** What the photos say against the name or the details of a medicine that was changed in the form, for both people. */
export function changedAgainstPacks(rows: Row[], state: Pick<ChatState, "medicines" | "entities">) {
  const other = detailsOfOtherPacks(rows, state);
  const mixed = other.map(({ row, index, product, fields }) => ({
    index,
    name: row.name,
    message: `${listed(row, fields)} ${fields.length > 1 ? "are" : "is"} on the photo of a pack of ${product}, and the report says "${row.name}". Check which pack the patient took.`,
  }));
  const unlike = rows.flatMap((row, index) => {
    const record = recordOf(state as ChatState, row);
    if (!record || !row.name.trim() || !renamed(record, row)) return [];
    if (other.some((o) => o.row === row) || packsCalled(record.packs, row.name).length) return [];
    const pack = record.packs.find((p) => (Object.keys(DETAILS) as PackDetail[]).some((f) => shows(p, row, f)));
    const printed = pack && (pack.product ?? pack.name);
    if (!printed || sameMedicine(row.name, printed, [record.composition, record.prescribed])) return [];
    return [
      {
        index,
        name: row.name,
        message: `The photo of the pack says "${medicineDisplayName(printed)}", and the report says "${row.name}". Check which one the patient took.`,
      },
    ];
  });
  return [...mixed, ...unlike];
}
/** A slip corrected, more or less written, or the ingredient in place of the brand: still what the pack says. */
function sameMedicine(name: string, printed: string, also: (string | undefined)[]) {
  const plain = name.replace(/\s*\([^()]*\)\s*$/, "");
  if ([name, plain].some((n) => namesProduct(n, printed) || sameWording(n, printed))) return true;
  return [printed, ...also].some(
    (other) => other && medicineKey(plain) === medicineKey(other) && !strengthDifference(plain, other),
  );
}

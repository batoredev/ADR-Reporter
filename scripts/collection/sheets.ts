// Reads the collection kit's three sheets (images.csv, medicines.csv, ingredients.csv) and names everything in them
// that would make a score wrong. No file access here: the script passes the texts and the names of the photos.

export interface Line {
  id: string;
  /** Column of medicines.csv -> what the person wrote. */
  label: Record<string, string>;
  ingredients: { name: string; amount: string; basis: string }[];
}
export interface Photo {
  filename: string;
  caseId: string;
  kind: string;
  challenges: string[];
  lines: Line[];
}
export interface PrintedDate {
  year: number;
  month: number;
  day: number | null;
}

const COLUMNS = {
  images: ["case_id", "filename", "document_id", "kind", "view", "challenges"],
  medicines: [
    ...["filename", "line_id", "name_and_variant", "product_strength", "form", "composition_verbatim", "manufacturer"],
    ...["batch", "mfg", "expiry", "dose", "route", "frequency", "duration", "verification"],
  ],
  ingredients: ["filename", "line_id", "ingredient_as_printed", "amount_and_unit", "basis_as_printed"],
};
/** Written instead of a value: not on the photo, not readable, or doubtful. A blank cell is unfinished work. */
export const MARKER = /^(NOT_VISIBLE|UNREADABLE|UNCERTAIN)$/;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "01/28", "JAN 2028", "31/01/2028" (day first) or "2028-01-31". Null when it is no date. */
export function printedDate(text: string): PrintedDate | null {
  const t = text.trim().toLowerCase();
  const iso = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(t);
  const named = /^(?:(\d{1,2})[\s./-]+)?([a-z]{3})[a-z]*[\s.,'/-]*(\d{4}|\d{2})$/.exec(t);
  const plain = /^(?:(\d{1,2})\s*[/.-]\s*)?(\d{1,2})\s*[/.-]\s*(\d{4}|\d{2})$/.exec(t);
  const [day, month, year] = iso
    ? [iso[3], Number(iso[2]), iso[1]]
    : named
      ? [named[1], MONTHS.indexOf(named[2]) + 1, named[3]]
      : plain
        ? [plain[1], Number(plain[2]), plain[3]]
        : [undefined, 0, "0"];
  const y = Number(year) + (year.length === 2 ? 2000 : 0);
  if (month < 1 || month > 12) return null;
  const last = new Date(Date.UTC(y, month, 0)).getUTCDate();
  if (day !== undefined && (Number(day) < 1 || Number(day) > last)) return null;
  return { year: y, month, day: day === undefined ? null : Number(day) };
}

function rows(text: string, sheet: keyof typeof COLUMNS): Record<string, string>[] {
  const cells: string[][] = [[""]];
  let quoted = false;
  for (const part of text.replace(/^\uFEFF/, "").match(/""|"|,|\r?\n|[^",\r\n]+|\r/g) ?? []) {
    const row = cells[cells.length - 1];
    if (part === '"') quoted = !quoted;
    else if (part === '""') row[row.length - 1] += quoted ? '"' : "";
    else if (!quoted && part === ",") row.push("");
    else if (!quoted && /^\r?\n$/.test(part)) cells.push([""]);
    else row[row.length - 1] += part;
  }
  const [head, ...body] = cells;
  const names = head.map((h) => h.trim());
  const absent = COLUMNS[sheet].filter((c) => !names.includes(c));
  if (absent.length) throw new Error(`${sheet}.csv has no column ${absent.join(", ")}.`);
  return body
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(names.map((name, i) => [name, (r[i] ?? "").trim()])));
}

export function readCollection(
  sheets: { images: string; medicines: string; ingredients: string },
  present: string[],
): { photos: Photo[]; problems: string[] } {
  const problems: string[] = [];
  const photos = new Map<string, Photo>();
  const images = rows(sheets.images, "images");
  const medicines = rows(sheets.medicines, "medicines");
  const ingredients = rows(sheets.ingredients, "ingredients");
  for (const r of images) {
    const challenges = r.challenges.split(/[;,/|]/).map((c) => c.trim().toLowerCase());
    // A picture of several packs has one row for each of them.
    const photo = photos.get(r.filename) ?? {
      ...{ filename: r.filename, caseId: r.case_id, kind: r.kind.toLowerCase(), challenges: [], lines: [] },
    };
    photo.challenges = [...new Set([...photo.challenges, ...challenges])].filter(Boolean);
    photos.set(r.filename, photo);
    if (!present.includes(r.filename)) problems.push(`${r.filename}: listed in images.csv, but not in the folder.`);
  }
  for (const name of present) if (!photos.has(name)) problems.push(`${name}: in the folder, but not in images.csv.`);
  for (const r of medicines) {
    const where = `${r.filename} ${r.line_id}`;
    const photo = photos.get(r.filename);
    if (!photo) {
      problems.push(`${where}: this photo is not in images.csv.`);
      continue;
    }
    if (photo.lines.some((l) => l.id === r.line_id)) problems.push(`${where}: this line is there twice.`);
    for (const [column, value] of Object.entries(r))
      if (/^\d(?:\.\d+)?E\+?\d+$/i.test(value) && column !== "filename" && /[.+]/.test(value))
        problems.push(`${where}: ${column} is "${value}". Excel rewrote the number: import the column as text.`);
    for (const column of ["mfg", "expiry"])
      if (r[column] && !MARKER.test(r[column]) && !printedDate(r[column]))
        problems.push(`${where}: ${column} "${r[column]}" is not a date such as 01/28 or 31/01/2028.`);
    photo.lines.push({ id: r.line_id, label: r, ingredients: [] });
  }
  for (const r of ingredients) {
    const line = photos.get(r.filename)?.lines.find((l) => l.id === r.line_id);
    if (!line) problems.push(`${r.filename} ${r.line_id}: in ingredients.csv, but not in medicines.csv.`);
    else line.ingredients.push({ name: r.ingredient_as_printed, amount: r.amount_and_unit, basis: r.basis_as_printed });
  }
  for (const p of photos.values()) if (!p.lines.length) problems.push(`${p.filename}: no line in medicines.csv.`);
  return { photos: [...photos.values()], problems };
}

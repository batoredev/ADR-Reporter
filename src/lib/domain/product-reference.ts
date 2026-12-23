import { z } from "zod";
import { printedNameKey, scoreComposition } from "./pack-score";

export const MAX_CATALOGUE_BYTES = 16 * 1024 * 1024;
const label = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const product = z.strictObject({
  code: label,
  label: label.refine((s) => /\p{L}/u.test(s)),
  form: label,
  manufacturer: label,
  route: label,
  ingredients: z
    .array(z.tuple([label.refine((s) => /\p{L}/u.test(s)), label.refine((s) => /\d/.test(s) && /[\p{L}%]/u.test(s))]))
    .min(1)
    .max(32),
});
export type ReferenceProduct = z.infer<typeof product>;
const header = z.strictObject({
  version: label,
  source: label,
  validThrough: z.iso.date(),
  products: z.array(z.unknown()).min(1).max(50000),
});

export function indexCatalogue(raw: string, today: string) {
  if (raw.length > MAX_CATALOGUE_BYTES) throw new Error("Catalogue too large.");
  const { products, ...meta } = header.parse(JSON.parse(raw.replace(/^\uFEFF/, "")));
  if (meta.validThrough < z.iso.date().parse(today)) throw new Error("Catalogue has expired.");
  const codes = new Set<string>();
  const byLabel = new Map<string, ReferenceProduct[]>();
  for (const value of products) {
    const row = product.parse(value);
    if (codes.has(row.code)) throw new Error("Duplicate catalogue code.");
    codes.add(row.code);
    const key = printedNameKey(row.label);
    const set = byLabel.get(key) ?? [];
    set.push(row);
    byLabel.set(key, set);
  }
  return { ...meta, count: codes.size, byLabel };
}

export type Catalogue = ReturnType<typeof indexCatalogue>;

export async function loadPinnedCatalogue(file: Blob, expectedDigest: string, today: string) {
  if (!/^[a-f0-9]{64}$/i.test(expectedDigest) || file.size > MAX_CATALOGUE_BYTES)
    throw new Error("Invalid catalogue configuration or size.");
  const bytes = await file.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== expectedDigest.toLowerCase()) throw new Error("Catalogue differs from the configured version.");
  return indexCatalogue(new TextDecoder("utf-8", { fatal: true }).decode(bytes), today);
}

type Entry = { name: string | null; manufacturer?: string | null; route?: string | null };
const comparable = (s: string) => s.trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");

/** Advisory only. Never infer a formulation from a similar name, a ratio or a batch. */
export function compareWithCatalogue(catalogue: Catalogue, entry: Entry) {
  const name = entry.name?.trim() ?? "";
  // A parenthesized suffix may be part of the actual printed label. Prefer a full label match.
  const full = catalogue.byLabel.get(printedNameKey(name));
  const parts = full ? null : /^(.+?)\s+\(([^()]+)\)$/u.exec(name);
  const candidates = full ?? (parts ? catalogue.byLabel.get(printedNameKey(parts[1])) : undefined) ?? [];
  const issues: string[] = [];
  if (!candidates.length) issues.push("No exact catalogue label");
  else if (candidates.length > 1) issues.push("Multiple products share this label");
  else {
    const match = candidates[0];
    if (!parts) issues.push("Composition missing or unclear");
    else if (!scoreComposition(parts[2], match.ingredients).exact) issues.push("Check ingredients, amounts and units");
    for (const field of ["manufacturer", "route"] as const) {
      const value = entry[field];
      if (!value?.trim()) issues.push("Missing " + field);
      else if (comparable(value) !== comparable(match[field])) issues.push("Different " + field);
    }
  }
  return { candidates, issues };
}

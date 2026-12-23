import { MAX_PDF_PAGES } from "./inspection-limits.mjs";

export type Inspection = number | "too large" | null;

export function parseCount(value: string | null): Inspection {
  if (value === "null") return null;
  if (value === '"too large"') return "too large";
  // The walk stops as soon as it finds the first page beyond the limit.
  if (!value || !/^(0|[1-9]\d?)$/.test(value) || Number(value) > MAX_PDF_PAGES + 1)
    throw new Error("Invalid PDF inspection result");
  return Number(value);
}

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { todayInAppZone } from "../src/lib/format";
import { indexCatalogue, MAX_CATALOGUE_BYTES } from "../src/lib/domain/product-reference";

const path = process.argv[2];
if (!path) throw new Error("Supply the path to the pharmacy JSON export.");
if (statSync(path).size > MAX_CATALOGUE_BYTES) throw new Error("The export exceeds 16 MiB.");
const bytes = readFileSync(path);
try {
  const catalogue = indexCatalogue(new TextDecoder("utf-8", { fatal: true }).decode(bytes), todayInAppZone());
  const ambiguous = [...catalogue.byLabel.values()].filter((entries) => entries.length > 1).length;
  console.log(`${catalogue.count} products, ${ambiguous} ambiguous labels, valid through ${catalogue.validThrough}`);
  console.log("NEXT_PUBLIC_PHARMACY_CATALOGUE_SHA256=" + createHash("sha256").update(bytes).digest("hex"));
} catch {
  console.error("Invalid or expired catalogue. Check schema, unique product codes and dates before deployment.");
  process.exitCode = 1;
}

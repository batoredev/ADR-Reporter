import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  compareWithCatalogue,
  indexCatalogue,
  loadPinnedCatalogue,
  MAX_CATALOGUE_BYTES,
} from "@/lib/domain/product-reference";

const today = "2026-12-22";
const product = {
  code: "DEMO-1",
  label: "Example XR",
  manufacturer: "Example Labs",
  route: "oral",
  form: "suspension",
  ingredients: [
    ["Alpha", "125 mg/5 mL"],
    ["Beta", "10 mcg/5 mL"],
  ],
};
const fixture = { version: "demo", source: "Fictional reference", validThrough: today, products: [product] };
const raw = JSON.stringify(fixture);
const catalogue = indexCatalogue(raw, today);
const entry = { name: "Example XR (Beta 10 µg/5 mL + Alpha 125 mg/5 mL)", manufacturer: "Example Labs", route: "oral" };

describe("local pharmacy reference", () => {
  it("checks the exact file bytes before parsing", async () => {
    const digest = createHash("sha256").update(raw).digest("hex");
    await expect(loadPinnedCatalogue(new Blob([raw]), digest, today)).resolves.toMatchObject({ count: 1 });
    await expect(loadPinnedCatalogue(new Blob([raw + " "]), digest, today)).rejects.toThrow(/differs/);
    await expect(loadPinnedCatalogue(new Blob([raw]), "", today)).rejects.toThrow();
    await expect(loadPinnedCatalogue({ size: MAX_CATALOGUE_BYTES + 1 } as Blob, digest, today)).rejects.toThrow(/size/);
  });
  it("accepts an exact reordering of complete ingredients without changing the input", () => {
    expect(compareWithCatalogue(catalogue, Object.freeze(entry)).issues).toEqual([]);
  });
  it.each(["Example", "Example IR", "Example XR 500", "Examp1e XR", "Example X", "Example XR Plus", ""])(
    "does not guess a variant for %s",
    (name) => {
      expect(compareWithCatalogue(catalogue, { ...entry, name }).candidates).toEqual([]);
    },
  );
  it.each([
    "",
    "Alpha 125 mg/5 mL",
    "Alpha 125 mg/5 mL + Beta 10 mg/5 mL",
    "Alpha 125 mg/mL + Beta 10 mcg/5 mL",
    "Alpha 250 mg/10 mL + Beta 10 mcg/5 mL",
    "Alpha 10 mcg/5 mL + Beta 125 mg/5 mL",
    "Alpha 125 mg/5 mL + Beta 10 mcg/5 mL + Extra 5 mg",
  ])("keeps a conflicting composition unresolved for %s", (composition) => {
    expect(
      compareWithCatalogue(catalogue, { ...entry, name: "Example XR (" + composition + ")" }).issues.length,
    ).toBeGreaterThan(0);
  });
  it("flags missing or different metadata and duplicate labels", () => {
    expect(compareWithCatalogue(catalogue, { name: entry.name }).issues).toHaveLength(2);
    expect(compareWithCatalogue(catalogue, { ...entry, route: "topical", manufacturer: "Other" }).issues).toHaveLength(
      2,
    );
    const ambiguous = indexCatalogue(
      JSON.stringify({ ...fixture, products: [product, { ...product, code: "DEMO-2", form: "gel" }] }),
      today,
    );
    expect(compareWithCatalogue(ambiguous, entry).issues[0]).toMatch(/Multiple/);
  });
  it("rejects expired, invalid and mixed-schema catalogues", () => {
    expect(() => indexCatalogue(raw, "2026-12-23")).toThrow(/expired/);
    for (const invalid of [
      { validThrough: "2027-02-29" },
      { products: [] },
      { products: [product, product] },
      { products: [{ ...product, ingredients: [["Alpha", ""]] }] },
      { products: [{ ...product, lot: "ABC" }] },
      { products: [{ ...product, label: "X\u202eR" }] },
    ]) {
      expect(() => indexCatalogue(JSON.stringify({ ...fixture, ...invalid }), today)).toThrow();
    }
  });
  it("looks up the last of 10,000 products and rejects 2,000 incorrect strengths", () => {
    const large = indexCatalogue(
      JSON.stringify({
        ...fixture,
        products: Array.from({ length: 10000 }, (_, i) => ({ ...product, code: String(i), label: "Example XR " + i })),
      }),
      today,
    );
    expect(compareWithCatalogue(large, { ...entry, name: "Example XR 9999" }).candidates[0].code).toBe("9999");
    for (let i = 1; i <= 2000; i++) {
      const name = entry.name.replace("125 mg", i + 125 + " mg");
      if (!compareWithCatalogue(catalogue, { ...entry, name }).issues.length) throw new Error(name);
    }
  }, 20000);
});

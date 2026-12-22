import { describe, expect, it } from "vitest";
import { caseFieldsFromForm } from "@/lib/domain/case-form";
import { assessCompleteness } from "@/lib/domain/completeness";
import { isPotentiallySerious } from "@/lib/domain/seriousness";
import { parseLocalDateTime } from "@/server/workflow/submissions";
import { form } from "../fixtures/form";

const reporter = { name: "Demo Clinical Pharmacist", email: "pharmacist@demo.test", phone: null, occupation: null };

describe("the age of the patient", () => {
  it("is never taken as years when no unit was chosen", () => {
    expect(caseFieldsFromForm(form({ ageValue: "3", ageUnit: "" })).ageUnit).toBeNull();
    expect(caseFieldsFromForm(form({ ageValue: "3", ageUnit: "MONTHS" })).ageUnit).toBe("MONTHS");
    expect(caseFieldsFromForm(form({ ageValue: "", ageUnit: "" })).ageUnit).toBeNull();
  });

  it("is missing until its unit is known", () => {
    const check = assessCompleteness(form({ ageValue: "3", ageUnit: "" }), reporter);
    expect(check.ready).toBe(false);
    expect(check.missing).toContainEqual({ path: "age", message: "Unit of the age: years, months, weeks or days" });
    expect(assessCompleteness(form({ ageValue: "3", ageUnit: "WEEKS" }), reporter).ready).toBe(true);
  });
});

describe("a fatal outcome", () => {
  it("makes the report serious, whatever the answer to 'serious'", () => {
    expect(isPotentiallySerious("NO", [], "FATAL")).toBe(true);
    expect(isPotentiallySerious(null, [], "FATAL")).toBe(true);
    expect(isPotentiallySerious("NO", [], "RECOVERED")).toBe(false);
    expect(isPotentiallySerious(null, [], null)).toBe(false);
    expect(caseFieldsFromForm(form({ outcome: "FATAL", seriousAnswer: "NO" })).isPotentiallySerious).toBe(true);
  });

  it("counts only when the outcome was not marked unknown", () => {
    expect(
      caseFieldsFromForm(form({ outcome: "FATAL", seriousAnswer: "NO", unknownFields: ["outcome"] }))
        .isPotentiallySerious,
    ).toBe(false);
  });
});

describe("the date and time a report was sent", () => {
  it("refuses a day that its month does not have", () => {
    for (const value of ["2026-02-31T10:00", "2026-04-31T09:00", "2025-02-29T10:00", "2026-01-10T24:00"])
      expect(parseLocalDateTime(value), value).toBeNull();
  });

  it("reads real days in India's time", () => {
    expect(parseLocalDateTime("2024-02-29T10:00")?.toISOString()).toBe("2024-02-29T04:30:00.000Z");
    expect(parseLocalDateTime("2026-12-31T23:59")?.toISOString()).toBe("2026-12-31T18:29:00.000Z");
    expect(parseLocalDateTime("2026-01-01T00:00")?.toISOString()).toBe("2025-12-31T18:30:00.000Z");
  });
});

// A short code is proved by the same word in the quote, never by letters inside another word.
import { describe, expect, it } from "vitest";
import { needsEvidenceCheck } from "@/lib/domain/report-chat";

describe("a value is compared with whole words of its quote", () => {
  it.each([
    ["frequency", "OD", "400 mg once orally today for headache"],
    ["frequency", "BD", "for abdominal pain"],
    ["frequency", "HS", "since 2 months"],
    ["route", "IM", "some improvement"],
    ["indication", "TB", "fever after football"],
  ])("%s %s is not proved by %j", (field, value, quote) => expect(needsEvidenceCheck(field, value, quote)).toBe(true));
  it.each([
    ["frequency", "TDS", "500mg TDS x 5 days"],
    ["frequency", "1-0-1", "1 tab 1-0-1"],
    ["dose", "500 mg", "Amoxycillin 500mg caps"],
    ["batchLot", "NND0361A", "B.No.NND0361A EXP 10/27"],
    ["manufacturer", "Sun Pharma", "Mfd by: SUNPHARMA Laboratories"],
    ["name", "Amoxicillin capsule", "Cap. Amoxicillin"],
    ["indication", "sore throat", "for sore throat"],
  ])("%s %s is proved by %j", (field, value, quote) => expect(needsEvidenceCheck(field, value, quote)).toBe(false));
});

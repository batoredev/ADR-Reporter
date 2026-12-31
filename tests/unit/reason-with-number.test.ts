import { describe, expect, it } from "vitest";
import { medicineDetails } from "@/lib/domain/chat-answers";

describe("what a medicine was for, with a number in its name", () => {
  it.each([
    ["2 tablets at night from 05/10/2026, for type 2 diabetes", "type 2 diabetes"],
    ["500 mg BD since 05/10/2026 for type-2 diabetes", "type-2 diabetes"],
    ["1 tablet once a day from 05/10/2026 for diabetes type 2", "diabetes type 2"],
    ["1 tablet once a day from 05/10/2026 for stage 2 hypertension", "stage 2 hypertension"],
    ["for covid 19", "covid 19"],
    ["for Covid-19, 1 tablet once a day", "Covid-19"],
    ["1 capsule once a week for vitamin D3 deficiency", "vitamin D3 deficiency"],
    ["1 injection monthly for vitamin B12 deficiency", "vitamin B12 deficiency"],
    ["1 tablet twice a day for diabetes", "diabetes"],
  ])("%s", (text, reason) => {
    const { found } = medicineDetails(text, {});
    expect(found.indication?.value).toBe(reason);
  });

  it("reads the whole answer, so nothing is left for the AI", () => {
    const { found, complete } = medicineDetails("2 tablets at night from 05/10/2026, for type 2 diabetes", {});
    expect(complete).toBe(true);
    expect(found).toMatchObject({
      dose: { value: "2 tablets" },
      startDate: { value: "2026-10-05" },
      indication: { value: "type 2 diabetes" },
    });
  });

  it("reads it alone, when only the reason was asked for", () =>
    expect(medicineDetails("type 2 diabetes", { asked: ["indication"] }).found.indication?.value).toBe(
      "type 2 diabetes",
    ));

  it.each([
    "1 tablet for 5 days",
    "1 tablet for 2 weeks",
    "1 tablet twice a day for 10 days from 05/10/2026",
    "1 tablet for type 2",
    "1 tablet for 2 diabetes",
    "for vitamin D3 60000 IU",
  ])("takes no reason from: %s", (text) => expect(medicineDetails(text, {}).found.indication).toBeUndefined());
});

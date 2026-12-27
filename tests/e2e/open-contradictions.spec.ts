import { expect, test } from "@playwright/test";

const ITEMS = [
  "PATIENT_DATA",
  "REACTION_CHRONOLOGY",
  "SUSPECTED_MEDICATION",
  "CLINICAL_EVIDENCE",
  "SERIOUSNESS_OUTCOME",
  "REPORTER_COMPLETENESS",
];

// The scripted API response isolates what the reviewer's page does with a contradiction between a report and a paper.
// What counts as one, and what settles it, is tested on the real database in open-contradictions.test.ts.
test("a reviewer sees an open contradiction beforehand and cannot approve until it is settled", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo HoD, Pharmacy Practice/ }).click();
  await page.waitForURL("**/dashboard");

  // Everything else is done, so only the contradiction can keep the report from being approved.
  let contradictions = ["summary.png, page 1 says “Patient expired”, but the report says “Recovering”. Return it."];
  await page.route(/\/api\/cases\/[^/?]+(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        access: { ...data.access, decide: true },
        checklist: ITEMS.map((item) => ({ item, outcome: "VERIFIED", exceptionReason: null, reviewer: { name: "R" } })),
        comments: [],
        contradictions,
        reviewNotes: [{ label: "Name", message: "The prescription says “Testora 500 mg”, the pack “Testora 250 mg”." }],
      },
    });
  });
  await page.goto("/review");
  await page.getByRole("link", { name: "Open", exact: true }).first().click();
  await page.waitForURL("**/review/case?id=*");
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(page.getByText("Before you can approve")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: contradictions[0] })).toBeVisible();
  await expect(approve).toBeDisabled();
  const notes = page.getByRole("region", { name: "Check with the documents" });
  await expect(notes.getByRole("listitem")).toHaveText([
    "Name: The prescription says “Testora 500 mg”, the pack “Testora 250 mg”.",
  ]);

  contradictions = [];
  await page.reload();
  await expect(approve).toBeEnabled();
  await expect(page.getByText("Before you can approve")).toHaveCount(0);
  // A note to check does not stop the approval, and stays to be read.
  await expect(notes.getByRole("listitem")).toHaveCount(1);
});

// The scripted answer adds what a paper says; what counts as open is tested on the real database as above.
test("the form offers to escalate while a paper speaks of a death that the report does not have", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");

  const claim = { id: "1", field: "outcome", value: "FATAL", quote: "Patient expired", source: "summary.png, page 1" };
  let settledClaims: string[] = [];
  await page.route(/\/api\/cases\/[^/?]+\/edit(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const values = { ...data.values, outcome: "RECOVERING", seriousAnswer: "NO", seriousnessCriteria: [] };
    await route.fulfill({ response, json: { ...data, values, statements: { claims: [claim], settledClaims } } });
  });
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a structured report" }).click();
  await page.waitForURL(/\/reports\/edit\?id=/);
  const urgent = page.getByText("Potentially serious.", { exact: true });
  const escalate = page.getByRole("button", { name: "Escalate urgently" });
  await expect(urgent).toBeVisible();
  await expect(page.getByText("summary.png, page 1 says “Patient expired”")).toBeVisible();
  await expect(escalate).toBeEnabled();

  // Settled by the reporter: the report counts as it stands.
  settledClaims = ["1"];
  await page.reload();
  await expect(page.getByLabel("1. Patient initials")).toBeVisible();
  await expect(urgent).toHaveCount(0);
  await expect(escalate).toHaveCount(0);
});

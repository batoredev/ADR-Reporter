import { expect, test } from "@playwright/test";

/** Whoever sends a report says whether the patient is alive; a report that says otherwise is not sent. */
test("a report that says recovering is not sent by somebody who says the patient died", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a structured report" }).click();
  await page.waitForURL(/\/reports\/edit\?id=/);
  await page.getByLabel("1. Patient initials").fill("O.S.");
  await page.getByLabel("2. Age at onset").fill("47");
  await page.locator('select[name="ageUnit"]').selectOption("YEARS");
  await page.getByRole("button", { name: "2 Reaction", exact: true }).click();
  await page.getByLabel("Reaction term(s)").fill("Rash");
  await page.locator("#field-reactionStartDate").fill("2026-10-20");
  await page.getByRole("radio", { name: "Recovering", exact: true }).check();
  await page.getByRole("button", { name: "3 Medicines", exact: true }).click();
  await page.getByRole("button", { name: "Add suspected medicine" }).click();
  await page.locator('input[name="suspectedMedicines.0.name"]').fill("Amoxicillin 500 mg capsule");
  await expect(page.getByText(/Saved at/)).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Review and submit" }).click();
  await page.waitForURL(/\/reports\/submit\?id=/);

  const send = page.getByRole("button", { name: "Submit for institutional review" });
  await expect(page.getByRole("radio", { name: "I do not know" })).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole("radio", { name: "The patient died" }).check();
  await send.click();
  const refusal = page.getByRole("alert").filter({ hasText: "does not say that the patient died" });
  await expect(refusal).toContainText("“Recovering”");
  await expect(refusal.getByRole("link", { name: "Open the report" })).toHaveAttribute("href", /\/reports\/edit\?id=/);

  await page.getByRole("radio", { name: "The patient is alive" }).check();
  await expect(refusal).toBeHidden();
  await send.click();
  await page.waitForURL(/submitted=1$/);
});

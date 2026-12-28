import { expect, test, type Page } from "@playwright/test";

/** A complete report that says "recovering", opened on the page where it is sent. */
async function readyToSend(page: Page) {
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
}
const sendButton = (page: Page) => page.getByRole("button", { name: "Submit for institutional review" });

/** Whoever sends a report says whether the patient is alive; a report that says otherwise is not sent. */
test("a report that says recovering is not sent by somebody who says the patient died", async ({ page }) => {
  await readyToSend(page);
  const send = sendButton(page);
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

test("the answer is locked while the report is being sent, and another one is not taken after a lost reply", async ({
  page,
}) => {
  await readyToSend(page);
  const alive = page.getByRole("radio", { name: "The patient is alive" });
  const unknown = page.getByRole("radio", { name: "I do not know" });
  let arrived = false;
  let letGo = false;
  const submit = (url: URL) => /\/cases\/[^/]+\/submit$/.test(url.pathname);
  // The server does its work, and the page never hears of it.
  await page.route(submit, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    arrived = true;
    while (!letGo) await new Promise((done) => setTimeout(done, 50));
    await route.abort();
  });
  await alive.check();
  await sendButton(page).click();
  await expect.poll(() => arrived).toBe(true);
  await expect(alive).toBeDisabled();
  await expect(unknown).toBeDisabled();
  letGo = true;
  await expect(unknown).toBeEnabled();
  await page.unroute(submit);

  await unknown.check();
  await sendButton(page).click();
  const refusal = page.getByRole("alert").filter({ hasText: "already submitted" });
  await expect(refusal).toContainText("“The patient is alive”");
  await refusal.getByRole("link", { name: "Open the report" }).click();
  await page.waitForURL(/\/cases\/view\?id=|\/reports\/view\?id=|\/case\?id=/);
});

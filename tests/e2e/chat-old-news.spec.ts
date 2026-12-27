import { expect, test, type Page, type Route } from "@playwright/test";

const box = (page: Page) => page.getByLabel("Your answer or additional details");

/** A new report in the conversation, on its first question. */
async function conversation(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(box(page)).toBeVisible();
}
const CHAT = /\/cases\/[^/]+\/chat(?:\?.*)?$/;

test("news asked for before an answer and arriving after it does not bring the old question back", async ({ page }) => {
  await conversation(page);
  const question = page.getByRole("heading", { level: 2 }).or(page.getByRole("heading", { level: 3 }));
  await expect(question.filter({ hasText: /initials/ }).first()).toBeVisible();
  // The answers of the server are held back from now on: a slow line.
  const held: (() => Promise<void>)[] = [];
  await page.route(CHAT, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    await new Promise<void>((resolve) => {
      held.push(async () => {
        await route.fulfill({ response });
        resolve();
      });
    });
  });
  await expect.poll(() => held.length, { timeout: 10_000 }).toBe(1);
  await box(page).fill("R.K., 34, female");
  await page.getByRole("button", { name: "Send answer" }).click();
  const next = question.filter({ hasText: /What reaction did the patient have/ }).first();
  await expect(next).toBeVisible({ timeout: 30_000 });
  await held[0]();
  await page.waitForTimeout(700);
  await expect(next).toBeVisible({ timeout: 100 });
});

test("the page waits for the news it asked for before it asks again", async ({ page }) => {
  await conversation(page);
  let open = 0;
  let most = 0;
  await page.route(CHAT, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    most = Math.max(most, ++open);
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 9000));
    open--;
    await route.fulfill({ response }).catch(() => {});
  });
  await page.waitForTimeout(14_000);
  expect(most).toBe(1);
});

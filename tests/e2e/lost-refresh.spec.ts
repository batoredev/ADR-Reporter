import { expect, test, type Page } from "@playwright/test";

/** Every page loads its data again after an action. On a poor connection that can fail although the action was done. */
const reads = (url: URL) => url.pathname.startsWith("/api/");
async function noAnswers(page: Page) {
  await page.route(reads, (route) => (route.request().method() === "GET" ? route.abort() : route.fallback()));
  return () => page.unroute(reads);
}
async function openReview(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo HoD/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/review?filter=unassigned");
}

test("a half-typed comment stays when the page cannot be refreshed, and the page catches up by itself", async ({
  page,
}) => {
  await openReview(page);
  // Taking a report up opens it.
  await page.getByRole("button", { name: "Take up" }).first().click();
  await page.waitForURL("**/review/case?id=*");
  const comment = page.locator("#comment-body");
  const tab = (name: RegExp) => page.getByRole("tab", { name }).click();
  await tab(/^Comments/);
  await comment.fill("The batch number on the strip");
  await tab(/^Checklist/);
  const checklist = page.getByRole("tab", { name: /^Checklist/ });
  const checked = Number(/\((\d+)\//.exec((await checklist.textContent()) ?? "")![1]);
  const back = await noAnswers(page);
  await page.getByRole("button", { name: "Verified", exact: true }).first().click();
  await expect(page.getByText(/latest changes could not be loaded/i)).toBeVisible();
  await tab(/^Comments/);
  await expect(comment).toHaveValue("The batch number on the strip");
  await back();
  await expect(checklist).toHaveText(new RegExp(`\\(${checked + 1}/`), { timeout: 15_000 });
  await expect(page.getByText(/latest changes could not be loaded/i)).toBeHidden();
  await expect(comment).toHaveValue("The batch number on the strip");
});

test("a page that could not be opened opens by itself when the connection is back", async ({ page }) => {
  await openReview(page);
  await expect(page.getByRole("heading", { name: "Review queue" })).toBeVisible();
  const back = await noAnswers(page);
  await page.reload();
  await expect(page.getByText(/server could not be reached/)).toBeVisible();
  await back();
  await expect(page.getByRole("heading", { name: "Review queue" })).toBeVisible({ timeout: 15_000 });
});

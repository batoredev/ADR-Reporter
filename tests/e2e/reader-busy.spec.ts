import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("while the reader is busy with other reports the page asks rarely, and then reads the photo by itself", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(page.getByRole("heading", { name: "Report assistant", exact: true })).toBeVisible();

  const asked: number[] = [];
  await page.route(
    (url) => url.pathname.startsWith("/api/") && url.pathname.endsWith("/chat/process"),
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      asked.push(Date.now());
      if (asked.length > 1) return route.continue();
      // What the server says when all places at the reader are taken: the page stays in the queue.
      await route.fulfill({
        json: { processed: false, capped: true },
        headers: {
          "access-control-allow-origin": new URL(page.url()).origin,
          "access-control-allow-credentials": "true",
        },
      });
    },
  );
  const buffer = await readFile("samples/prescriptions/fictional-prescription-clean.png");
  await page.getByLabel("Report documents").setInputFiles([{ name: "busy.png", mimeType: "image/png", buffer }]);
  await expect.poll(() => asked.length).toBe(1);

  // The conversation goes on meanwhile, and nothing looks like an error.
  await page.waitForTimeout(6_000);
  expect(asked).toHaveLength(1);
  await expect(page.getByLabel("Your answer or additional details")).toBeEnabled();
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);

  await expect(page.getByText("Page 1: Read", { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(asked[1] - asked[0]).toBeGreaterThan(9_000);
});

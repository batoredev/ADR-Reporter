import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";

const api = (end: RegExp) => (url: URL) => url.pathname.startsWith("/api/") && end.test(url.pathname);
async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
}

test("one page lost on the way does not give up a PDF that can be opened", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(page.getByRole("heading", { name: "Report assistant", exact: true })).toBeVisible();
  let sent = 0;
  await page.route(api(/\/pages\/\d+$/), (route) => (++sent === 2 ? route.abort() : route.fallback()));
  const pdf = await PDFDocument.create();
  for (const n of [1, 2, 3]) pdf.addPage().drawText(`Fictional page ${n}`);
  await page
    .getByLabel("Report documents")
    .setInputFiles([{ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) }]);
  await expect(page.getByText("Page 3: Read", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Page 2: Read", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Conversation history")).not.toContainText("could not be opened");
});

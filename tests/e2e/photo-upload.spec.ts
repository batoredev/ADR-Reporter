import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

async function start(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(page.getByRole("heading", { name: "Report assistant", exact: true })).toBeVisible();
}

/** A picture of printed lines, as a pack shows them; `seed` makes every picture a different file. */
function print(width: number, height: number, seed = 0) {
  const size = Math.round(height / 24);
  const lines = Array.from(
    { length: 20 },
    (_, i) => `<text x="${size}" y="${(i + 2) * size * 1.1}">Batch AB${seed}${i} EXP 12/2027 Amoxicillin 500 mg</text>`,
  ).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#eee"/><g font-family="Arial" font-size="${size}">${lines}</g></svg>`;
  return sharp(Buffer.from(svg));
}

const choose = (page: Page, list: { name: string; mimeType: string; buffer: Buffer }[]) =>
  page.getByLabel("Report documents").setInputFiles(list);
const saved = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** Messages on the page itself; Next.js keeps an invisible one for screen readers outside it. */
const alert = (page: Page) => page.locator("main").getByRole("alert");
/** Requests to one address of the API, whatever is added after the "?". */
const api = (end: RegExp) => (url: URL) => url.pathname.startsWith("/api/") && end.test(url.pathname);
const answerBox = (page: Page) => page.getByLabel("Your answer or additional details");

test("a phone photo taken sideways arrives upright and at the size the reader was tested with", async ({ page }) => {
  await start(page);
  const buffer = await print(4000, 3000).jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer();
  await choose(page, [{ name: "IMG_1.jpg", mimeType: "image/jpeg", buffer }]);
  // Files open in a tab of their own. The bytes are taken from the picture that tab shows.
  const opened = page.waitForEvent("popup");
  await saved(page, "IMG_1.jpg").click();
  const picture = (await opened).getByRole("img", { name: "IMG_1.jpg" });
  const stored = await picture.evaluate(async (img: HTMLImageElement) => {
    const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  });
  const photo = await sharp(Buffer.from(stored, "base64")).metadata();
  expect([photo.format, photo.width, photo.height, photo.orientation ?? 1]).toEqual(["jpeg", 2449, 3266, 1]);
});

test("one unusable file does not hold back the others, and each is named with what to do", async ({ page }) => {
  await start(page);
  await choose(page, [
    { name: "pack.webp", mimeType: "image/webp", buffer: await print(1200, 900).webp().toBuffer() },
    { name: "notes.docx", mimeType: "application/msword", buffer: Buffer.from("text") },
    { name: "IMG_2.heic", mimeType: "image/heic", buffer: Buffer.from("....ftypheic") },
    { name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from([255, 216, 255, 0]) },
    { name: "empty.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 nothing") },
  ]);
  await expect(saved(page, "pack.jpg")).toBeVisible();
  const notes = alert(page);
  await expect(notes).toContainText("“notes.docx” is not a photo or a PDF.");
  await expect(notes).toContainText(/“IMG_2\.heic” is in the iPhone format HEIC.*Send it as a JPG/);
  await expect(notes).toContainText("“broken.jpg” is damaged or not a photo. Take the photo again.");
  await expect(notes).toContainText("empty.pdf");
  await expect(page.getByRole("tab", { name: "Files (1)" })).toBeVisible();
});

test("a blurred photo is shown to the reporter at once, while the sharp one is already being read", async ({
  page,
}) => {
  await start(page);
  const sharpPhoto = await print(1600, 1200, 1).jpeg().toBuffer();
  const blurred = await print(1600, 1200, 2).blur(12).jpeg().toBuffer();
  await choose(page, [
    { name: "sharp.jpg", mimeType: "image/jpeg", buffer: sharpPhoto },
    { name: "shaky.jpg", mimeType: "image/jpeg", buffer: blurred },
  ]);
  await expect(page.getByText("“shaky.jpg” looks blurred.")).toBeVisible();
  await expect(saved(page, "sharp.jpg")).toBeVisible();
  await expect(saved(page, "shaky.jpg")).toHaveCount(0);
  await page.getByRole("button", { name: "Use it anyway" }).click();
  await expect(saved(page, "shaky.jpg")).toBeVisible();
  await expect(page.getByText("“shaky.jpg” looks blurred.")).toHaveCount(0);
});

test("more photos than one upload can hold are sent in parts", async ({ page }) => {
  test.setTimeout(120_000);
  await start(page);
  const list = await Promise.all(
    Array.from({ length: 23 }, async (_, i) => ({
      name: `p${i}.jpg`,
      mimeType: "image/jpeg",
      buffer: await print(600, 450, i).jpeg().toBuffer(),
    })),
  );
  await choose(page, list);
  await expect(page.getByRole("tab", { name: "Files (23)" })).toBeVisible({ timeout: 60_000 });
});

test("an upload cut off by the connection is sent again with one tap, without choosing the files again", async ({
  page,
}) => {
  await start(page);
  const uploads = api(/\/chat\/uploads$/);
  await page.route(uploads, (route) => route.abort());
  await choose(page, [{ name: "a.jpg", mimeType: "image/jpeg", buffer: await print(800, 600).jpeg().toBuffer() }]);
  await expect(alert(page)).toContainText("could not be reached");
  await page.unroute(uploads);
  await page.getByRole("button", { name: "Send the file again" }).click();
  await expect(saved(page, "a.jpg")).toBeVisible();
  await expect(alert(page)).toHaveCount(0);
});

test("a PDF this browser cannot open does not stop the questions", async ({ page }) => {
  test.setTimeout(120_000);
  await page.route("**/pdfjs/pdf.worker-legacy-*.js", (route) => route.abort());
  await start(page);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Fictional page");
  await choose(page, [{ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) }]);
  await expect(page.getByLabel("Conversation history")).toContainText(/scan\.pdf could not be opened/, {
    timeout: 60_000,
  });
  await expect(page.getByRole("button", { name: "Not known" })).toBeVisible();
  await expect(answerBox(page)).toBeEnabled();
});

test("the message about a lost connection goes away when the connection is back", async ({ page }) => {
  await start(page);
  const chat = api(/\/chat$/);
  await page.route(chat, (route) => route.abort());
  await expect(alert(page)).toContainText("could not be reached", { timeout: 15_000 });
  await page.unroute(chat);
  await expect(alert(page)).toHaveCount(0, { timeout: 15_000 });
});

test("a reading cut off by the connection is tried again without leaving an error behind", async ({ page }) => {
  await start(page);
  let cut = 0;
  await page.route(api(/\/chat\/process$/), (route) => (cut++ < 2 ? route.abort() : route.continue()));
  const buffer = await readFile("samples/prescriptions/fictional-prescription-clean.png");
  await choose(page, [{ name: "again.png", mimeType: "image/png", buffer }]);
  await expect(page.getByText("Page 1: Read", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(cut).toBeGreaterThan(2);
  await expect(alert(page)).toHaveCount(0);
});

test("a page that is still being read can be skipped", async ({ page }) => {
  await start(page);
  await choose(page, [
    {
      name: "slow.png",
      mimeType: "image/png",
      buffer: await readFile("samples/prescriptions/fictional-prescription-clean.png"),
    },
  ]);
  await expect(saved(page, "slow.png")).toBeVisible();
  await page.route(api(/\/chat$/), async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll('"SUCCEEDED"', '"RUNNING"') });
  });
  await expect(page.getByText("Page 1: Reading…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Skip this file" })).toBeEnabled();
});

test("the form prepares photos the same way", async ({ page }) => {
  await start(page);
  await page.getByRole("link", { name: "Open form", exact: true }).click();
  await page.getByRole("button", { name: "3 Medicines", exact: true }).click();
  const input = page.getByLabel("Document file");
  await input.setInputFiles({ name: "notes.docx", mimeType: "application/msword", buffer: Buffer.from("text") });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(alert(page)).toContainText("“notes.docx” is not a photo or a PDF.");
  const buffer = await print(1200, 900).webp().toBuffer();
  await input.setInputFiles({ name: "pack.webp", mimeType: "image/webp", buffer });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page.getByText(/pack\.jpg uploaded\./)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the camera opens with one tap", async ({ page }) => {
    await start(page);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Take photo" }).tap();
    expect(await (await chooser).element().getAttribute("capture")).toBe("environment");
    await (
      await chooser
    ).setFiles({ name: "now.jpg", mimeType: "image/jpeg", buffer: await print(1200, 900).jpeg().toBuffer() });
    await page.getByRole("button", { name: /^Files/ }).click();
    await expect(saved(page, "now.jpg")).toBeVisible();
  });
});

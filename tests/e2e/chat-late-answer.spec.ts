import { expect, test, type Page } from "@playwright/test";

const box = (page: Page) => page.getByLabel("Your answer or additional details");
const earlier = (page: Page) => page.getByText(/This answer is for the earlier question/);
const send = (page: Page) => page.getByRole("button", { name: "Send answer" }).click();

/** The same new report open in two tabs, both showing its first question. */
async function twoTabs(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(box(page)).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(box(other)).toBeVisible();
  return other;
}

test("an answer typed before the question changed is kept for the question it was typed for", async ({ page }) => {
  const other = await twoTabs(page);
  await box(page).fill("C.B.");
  await expect(earlier(page)).toHaveCount(0);
  await box(other).fill("R.K.");
  await send(other);
  await expect(other.getByText(/How old was the patient/).first()).toBeVisible();
  await expect(earlier(page)).toBeVisible({ timeout: 30_000 });
  await expect(box(page)).toHaveValue("C.B.");
  await page.screenshot({ path: "test-results/chat-late-answer.png", fullPage: true });
  await send(page);
  await expect(page.getByText("Updated: Patient initials R.K. → C.B.")).toBeVisible();
});

type Sent = { content: string; requestId: string; questionKey: string | null; questionFields?: string[] };
/** Everything the page sends as an answer. The first send never reaches the server. */
async function firstSendFails(page: Page) {
  const sent: Sent[] = [];
  await page.route(/\/chat\/messages/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    return sent.length === 1 ? route.abort() : route.fallback();
  });
  return sent;
}
const report = (page: Page) => page.getByLabel("Report details so far");

test("one tap gives the typed answer to the question on screen, also after a failed send", async ({ page }) => {
  const other = await twoTabs(page);
  await box(page).fill("34 years");
  await box(other).fill("R.K.");
  await send(other);
  await expect(earlier(page)).toBeVisible({ timeout: 30_000 });
  const sent = await firstSendFails(page);
  await send(page);
  await expect.poll(() => sent.length).toBe(1);
  await page.getByRole("button", { name: "Answer the question above instead" }).click();
  await expect(earlier(page)).toHaveCount(0);
  await send(page);
  await expect(report(page)).toContainText("34 years");
  expect(sent.map((s) => s.questionKey)).toEqual(["case.patient", "case.ageValue"]);
});

test("the same words typed again for the next question answer that question", async ({ page }) => {
  const other = await twoTabs(page);
  const sent = await firstSendFails(page);
  await box(page).fill("34 years");
  await send(page);
  await expect.poll(() => sent.length).toBe(1);
  await box(other).fill("R.K.");
  await send(other);
  await expect(page.getByRole("heading", { name: /How old was the patient/ })).toBeVisible({ timeout: 30_000 });
  await box(page).fill("");
  await box(page).fill("34 years");
  await expect(earlier(page)).toHaveCount(0);
  await send(page);
  await expect(report(page)).toContainText("34 years");
  expect(sent.map((s) => s.questionKey)).toEqual(["case.patient", "case.ageValue"]);
  expect(sent[1].requestId).not.toBe(sent[0].requestId);
});

test("a second try of a failed answer is the same answer", async ({ page }) => {
  await twoTabs(page);
  const sent = await firstSendFails(page);
  await box(page).fill("R.K. 34 years");
  await send(page);
  await expect.poll(() => sent.length).toBe(1);
  await expect(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
  await send(page);
  await expect(report(page)).toContainText("34 years");
  expect(sent[1].requestId).toBe(sent[0].requestId);
  expect(sent[1].questionKey).toBe(sent[0].questionKey);
});

test("a button answers its own question, though the same word is still in the answer box", async ({ page }) => {
  const other = await twoTabs(page);
  const sent = await firstSendFails(page);
  await box(page).fill("RECOVERED");
  await send(page);
  await expect.poll(() => sent.length).toBe(1);
  const heading = (tab: Page, text: RegExp) => tab.getByRole("heading", { name: text });
  for (const [answer, next] of [
    ["R.K. 34 years male", /What reaction did the patient have/],
    ["Rash on 14/10/2026", /Which medicine is suspected/],
    ["not known", /How is the patient now/],
  ] as const) {
    await box(other).fill(answer);
    await send(other);
    await expect(heading(other, next)).toBeVisible({ timeout: 30_000 });
  }
  await expect(heading(page, /How is the patient now/)).toBeVisible({ timeout: 30_000 });
  await expect(earlier(page)).toBeVisible();
  await page.getByRole("button", { name: "Recovered", exact: true }).click();
  await expect(report(page)).toContainText("Recovered");
  expect(sent.map((s) => s.questionKey)).toEqual(["case.patient", "case.outcome"]);
});

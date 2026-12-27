import { expect, test, type Page } from "@playwright/test";

/** The connection breaks after the server did its work: the page never hears that it was done. */
const api = (end: RegExp) => (url: URL) => url.pathname.startsWith("/api/") && end.test(url.pathname);
async function replyLost(page: Page, end: RegExp, times = 1) {
  let lost = 0;
  await page.route(api(end), async (route) => {
    if (route.request().method() === "GET" || lost >= times) return route.fallback();
    lost++;
    await route.fetch();
    await route.abort();
  });
  return () => lost;
}
async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/reports/new");
}
async function openForm(page: Page) {
  await signIn(page);
  await page.getByRole("button", { name: "Start a structured report" }).click();
  await page.waitForURL(/\/reports\/edit\?id=/);
}
const initials = (page: Page) => page.getByLabel("1. Patient initials");
const age = (page: Page) => page.getByLabel("2. Age at onset");
const saved = (page: Page) => expect(page.getByText(/Saved at/)).toBeVisible({ timeout: 15_000 });

test("a save whose reply was lost does not stop the next one, and nothing typed since is lost", async ({ page }) => {
  await openForm(page);
  const lost = await replyLost(page, /\/draft$/);
  await initials(page).fill("L.R.");
  await expect.poll(lost).toBe(1);
  await age(page).fill("47");
  await saved(page);
  await page.reload();
  await expect(initials(page)).toHaveValue("L.R.");
  await expect(age(page)).toHaveValue("47");
});

test("the form saves by itself when the connection is back", async ({ page }) => {
  await openForm(page);
  const draft = api(/\/draft$/);
  await page.route(draft, (route) => route.abort());
  await initials(page).fill("L.R.");
  await expect(page.getByText(/Not saved: the server cannot be reached\. Trying again/)).toBeVisible();
  await page.unroute(draft);
  await saved(page);
});

/** Every save reaches the server at once, and its reply comes when it is let through. */
async function repliesHeld(page: Page) {
  let waiting = 0;
  let open = false;
  await page.route(api(/\/draft$/), async (route) => {
    const response = await route.fetch();
    waiting++;
    while (!open) await new Promise((done) => setTimeout(done, 50));
    await route.fulfill({ response });
  });
  return { waiting: () => waiting, letThrough: () => void (open = true) };
}
const toSubmit = (page: Page) => page.getByRole("button", { name: /^(Preview|Review).*submit/i });
const medicines = (page: Page) => page.locator('input[name^="suspectedMedicines."][name$=".name"]');
const openMedicines = (page: Page) => page.getByRole("button", { name: /Medicines$/ }).click();

test("a value changed back after a save whose reply was lost is changed back on the server, too", async ({ page }) => {
  await openForm(page);
  await age(page).fill("40");
  await saved(page);
  const lost = await replyLost(page, /\/draft$/);
  await age(page).fill("47");
  await expect.poll(lost).toBe(1);
  // The server has 47 by now; the page cannot know it.
  await age(page).fill("40");
  await expect(page.getByText(/Trying again/)).toBeHidden({ timeout: 15_000 });
  await saved(page);
  await page.reload();
  await expect(age(page)).toHaveValue("40");
});

test("nothing can be typed that would be lost on the way to submitting", async ({ page }) => {
  await openForm(page);
  const replies = await repliesHeld(page);
  await initials(page).fill("L.R.");
  await expect.poll(replies.waiting).toBe(1);
  // Typed while the first save is on its way: it belongs to the report, too.
  await age(page).fill("52");
  await toSubmit(page).click();
  await expect(age(page)).toBeDisabled();
  replies.letThrough();
  await page.waitForURL(/\/reports\/submit\?id=/);
  await page.goto(page.url().replace("/reports/submit", "/reports/edit"));
  await expect(initials(page)).toHaveValue("L.R.");
  await expect(age(page)).toHaveValue("52");
});

test("the form opens again when the report could not be saved on the way to submitting", async ({ page }) => {
  await openForm(page);
  await page.route(api(/\/draft$/), (route) => route.abort());
  await initials(page).fill("L.R.");
  await toSubmit(page).click();
  await expect(page.getByText(/Not saved: the server cannot be reached/)).toBeVisible();
  await expect(age(page)).toBeEnabled();
  await expect(page).toHaveURL(/\/reports\/edit\?id=/);
});

test("the label of each new medicine belongs to its own field", async ({ page }) => {
  await openForm(page);
  await openMedicines(page);
  const add = page.getByRole("button", { name: "Add suspected medicine" });
  await expect(add).toBeVisible();
  while ((await page.getByRole("heading", { name: /^Suspected medicine \d/ }).count()) < 2) await add.click();
  await page.getByText("Batch / Lot", { exact: false }).nth(1).click();
  await page.keyboard.type("B-2");
  await expect(page.locator('input[name="suspectedMedicines.0.batchLot"]')).toHaveValue("");
  await expect(page.locator('input[name="suspectedMedicines.1.batchLot"]')).toHaveValue("B-2");
});

test("a medicine removed while the report is being saved leaves the others as they are", async ({ page }) => {
  await openForm(page);
  await openMedicines(page);
  const add = page.getByRole("button", { name: "Add suspected medicine" });
  await expect(add).toBeVisible();
  while ((await page.getByRole("heading", { name: /^Suspected medicine \d/ }).count()) < 3) await add.click();
  for (const [i, name] of ["Fictional A 10 mg", "Fictional B 20 mg", "Fictional C 30 mg"].entries())
    await medicines(page).nth(i).fill(name);
  await saved(page);
  const replies = await repliesHeld(page);
  await medicines(page).nth(2).fill("Fictional C 35 mg");
  await expect.poll(replies.waiting).toBe(1);
  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  replies.letThrough();
  const names = ["Fictional B 20 mg", "Fictional C 35 mg"];
  await expect(medicines(page)).toHaveCount(2);
  await expect.poll(replies.waiting).toBeGreaterThan(1);
  await saved(page);
  await page.reload();
  await openMedicines(page);
  await expect(medicines(page)).toHaveCount(2);
  for (const [i, name] of names.entries()) await expect(medicines(page).nth(i)).toHaveValue(name);
});

test("a new medicine never takes the place of one removed while the report was being saved", async ({ page }) => {
  type Row = { id?: string | null; name: string };
  const sent: Row[][] = [];
  const stored: string[][] = [];
  await openForm(page);
  await openMedicines(page);
  const add = page.getByRole("button", { name: "Add suspected medicine" });
  await expect(add).toBeVisible();
  if ((await medicines(page).count()) === 0) await add.click();
  await medicines(page).first().fill("Fictional A 10 mg");
  await saved(page);
  const replies = await repliesHeld(page);
  await page.route(api(/\/draft$/), async (route) => {
    sent.push(route.request().postDataJSON().values.suspectedMedicines);
    await route.fallback();
  });
  page.on("response", async (response) => {
    if (api(/\/draft$/)(new URL(response.url()))) stored.push((await response.json()).rowIds.suspected);
  });
  // The second medicine is on its way to the server for the first time ...
  await add.click();
  await medicines(page).nth(1).fill("Fictional B 20 mg");
  await expect.poll(replies.waiting).toBe(1);
  // ... when it is removed and another one is added in its place.
  await page.getByRole("button", { name: "Remove", exact: true }).nth(1).click();
  await add.click();
  await medicines(page).nth(1).fill("Fictional C 30 mg");
  replies.letThrough();
  await expect.poll(() => stored.length).toBeGreaterThan(1);
  await saved(page);
  const [a, b] = stored[0];
  const last = sent.at(-1)!;
  expect(last.map((m) => m.name)).toEqual(["Fictional A 10 mg", "Fictional C 30 mg"]);
  expect(last[0].id).toBe(a);
  expect(last[1].id ?? "").not.toBe(b);
  expect(stored.at(-1)![0]).toBe(a);
  expect(stored.at(-1)![1]).not.toBe(b);
  await page.reload();
  await openMedicines(page);
  await expect(medicines(page)).toHaveCount(2);
  await expect(medicines(page).nth(1)).toHaveValue("Fictional C 30 mg");
});

test("a report changed in another window is still not overwritten", async ({ page }) => {
  await openForm(page);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await initials(other).fill("O.W.");
  await saved(other);
  await initials(page).fill("L.R.");
  await expect(page.getByText(/changed in another window/)).toBeVisible({ timeout: 15_000 });
  await other.reload();
  await expect(initials(other)).toHaveValue("O.W.");
});

test("a report whose start got no reply is started once", async ({ page }) => {
  await signIn(page);
  const lost = await replyLost(page, /\/cases$/);
  const started = page.waitForRequest((r) => r.method() === "POST" && /\/cases(\?|$)/.test(r.url()));
  await page.getByRole("button", { name: "Start a structured report" }).click();
  const { requestId } = (await started).postDataJSON() as { requestId: string };
  await expect.poll(lost).toBe(1);
  await expect(page.getByText(/could not be reached/)).toBeVisible();
  await page.getByRole("button", { name: "Start a structured report" }).click();
  await page.waitForURL(new RegExp(`/reports/edit\\?id=${requestId}`));
});

test("a report whose submission got no reply opens as submitted when the button is pressed again", async ({ page }) => {
  await openForm(page);
  await initials(page).fill("L.R.");
  await age(page).fill("47");
  await page.locator('select[name="ageUnit"]').selectOption("YEARS");
  await page.getByRole("button", { name: "2 Reaction", exact: true }).click();
  await page.getByLabel("Reaction term(s)").fill("Rash");
  await page.locator("#field-reactionStartDate").fill("2026-10-20");
  await page.getByRole("button", { name: "3 Medicines", exact: true }).click();
  await page.getByRole("button", { name: "Add suspected medicine" }).click();
  await page.locator('input[name="suspectedMedicines.0.name"]').fill("Amoxicillin 500 mg capsule");
  await saved(page);
  await page.getByRole("button", { name: "Review and submit" }).click();
  await page.waitForURL(/\/reports\/submit\?id=/);
  await page.getByRole("checkbox", { name: /confirm it is accurate/ }).check();
  const lost = await replyLost(page, /\/submit$/);
  await page.getByRole("button", { name: "Submit for institutional review" }).click();
  await expect.poll(lost).toBe(1);
  await expect(page.getByText(/could not be reached/)).toBeVisible();
  await page.getByRole("button", { name: "Submit for institutional review" }).click();
  await page.waitForURL(/submitted=1$/);
});

test("details added from a photo while the reply was lost appear, and the form goes on saving", async ({ page }) => {
  test.setTimeout(60_000);
  await openForm(page);
  await initials(page).fill("R.K.");
  await saved(page);
  await page.getByRole("button", { name: "3 Medicines", exact: true }).click();
  await page.getByLabel("Document file").setInputFiles("samples/prescriptions/fictional-prescription-clean.png");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByRole("button", { name: "Read document" }).first().click();
  await page.getByRole("radio", { name: "Add as suspected medicine" }).first().check();
  await page.getByRole("radio", { name: "Add as concomitant product" }).nth(1).check();
  await page.getByText("Unclear on the document. I have checked this value myself.").first().click();
  await page.getByLabel("I checked the selected values, dates, doses and units against the source document.").check();
  const lost = await replyLost(page, /\/apply$/);
  await page.getByRole("button", { name: "Add to report" }).click();
  await expect.poll(lost).toBe(1);
  const name = page.locator('input[name="suspectedMedicines.0.name"]');
  await expect(name).toHaveValue(/Amoxicillin/, { timeout: 15_000 });
  await page.locator('input[name="suspectedMedicines.0.batchLot"]').fill("LR-7");
  await saved(page);
  await page.reload();
  await page.getByRole("button", { name: "3 Medicines", exact: true }).click();
  await expect(name).toHaveValue(/Amoxicillin/);
  await expect(page.locator('input[name="suspectedMedicines.0.batchLot"]')).toHaveValue("LR-7");
});

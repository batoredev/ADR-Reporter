import { test, expect } from "@playwright/test";

// The scripted API response isolates confirmation, cancellation and the exact
// decision token. Real database and PDF paths are exercised in undo-pair.test.ts.
test("shows both readings, cancels without sending and undoes only the confirmed pair", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Try a demo account", { exact: true }).click();
  await page.getByRole("button", { name: /Demo Clinical Pharmacist/ }).click();
  await page.waitForURL("**/dashboard");
  const id = crypto.randomUUID();
  let joins = 0,
    undos = 0;
  let data: Record<string, unknown> = {};
  const a = "Fictional nasal spray 125 mcg",
    b = "Fictional nasal spray 250 mcg";
  await page.route(/\/api\/cases\/[^/]+\/chat(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        pairDetails: [a, b],
        question: {
          kind: "pair",
          key: "a|b.pair",
          field: "pair",
          text: "Are these the same medicine?",
          options: { SAME: "Same medicine", DIFFERENT: "Two different medicines" },
        },
      },
    });
  });
  await page.route(/\/api\/cases\/[^/]+\/chat\/(?:messages|undo-pair)(?:\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.url().includes("undo-pair")) {
      expect(request.postDataJSON()).toEqual({ id, revision: 7, lockVersion: 11 });
      undos++;
      await route.fulfill({ json: { ...data, undoPair: null } });
    } else {
      expect(request.postDataJSON().content).toBe("SAME");
      joins++;
      await route.fulfill({ json: { ...data, undoPair: { id, a, b }, revision: 7, lockVersion: 11 } });
    }
  });
  await page.goto("/reports/new");
  await page.getByRole("button", { name: "Start a conversation" }).click();
  await expect(page.getByText("1. " + a)).toBeVisible();
  await expect(page.getByText("2. " + b)).toBeVisible();
  const same = page.getByRole("button", { name: "Same medicine", exact: true });
  page.once("dialog", async (d) => {
    expect(d.message()).toContain(a);
    expect(d.message()).toContain(b);
    await d.dismiss();
  });
  await same.click();
  expect(joins).toBe(0);
  page.once("dialog", (d) => d.accept());
  await same.click();
  const undo = page.getByRole("button", { name: "Undo medicine merge" });
  await undo.click();
  await expect(undo).toHaveCount(0);
  expect([joins, undos]).toEqual([1, 1]);
});

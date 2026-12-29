import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";

// #251: a table of profiles, checked row by row before any is made.

const dialog = (page: Page) => page.getByRole("dialog", { name: "Import profiles from CSV" });

async function openImport(page: Page) {
  await page.locator("main header").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /^Import profiles from CSV/ }).click();
  await expect(dialog(page)).toBeVisible();
}

const TABLE = [
  "Name;Folder;Tags;Proxy;Notes;Cookies",
  "Shop 10;Shops;Imported | VIP;ProxyShard resi US;first;",
  "Shop 11;;Imported;socks5://u:p@192.0.2.9:1080;;/no/such/cookies.json",
  "Sandbox;;;;;",
  ";;;;orphan;",
  "Shop 12;;;not a proxy;;",
].join("\n");

test("a pasted table shows each row's fate, and only the good rows are made", async ({ page }) => {
  await openApp(page);
  await openImport(page);
  const d = dialog(page);
  await d.getByRole("textbox", { name: "Table" }).fill(TABLE);

  // Columns are matched by their names.
  await expect(d.getByRole("combobox", { name: "Name" })).toContainText("Name");
  await expect(d.getByRole("combobox", { name: "Proxy" })).toContainText("Proxy");
  await expect(d.locator("[data-csv-summary]")).toHaveText("5 rows: 2 to import, 2 with problems, 1 with a taken name.");
  await expect(d.locator('[data-csv-line="2"]')).toContainText("New tags: Imported, VIP.");
  await expect(d.locator('[data-csv-line="3"]')).toContainText("New proxy. New tags: Imported. cookies.json isn’t chosen: imported without cookies.");
  await expect(d.locator('[data-csv-line="4"]')).toContainText("Skipped: A profile has this name.");
  await expect(d.locator('[data-csv-line="5"]')).toContainText("No name.");
  await expect(d.locator('[data-csv-line="6"]')).toContainText("“not a proxy” is neither a saved proxy nor a proxy line.");

  // The cookies file the table names is read here, picked by the user.
  await expect(d.locator("[data-csv-cookie-files]")).toHaveText("Cookie files not chosen yet: 1 of 1.");
  const chooser = page.waitForEvent("filechooser");
  await d.getByRole("button", { name: "Choose cookie files…" }).click();
  await (await chooser).setFiles({ name: "cookies.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify([{ name: "sid", value: "1", domain: ".example.com" }])) });
  await expect(d.locator("[data-csv-cookie-files]")).toHaveText("Every cookie file the table names is chosen.");
  await expect(d.locator('[data-csv-line="3"]')).toHaveText(/New proxy\. New tags: Imported\.$/);

  // A taken name can be made all the same.
  await d.getByRole("switch", { name: "Skip rows whose name is taken" }).click();
  await expect(d.getByRole("button", { name: "Import 3 profiles" })).toBeEnabled();
  await d.getByRole("switch", { name: "Skip rows whose name is taken" }).click();
  await d.getByRole("button", { name: "Import 2 profiles" }).click();

  await expect(d).toBeHidden();
  await expect(page.getByText("Imported 2 profiles", { exact: true })).toBeVisible();
  // Selected, as the clipboard import leaves what it made.
  await expect(page.getByRole("status").filter({ hasText: "2 selected." })).toBeAttached();
  await expect(page.getByRole("row", { name: /Shop 10/ })).toBeVisible();
  const rows = await page.evaluate(() => (window as unknown as { __shardxMockCsvRows: { name: string; folder: string; proxy_id: string | null; tags: string[]; cookies: unknown[] | null }[] }).__shardxMockCsvRows);
  expect(rows.map((r) => r.name)).toEqual(["Shop 10", "Shop 11"]);
  expect(rows[0].folder).toBe("Shops");
  expect(rows[0].proxy_id).toBe("px-us-1");
  expect(rows[0].tags).toHaveLength(2);
  expect(rows[0].cookies).toBeNull();
  expect(rows[1].proxy_id).toBeTruthy();
  expect(rows[1].proxy_id).not.toBe("px-us-1");
  expect(rows[1].cookies).toEqual([{ name: "sid", value: "1", domain: ".example.com" }]);
  const state = await page.evaluate(() => {
    const m = (window as unknown as { __shardxMock: { get state(): { tags: { tags: { name: string }[] }; proxies: { host: string }[] } } }).__shardxMock.state;
    return { tags: m.tags.tags.map((t) => t.name), proxies: m.proxies.map((p) => p.host) };
  });
  expect(state.tags).toEqual(expect.arrayContaining(["Imported", "VIP"]));
  expect(state.proxies).toContain("192.0.2.9");
});

test("a cookies file never chosen leaves the profile made, and the dialog says so", async ({ page }) => {
  await openApp(page);
  await openImport(page);
  const d = dialog(page);
  await d.getByRole("textbox", { name: "Table" }).fill("name,cookies\nShop 20,C:\\exports\\shop20.json");
  await expect(d.locator('[data-csv-line="2"]')).toContainText("shop20.json isn’t chosen: imported without cookies.");
  await d.getByRole("button", { name: "Import 1 profile" }).click();
  await expect(d.getByRole("alert")).toHaveText("Line 2, “Shop 20”: imported without cookies: shop20.json isn’t chosen: imported without cookies.");
  await expect(page.getByText("Imported 1 profile", { exact: true })).toBeVisible();
  await d.getByRole("button", { name: "Done" }).click();
  await expect(d).toBeHidden();
});

test("a table without a name column says what it needs", async ({ page }) => {
  await openApp(page);
  await openImport(page);
  const d = dialog(page);
  await d.getByRole("textbox", { name: "Table" }).fill("who,where\nA,B");
  await expect(d.getByText("Pick the column with the names.")).toBeVisible();
  await expect(d.getByRole("button", { name: /^Import/ })).toBeDisabled();
  await d.getByRole("combobox", { name: "Name" }).click();
  await page.getByRole("option", { name: "who" }).click();
  await expect(d.getByRole("button", { name: "Import 1 profile" })).toBeEnabled();
});

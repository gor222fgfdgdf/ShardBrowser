import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";

// #252: a run over a folder, a tag or a table of profiles, one worker each,
// and "Retry failed" for the profiles the last one failed on.
type Target = { folder?: string; tag?: string; data?: string };
type Mock = {
  __shardxMock: { state: { automation: { id: string; run: { target?: Target } }[] }; calls: Record<string, number> };
  __shardxMockFailProfiles?: string[];
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
};
type Fleet = { runs: { project_id: string; targeted?: boolean; running: boolean; workers: { profile_id: string; status: string }[] }[] | null };

const header = (page: Page) => page.locator("main header");
const settingsButton = (page: Page) => header(page).locator("button[aria-haspopup='dialog']:not([data-schedule-button])");
const popover = (page: Page) => page.getByRole("dialog", { name: "Run settings" });
const storedTarget = (page: Page) =>
  page.evaluate(() => (window as unknown as Mock).__shardxMock.state.automation.find((p) => p.id === "proj-pricing")?.run.target ?? null);
const runOf = (page: Page) =>
  page.evaluate(async () => {
    const f = (await (window as unknown as Mock).__TAURI_INTERNALS__.invoke("automation_runs", { since: null })) as Fleet;
    return f.runs?.find((r) => r.project_id === "proj-pricing") ?? null;
  });
const runs = (page: Page) => page.evaluate(() => (window as unknown as Mock).__shardxMock.calls.automation_run ?? 0);

async function openEditor(page: Page) {
  await openApp(page, { section: "automation" });
  await page.getByText("Pricing scrape 6h", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Add step" })).toBeVisible();
}

async function pick(page: Page, field: string, option: string) {
  await popover(page).getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a run on a folder is saved with the project and goes over each profile in it", async ({ page }) => {
  await openEditor(page);
  await settingsButton(page).click();
  await pick(page, "Run on", "A folder");
  await pick(page, "A folder", "Shops");
  await expect(popover(page)).toContainText("Each profile runs as a worker of its own");
  await page.keyboard.press("Escape");
  await expect(settingsButton(page)).toContainText("Folder “Shops”");
  await header(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => storedTarget(page)).toEqual({ folder: "Shops" });

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(async () => (await runOf(page))?.workers.map((w) => w.profile_id)).toEqual(["a78a0eea", "9828bf28", "aed41005"]);
  expect((await runOf(page))?.targeted).toBe(true);
});

test("Retry failed runs only the profiles the last run failed on", async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => { (window as unknown as Mock).__shardxMockFailProfiles = ["9828bf28"]; });
  await settingsButton(page).click();
  await pick(page, "Run on", "A folder");
  await pick(page, "A folder", "Shops");
  await page.keyboard.press("Escape");
  await header(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => storedTarget(page)).toEqual({ folder: "Shops" });

  // No run over profiles has ended yet: nothing to retry.
  await expect(header(page).getByRole("button", { name: /Retry failed/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  const retry = header(page).getByRole("button", { name: "Retry failed (1)" });
  await expect(retry).toBeVisible();
  await page.evaluate(() => { (window as unknown as Mock).__shardxMockFailProfiles = []; });
  await retry.click();
  await expect.poll(() => runs(page)).toBe(2);
  await expect.poll(async () => (await runOf(page))?.workers.map((w) => w.profile_id)).toEqual(["9828bf28"]);
});

test("a table of profiles is kept as typed and named by its rows", async ({ page }) => {
  await openEditor(page);
  await settingsButton(page).click();
  await pick(page, "Run on", "A table of profiles");
  const table = popover(page).getByRole("textbox", { name: "A table of profiles" });
  await table.fill("profile,email\nSandbox,a@example.com\nEtsy craft shop,b@example.com");
  await expect(popover(page)).toContainText("The other columns become that profile’s variables");
  await page.keyboard.press("Escape");
  await expect(settingsButton(page)).toContainText("2 rows");
  await header(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => storedTarget(page)).toEqual({ data: "profile,email\nSandbox,a@example.com\nEtsy craft shop,b@example.com" });

  // Back to the steps' own profiles: nothing is left of the table.
  await settingsButton(page).click();
  await pick(page, "Run on", "Profiles the steps open");
  await page.keyboard.press("Escape");
  await expect(settingsButton(page)).not.toContainText("rows");
});

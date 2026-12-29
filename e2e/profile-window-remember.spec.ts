import { expect, test, type Page } from "@playwright/test";
import { openApp, waitForIdle } from "./support/app";

// "Remember the window’s size" (#280): a mark in the profile's _meta, off by
// default, that the launcher reads when the browser closes. The engine never
// sees it, so the window block stays as the editor made it.
type Stored = { _meta?: { remember_window?: boolean }; window?: { outer_width?: number } };
type Mock = { __shardxMock: { state: { order: string[]; profiles: Record<string, Stored> } } };

const dialog = (page: Page) => page.getByRole("dialog", { name: "New profile", exact: true });
const remember = (page: Page) => dialog(page).getByRole("switch", { name: "Remember the window’s size" });

async function openNew(page: Page, os: string) {
  await openApp(page);
  await page.getByRole("button", { name: "New profile" }).first().click();
  await dialog(page).getByRole("tab", { name: "Fingerprint", exact: true }).click();
  await dialog(page).getByRole("radiogroup", { name: "Operating system" }).getByRole("radio", { name: os, exact: true }).click();
}

async function created(page: Page): Promise<Stored> {
  await dialog(page).getByRole("button", { name: "Create profile" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await waitForIdle(page);
  return page.evaluate(() => {
    const s = (window as unknown as Mock).__shardxMock.state;
    return s.profiles[s.order[s.order.length - 1]];
  });
}

test("the remember switch is off by default and writes nothing", async ({ page }) => {
  await openNew(page, "Windows");
  await expect(remember(page)).not.toBeChecked();
  expect((await created(page))._meta?.remember_window).toBeUndefined();
});

test("turned on, the profile carries the mark and nothing goes into its window", async ({ page }) => {
  await openNew(page, "Windows");
  await remember(page).click();
  const p = await created(page);
  expect(p._meta?.remember_window).toBe(true);
  expect(p.window && "remember_window" in p.window).toBeFalsy();
});

test("a phone profile, whose window is its handset's, has no remember switch", async ({ page }) => {
  await openNew(page, "Android");
  await expect(remember(page)).toHaveCount(0);
});

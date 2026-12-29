import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";

// #253: an address told how automation runs went, set in API & MCP.
type Mock = { __shardxMockSettingsSaves?: Record<string, unknown>[]; __shardxMockWebhookTests?: string[] };
const lastSave = (page: Page) => page.evaluate(() => (window as unknown as Mock).__shardxMockSettingsSaves?.at(-1) ?? null);
const tests = (page: Page) => page.evaluate(() => (window as unknown as Mock).__shardxMockWebhookTests ?? []);
const tab = (page: Page, name: string) => page.getByRole("tablist", { name: "Settings sections" }).getByRole("tab", { name });

async function open(page: Page) {
  await openApp(page, { section: "settings" });
  await tab(page, "API & MCP").click();
  await expect(page.getByRole("heading", { name: "Automation run notifications" })).toBeVisible();
}

test("with no address, only the address can be filled in", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("textbox", { name: "Webhook address" })).toHaveValue("");
  await expect(page.getByRole("switch", { name: "Only runs that didn’t finish" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send a test" })).toBeDisabled();
});

test("an address and the failures-only switch are saved", async ({ page }) => {
  await open(page);
  await page.getByRole("textbox", { name: "Webhook address" }).fill("https://hooks.example.com/runs?k=1");
  await page.getByRole("switch", { name: "Only runs that didn’t finish" }).click();
  await page.locator("[data-save-bar]").getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => lastSave(page)).not.toBeNull();
  const saved = (await lastSave(page)) as { run_webhook_url?: string; run_webhook_failures_only?: boolean };
  expect(saved.run_webhook_url).toBe("https://hooks.example.com/runs?k=1");
  expect(saved.run_webhook_failures_only).toBe(true);
});

test("an address that is not http or https says so and cannot be tested", async ({ page }) => {
  await open(page);
  await page.getByRole("textbox", { name: "Webhook address" }).fill("hooks.example.com/runs");
  await expect(page.getByText("Needs a link starting with http:// or https://").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Send a test" })).toBeDisabled();
});

test("Send a test posts to the address as typed, before a save", async ({ page }) => {
  await open(page);
  await page.getByRole("textbox", { name: "Webhook address" }).fill("http://127.0.0.1:8080/hook");
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.locator("[data-toast]").filter({ hasText: "The address took the test event" })).toBeVisible();
  expect(await tests(page)).toEqual(["http://127.0.0.1:8080/hook"]);
  expect(await lastSave(page)).toBeNull();
});

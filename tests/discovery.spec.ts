import { test, expect, type Page } from "@playwright/test";
import { preview } from "./demo";
import { readFileSync } from "node:fs";
test.use({ viewport: { width: 1440, height: 910 } });
test.beforeEach(async ({ page, context }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 500000, photos });
  await page.goto("/");
  await expect(page.locator(".tile").first()).toBeVisible();
  await context.setOffline(true);
});
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
test("offline suggestions, history, saved searches and navigation", async ({
  page: p,
}) => {
  const search = p.getByLabel("Search assets");
  await p.keyboard.press("ControlOrMeta+f");
  await search.fill("tag:nat");
  await expect(p.locator(".suggest").first()).toContainText("Nature");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(p.locator(".discovery-bar")).toContainText("tag:Nature");
  await search.fill("Amber");
  await search.press("Enter");
  await expect(p.locator(".tile mark").first()).toHaveText("Amber");
  await button(p, "Save search").click();
  const dialog = p.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Warm tones");
  await button(p, "Save").click();
  await button(p, "Clear all").click();
  await button(p, "Back").click();
  await expect(search).toHaveValue("Amber");
  await button(p, "Clear search").click();
  await search.click();
  await expect(button(p, "Forget Amber")).toBeVisible();
  await button(p, "Forget Amber").click();
  await expect(button(p, "Forget Amber")).toHaveCount(0);
  await p.locator(".suggest").filter({ hasText: "Warm tones" }).click();
  await expect(p.locator(".tile mark").first()).toHaveText("Amber");
  await p.getByText("Saved searches", { exact: true }).click();
  await button(p, "Edit Warm tones").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Renamed");
  await button(p, "Save").click();
  await button(p, "Edit Renamed").click();
  await button(p, "Delete").click();
  await button(p, "Delete").click();
  await expect(button(p, "Edit Renamed")).toHaveCount(0);
  await search.click();
  await button(p, "Search preferences").click();
  await dialog.getByLabel("Local history").selectOption("0");
  await p.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
test("nested smart folders, cross-view filter chips and bulk selection", async ({
  page: p,
}) => {
  await p.keyboard.press("ControlOrMeta+Shift+f");
  const dialog = p.getByRole("dialog");
  await button(p, "Add group").click();
  await dialog.getByLabel("Condition field").last().selectOption("tag");
  await dialog.getByLabel("Condition value").last().fill("Nature");
  await dialog.getByLabel("Add condition", { exact: true }).last().click();
  await dialog.getByLabel("Condition field").last().selectOption("tag");
  await dialog.getByLabel("Condition value").last().fill("Product");
  await expect(dialog.getByLabel("Match conditions").last()).toHaveValue("any");
  await expect(dialog.locator(".results-preview strong")).toContainText(
    "156,250",
  );
  await p.screenshot({ path: "reports/nested-filters.png" });
  await button(p, "Apply filters").click();
  await expect(p.locator(".chips")).toContainText("Nature");
  await button(p, "Create smart folder from search").click();
  await dialog.getByLabel("Name", { exact: true }).fill("References");
  await dialog.getByLabel("Group name").fill("Planning");
  await button(p, "Use star icon").click();
  await button(p, "Save").click();
  await p.locator('.saved [title="References"]').click();
  await expect(p.locator("h1")).toHaveText("References");
  await button(p, "Edit References").click();
  await button(p, "Duplicate").click();
  await button(p, "Save").click();
  await expect(button(p, "Edit References copy")).toBeVisible();
  for (const mode of ["List", "Gallery", "Masonry", "Grid"]) {
    await button(p, mode + " view").click();
    await expect(p.locator(".mode-" + mode + " .tile").first()).toBeVisible();
    await expect(p.locator(".chips")).toContainText("Nature");
  }
  await p.locator(".grid-scroll").press("ControlOrMeta+a");
  await expect(p.locator("footer")).toContainText("156,250 selected");
  expect(await p.locator(".tile").count()).toBeLessThan(200);
  await p.keyboard.press("Escape");
  await p.screenshot({ path: "reports/smart-folder.png" });
  await p.locator(".chips button").last().click();
  await expect(p.locator(".chips")).not.toContainText("Nature");
});
test("late responses do not replace newer results", async ({ page: p }) => {
  await p.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__,
      invoke = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      const result = await invoke(cmd, args);
      if (cmd === "page" && args.query.text === "Amber")
        await new Promise((r) => setTimeout(r, 350));
      return result;
    };
  });
  const search = p.getByLabel("Search assets");
  await search.fill("Amber");
  await expect(p.locator(".chips")).toContainText("Amber");
  await search.fill("Pacific");
  await expect(p.locator(".tile").first()).toContainText("Pacific");
  await p.waitForTimeout(450);
  await expect(p.locator(".tile").first()).toContainText("Pacific");
  await p.screenshot({ path: "reports/search.png" });
});

test("repeat prefix reuses suggestions and a new query starts one first page", async ({
  page,
}) => {
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    const calls = { suggestions: 0, pages: 0 };
    (window as any).calls = calls;
    api.invoke = (command: string, data: any) => {
      if (
        command === "discover" &&
        data.request.action === "suggest" &&
        data.request.name === "tag:nat"
      )
        calls.suggestions++;
      if (command === "page" && data.start === 0 && data.query.text === "Amber")
        calls.pages++;
      return invoke(command, data);
    };
  });
  const input = page.getByLabel("Search assets");
  await input.fill("tag:nat");
  await expect(page.locator(".suggest").first()).toContainText("Nature");
  await input.fill("Amber");
  await expect(
    page.locator('.grid-scroll[data-search="Amber"] .tile').first(),
  ).toBeVisible();
  await input.fill("tag:nat");
  await expect(page.locator(".suggest").first()).toContainText("Nature");
  await expect(
    page.locator('.grid-scroll[data-search="tag:nat"]'),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).calls)).toEqual({
    suggestions: 1,
    pages: 1,
  });
});

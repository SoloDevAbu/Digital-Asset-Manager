import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1380, height: 890 }, colorScheme: "light" });
const by = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
test.beforeEach(async ({ page, context }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 100000, photos });
  await page.goto("/");
  await expect(page.locator(".tile").first()).toBeVisible();
  await context.setOffline(true);
});
test("organize a range across views with the keyboard, tags, labels and undo", async ({
  page,
}) => {
  const first = page.locator('.tile[data-index="0"]');
  await first.click();
  await page.keyboard.press("3");
  await expect(by(page, "3 stars")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("f");
  await expect(by(page, "Favorite")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("0");
  await expect(by(page, "3 stars")).toHaveAttribute("aria-pressed", "false");
  const input = page.getByRole("textbox", { name: "Add tags" });
  await input.fill("Motion, Summer");
  await input.press("Enter");
  await expect(by(page, "Remove Motion")).toBeVisible();
  await by(page, "Label Blue").click();
  await expect(first.locator(".label-5")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(first.locator(".label-5")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(first.locator(".label-5")).toHaveCount(1);
  for (const mode of ["Masonry", "List", "Gallery", "Grid"]) {
    await by(page, mode + " view").click();
    await expect(
      page.locator(".mode-" + mode + " .tile[aria-selected=true] .label-5"),
    ).toBeVisible();
  }
  await page.locator('.tile[data-index="3"]').click({ modifiers: ["Shift"] });
  await expect(page.getByText("4 assets selected")).toBeVisible();
  await expect(page.getByText(/combined/)).toBeVisible();
  await by(page, "Label Red").click();
  await expect(page.locator(".tile .label-1")).toHaveCount(4);
  await page.screenshot({ path: "reports/organization-selection.png" });
});
test("drag a selection to a new folder, cancel a drag and create a collection", async ({
  page,
}) => {
  await by(page, "New folder").click();
  await page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Name" })
    .fill("Spring campaign");
  await by(page, "Create folder").click();
  const folder = page.locator('[data-title="Spring campaign"]');
  await expect(folder).toBeVisible();
  await by(page, "New collection").click();
  await page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Name" })
    .fill("Lookbook");
  await by(page, "Create collection").click();
  const tile = page.locator(".tile").first();
  await tile.click();
  await page
    .locator(".tile")
    .nth(2)
    .click({ modifiers: ["Shift"] });
  const drag = async () => {
    await folder.scrollIntoViewIfNeeded();
    const box = (await tile.boundingBox())!,
      end = (await folder.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 26);
    await page.mouse.down();
    await page.mouse.move(end.x + 60, end.y + 12, { steps: 8 });
    await expect(folder).toHaveAttribute("data-over", "yes");
    await expect(page.locator(".drag-badge")).toContainText("3 selected");
  };
  await drag();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(folder).not.toHaveAttribute("data-over", "yes");
  await drag();
  await page.screenshot({ path: "reports/organization-drag.png" });
  await page.mouse.up();
  await expect(page.locator(".org-fields")).toContainText("Spring campaign");
  await by(page, "Add to collection").click();
  await page
    .locator(".org-picker button")
    .filter({ hasText: "Lookbook" })
    .click();
  await expect(by(page, "Remove Lookbook")).toBeVisible();
  await expect(page.locator(".org-row").first()).toBeAttached();
});
test("tag management, label preferences and input shortcut isolation", async ({
  page,
}) => {
  await page.locator(".tile").first().click();
  await by(page, "Manage tags").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tag name").fill("Portraits");
  await dialog.getByLabel("Tag group").fill("People");
  await by(page, "Create tag").click();
  await dialog.getByPlaceholder("Filter by group").fill("People");
  await expect(
    dialog.getByText("Portraits", { exact: false }).first(),
  ).toBeVisible();
  await page.screenshot({ path: "reports/organization-tags.png" });
  await by(page, "Dismiss").click();
  await by(page, "Manage labels").click();
  await page.getByLabel("Name of Red").fill("Final");
  await by(page, "Save Red").click();
  await by(page, "Dismiss").click();
  await expect(by(page, "Label Final")).toBeVisible();
  await page.getByLabel("Add tags", { exact: true }).pressSequentially("f20");
  await expect(by(page, "4 stars")).toHaveAttribute("aria-pressed", "true");
});

test("rename inline and browse the chosen rating", async ({ page }) => {
  const item = page.locator('[data-title="Studio"] .tree-link');
  await item.press("F2");
  await page.getByLabel("Rename folder").fill("Editorial");
  await page.getByLabel("Rename folder").press("Enter");
  await expect(
    page.locator('[data-drop="folder"][data-title="Editorial"]'),
  ).toBeVisible();
  await by(page, "Browse 4 star assets").click();
  await expect(page.locator(".grid-scroll")).toHaveAttribute(
    "data-scope",
    "rating:4",
  );
});

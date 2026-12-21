import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1440, height: 960 }, colorScheme: "light" });
test.beforeEach(async ({ page, context }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 500000, photos });
  await page.goto("/");
  await page.locator(".tile").first().click();
  await page.keyboard.press("Space");
  await expect(page.locator(".picture")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".picture")).toHaveCount(0);
  await context.setOffline(true);
});
test("inline autosave stays with the original asset and annotations survive navigation", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const details = page.locator(".inspector");
  await expect(button("Edit Description")).toContainText("Solstice");
  await page.screenshot({ path: "reports/metadata-inspector.png" });
  await button("Edit Description").click();
  await page
    .getByLabel("Description", { exact: true })
    .fill("Courtyard study · afternoon shadows");
  await page.locator('[data-index="1"]').click();
  await expect(button("Edit Description")).toContainText("Pacific");
  await expect(details.getByText("Saved locally")).toBeVisible();
  await page.locator('[data-index="0"]').click();
  await expect(button("Edit Description")).toContainText("Courtyard");
  await button("Add note").click();
  await page
    .getByLabel("Note text")
    .fill("Keep this arch in the crop.\nCheck the shadow detail.");
  await page.getByLabel("Note position").selectOption("rectangle");
  await details.locator("fieldset").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "reports/metadata-edit.png" });
  await details.getByRole("button", { name: "Save", exact: true }).click();
  await expect(details.locator(".dam-mark")).toHaveCount(1);
  await page.locator(".grid-scroll").focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".picture .dam-mark")).toBeAttached();
  await page.keyboard.press("r");
  await expect(page.locator(".annotation-layer")).toHaveAttribute(
    "style",
    /rotate\(90deg\)/,
  );
  await page.keyboard.press("Escape");
  await button("Edit note").click();
  await page.getByLabel("Note text").fill("<script>offline</script>");
  await button("Save").click();
  await expect(details.locator(".asset-note p")).toHaveText(
    "<script>offline</script>",
  );
  await button("Delete note").click();
  await expect(details.locator(".asset-note")).toHaveCount(0);
});
test("custom fields, mixed selections and rapid switching", async ({
  page,
}) => {
  const side = page.locator(".inspector");
  const button = (name: string) =>
    side.getByRole("button", { name, exact: true });
  await button("New field").click();
  await page.getByLabel("Field name").fill("Project stage");
  await page.getByLabel("Field type").selectOption("single");
  await page.getByLabel("Options", { exact: true }).fill("Review\nApproved");
  await button("Save").click();
  await button("Edit Project stage").click();
  await page
    .getByLabel("Project stage", { exact: true })
    .selectOption("Approved");
  await button("Save").click();
  await expect(button("Edit Project stage")).toContainText("Approved");
  await page.locator('[data-index="1"]').click({ modifiers: ["Shift"] });
  await expect(button("Edit Project stage")).toContainText("Mixed values");
  await page.evaluate(() => {
    for (let n = 0; n < 40; n++)
      document
        .querySelector<HTMLElement>('[data-index="' + (n % 4) + '"]')!
        .click();
  });
  await expect(button("Edit Description")).toContainText("Alpine Glow");
  await expect(button("Edit Project stage")).not.toContainText("Approved");
  await side.getByText("Source and licensing", { exact: true }).click();
  await page.locator('[data-index="0"]').click();
  await expect(button("Edit Source URL")).toBeVisible();
});

test("warm selections reuse the current revision and edits invalidate it", async ({
  page,
}) => {
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__,
      invoke = api.invoke;
    api.details = 0;
    api.invoke = (cmd: string, args: any) => {
      if (cmd === "detail") api.details++;
      return invoke(cmd, args);
    };
  });
  const tile = (n: number) => page.locator('[data-index="' + n + '"]');
  const description = page.getByRole("button", {
    name: "Edit Description",
    exact: true,
  });
  const reads = () =>
    page.evaluate(() => (window as any).__TAURI_INTERNALS__.details);
  await expect(description).toContainText("Solstice");
  for (const n of [1, 2, 1]) {
    await tile(n).click();
    await expect(description).toContainText(n === 1 ? "Pacific" : "Forma");
  }
  expect(await reads()).toBe(2);
  await description.click();
  await page.getByLabel("Description", { exact: true }).fill("Wave study");
  await page
    .locator(".property-edit")
    .getByText("Save", { exact: true })
    .click();
  await expect(description).toContainText("Wave study");
  expect(await reads()).toBeGreaterThan(2);
});

test("a background import between a pick and Space preserves the inspector target", async ({
  page,
}) => {
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    api.transformCallback = () => 1;
    api.invoke = async (cmd: string, args: any) => {
      if (cmd !== "start_import") return invoke(cmd, args);
      const lib = await invoke("library_action", { action: "restore" });
      return new Promise((resolve) => {
        api.finishImport = () =>
          resolve([
            {
              stage: "Complete",
              discovered: 32,
              imported: 32,
              duplicates: 0,
              failed: 0,
              errors: [],
              matches: [],
              scanned: true,
            },
            { ...lib, counts: { ...lib.counts, all: lib.counts.all + 32 } },
          ]);
      });
    };
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator(".import-options button").first().click();
  await expect(page.locator(".transfer")).toBeVisible();
  const tile = page.locator('[data-index="1"]');
  await tile.click();
  await page.evaluate(() => (window as any).__TAURI_INTERNALS__.finishImport());
  await expect(page.locator(".new-items")).toContainText("32 new");
  await page.keyboard.press("Space");
  await expect(page.locator(".pv-name strong")).toHaveText("Pacific Tide.png");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".pv-name strong")).toHaveText("Forma Chair.webp");
  await page.keyboard.press("Escape");
  await expect(tile).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".details .filename h2")).toHaveText(
    "Pacific Tide.png",
  );
  await page.locator(".new-items").click();
  await expect(page.locator(".new-items")).toHaveCount(0);
});

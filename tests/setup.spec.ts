import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1440, height: 936 }, colorScheme: "light" });
test("local library browsing, interaction and settings work offline", async ({
  page,
  context,
  baseURL,
}) => {
  const external: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    external.push(url.href);
    return route.abort();
  });
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 500000, photos });
  await page.goto("/");
  await context.setOffline(true);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const tiles = page.getByRole("option");
  const shot = async (name: string) => {
    await page.evaluate(() =>
      Promise.all([...document.images].map((img) => img.decode())),
    );
    await page.screenshot({ path: "reports/" + name + ".png" });
  };
  await expect(tiles.first()).toBeVisible();
  await tiles.first().click();
  await expect(page.locator(".details img")).toBeVisible();
  await expect(page.locator(".grid-scroll img").first()).toBeVisible();
  await shot("light-inspector");
  await button("Favorite").click();
  await expect(button("Favorite")).toHaveAttribute("aria-pressed", "false");
  await button("3 stars").click();
  await expect(button("3 stars")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "Search assets" });
  await expect(search).toBeFocused();
  await search.fill("amber");
  await expect(tiles.first()).toContainText("Amber");
  await search.press("Escape");
  await expect(tiles.first()).toContainText("Solstice");
  await button("Toggle inspector").click();
  await shot("populated");
  const grid = page.getByRole("listbox");
  await grid.focus();
  await page.keyboard.press("End");
  await expect(page.locator('[data-index="499999"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(await tiles.count()).toBeLessThan(100);
  await shot("large");
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(tiles.first()).toBeVisible();
  const zoom = page.getByRole("slider");
  const originalZoom = await zoom.inputValue();
  await zoom.press("End");
  await grid.focus();
  await grid.press("Home");
  await expect(page.locator('[data-index="0"]')).toBeInViewport();
  await grid.press("End");
  await expect(page.locator('[data-index="499999"]')).toBeInViewport();
  await zoom.fill(originalZoom);
  await page.setViewportSize({ width: 1440, height: 936 });
  await button("Settings").click();
  await page.getByRole("dialog").getByText("Appearance").click();
  await page.getByLabel("Theme").selectOption("Dark");
  await shot("settings");
  await page.keyboard.press("Escape");
  await grid.focus();
  await page.keyboard.press("Home");
  await expect(page.locator('[data-index="0"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await button("Toggle inspector").click();
  await expect(page.locator(".details img")).toBeVisible();
  await shot("dark");
  await button("Select library").click();
  await button("New library").click();
  await page.getByLabel("Library name").fill("My Library");
  await button("Choose location…").click();
  await expect(page.getByText("Your library is empty")).toBeVisible();
  await shot("empty");
  await button("Select library").click();
  await button("Close library").click();
  await expect(page.getByText("Welcome to Asset Manager")).toBeVisible();
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test("100K grid keeps a bounded viewport through resizing, zoom and navigation", async ({
  page,
}) => {
  await page.addInitScript(preview, {
    total: 100000,
    photos: Array(16).fill(readFileSync("tests/fixtures/0.jpg", "base64")),
  });
  await page.goto("/");
  const grid = page.getByRole("listbox");
  await expect(page.getByRole("option").first()).toBeVisible();
  const durations: number[] = [];
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    await page.setViewportSize({
      width: i % 2 ? 1440 : 960,
      height: i % 2 ? 936 : 700,
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    durations.push(performance.now() - start);
  }
  console.log(
    "Resize + two frames, mean ms",
    durations.reduce((a, b) => a + b) / durations.length,
  );
  await page.getByRole("slider").press("End");
  await grid.focus();
  await grid.press("End");
  await expect(page.locator('[data-index="99999"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await grid.press("ArrowLeft");
  await expect(page.locator('[data-index="99998"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await grid.press("Escape");
  await expect(page.locator('[aria-selected="true"]')).toHaveCount(0);
  await page.getByRole("button", { name: /Recently Added/ }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "All Assets" })).toBeVisible();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Recently Added" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("slider")).toHaveValue("320");
  await expect(
    page.getByRole("button", { name: "Show sidebar" }),
  ).toBeVisible();
});

test("import chooser, multi-selection", async ({ page }) => {
  await page.addInitScript(preview, {
    total: 1000,
    photos: Array(16).fill(readFileSync("tests/fixtures/0.jpg", "base64")),
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Choose folders");
  await page.keyboard.press("Escape");
  const tile = page.getByRole("option");
  await tile.first().click();
  await tile.nth(1).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator("footer")).toContainText("2 selected");
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("button", { name: /Trash/ }).click();
  await expect(page.locator("footer")).toContainText("0 selected");
});

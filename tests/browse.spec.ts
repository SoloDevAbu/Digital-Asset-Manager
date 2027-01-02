import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1420, height: 916 }, colorScheme: "light" });
async function start(page: Page, total = 500000) {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total, photos });
  await page.goto("/");
  await expect(page.locator(".tile").first()).toBeVisible();
}
const by = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
test("navigate unloaded boundaries in four modes and retain the anchor", async ({
  page,
}) => {
  await start(page);
  const grid = page.getByRole("listbox");
  await grid.focus();
  for (const [i, mode] of ["Grid", "Masonry", "List", "Gallery"].entries()) {
    await page.keyboard.press("ControlOrMeta+" + (i + 1));
    await expect(by(page, mode + " view")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await grid.press("End");
    const last = page.locator('[data-index="499999"]');
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect(last).toBeInViewport();
    expect(await page.locator(".tile").count()).toBeLessThan(140);
    await grid.press("Home");
    await expect(page.locator('[data-index="0"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await grid.press("PageDown");
    await expect(page.locator(".tile[aria-selected=true]")).not.toHaveAttribute(
      "data-index",
      "0",
    );
    await expect(page.locator(".tile[aria-selected=true]")).toBeInViewport();
    await page.screenshot({ path: "reports/browser-" + mode + ".png" });
  }
  await by(page, "Next asset").click();
  await expect(page.locator(".stage img")).toBeVisible();
  await by(page, "Previous asset").click();
  const id = await page
    .locator(".tile[aria-selected=true]")
    .getAttribute("data-index");
  await by(page, "Grid view").click();
  await page.getByRole("slider").fill("308");
  await page.setViewportSize({ width: 1132, height: 702 });
  await by(page, "Toggle inspector").click();
  await expect(page.locator('[data-index="' + id + '"]')).toBeInViewport();
});
test("selection ranges, subtract, select all, context menus and input focus", async ({
  page,
}) => {
  await start(page, 100000);
  const cell = (i: number) => page.locator('[data-index="' + i + '"]');
  const status = page.locator("footer");
  await cell(1).click();
  await cell(5).click({ modifiers: ["Shift"] });
  await expect(status).toContainText("5 selected");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(status).toContainText("6 selected");
  const before = performance.now();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(status).toContainText("100,000 selected");
  console.log(
    "100K select all through Playwright, ms",
    performance.now() - before,
  );
  expect(await page.locator(".tile").count()).toBeLessThan(120);
  await cell(5).click({ modifiers: ["ControlOrMeta"] });
  await expect(status).toContainText("99,999 selected");
  await cell(2).click({ button: "right" });
  await expect(page.getByRole("menu")).toContainText("Copy file paths");
  await page.keyboard.press("Escape");
  await expect(status).toContainText("99,999 selected");
  await cell(5).click({ button: "right" });
  await expect(status).toContainText("1 selected");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await expect(page.locator(".stage")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByLabel("Search assets")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(status).toContainText("1 selected");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(status).toContainText("0 selected");
});
test("marquee, auto-scroll, grouping, column controls and persisted preferences", async ({
  page,
}) => {
  await start(page, 100000);
  const grid = page.getByRole("listbox");
  const box = (await grid.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 6);
  const startDrag = performance.now();
  await page.mouse.down();
  await page.mouse.move(box.x + 350, box.y + 200, { steps: 8 });
  await expect(page.locator(".marquee")).toBeVisible();
  console.log(
    "Rectangle feedback with eight pointer moves, ms",
    performance.now() - startDrag,
  );
  await page.mouse.move(box.x + 350, box.y + box.height - 6);
  await expect.poll(() => grid.evaluate((n) => n.scrollTop)).toBeGreaterThan(0);
  await page.mouse.up();
  await expect(page.locator(".marquee")).toBeHidden();
  expect(
    await page.locator(".tile[aria-selected=true]").count(),
  ).toBeGreaterThan(1);
  await grid.click({ button: "right", position: { x: 4, y: 50 } });
  await page.getByRole("menuitem", { name: "Change view" }).click();
  await page.getByRole("menuitem", { name: "List", exact: true }).click();
  await by(page, "Sort by File size").click();
  await by(page, "Group by").click();
  await by(page, "File type").click();
  const group = page.locator(".group-head").first();
  await expect(group).toContainText("25,000");
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  const width = page.getByLabel("Resize File type");
  await width.press("ArrowRight");
  await page.getByLabel("Reorder File type").press("ArrowRight");
  await expect(page.locator(".list-head>div").nth(2)).toHaveAttribute(
    "data-field",
    "format",
  );
  await by(page, "View preferences").click();
  await page.getByLabel("Date modified", { exact: true }).uncheck();
  await page.reload();
  await expect(page.locator(".list-head")).not.toContainText("Date modified");
  await expect(by(page, "Sort")).toContainText("File size");
  await expect(page.locator(".group-head").first()).toBeVisible();
  await by(page, "View preferences").click();
  await by(page, "Reset view preferences").click();
  await expect(by(page, "Grid view")).toHaveAttribute("aria-pressed", "true");
});
test.describe("high DPI", () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 980, height: 660 } });
  test("keyboard resizing and a failed thumbnail remain usable", async ({
    page,
  }) => {
    await page.addInitScript(preview, {
      total: 100000,
      photos: Array(16).fill("AAAA"),
    });
    await page.goto("/");
    await expect(page.getByLabel("Preview unavailable").first()).toBeVisible();
    await page.keyboard.press("ControlOrMeta+=");
    await expect(page.getByRole("slider")).toHaveValue("192");
    await page.keyboard.press("ControlOrMeta+2");
    await page.getByRole("listbox").press("End");
    await expect(page.locator('[data-index="99999"]')).toBeInViewport();
  });
});

test("long runs keep content bounded and restore a mid-library viewport", async ({
  page,
}) => {
  await start(page);
  const grid = page.locator(".grid-scroll");
  await grid.evaluate(
    (el) => (el.scrollTop = Math.round(el.scrollHeight * 0.57)),
  );
  await expect
    .poll(
      async () =>
        +(await page.locator(".tile").first().getAttribute("data-index"))!,
    )
    .toBeGreaterThan(250000);
  const anchor = await grid.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const tile = Array.from(el.querySelectorAll<HTMLElement>(".tile")).find(
      (n) => {
        const b = n.getBoundingClientRect();
        return b.top > r.top + 10 && b.bottom < r.bottom;
      },
    )!;
    tile.click();
    return tile.dataset.index;
  });
  for (const name of ["Masonry", "List", "Gallery", "Grid"]) {
    await by(page, name + " view").click();
    await expect(
      page.locator('[data-index="' + anchor + '"]'),
    ).toBeInViewport();
  }
  await page.getByRole("slider").fill("232");
  await expect(page.locator('[data-index="' + anchor + '"]')).toBeInViewport();
  await page
    .getByRole("separator", { name: "Sidebar width" })
    .press("ArrowRight");
  await expect(page.locator('[data-index="' + anchor + '"]')).toBeInViewport();
});

test("scrolling reuses the grid keyboard subscription and keeps the live window usable", async ({
  page,
}) => {
  await start(page);
  await expect(page.locator("footer .ready")).toBeVisible();
  const changes = await page.evaluate(async () => {
    const add = window.addEventListener;
    const remove = window.removeEventListener;
    let changes = 0;
    const grid = document.querySelector<HTMLElement>(".grid-scroll")!;
    // Count registration churn without keeping references to listeners.
    window.addEventListener = function (type: string, ...args: any[]) {
      if (type === "keydown") changes++;
      Reflect.apply(add, window, [type, ...args]);
    };
    window.removeEventListener = function (type: string, ...args: any[]) {
      if (type === "keydown") changes++;
      Reflect.apply(remove, window, [type, ...args]);
    };
    try {
      for (let i = 0; i < 24; ++i) {
        grid.scrollTop += 220;
        await new Promise(requestAnimationFrame);
      }
      return changes;
    } finally {
      window.addEventListener = add;
      window.removeEventListener = remove;
    }
  });
  expect(changes).toBe(0);
  const visible = page.locator(".tile").nth(6);
  await visible.click();
  const first = Number(await visible.getAttribute("data-index"));
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".tile[aria-selected=true]")).toHaveAttribute(
    "data-index",
    String(first + 1),
  );
});

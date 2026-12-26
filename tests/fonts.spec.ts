import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import meta from "./font-data.json" with { type: "json" };
test.use({ viewport: { width: 1480, height: 960 }, colorScheme: "light" });
async function start(page: Page, n = 4) {
  const names = [
    "Roboto.ttf",
    "RobotoItalic.woff2",
    "RobotoMono.woff",
    "Serif.otf",
  ];
  await page.addInitScript(preview, { total: 1000 });
  await page.addInitScript(
    ({ fonts, names, meta, n }) => {
      const api = (window as any).__TAURI_INTERNALS__,
        old = api.invoke;
      const rows = Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        name: names[i % 4],
        format: names[i % 4].split(".")[1].toUpperCase(),
        width: 0,
        height: 0,
        added: 1747303200,
        modified: 1747303200,
        bytes: Math.round(fonts[i % 4].length * 0.75),
        preview: null,
        favorite: i === 0,
        stars: i === 0 ? 5 : 0,
        trashed: false,
      }));
      api.invoke = async (cmd: string, args: any) => {
        if (cmd === "page" && args.query.scope === "fonts") {
          return {
            items: rows.slice(args.start, args.start + args.limit),
            groups:
              n === 4
                ? [
                    ["Roboto", 2],
                    ["Roboto Mono", 1],
                    ["Source Serif 4", 1],
                  ]
                : [["Test collection", n]],
            total: n,
            revision: 1,
          };
        }
        const index = (args?.id - 1) % 4;
        if (cmd === "index_fonts") return [0, 0];
        if (cmd === "stop_fonts" || cmd === "cancel_font") return 0;
        if (cmd === "font_installer") throw "Permission denied";
        if (cmd === "font_info") return meta[index];
        if (cmd === "font_choices")
          return rows
            .slice(0, 4)
            .map((r, i) => ({ ...r, ...meta[i] }))
            .filter((r) => !args.family || r.family === args.family);
        if (cmd === "font_bytes")
          return Uint8Array.from(atob(fonts[index]), (c) => c.charCodeAt(0))
            .buffer;
        return old(cmd, args);
      };
    },
    {
      fonts: names.map((n) => readFileSync("tests/fonts/" + n, "base64")),
      names,
      meta,
      n,
    },
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Fonts", exact: true }).click();
  await expect(
    page.locator(".font-card [data-specimen]").first(),
  ).toBeVisible();
}
const tile = (page: Page, index: number) =>
  page.locator('.font-card [data-index="' + index + '"]');
const numberOfFaces = (page: Page) =>
  page.evaluate(
    () =>
      Array.from(document.fonts).filter((f) => f.family.startsWith("DAMFace"))
        .length,
  );
test("offline specimens, inspector, glyphs, independent styles and comparison", async ({
  page,
}) => {
  await start(page);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await expect(page.locator(".font-card [data-specimen]")).toHaveCount(4);
  await page.getByLabel("Text presets").selectOption("Branding");
  await expect(tile(page, 1)).toContainText("Forma Studio");
  await page.screenshot({ path: "reports/browser-fonts.png" });
  const group = page.locator(".group-head").first();
  await group.click();
  await expect(page.locator(".font-card")).toHaveCount(2);
  await group.click();
  await tile(page, 0).click();
  await expect(page.locator(".type-info")).toContainText("Cyrillic");
  await page.screenshot({ path: "reports/browser-font-inspector.png" });
  await page.getByLabel("Font list", { exact: true }).click();
  await tile(page, 0).dblclick();
  const view = page.locator(".type-preview");
  await view.getByLabel("Preview text").fill("Type\nΕλληνικά Ж 漢");
  await expect(view.locator(".type-paper").first()).toContainText("missing");
  await view.getByLabel("wght axis").press("End");
  await expect(view.locator("[data-specimen]").first()).toHaveCSS(
    "font-variation-settings",
    '"wght" 900',
  );
  await view.locator("summary").click();
  await view.getByLabel("liga feature").click();
  await expect(view.locator("[data-specimen]").first()).toHaveCSS(
    "font-feature-settings",
    '"liga"',
  );
  await view.locator("summary").click();
  await view.getByLabel("Change font style").selectOption("2");
  await expect(view.getByLabel("Change font style")).toHaveValue("2");
  await view.getByRole("button", { name: /Glyphs/ }).click();
  await expect(view.locator(".type-glyph-grid button")).toHaveCount(96);
  await page.screenshot({ path: "reports/browser-font-glyphs.png" });
  await view.getByLabel("Find glyph").fill("U+03A9");
  await expect(view.getByRole("button", { name: "Copy U+03A9" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await tile(page, 0).click();
  await tile(page, 3).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(".font-primary").click();
  const compare = page.getByRole("dialog", { name: "Font comparison" });
  await compare
    .getByLabel("Preview text")
    .fill("The art of looking\nDesign Quarterly");
  await expect(compare.locator("[data-specimen]")).toHaveCount(2);
  await page.screenshot({ path: "reports/browser-font-compare.png" });
  await compare.getByText("Stacked").click();
  await compare.getByLabel("Full screen comparison").click();
  await compare.getByLabel("Remove face 1").click();
  await expect(compare.locator("article")).toHaveCount(1);
  await compare.getByLabel("Close comparison").click();
  await page
    .getByRole("button", { name: /All Assets/ })
    .first()
    .click();
  await expect.poll(() => numberOfFaces(page)).toBe(0);
});
test("10K window bounds, rapid changes and persisted preferences", async ({
  page,
}) => {
  await start(page, 10000);
  const grid = page.locator(".font-space .grid-scroll");
  await grid.focus();
  await grid.press("End");
  await expect(tile(page, 9999)).toBeInViewport();
  for (let i = 0; i < 16; i++)
    await page.locator(".font-space textarea").fill("Sample " + i);
  await expect(tile(page, 9999)).toContainText("Sample 15");
  expect(await numberOfFaces(page)).toBeLessThan(40);
  await page.reload();
  await page.getByRole("button", { name: "Fonts", exact: true }).click();
  await expect(page.locator(".font-space textarea")).toHaveValue("Sample 15");
});

test("temporary activation is explicit and installation permission errors are visible", async ({
  page,
}) => {
  await start(page);
  await tile(page, 0).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Activate in app" }).click();
  await expect(page.locator(".type-info")).toContainText(
    "Active in this library session",
  );
  await page.getByText("Deactivate all").click();
  await expect(page.locator(".type-info")).toContainText("In-app preview only");
  // Simulate a system hiding installed names. Never call a real installer.
  await page.evaluate(() => {
    const load = FontFace.prototype.load;
    FontFace.prototype.load = function () {
      return this.family === "DAMCheck"
        ? Promise.reject(Error("hidden"))
        : load.call(this);
    };
  });
  await page.getByText("Open system installer…").click();
  await expect(page.locator(".type-info")).toContainText("Permission denied");
  await tile(page, 1).click();
  await expect(page.locator(".type-info")).toContainText(
    "System installation requires",
  );
});

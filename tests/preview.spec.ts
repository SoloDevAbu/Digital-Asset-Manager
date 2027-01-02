import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1330, height: 850 } });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const tile = (page: Page, n: number) =>
  page.locator('[data-index="' + n + '"]');
async function open(page: Page, file = "Orbit.jpg") {
  const samples = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  const data = readFileSync("tests/samples/" + file);
  await page.addInitScript(preview, { total: 100000, photos: samples });
  await page.route("**/sample*", (route) => {
    const [, start, end] = new URL(route.request().url()).pathname.split(".");
    return route.fulfill({
      contentType: file.endsWith(".pdf")
        ? "application/pdf"
        : file.endsWith(".wav")
          ? "audio/wav"
          : file.endsWith(".webm")
            ? "video/webm"
            : "image/jpeg",
      body: data.subarray(Number(start) || 0, Number(end) || data.length),
    });
  });
  await page.goto("/");
  await tile(page, 0).waitFor();
  await page.evaluate(
    ({ name, bytes }) => {
      const api = (window as any).__TAURI_INTERNALS__,
        invoke = api.invoke;
      api.invoke = async (cmd: string, args: any) => {
        if (cmd === "preview_open")
          return {
            token: "",
            stamp: name,
            url: "/sample",
            bytes,
            mime: name.endsWith(".wav") ? "audio/wav" : "video/webm",
          };
        const result = await invoke(cmd, args);
        if (cmd === "page" && name !== "Orbit.jpg")
          for (const item of result.items) {
            item.name = name;
            item.format = name.split(".").pop()?.toUpperCase();
            item.preview = null;
          }
        return result;
      };
    },
    { name: file, bytes: data.length },
  );
  if (file !== "Orbit.jpg") {
    await page.getByLabel("Search assets").fill("arch");
    await page.locator(".tile").first().waitFor();
    await expect(tile(page, 0)).toHaveAttribute("title", file);
  }
  await tile(page, 0).click();
  await page.keyboard.press("Space");
  await expect(page.locator(".pv")).toBeVisible();
}
test("preview in each mode without disturbing selection", async ({ page }) => {
  await open(page);
  for (const mode of ["Grid", "List", "Masonry", "Gallery"]) {
    if (mode !== "Grid") {
      await button(page, mode + " view").click();
      await tile(page, 0).dblclick();
    }
    await expect(page.locator(".rendered[data-ready]")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+1");
    await expect(page.locator(".picture output")).toHaveText("100%");
    await page.keyboard.press("r");
    await expect(page.locator(".artwork")).toHaveAttribute(
      "style",
      /rotate\(90deg\)/,
    );
    await page.mouse.move(500, 380);
    await page.mouse.wheel(0, -100);
    await expect(page.locator(".picture output")).not.toHaveText("100%");
    await page.mouse.down();
    await page.mouse.move(600, 400);
    await page.mouse.up();
    await expect(page.locator(".artwork")).toHaveAttribute(
      "style",
      /translate\(\d/,
    );
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".pv-top small").first()).toHaveText(
      "2 / 100,000",
    );
    await page.keyboard.press("Space");
    await expect(page.locator(".pv")).toHaveCount(0);
    await expect(tile(page, 0)).toHaveAttribute("aria-selected", "true");
  }
});
test("compare, unlink, switch and close", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Escape");
  await tile(page, 1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("c");
  await expect(page.locator(".rendered[data-ready]")).toHaveCount(2);
  await page.getByLabel("Comparison layout").selectOption("Slider");
  await page.getByLabel("Comparison divider").fill("38");
  await button(page, "Swap images").click();
  await button(page, "Link transforms").click();
  await button(page, "Zoom in").click();
  await page.screenshot({ path: "reports/browser-comparison.png" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".tile[aria-selected=true]")).toHaveCount(2);
});
for (const file of ["Sound.wav", "Loop.webm"])
  test("play and release " + file, async ({ page }) => {
    await open(page, file);
    await button(page, "Play").click();
    await expect
      .poll(() =>
        page
          .locator(".pv-player video,.pv-player audio")
          .evaluate((e: HTMLMediaElement) => e.currentTime),
      )
      .toBeGreaterThan(0.05);
    await page.keyboard.press("m");
    await expect(button(page, "Unmute")).toBeAttached();
    await page.getByLabel("Seek", { exact: true }).fill("2");
    await page.getByLabel("Playback speed").selectOption("1.5");
    await button(page, "Loop").click();
    await page.screenshot({ path: "reports/browser-" + file + ".png" });
    await page.keyboard.press("Escape");
    await expect(page.locator("video,audio")).toHaveCount(0);
  });
for (const file of ["Locked.pdf", "Notes.pdf"])
  test(
    "document rendering, password and virtual navigation " + file,
    async ({ page }) => {
      await open(page, file);
      if (file === "Locked.pdf") {
        await page.getByLabel("PDF password").fill("sample");
        await button(page, "Unlock").click();
      }
      await expect(
        page.locator(".pdf-scroll canvas[data-page='1']"),
      ).toBeVisible({ timeout: 12000 });
      await button(page, "Next page").click();
      await expect(
        page.locator(".pdf-scroll canvas[data-page='2']"),
      ).toBeVisible();
      await button(page, "Continuous").click();
      await button(page, "Rotate pages").click();
      await page.getByLabel("Find in PDF").fill("Motion");
      await page.getByLabel("Find in PDF").press("Enter");
      await expect(page.locator(".textLayer .hit").first()).toBeAttached();
      await page.screenshot({ path: "reports/browser-document.png" });
      await page.keyboard.press("Escape");
      await expect(page.locator("canvas")).toHaveCount(0);
    },
  );
for (const file of ["Notes.pdf", "Locked.pdf"])
  test(
    "inspector reads local document properties " + file,
    async ({ page }) => {
      await open(page, file);
      await page.keyboard.press("Escape");
      await page
        .locator(".inspector")
        .getByText("Technical metadata", { exact: true })
        .click();
      if (file === "Notes.pdf")
        await expect(button(page, "Copy Pages")).toBeVisible();
      else
        await expect(page.locator(".details")).toContainText(
          "Password required",
        );
    },
  );

// Local, sustained Chromium ownership check. The release probes separately
// measure process-tree memory without forcing garbage collection.
if (process.env.DAM_RESOURCE_CYCLES)
  test("mixed resource soak returns to grid with no pending IPC", async ({
    page,
  }) => {
    const cycles = Number(process.env.DAM_RESOURCE_CYCLES);
    expect(Number.isInteger(cycles) && cycles >= 10).toBe(true);
    test.setTimeout(30000 * cycles);
    await open(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".pv")).toHaveCount(0);
    const client = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const win = window as any;
      const api = win.__TAURI_INTERNALS__,
        invoke = api.invoke;
      win.pendingChecks = 0;
      api.invoke = async (...args: any[]) => {
        win.pendingChecks++;
        try {
          return await invoke(...args);
        } finally {
          win.pendingChecks--;
        }
      };
    });
    const input = page.getByLabel("Search assets");
    for (let i = 1; i <= cycles; i++) {
      await input.fill("Amber");
      await input.fill("Pacific");
      await expect(
        page.locator('.grid-scroll[data-search="Pacific"] .tile').first(),
      ).toContainText("Pacific");
      await input.fill("");
      await expect(
        page.locator('.grid-scroll[data-search=""] .tile').first(),
      ).toBeVisible();
      await page.locator(".grid-scroll").evaluate(async (el) => {
        for (let j = 0; j < 22; j++) {
          el.scrollTop += 210;
          await new Promise(requestAnimationFrame);
        }
        el.scrollTop = 0;
      });
      await tile(page, 0).click();
      await button(page, "Gallery view").click();
      await expect(page.locator(".stage img")).toBeVisible();
      await tile(page, 0).dblclick();
      await expect(page.locator(".rendered[data-ready]")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator(".pv")).toHaveCount(0);
      await button(page, "Grid view").click();
      await expect(tile(page, 0)).toBeInViewport();
      if (i % 5 === 0 || i === cycles) {
        await expect
          .poll(() => page.evaluate(() => (window as any).pendingChecks))
          .toBe(0);
        expect(await page.locator(".tile").count()).toBeLessThan(140);
        await client.send("HeapProfiler.collectGarbage");
        const { usedSize, backingStorageSize } = await client.send(
          "Runtime.getHeapUsage",
        );
        const { nodes, jsEventListeners } = await client.send(
          "Memory.getDOMCounters",
        );
        console.log(
          "mixed soak",
          i,
          usedSize,
          backingStorageSize,
          nodes,
          jsEventListeners,
        );
      }
    }
  });

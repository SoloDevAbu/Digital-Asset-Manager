import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";
test.use({ viewport: { width: 1360, height: 860 } });
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
test.beforeEach(async ({ page, baseURL }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 100000, photos });
  await openOffline(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await page.evaluate((data) => {
    const api = (window as any).__TAURI_INTERNALS__,
      invoke = api.invoke;
    const recipes: any[] = [];
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "edit_release") return;
      if (cmd === "edit_data") {
        const { action, name, data, kind } = args.request;
        if (action === "choices") return [];
        if (action === "save")
          recipes.push({
            id: 1,
            name,
            asset: kind === "preset" ? null : 1,
            recipe: JSON.stringify(data),
          });
        return {
          name: "Solstice Arches.jpg",
          id: 1,
          bytes: 196200,
          recipes,
          revision: 1,
        };
      }
      if (cmd === "edit_preview") {
        const { recipe: r, png } = args;
        const img = new Image();
        img.src = "data:image/jpeg;base64," + data;
        await img.decode();
        const c = document.createElement("canvas"),
          g = c.getContext("2d")!;
        c.width = 1000;
        c.height = 680;
        g.filter = "brightness(" + (100 + r.brightness) + "%)";
        g.drawImage(img, 0, 0, 1000, 680);
        g.filter = "none";
        if (png) {
          const mark = new Image();
          mark.src = "data:image/png;base64," + png;
          await mark.decode();
          const w = (mark.width * r.size) / 256,
            h = (mark.height * r.size) / 256;
          g.globalAlpha = r.opacity / 100;
          g.drawImage(mark, 1000 - w - r.margin, 680 - h - r.margin, w, h);
        }
        const blob = await new Promise<Blob>((resolve) =>
          c.toBlob((x) => resolve(x!), "image/jpeg", r.quality / 100),
        );
        return new Blob([
          new Uint32Array([1000, 680, 1000, 680, blob.size]),
          blob,
        ]).arrayBuffer();
      }
      if (cmd === "edit_output")
        return { done: 1, written: 1, bytes: 32000, skipped: 0, failed: [] };
      return invoke(cmd, args);
    };
  }, photos[0]);
  await page.locator(".tile").nth(1).click();
});
test("offline editing, history, watermark and compression", async ({
  page,
}) => {
  await button(page, "Edit Image").click();
  const status = page.locator(".ed-status");
  await expect(status).toContainText("Interactive");
  await page.getByRole("spinbutton", { name: "Brightness" }).fill("12");
  await button(page, "Undo edit").click();
  await expect(
    page.getByRole("spinbutton", { name: "Brightness" }),
  ).toHaveValue("0");
  await button(page, "Redo edit").click();
  await expect(status).toContainText("Interactive");
  await page.screenshot({ path: "reports/browser-editing.png" });
  await button(page, "Crop").click();
  await page.getByLabel("Crop ratio").selectOption({ label: "1:1" });
  await expect(page.locator(".ed-box")).toBeVisible();
  await expect(page.getByLabel("Width", { exact: true })).toHaveValue("680");
  await button(page, "Reset crop").click();
  await button(page, "Watermark").click();
  await button(page, "text").click();
  await expect(status).toContainText("Interactive");
  await page.screenshot({ path: "reports/browser-watermark.png" });
  await button(page, "Recipes").click();
  await button(page, "Save reusable preset").click();
  await expect(button(page, "Preset · Studio edit")).toBeVisible();
  await button(page, "Output").click();
  await button(page, "Compression proof").click();
  await expect(status).toContainText("Full-resolution");
  await page.screenshot({ path: "reports/browser-compression.png" });
  await button(page, "Export…").click();
  await expect(page.locator(".ed-summary")).toContainText("1 written");
  await button(page, "Close editor").click();
  await expect(page.locator(".editor")).toHaveCount(0);
});
test("context menu and batch representative", async ({ page }) => {
  await page.locator(".tile").nth(1).click({ button: "right" });
  await page.locator(".context").getByText("Edit Image").click();
  await expect(page.locator(".ed-frame img")).toBeVisible();
  await button(page, "Close editor").click();
  await page.locator('.tile[data-index="3"]').click({ modifiers: ["Shift"] });
  await button(page, "Batch operations").click();
  await button(page, "Process images").click();
  await button(page, "Output").click();
  await expect(page.locator(".ed-status")).toContainText("Interactive");
  await expect(button(page, "Export 3 images")).toBeEnabled();
  await page.screenshot({ path: "reports/browser-edit-export.png" });
});

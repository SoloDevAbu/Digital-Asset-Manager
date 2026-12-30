import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";
test.use({ viewport: { width: 1440, height: 920 } });
test.beforeEach(async ({ page, baseURL }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 100000, photos });
  await page.addInitScript(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const previous = api.invoke;
    const hits = [
      "Solstice Arches",
      "Forma Chair",
      "Amber Study",
      "Raw Linen",
      "House at Noon",
      "Pacific Tide",
      "Dune Road",
      "The Spiral",
    ].map((name, i) => ({
      id: i + 1,
      name,
      score: 0.342 - i * 0.009,
      preview: [0, 2, 4, 9, 11, 1, 8, 5][i],
    }));
    const rejected = new Set();
    api.invoke = async (cmd: string, args: any) => {
      if (cmd !== "local_ai") return previous(cmd, args);
      const { action, data } = args;
      if (action === "packages") return { vision: true, ocr: true };
      if (action === "status")
        return {
          vision: 364,
          images: 380,
          ocr: 291,
          total: 400,
          errors: [0, 0],
          bytes: 1850000,
        };
      if (action === "activate") return 1;
      if (action === "next") return [];
      if (action === "search")
        return hits.filter((h) => h.score >= data.min && h.id !== data.id);
      if (action === "reject") rejected.add(data.id);
      if (action === "details")
        return {
          items: hits
            .filter((h) => !rejected.has(h.id))
            .map((h, i) => ({
              ...h,
              label: ["Architecture", "Products", "Illustration", "Textures"][
                i % 4
              ],
              decision: null,
            }))
            .filter((s) => !data.label || data.label === s.label),
        };
    };
  });
  await openOffline(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await page
    .getByRole("button", { name: "Semantic search", exact: true })
    .click();
});
test("offline model controls, semantic mode and review", async ({ page }) => {
  const modal = page.getByRole("dialog");
  const button = (name: string) =>
    modal.getByRole("button", { name, exact: true });
  await modal.getByText("OpenCLIP · ViT-B/32").waitFor();
  await modal.getByText("Use in library").first().click();
  await button("Enable AI").click();
  await button("Pause").click();
  await button("Resume").click();
  await page.screenshot({ path: "reports/ai-settings.png" });
  await button("Search").click();
  await modal
    .getByLabel("Semantic query")
    .fill("warm minimalist interiors with soft natural light");
  await button("Search by meaning").click();
  await expect(modal.locator(".ai-results button")).toHaveCount(8);
  await page.screenshot({ path: "reports/ai-search.png" });
  await button("Suggestions").click();
  await expect(button("Accept")).toHaveCount(8);
  await page.screenshot({ path: "reports/ai-suggestions.png" });
  await button("Reject").first().click();
  await expect(button("Accept")).toHaveCount(7);
  await button("Settings").click();
  await button("Disable AI").click();
  await expect(button("Enable AI")).toBeVisible();
});
test("real English recognition from the installed worker", async ({ page }) => {
  const root = process.env.DAM_AI_FIXTURE;
  test.skip(!root, "Requires isolated pinned English model");
  await page.route(
    /\/ocr\/tesseract-(worker\.js|core(-fallback)?\.wasm)$/,
    (route) =>
      route.fulfill({ path: "dist" + new URL(route.request().url()).pathname }),
  );
  await page.exposeFunction("english", () =>
    readFileSync(root + "/eng.traineddata", "base64"),
  );
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const previous = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      const { data, action } = args || {};
      if (cmd === "ai_bytes") {
        if (!data.id)
          return Uint8Array.from(atob(await (window as any).english()), (c) =>
            c.charCodeAt(0),
          ).buffer;
        const canvas = document.createElement("canvas");
        canvas.width = 1000;
        canvas.height = 200;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 1000, 200);
        ctx.fillStyle = "black";
        ctx.font = "60px sans-serif";
        ctx.fillText(
          ["Dashboard", "Invoice 2026", "Sign up"][data.id - 1],
          40,
          120,
        );
        return (
          await new Promise<Blob>((resolve) =>
            canvas.toBlob((b) => resolve(b!)),
          )
        ).arrayBuffer();
      }
      if (cmd === "local_ai" && action === "next")
        return data.after
          ? []
          : [1, 2, 3].map((id) => ({ id, digest: "test", ocr: true }));
      if (cmd === "local_ai" && action === "recognized")
        ((window as any).texts ??= []).push(data.text);
      return previous(cmd, args);
    };
  });
  const t = Date.now();
  await page.getByText("Use in library").last().click();
  await page.getByText("Enable AI", { exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).texts), { timeout: 20000 })
    .toEqual(["Dashboard", "Invoice 2026", "Sign up"]);
  console.log(
    "English fixture milliseconds including setup and pacing",
    Date.now() - t,
  );
});

test("offline PDF text takes precedence over raster inference", async ({
  page,
}) => {
  await page.route(/\/assets\/pdf\.worker[\w.-]+\.(js|mjs)$/, (route) =>
    route.fulfill({ path: "dist" + new URL(route.request().url()).pathname }),
  );
  await page.route(/\/pdf\/[\w./-]+$/, (route) =>
    route.fulfill({ path: "dist" + new URL(route.request().url()).pathname }),
  );
  await page.evaluate(
    (data) => {
      const api = (window as any).__TAURI_INTERNALS__;
      const previous = api.invoke;
      api.invoke = async (cmd: string, args: any) => {
        if (cmd === "ai_bytes") {
          if (!args.data.id) throw Error("Unexpected model load");
          return Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer;
        }
        if (cmd === "local_ai" && args.action === "next")
          return args.data.after
            ? []
            : [{ id: 1, digest: "test", pdf: true, ocr: true }];
        if (cmd === "local_ai" && args.action === "recognized")
          (window as any).documentResult = args.data;
        return previous(cmd, args);
      };
    },
    readFileSync("tests/samples/Notes.pdf", "base64"),
  );
  await page.getByText("Use in library").last().click();
  await page.getByText("Enable AI", { exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).documentResult), {
      timeout: 15000,
    })
    .toMatchObject({
      text: expect.stringContaining("Motion studies"),
      confidence: null,
    });
});

test("offers an explicit upgrade and preserves the FP32 choice on cancel", async ({
  page,
}) => {
  const convert = page.getByRole("button", { name: "Convert to Compact" });
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("reindex");
    await dialog.dismiss();
  });
  await convert.click();
  await expect(convert).toBeEnabled();
  await page.getByText("Use in library").first().click();
  await page.getByRole("button", { name: "Enable AI" }).click();
  await expect(convert).toBeDisabled();
});

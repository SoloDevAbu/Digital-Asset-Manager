import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
test.use({ viewport: { width: 1440, height: 960 }, colorScheme: "light" });
test("offline swatches, sampling, picker and color smart folders", async ({
  page: p,
  context,
}) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await p.addInitScript(preview, { total: 500000, photos });
  await p.route("**/tests/fixtures/*.jpg", (r) =>
    r.fulfill({
      contentType: "image/jpeg",
      body: Buffer.from(photos[0], "base64"),
    }),
  );
  await p.goto("/");
  const button = (name: string) => p.getByRole("button", { name, exact: true });
  const tile = (i: number) => p.locator('[data-index="' + i + '"]');
  await tile(0).click();
  await p.keyboard.press("Space");
  await p.locator(".rendered[data-ready]").waitFor();
  await context.setOffline(true);
  await button("Eyedropper").click();
  await p.locator(".pig-sampler").click();
  await expect(p.locator(".pig-drop .pig-values")).toContainText("rgb(");
  await p.screenshot({ path: "reports/color-sample.png" });
  await button("Clear").click();
  await p.keyboard.press("Escape");
  await p.locator("summary").filter({ hasText: "Color palette" }).click();
  await expect(p.locator(".pig-panel")).toContainText("#CF8151");
  for (let i = 0; i < 12; i++) await tile(i % 4).click();
  await expect(p.locator(".pig-panel")).toContainText("#245983");
  await tile(0).click();
  await button("Select #EAB98D").click();
  await p.getByTitle("Copy #EAB98D").click();
  await expect(p.locator(".pig-values")).toContainText("Copied");
  await p.getByLabel("Palette format").selectOption("css");
  await button("Copy palette").click();
  await p.locator(".pig-panel").scrollIntoViewIfNeeded();
  await p.screenshot({ path: "reports/color-inspector.png" });
  await button("Search by color").click();
  await expect(p.locator("header .search input")).toHaveCount(1);
  const input = p.getByLabel("HEX, RGB or HSL");
  await input.fill("bad color");
  await expect(button("Search assets")).toBeDisabled();
  await input.fill("rgb(37,99,235)");
  await button("Favorite color").click();
  await button("Pin color").click();
  const r = (await p.locator(".pig-plane").boundingBox())!;
  await p.mouse.move(r.x + 2, r.y + 1);
  await p.mouse.down();
  await p.mouse.move(r.x + r.width * 0.7, r.y + r.height * 0.4, { steps: 24 });
  await p.mouse.up();
  await input.fill("hsl(182, 56%, 52%)");
  await p.getByLabel("Combine colors").selectOption("any");
  await p.screenshot({ path: "reports/color-picker.png" });
  await button("Search assets").click();
  await expect(p.locator(".chips")).toContainText("#2563EB");
  await expect(p.locator(".discovery-bar")).toContainText("250,000");
  await tile(0).click();
  await p.locator(".pig-swatches").waitFor();
  await p.screenshot({ path: "reports/color-results.png" });
  await button("Create smart folder from search").click();
  await p.getByLabel("Name", { exact: true }).fill("Ocean tones");
  await p.locator(".results-preview strong").waitFor();
  await p.screenshot({ path: "reports/color-smart.png" });
  await button("Save").click();
  await p.locator('.saved [title="Ocean tones"]').click();
  await expect(p.locator("h1")).toHaveText("Ocean tones");
});

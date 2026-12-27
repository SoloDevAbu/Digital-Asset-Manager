import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";
test.use({ viewport: { width: 1440, height: 960 }, colorScheme: "light" });
test("offline review, protected cleanup and selection previews", async ({
  page: p,
  baseURL,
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
  await openOffline(p, baseURL!);
  const button = (name: string) =>
    p.getByRole("button", { name, exact: true }).first();
  await p.locator('[data-index="0"]').click();
  await button("Duplicate review").click();
  await expect(p.locator(".bt-result")).toContainText("Prevented on import");
  await button("Visually similar").click();
  await expect(button("Review cleanup")).toBeDisabled();
  await p.locator(".bt-thumb img").first().waitFor();
  await p.screenshot({ path: "reports/duplicate-review.png" });
  await button("Compare").click();
  await p.locator(".rendered[data-ready]").first().waitFor();
  await p.screenshot({ path: "reports/duplicate-comparison.png" });
  await p.keyboard.press("Escape");
  await button("Keep left · suggested").click();
  await button("Review cleanup").click();
  await expect(p.locator(".bt-confirm")).toContainText("Both files passed");
  await button("Go back").click();
  await p.locator(".bt-list").evaluate((el) => {
    el.scrollTop = 8500000;
  });
  await expect(p.locator(".bt-result")).toHaveCount(10);
  await button("Dismiss").click();
  await p.locator('[data-index="0"]').click();
  await p.locator('[data-index="11"]').click({ modifiers: ["Shift"] });
  await button("Batch operations").click();
  await p.getByLabel("Display name pattern").fill("{n} – {name}");
  await p.getByLabel("Prefix", { exact: true }).fill("STUDIO-");
  await expect(p.locator(".bt-scroll")).toContainText("STUDIO-001");
  await p.screenshot({ path: "reports/batch-rename.png" });
  await button("Organize & describe").click();
  await p.locator(".bt-form select").first().selectOption("description");
  await p.locator(".bt-form select").nth(1).selectOption("clear");
  await expect(p.locator(".bt-summary button")).toBeDisabled();
  await p.locator(".bt-summary input").check();
  await expect(p.locator(".bt-summary button")).toBeEnabled();
  await button("Export originals").click();
  await p.getByLabel("Manifest").selectOption("json");
  await p.getByLabel("Preserve logical folders").check();
  await expect(p.locator(".bt-scroll")).toContainText("STUDIO-001");
  await p.screenshot({ path: "reports/batch-export.png" });
  await button("Choose destination & export").click();
  await expect(p.locator(".bt [role=status]")).toContainText("12 verified");
});

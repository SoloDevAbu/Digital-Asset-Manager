import { test, expect } from "@playwright/test";

test("production preview uses local assets and responds offline", async ({ page, context, baseURL }) => {
  const external: string[] = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    external.push(url.href);
    return route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("heading")).toHaveText("Digital Asset Manager");
  await expect(page.locator("img")).toHaveJSProperty("naturalWidth", 128);
  await context.setOffline(true);
  await page.getByRole("button", { name: "Check setup" }).click();
  await expect(page.getByRole("status")).toHaveText("Browser check passed");
  await page.screenshot({ path: "reports/setup.png" });
  expect(external).toEqual([]);
});

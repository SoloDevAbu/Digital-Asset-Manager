import type { Page } from "@playwright/test";

// Tauri embeds the Vite build. Serve its entry point and lazy chunks from
// disk even when Chromium is offline. Never proxy a request to the network.
export async function openOffline(page: Page, baseURL: string, root = "dist") {
  const origin = new URL(baseURL).origin;
  await page.route(
    (url) =>
      url.origin === origin &&
      (url.pathname === "/" ||
        /^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname)),
    (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({
        path: pathname === "/" ? root + "/index.html" : root + pathname,
      });
    },
  );
  await page.context().setOffline(true);
  await page.goto("/");
}

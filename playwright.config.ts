import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";
export default defineConfig({
  testDir: "./tests",
  // Keep failures readable from the GitHub check when log archives are inaccessible.
  reporter: [
    [process.env.GITHUB_ACTIONS ? "github" : "list"],
    ["junit", { outputFile: "reports/browser.xml" }],
  ],
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 960, height: 640 },
  },
  webServer: {
    command: "pnpm preview --host 127.0.0.1 --port 4173 --strictPort --bypass-lock",
    url: baseURL,
  },
});

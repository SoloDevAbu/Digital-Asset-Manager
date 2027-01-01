import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";

test.use({ viewport: { width: 1296, height: 820 }, timezoneId: "UTC" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function launch(page: Page, baseURL: string, offline = false) {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 12840, photos });
  await page.addInitScript((missing) => {
    const api = (window as any).__TAURI_INTERNALS__;
    api.transformCallback = () => 0;
    const previous = api.invoke;
    const repository = "/Volumes/Archive/Studio Backups";
    const last = Date.UTC(2026, 4, 28, 16, 35) / 1000;
    let external = false;
    let prefs = {
      mode: "incremental",
      caches: false,
      destination: missing ? null : repository,
      keep: 12,
      last: missing ? 0 : last,
      intervalHours: 0,
      remind: false,
      lastError: "",
    };
    const points = [
      "incremental",
      "incremental",
      "full",
      "incremental",
      "full",
    ].map((mode, i) => ({
      id: "point-" + i,
      mode,
      library: "Studio Library",
      source: "lib0",
      created: last - 86400 * i,
      count: 12840 - i * 24,
      bytes: 23588101202 - i * 25409345,
      added: mode === "full" ? 23588101202 - i * 25409345 : 182491845,
      caches: false,
      pinned: i === 2,
      status: i === 3 ? "partial" : "verified",
    }));
    let cancel: () => void;
    let first = true;
    const active = async () => ({
      ...(await previous("library_action", { action: "restore" })),
      library_id: "lib0",
      device_key: "local-library",
    });
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "library_action") {
        if (missing) throw "Drive disconnected";
        return active();
      }
      if (cmd === "library_manager")
        return { entries: [], last: null, default: null, active: null };
      if (cmd === "cancel_storage") {
        cancel();
        return;
      }
      if (cmd !== "backup_action") return previous(cmd, args);
      if (args.session !== (missing ? 0 : 1)) throw "Stale session";
      const { id, action, name, onProgress } = args;
      const item = points.find((p) => p.id === id)!;
      let message = "";
      switch (action) {
        case "list":
          external = false;
          break;
        case "browse":
          external = true;
          break;
        case "choose":
          prefs.destination = "~/Pictures/Recovery";
          break;
        case "save":
          prefs = args.prefs;
          break;
        case "pin":
          item.pinned = !item.pinned;
          break;
        case "quick":
          item.status = "partial";
          break;
        case "verify":
          item.status = item.id === "point-4" ? "damaged" : "verified";
          break;
        case "restore":
          if (!item || !name || !external) throw "Invalid restore";
          message = "Verified and restored " + name;
          break;
        case "full":
        case "incremental":
          if (first) {
            first = false;
            onProgress.onmessage([1024, 2048]);
            return new Promise((_, reject) => {
              cancel = () => reject("Backup cancelled");
            });
          }
          message = "Verified new " + action + " backup";
          break;
        case "health":
          return {
            prefs,
            health: {
              checked: 12840,
              bytes: 23588101202,
              issues: ["3 missing thumbnails"],
            },
          };
        case "thumbnails":
        case "search":
          return { prefs, message: "Rebuilt " + action };
        case "settings":
          return { prefs };
        default:
          throw "Unexpected backup operation";
      }
      return structuredClone({
        prefs,
        external,
        points: external || prefs.destination ? points : [],
        location: external ? repository : prefs.destination,
        available: 293867541245,
        sameVolume: prefs.destination?.startsWith("~"),
        message,
      });
    };
  }, offline);
  await openOffline(page, baseURL);
}
test("inspect, verify and pin recovery points offline", async ({
  page,
  baseURL,
}) => {
  await launch(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await button(page, "Settings").click();
  await button(page, "Backup & Recovery").click();
  const panel = page.locator(".backup");
  await expect(panel).toContainText("12,840");
  await page.screenshot({ path: "reports/backup-manager.png" });
  await button(page, "Pin").click();
  await expect(button(page, "Unpin")).toBeVisible();
  await button(page, "Quick check").click();
  await expect(panel.locator(".bu-point")).toContainText("Partially verified");
  await button(page, "Verify all").click();
  await expect(panel.locator(".bu-point")).toContainText("Verified");
  await panel.locator(".backup-list button").last().click();
  await button(page, "Verify all").click();
  await expect(panel.locator(".bu-point")).toContainText("Damaged");
  await expect(button(page, "Restore…")).toBeDisabled();
});
test("recover without the source and preserve the disconnected registration", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await launch(page, baseURL!, true);
  await expect(page.getByRole("alert")).toHaveText(/Drive disconnected/);
  await button(page, "Dismiss error").click();
  await button(page, "Backup & Recovery").click();
  await button(page, "Open backups…").click();
  await expect(button(page, "Back up now")).toHaveCount(0);
  await expect(button(page, "Pin")).toHaveCount(0);
  await button(page, "Restore…").click();
  await page.getByLabel("New folder name").fill("Studio Library recovered");
  await page.screenshot({ path: "reports/backup-restore.png" });
  await button(page, "Choose restore location…").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Verified and restored Studio Library recovered",
  );
  await button(page, "Manage libraries").click();
  await expect(page.getByRole("dialog")).toContainText("Library Manager");
  await page.keyboard.press("Escape");
  await expect(page.locator(".welcome")).toBeVisible();
});
test("change destination and plan, cancel safely and retry", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 800, height: 560 });
  await launch(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await button(page, "Select library").click();
  await button(page, "Manage libraries").click();
  await button(page, "Backup & Recovery").click();
  await button(page, "Change…").click();
  await expect(page.getByRole("dialog")).toContainText("Same volume");
  await button(page, "Backup plan").click();
  await page.getByLabel("Frequency").selectOption("-1");
  await page.getByLabel("Interval in hours").fill("30");
  await page.getByLabel("Points to keep").fill("6");
  await page.getByLabel("Remind me instead").check();
  await button(page, "Save plan").click();
  await expect(page.locator(".bu-foot")).toContainText("Keep 6");
  await page.getByLabel("Backup mode").selectOption("full");
  await button(page, "Back up now").click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "1024");
  await button(page, "Run in background").click();
  await button(page, "Backing up…").click();
  await button(page, "Cancel operation").click();
  await expect(page.getByRole("dialog")).toContainText("Backup cancelled");
  await page.getByLabel("Backup mode").selectOption("incremental");
  await button(page, "Back up now").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Verified new incremental backup",
  );
});
test("check health and confirm safe rebuild actions", async ({
  page,
  baseURL,
}) => {
  await launch(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await button(page, "Settings").click();
  await button(page, "Backup & Recovery").click();
  await button(page, "Library health").click();
  await button(page, "Run health check").click();
  await expect(page.getByRole("dialog")).toContainText("3 missing thumbnails");
  await page.screenshot({ path: "reports/backup-health.png" });
  await button(page, "Refresh thumbnails…").click();
  await button(page, "Cancel").click();
  await button(page, "Rebuild search index…").click();
  await button(page, "Rebuild index").click();
  await expect(page.getByRole("dialog")).toContainText("Rebuilt search");
});

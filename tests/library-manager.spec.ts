import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";

test.use({ viewport: { width: 1296, height: 820 } });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test.beforeEach(async ({ page, baseURL }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 12840, photos });
  await page.addInitScript(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const previous = api.invoke;
    const entries = [
      "Studio Library",
      "Field Photography",
      "Forma Studio",
      "Material Studies",
      "Editorial Archive",
      "Personal",
    ].map((name, i) => ({
      id: "lib" + i,
      name,
      path: (i === 4 ? "/Volumes/Archive/" : "~/Pictures/") + name,
      opened: 1779951800 - i * 360000,
      count: [12840, 7181, 318, 986, 20950, 462][i],
      bytes: 23828401620 + i * 5000,
      icon: ["library", "camera", "briefcase", "palette", "folder", "heart"][i],
      color: ["#7362de", "#169992", "#397cde", "#d48a28", "#73829c", "#d75c6b"][
        i
      ],
      pinned: i < 2,
      status: i === 4 ? "missing" : "available",
      schema: 12,
      storage: null as Record<string, number> | null,
    }));
    let current = entries[0],
      session = 1,
      startup: string | null = null;
    let cancel: () => void;
    api.transformCallback = () => 0;
    api.invoke = async (cmd: string, args: any) => {
      if (
        ![
          "library_action",
          "library_manager",
          "library_storage",
          "cancel_storage",
        ].includes(cmd)
      )
        return previous(cmd, args);
      const { id, patch, action, name, onProgress } = args;
      if (cmd === "cancel_storage") {
        cancel();
        return;
      }
      const active = async () => ({
        ...(await previous("library_action", { action: "restore" })),
        name: current.name,
        path: current.path,
        library_id: current.id,
        session,
      });
      if (cmd === "library_action") {
        if (action === "switch" || action === "relink") {
          const dest = entries.find((e) => e.id === name)!;
          if (dest.status === "missing" && action === "switch")
            throw "Drive unavailable";
          if (action === "relink") dest.path = "/Volumes/New/" + dest.name;
          current = dest;
          session++;
        }
        return active();
      }
      if (args.session !== session) throw "Stale request";
      const item = entries.find((e) => e.id === id)!;
      switch (action) {
        case "default":
          startup = id ?? null;
          break;
        case "check":
          item.status = "readOnly";
          break;
        case "update":
          Object.assign(item, patch);
          break;
        case "remove":
          entries.splice(entries.indexOf(item), 1);
          break;
        case "measure":
          current.storage = {
            originals: current.bytes,
            database: 1904091000,
            thumbnails: 224224444,
            previews: 821124112,
            ai: 1058801120,
            trash: 1599987106,
            other: 11952772,
          };
          break;
        case "clean":
          current.storage!.thumbnails = 0;
          break;
        case "copy": {
          if (name === "Cancelled") {
            onProgress.onmessage([512, 1024]);
            return new Promise((_, reject) => {
              cancel = () => reject("Copy cancelled");
            });
          }
          entries.push({
            ...current,
            name,
            path: "/Volumes/SSD/" + name,
            id: "new",
          });
          break;
        }
        case "relocate":
          current.path = "/Volumes/SSD/" + name;
          session++;
          break;
      }
      return structuredClone({
        active: await active(),
        entries,
        last: current.id,
        default: startup,
      });
    };
  });
  await openOffline(page, baseURL!);
  await page.locator(".tile").first().waitFor();
  await button(page, "Select library").click();
  await button(page, "Manage libraries").click();
  await expect(page.getByRole("dialog")).toContainText("12,840 assets");
});

test("customize, pin, select startup and remove a registration offline", async ({
  page,
}) => {
  const modal = page.getByRole("dialog");
  const startup = modal.getByLabel("On startup");
  await startup.selectOption("lib1");
  await expect(startup).toHaveValue("lib1");
  await page.screenshot({ path: "reports/library-manager.png" });
  await startup.selectOption("none");
  await expect(startup).toHaveValue("none");
  await startup.selectOption("last");
  await expect(startup).toHaveValue("last");
  await button(page, "Customize library").click();
  await modal.getByLabel("Display name").fill("Photography");
  await button(page, "camera icon").click();
  await button(page, "#169992").click();
  await button(page, "Save changes").click();
  await expect(
    modal.getByRole("heading", { name: "Photography", exact: true }),
  ).toBeVisible();
  await expect(
    modal.getByText("~/Pictures/Studio Library", { exact: true }),
  ).toBeVisible();
  await button(page, "Unpin library").click();
  await expect(button(page, "Pin library")).toBeVisible();
  await button(page, "Check access").click();
  await expect(button(page, "Copy library…")).toBeDisabled();
  await expect(modal).toContainText("reconnect the drive");
  await modal.getByLabel("Sort libraries").selectOption("Assets");
  await modal.getByLabel("Search libraries").fill("material");
  await button(page, "Remove from list…").click();
  await expect(modal).toContainText("stay on disk");
  await button(page, "Remove from list").click();
  await expect(modal).toContainText("No matches");
});

test("storage, cleanup, transfer cancellation and session rotation", async ({
  page,
}) => {
  const modal = page.getByRole("dialog");
  await page.emulateMedia({ colorScheme: "dark" });
  await button(page, "Storage").click();
  await button(page, "Calculate usage").click();
  await expect(modal).toContainText("Local AI data");
  await modal
    .getByRole("heading", { name: "Studio Library", exact: true })
    .click();
  await page.screenshot({ path: "reports/library-storage.png" });
  await button(page, "Clear thumbnails…").click();
  await expect(modal).toContainText("Only tracked thumbnails");
  await button(page, "Clear thumbnails").click();
  await expect(modal).toContainText("0 B");
  await button(page, "Overview").click();
  await button(page, "Copy library…").click();
  await modal.getByLabel("New folder name").fill("Cancelled");
  await button(page, "Choose destination…").click();
  await expect(modal.getByRole("progressbar")).toHaveAttribute("value", "512");
  await page.keyboard.press("Escape");
  await button(page, "Cancel operation").click();
  await expect(modal).toContainText("Copy cancelled");
  await button(page, "Choose destination…").click();
  await expect(modal).toContainText("Verified copy added");
  await modal.locator(".lm-list button").filter({ hasText: "Open" }).click();
  await button(page, "Relocate library…").click();
  await button(page, "Choose destination…").click();
  await expect(
    modal.getByText("/Volumes/SSD/Studio Library", { exact: true }),
  ).toBeVisible();
  await button(page, "Unpin library").click();
  await expect(button(page, "Pin library")).toBeVisible();
});

test("relink offline entries and switch without carrying selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 560 });
  const modal = page.getByRole("dialog");
  await modal
    .locator(".lm-list")
    .getByText("Editorial Archive", { exact: true })
    .click();
  await expect(modal).toContainText("Drive or folder unavailable");
  await button(page, "Check access").click();
  await expect(modal).toContainText("Read-only");
  await button(page, "Relink…").click();
  await button(page, "Choose library folder…").click();
  await expect(button(page, "Select library")).toContainText(
    "Editorial Archive",
  );
  await page.locator(".tile").first().click();
  await button(page, "Select library").click();
  await button(page, "Manage libraries").click();
  await modal
    .locator(".lm-list")
    .getByText("Field Photography", { exact: true })
    .click();
  await button(page, "Open library").click();
  await expect(button(page, "Select library")).toContainText(
    "Field Photography",
  );
  await expect(page.locator("footer")).toContainText("0 selected");
});

test("unavailable destination keeps current assets and unsaved inspector edits block switching", async ({
  page,
}) => {
  const modal = page.getByRole("dialog");
  await modal
    .locator(".lm-list")
    .getByText("Editorial Archive", { exact: true })
    .click();
  await button(page, "Open library").click();
  await expect(page.getByRole("alert")).toContainText("Drive unavailable");
  await expect(button(page, "Select library")).toContainText("Studio Library");
  await page.locator(".tile").first().click();
  await button(page, "New field").click();
  await page.getByLabel("Field name").fill("Art director");
  await button(page, "Select library").click();
  await button(page, "Manage libraries").click();
  await expect(page.getByRole("alert")).toContainText("Save or cancel");
  await expect(page.getByLabel("Field name")).toHaveValue("Art director");
  await page
    .locator(".inspector")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await button(page, "Settings").click();
  await button(page, "Manage libraries").click();
  await expect(modal).toContainText("Library Manager");
});

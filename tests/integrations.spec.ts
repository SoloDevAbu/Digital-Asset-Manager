import { test, expect } from "@playwright/test";
import { openOffline } from "./offline";
import { preview } from "./demo";

test("opt in to capture, manage watch defaults and explicitly paste offline", async ({
  baseURL,
  page,
}) => {
  await page.addInitScript(preview, { total: 1000 });
  await openOffline(page, baseURL!);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("External integrations").click();
  await button("Enable for this session").click();
  await expect(button("Disconnect")).toBeVisible();
  const modal = page.locator(".integrations");
  await modal.getByLabel("tags").fill("Studio, Test");
  await modal.getByLabel("Include subfolders").check();
  await modal.getByLabel("collection").selectOption("1");
  await button("Choose folder…").click();
  await expect(modal).toContainText("Enabled · Include subfolders");
  await button("Pause").click();
  await expect(button("Resume")).toBeVisible();
  await button("Edit").click();
  await expect(modal.getByLabel("tags")).toHaveValue("Studio, Test");
  await expect(modal.getByLabel("collection")).toHaveValue("1");
  await button("Update watch").click();
  await button("Resume").click();
  await button("Paste files or image").click();
  await expect(modal.getByRole("status")).toContainText("1 duplicates");
  await page.screenshot({ path: "reports/integrations.png" });
  await button("Remove").click();
  await expect(modal).not.toContainText("~/Pictures/Inbox");
  await button("Disconnect").click();
  await expect(button("Enable for this session")).toBeVisible();
});

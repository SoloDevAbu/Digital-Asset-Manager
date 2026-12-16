import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { App } from "./App";
import { Lru, Thumbs } from "./library/resources";
import { layout } from "./assets/Grid";
import { invoke } from "@tauri-apps/api/core";
import { shortcut } from "./shell/shortcuts";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(),
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});
test("reports an unavailable drive and allows choosing another library", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce("Drive unavailable")
    .mockResolvedValueOnce(null);
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Drive unavailable",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open library" }));
  expect(invoke).toHaveBeenCalledWith("library_action", {
    action: "open",
    name: undefined,
  });
  await screen.findByText("Welcome to Asset Manager");
});
test("settings change theme and persist on remount", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const view = render(<App />);
  await screen.findByText("Welcome to Asset Manager");
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByText("Appearance"));
  fireEvent.change(screen.getByLabelText("Theme"), {
    target: { value: "Dark" },
  });
  view.unmount();
  delete document.documentElement.dataset.theme;
  render(<App />);
  await screen.findByText("Welcome to Asset Manager");
  expect(document.documentElement.dataset.theme).toBe("Dark");
});
test("weighted eviction honors recency", () => {
  const lru = new Lru<string, string>(4, (v) => v.length);
  lru.set("first", "ab");
  lru.set("second", "xy");
  lru.get("first");
  lru.set("third", "zz");
  expect(lru.get("second")).toBeUndefined();
  expect(lru.get("first")).toBe("ab");
});
test("thumbnail scheduler cancels abandoned tasks and prioritizes the inspector", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:cached",
    revokeObjectURL: revoke,
  });
  const thumbs = new Thumbs(1, 1, 16, 8);
  const mock = vi.mocked(invoke).mockResolvedValue(new ArrayBuffer(10));
  const cancel = thumbs.load(0, 160, 1, () => {});
  cancel?.();
  thumbs.load(1, 160, 1, () => {});
  thumbs.load(2, 320, 3, () => {});
  await vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  expect(mock.mock.calls[0][1]).toMatchObject({ key: 2 });
  thumbs.dispose();
  expect(revoke).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});
test("large grids respect browser scroll limits", () => {
  const { rows, track } = layout(450, 320, 500000);
  expect(rows).toBe(500000);
  expect(track).toBe(32_000_000);
  const desktop = layout(850, 188, 500000);
  expect(desktop.track).toBe(desktop.rows * desktop.height);
});
test("typing keeps native editing shortcuts", () => {
  const key = new KeyboardEvent("keydown", { key: "b", ctrlKey: true });
  Object.defineProperty(key, "target", {
    value: document.createElement("input"),
  });
  expect(shortcut(key)).toBeUndefined();
});

import { SelectionBar } from "./assets/SelectionBar";
import type { Selection } from "./library/types";
test("emptying trash requires explicit confirmation", async () => {
  const act = vi.fn().mockResolvedValue(undefined);
  render(
    <SelectionBar
      selected={new Map<number, Selection>()}
      trash
      trashCount={2}
      clear={() => {}}
      act={act}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Empty Trash" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(act).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Empty Trash" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  expect(act).toHaveBeenCalledWith("empty", true);
  await screen.findByRole("button", { name: "Empty Trash" });
});

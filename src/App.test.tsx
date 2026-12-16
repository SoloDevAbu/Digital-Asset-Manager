import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as bridge from "@tauri-apps/api/core";
import { App } from "./App";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("browser check works without a desktop bridge", () => {
  render(<App />);
  expect(screen.getByRole("status").textContent).toBe("Ready to check");
  fireEvent.click(screen.getByRole("button", { name: "Check setup" }));
  expect(screen.getByRole("status").textContent).toBe("Browser check passed");
});

test("desktop bridge errors are visible", async () => {
  vi.mocked(bridge.isTauri).mockReturnValue(true);
  const invoke = vi.mocked(bridge.invoke).mockRejectedValue(new Error("unavailable"));
  render(<App />);
  fireEvent.click(screen.getByRole("button"));
  expect(invoke).toHaveBeenCalledWith("check_setup");
  await screen.findByText("Desktop check failed");
});

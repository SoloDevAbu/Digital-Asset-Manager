import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Indexer } from "./indexer";
import { settings, enabled, key } from "./bridge";
import type { Library } from "../library/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const a = { path: "A", created: 8 } as Library;
const b = { path: "B", created: 8 } as Library;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

it("keeps opt-in and rules on the device and scoped to each library", () => {
  expect(enabled(a)).toBe(false);
  localStorage.setItem(
    key(a),
    JSON.stringify({ enabled: true, auto: 0.4, paused: true }),
  );
  expect(settings(a)).toMatchObject({ enabled: true, auto: 0.4, paused: true });
  expect(enabled(b)).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});

const item = (id: number) => ({ id, digest: "key" + id, vision: true });
it("coalesces requests, prioritizes a selected image and stops when idle", async () => {
  const order: number[] = [];
  vi.mocked(invoke).mockImplementation(async (_, args: any) => {
    const d = args.data;
    if (args.action === "next")
      return d.id ? [item(d.id)] : d.after ? [] : [item(1), item(2), item(3)];
    order.push(d.id);
    return [["Nature", 0.35]];
  });
  const tag = vi.fn(async () => true);
  const runner = new Indexer(
    8,
    1,
    { ...settings(a), vision: true, auto: 0.3 },
    tag,
    () => {},
  );
  runner.wake();
  runner.wake(3);
  await vi.runAllTimersAsync();
  expect(order).toEqual([3, 1, 2]);
  expect(tag).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
  runner.stop();
});
it("does not apply stale automatic suggestions after cancellation", async () => {
  const tag = vi.fn(async () => true);
  const runner = new Indexer(
    9,
    4,
    { ...settings(a), vision: true, auto: 0.25 },
    tag,
    () => {},
  );
  vi.mocked(invoke).mockImplementation(async (_, args: any) => {
    if (args.action === "next") return [item(1)];
    runner.stop();
    return [["UI", 0.99]];
  });
  runner.wake();
  await vi.runAllTimersAsync();
  expect(tag).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

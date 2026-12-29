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

it.each(["playback", "scrolling"])(
  "yields to %s and releases its listener",
  async (activity) => {
    const media = document.createElement("video");
    document.body.append(media);
    let playing = activity === "playback";
    Object.defineProperty(media, "paused", { get: () => !playing });
    const remove = vi.spyOn(window, "removeEventListener");
    const embedded: number[] = [];
    vi.mocked(invoke).mockImplementation(async (_, args: any) => {
      if (args.action === "next") return args.data.after ? [] : [item(1)];
      embedded.push(args.data.id);
      return [];
    });
    const runner = new Indexer(
      8,
      1,
      { ...settings(a), vision: true },
      async () => true,
      () => {},
    );
    try {
      runner.wake();
      if (playing) {
        await vi.advanceTimersByTimeAsync(1400);
        playing = false;
      } else {
        window.dispatchEvent(new Event("scroll"));
        await vi.advanceTimersByTimeAsync(120);
      }
      expect(embedded).toEqual([]);
      await vi.runAllTimersAsync();
      expect(embedded).toEqual([1]);
      expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function), true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      runner.stop();
      media.remove();
      remove.mockRestore();
    }
  },
);

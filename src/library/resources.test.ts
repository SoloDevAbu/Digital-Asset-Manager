import { afterEach, expect, it, vi } from "vitest";
import { Pages, Thumbs } from "./resources";

afterEach(() => vi.unstubAllGlobals());

it("keeps the selected snapshot when a live import read finishes after pinning", async () => {
  const read = vi.fn(async (_cmd: string, args: { snapshot?: number }) => ({
    total: args.snapshot ?? 10032,
    items: [{ id: args.snapshot ? 7 : 39 }],
    revision: 2,
  }));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
  const pages = new Pages(1, {
    scope: "all",
    order: "added",
    direction: "desc",
    group: "",
    text: "",
    format: "",
  });
  const results: number[] = [];
  pages.subscribeCount(() => results.push(pages.readCount()!));
  const live = pages.read(0);
  pages.pinned = 10000;
  expect((await live).total).toBe(10000);
  expect(pages.item(0)?.id).toBe(7);
  expect(results).toEqual([10000]);
  expect(read).toHaveBeenCalledTimes(2);
});

it("coalesces page reads only in the same generation", async () => {
  const read = vi.fn(async () => ({
    total: 1,
    items: [{ id: 1 }],
    revision: 1,
  }));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
  const pages = new Pages(1, {
    scope: "all",
    order: "added",
    direction: "desc",
    group: "",
    text: "",
    format: "",
  });
  const first = pages.read(0);
  const other = pages.read(0);
  expect(read).toHaveBeenCalledTimes(1);
  pages.invalidate();
  await Promise.all([first, other]);
  expect(pages.item(0)).toBeUndefined();
  await pages.read(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(pages.item(0)?.id).toBe(1);
});

it("prioritizes promoted visible thumbnails and cancels deferred work", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => new ArrayBuffer(20));
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
    const cache = new Thumbs(1, 1, 64, 32);
    cache.scrolling();
    cache.load(3, 128, 1, () => {});
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    cache.promote(3, 128, 2);
    expect(read).toHaveBeenCalledTimes(1);
    cache.load(4, 128, 1, () => {});
    cache.dispose();
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(cache.pending()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("pins the tile the user saw when import prepends before React commits", async () => {
  const invoke = vi.fn(async (_cmd: string, args: { snapshot?: number }) => ({
    total: args.snapshot ?? 10032,
    revision: 4,
    items: [{ id: args.snapshot ? 7 : 39 }],
  }));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  const pages = new Pages(1, {
    scope: "all",
    order: "added",
    direction: "desc",
    group: "",
    text: "",
    format: "",
  });
  invoke.mockResolvedValueOnce({
    total: 10000,
    revision: 3,
    items: [{ id: 7 }],
  });
  const rendered = await pages.read(0);
  pages.invalidate();
  await pages.read(0);
  expect(pages.item(0)?.id).toBe(39);
  expect(pages.pinRendered(0, rendered)).toBe(true);
  expect(pages.item(0)?.id).toBe(7);
  expect(pages.readCount()).toBe(10000);
  expect(pages.revision).toBe(3);
  for (let i = 1; i <= 13; i++) await pages.read(i);
  expect((await pages.read(0)).items[0].id).toBe(7);
  pages.invalidate();
  expect((await pages.read(0)).items[0].id).toBe(39);
});

it("settles late loads and drops listeners when a library closes during IPC", async () => {
  let finish!: (bytes: ArrayBuffer) => void;
  const read = vi.fn(
    () =>
      new Promise<ArrayBuffer>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
  const cache = new Thumbs(1, 1, 64, 32);
  const stale = vi.fn(),
    late = vi.fn(),
    cleanup = vi.fn();
  cache.load(1, 128, 2, stale);
  await Promise.resolve();
  cache.dispose();
  cache.load(1, 128, 2, late);
  cache.onDispose(cleanup);
  finish(new ArrayBuffer(8));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(read).toHaveBeenCalledTimes(1);
  expect(late).toHaveBeenCalledWith(null);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(stale).not.toHaveBeenCalled();
  expect(cache.pending()).toBe(0);
});

it("a stale unsubscribe cannot drop a replacement thumbnail request", async () => {
  const read = vi.fn(async () => new ArrayBuffer(8));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
  const cache = new Thumbs(1, 1, 64, 32);
  const stop = cache.load(1, 128, 2, () => {});
  stop?.();
  const done = vi.fn();
  cache.load(1, 128, 2, done);
  stop?.();
  await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  cache.dispose();
});

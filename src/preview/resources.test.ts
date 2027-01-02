import { Thumbs } from "../library/resources";
import { sharedFrames, retire } from "./resources";
import { expect, it, vi, afterEach } from "vitest";
import { home, zoom, tier, Frames, unpack } from "./resources";
import { time } from "./Player";
afterEach(() => vi.unstubAllGlobals());
it("keeps the cursor fixed and reverses zoom", () => {
  const next = zoom(home, 2, 0.25, -0.25);
  expect(next).toMatchObject({ x: -0.25, y: 0.25 });
  expect(zoom(next, 0.5, 0.25, -0.25)).toEqual(home);
  expect(tier(1e9, 32, true)).toBe(1536);
  expect(tier(1e9, 128, false)).toBe(4096);
  expect(time(3607)).toBe("1:00:07");
});
it("deduplicates, aborts the last lease and evicts by bytes", async () => {
  const mock = vi.fn(async () => new Response(new Uint8Array(35000)));
  vi.stubGlobal("fetch", mock);
  const pool = new Frames(100000);
  const a = pool.fetch("a", "a"),
    b = pool.fetch("a", "a");
  a.release();
  expect(pool.active.get("a")?.abort.signal.aborted).toBe(false);
  await b.request;
  expect(mock).toHaveBeenCalledTimes(1);
  await pool.fetch("b", "b").request;
  expect(pool.cache.get("a")).toBeUndefined();
  const c = pool.fetch("c", "c");
  const signal = pool.active.get("c")!.abort.signal;
  c.release();
  expect(signal.aborted).toBe(true);
  await c.request;
  expect(pool.cache.get("c")).toBeUndefined();
  pool.clear();
  expect(pool.active.size).toBe(0);
});
it("rejects malformed animation frame lengths", () => {
  expect(() =>
    unpack(new Uint8Array(12).buffer, "application/x-dam-frames"),
  ).toThrow();
});

it("aborts outstanding frames and retires timers on a library switch", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(2000)));
    const cache = new Thumbs(1, 2, 32, 32);
    const pool = sharedFrames(cache, 32);
    await pool.fetch("first", "first").request;
    const task = pool.fetch("next", "next");
    const signal = pool.active.get("next")!.abort.signal;
    retire(cache, pool);
    cache.dispose();
    await task.request;
    expect(signal.aborted).toBe(true);
    expect(pool.cache.peek("first")).toBeUndefined();
    expect(pool.cache.peek("next")).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("registers only displayed frames and releases each URL once", async () => {
  const { frameURLs } = await import("./resources");
  const createObjectURL = vi.fn(() => "blob:displayed");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  const urls = frameURLs(
    Array.from({ length: 240 }, () => ({ blob: new Blob(), ms: 100 })),
  );
  expect(urls.at(3)).toEqual(urls.at(3));
  expect(createObjectURL).toHaveBeenCalledOnce();
  urls.dispose();
  urls.dispose();
  expect(revokeObjectURL).toHaveBeenCalledOnce();
});

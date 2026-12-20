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

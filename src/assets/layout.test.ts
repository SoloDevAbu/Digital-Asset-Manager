import { test, expect } from "vitest";
import { Flow } from "./layout";
import { Picks, union, exclude, includes } from "../library/selection";
import { defaults } from "../library/preferences";
import { modes, type Asset } from "../library/types";
const photo = (id: number): Asset => ({
  id,
  name: "cat",
  format: "JPG",
  width: 100,
  height: [60, 156, 80][id % 3],
  added: 0,
  modified: 0,
  preview: -id,
  favorite: false,
  bytes: 9,
});
test("half-open intervals include 500K assets with explicit holes", () => {
  const p = new Picks();
  p.set([[0, 500000]], 1);
  p.pick({ asset: photo(9), index: 9 }, 1, false, true);
  expect(p.read().count).toBe(499999);
  expect(p.read().spans).toEqual([
    [0, 9],
    [10, 500000],
  ]);
  expect(includes(p.read().spans, 9)).toBe(false);
  expect(union([...p.read().spans, [9, 10]])).toEqual([[0, 500000]]);
  expect(exclude([[4, 5]], 4)).toEqual([]);
  p.pick({ asset: photo(20), index: 20 }, 1);
  p.pick({ asset: photo(3), index: 3 }, 1, true);
  expect(p.read().count).toBe(18);
  p.pick({ asset: photo(29), index: 29 }, 1, true);
  expect(p.read().spans).toEqual([[20, 30]]);
});
test.each(modes)("bounded %s windows and stable grouped endpoints", (mode) => {
  const flow = new Flow(
    1130,
    804,
    500000,
    { ...defaults, mode },
    [
      ["A", 480000],
      ["B", 20000],
    ],
    new Set(["A"]),
  );
  const first = flow.window(0, photo);
  expect(first.headers.map((g) => g.label)).toEqual(["A", "B"]);
  expect(first.cells[0].index).toBe(480000);
  expect(flow.nearest(0, 1)).toBe(480000);
  for (const fraction of [0.42, 0.13, 0.91, 0.7, 1]) {
    const result = flow.window((flow.length - flow.viewport) * fraction, photo);
    expect(result.cells.length).toBeLessThan(200);
    expect(result.needed.size).toBeLessThan(300);
  }
  const last = flow.window(flow.length - flow.viewport, photo);
  expect(last.cells.map((c) => c.index)).toContain(499999);
  expect(flow.track).toBeLessThanOrEqual(32000000);
});
test("masonry uses dimensions and packs shorter lanes without overlap", () => {
  const flow = new Flow(
    840,
    800,
    500000,
    { ...defaults, mode: "Masonry" },
    [],
    new Set(),
  );
  const { cells } = flow.window(0, photo);
  expect(cells[0].h).toBeLessThan(cells[1].h);
  const tails = new Map<number, number>();
  for (const c of cells) {
    expect(c.top).toBeGreaterThanOrEqual(tails.get(c.left) ?? 0);
    tails.set(c.left, c.top + c.h);
  }
});

test.each(modes)("scroll updates stay inside the mounted %s buffer", (mode) => {
  const layout = new Flow(
    960,
    700,
    10000,
    { ...defaults, mode },
    [],
    new Set(),
  );
  const middle = layout.track / 2;
  expect(layout.needsWindow(0, 1)).toBe(true);
  expect(layout.needsWindow(middle, middle + 1)).toBe(false);
  expect(layout.needsWindow(middle, middle + layout.overscan)).toBe(true);
  expect(layout.needsWindow(middle, middle - layout.overscan)).toBe(true);
  expect(
    layout.needsWindow(
      layout.track - layout.viewport - 1,
      layout.track - layout.viewport,
    ),
  ).toBe(true);
});
test("compressed tracks always refresh the logical window", () => {
  const flow = new Flow(300, 670, 500000, defaults, [], new Set());
  expect(flow.scale).toBeGreaterThan(1);
  expect(flow.needsWindow(999, 1000)).toBe(true);
});

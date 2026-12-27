import { expect, it } from "vitest";
import { defaults, revise, cropRect, type History } from "./model";
it("coalesces slider moves and bounds parameter history", () => {
  let h: History = { now: defaults, past: [], future: [] };
  for (let n = 1; n <= 100; n++) h = revise(h, { brightness: n }, "brightness");
  expect(h.past.length).toBe(1);
  h = revise(h, "undo");
  expect(h.now).toEqual(defaults);
  expect(revise(h, "redo").now.brightness).toEqual(100);
  for (let n = 1; n < 200; n++) h = revise(h, { angle: n });
  expect(h.past.length).toBe(50);
  expect(h.future).toHaveLength(0);
});
it("keeps drag coordinates in the oriented original", () => {
  expect(cropRect([10, 20, 200, 100], "move", 300, -100, 400, 300, 0)).toEqual([
    200, 0, 200, 100,
  ]);
  expect(cropRect([10, 20, 200, 100], "nw", 40, 0, 400, 300, 2)).toEqual([
    50, 40, 160, 80,
  ]);
});

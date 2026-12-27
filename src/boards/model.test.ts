import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { box, initial, make, Scene, world, zoom, type Board } from "./model";
import { gesture, snap } from "./interaction";
import { Writer } from "./store";
import { dimensions, exportPlan } from "./render";
import { Resources } from "./resources";
import type { Thumbs } from "../library/resources";
import type { Asset } from "../library/types";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
it("retains world coordinates under the pointer on fractional zoom", () => {
  const p = { x: -311.693, y: 175.55 },
    v = { ...initial, x: 133.5, k: 0.174 };
  const q = world(zoom(v, p, 4.223), p);
  expect(q.x).toBeCloseTo(world(v, p).x, 9);
  expect(q.y).toBeCloseTo(world(v, p).y, 9);
});
it("resizes around the opposite handle and rotates around the center", () => {
  const a = make("rect", { x: 0, y: 0 }, { w: 100, h: 50, ratio: true });
  const [b] = gesture([a], box(a), { x: 100, y: 50 }, { x: 200, y: 70 }, 4);
  expect([b.w, b.h, b.x, b.y]).toEqual([200, 100, 0, 0]);
  const [r] = gesture([b], box(b), { x: 100, y: 0 }, { x: 150, y: 50 }, 8);
  expect(r.angle).toBe(90);
  const s = new Scene([r]);
  expect(s.hit({ x: 100, y: -30 }, 1)).toBe(r);
  expect(s.hit({ x: 0, y: 0 }, 1)).toBeUndefined();
});
it("groups and orders independently copied objects, snaps and aligns", () => {
  const s = new Scene(),
    a = make("note", initial),
    b = make("rect", { x: 225, y: 35 });
  s.insert([a, b]);
  s.modify({ group: "a" });
  s.select([s.chosen[0]]);
  expect(s.chosen.length).toBe(2);
  s.arrange("top");
  expect(s.chosen.map((x) => x.y)).toEqual([0, 0]);
  s.paste(s.chosen);
  expect(s.chosen[0].group).not.toBe("a");
  s.stack("back");
  expect(s.hit({ x: 90, y: 40 }, 1)?.uid).toBe(a.uid);
  s.undo();
  s.undo();
  expect(s.items.size).toBe(2);
  s.undo(true);
  expect(s.items.size).toBe(4);
  s.selected.clear();
  expect(
    snap(s, box(b), { x: -4, y: 0 }, 1, false).guides.length,
  ).toBeGreaterThan(0);
});
it.each([100, 1000, 5000, 10000])(
  "indexes %i items and bounds large history",
  (n) => {
    const s = new Scene(
      Array.from({ length: n }, (_, i) =>
        make("rect", { x: i * 300, y: 0 }, { group: "group" }),
      ),
    );
    s.select([...s.items.values()]);
    expect(s.visible({ minX: 0, minY: 0, maxX: 590, maxY: 180 })).toHaveLength(
      2,
    );
    for (let i = 0; i < 5; i++) s.modify({ opacity: i / 5 });
    expect(s.past.length * n).toBeLessThanOrEqual(40000);
    s.undo();
    expect(s.chosen.length).toBe(n);
    s.undo(true);
    expect(s.chosen[0].opacity).toBe(0.8);
  },
);
it("clips frame exports and rejects unsafe allocations", () => {
  const a = make("frame", initial),
    s = new Scene([
      a,
      make("note", { x: -40, y: 20 }),
      make("rect", { x: 9999, y: 0 }),
    ]);
  s.select([a]);
  const plan = exportPlan(s, "frame");
  expect(plan.nodes).toHaveLength(2);
  expect(dimensions(plan.bounds, 2)).toEqual({
    width: a.w * 2,
    height: a.h * 2,
  });
  expect(() => dimensions(plan.bounds, 10)).toThrow();
});
it("retries failed changes and submits only dirty objects in order", async () => {
  const a = make("note", initial),
    s = new Scene([a, make("rect", initial)]);
  const save = new Writer(
    42,
    { id: 9, revision: 4, background: "#fffaaa" } as Board,
    s,
    () => initial,
    () => {},
  );
  const api = vi.mocked(invoke),
    writes: any[] = [];
  api.mockImplementation(async (cmd, args: any) => {
    if (cmd === "board_command") {
      writes.push(args);
      if (writes.length === 1) throw Error("busy");
      if (writes.length === 2) save.change(["deleted"]);
      return writes.length + 3;
    }
  });
  save.change([a.uid]);
  save.change([a.uid]);
  await expect(save.flush()).rejects.toThrow("busy");
  await save.flush();
  expect(writes.map((v) => v.request.expected)).toEqual([4, 4, 5]);
  expect(writes[1].request.data.changes).toEqual([a]);
  expect(writes[2].request.data.changes).toEqual(["deleted"]);
  expect(api).toHaveBeenLastCalledWith("board_pending", {
    session: 42,
    dirty: false,
  });
  await save.discard();
});
it("cancels obsolete thumbnails, coalesces duplicate reads and releases on close", () => {
  const cancel = vi.fn(),
    load = vi.fn(() => cancel);
  const a = make("asset", initial, { asset: 90 });
  const r = new Resources(
    new Scene([a], [{ id: 90, preview: 4 } as Asset]),
    { load } as unknown as Thumbs,
    2,
    () => {},
  );
  r.begin();
  r.read(a, 260);
  r.read(a, 260);
  r.end();
  expect(load).toHaveBeenCalledTimes(1);
  r.begin();
  r.end();
  expect(cancel).toHaveBeenCalledOnce();
  r.begin();
  r.read(a, 260);
  r.end();
  r.dispose();
  expect(cancel).toHaveBeenCalledTimes(2);
});
it("leases verified library fonts and releases the registration", async () => {
  const api = vi.mocked(invoke);
  api.mockImplementation(async (cmd) =>
    cmd === "font_info" ? {} : new ArrayBuffer(36),
  );
  const cleanup = vi.fn();
  const registry = { add: vi.fn(), delete: vi.fn() };
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: registry,
  });
  vi.stubGlobal(
    "FontFace",
    class {
      constructor(public family: string) {}
      async load() {
        return this;
      }
    },
  );
  try {
    const a = make("text", initial, { font: 51 });
    const r = new Resources(
      new Scene([a], [{ id: 51 } as Asset]),
      { onDispose: cleanup } as unknown as Thumbs,
      7,
      () => {},
    );
    const face = await r.exact(a);
    expect(face?.face?.family.startsWith("DAMFace")).toBe(true);
    expect(registry.add).toHaveBeenCalledOnce();
    r.dispose();
    expect(registry.delete).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "fonts");
  }
});

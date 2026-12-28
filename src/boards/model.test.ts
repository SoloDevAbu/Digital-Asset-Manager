import { Lru } from "../library/resources";
import { reprojection, surface } from "./camera";
import { publish } from "./render";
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
  s.deselect();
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

it("uses ordered spatial neighborhoods across moves, style changes and history", () => {
  const list = Array.from({ length: 3000 }, (_, i) =>
    make(
      "rect",
      { x: (i % 100) * 10, y: Math.floor(i / 100) * 10 },
      { layer: i, group: "block", angle: i % 8 },
    ),
  );
  const s = new Scene(list),
    area = { minX: 0, maxX: 40, minY: 0, maxY: 30 };
  const check = () => {
    expect(s.viewport(area)).toEqual(s.visible(area));
    expect(s.viewport({ ...area, minX: 6 })).toEqual(
      s.visible({ ...area, minX: 6 }),
    );
    expect(s.current.bounds).toEqual(s.bounds);
  };
  s.select([list[0]]);
  check();
  const front = s.hit({ x: 5, y: 5 }, 1)!;
  s.commit([{ ...front, layer: -1, locked: true }]);
  expect(s.current.locked).toBe(true);
  check();
  s.commit(s.chosen.map((a) => ({ ...a, x: a.x - 200, y: a.y - 40 })));
  check();
  for (let i = 0; i < 5; i++) {
    s.undo();
    check();
    s.undo(true);
    check();
  }
  s.dispose();
  expect(s.viewport(area)).toEqual([]);
  expect(s.chosen).toEqual([]);
});
it("keeps a camera gesture from postponing edits and preserves concurrent changes on retry", async () => {
  vi.useFakeTimers();
  try {
    const list = Array.from({ length: 128 }, (_, i) =>
      make("note", { x: i, y: 0 }),
    );
    const s = new Scene(list);
    const writer = new Writer(
      1,
      { id: 8, revision: 2 } as Board,
      s,
      () => initial,
      () => {},
    );
    s.changed = (ids, deltas, f) =>
      writer.change(ids, false, undefined, deltas, f);
    const writes: any[] = [];
    vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
      if (cmd !== "board_command") return;
      writes.push(args.request);
      if (writes.length === 1) {
        s.commit([{ ...s.items.get(list[0].uid)!, text: "new" }]);
        throw Error("storage full");
      }
      if (writes.length === 2)
        s.commit([{ ...s.items.get(list[1].uid)!, text: "later" }]);
      return writes.length + 1;
    });
    s.commit(list.map((a) => ({ ...a, x: a.x - 5 })));
    await vi.advanceTimersByTimeAsync(300);
    writer.change();
    await vi.advanceTimersByTimeAsync(60);
    expect(writes[0].data.positions).toHaveLength(128);
    await writer.flush();
    expect(writes.map((w) => w.expected)).toEqual([2, 2, 3]);
    expect(writes[1].data.positions).toHaveLength(127);
    expect(writes[1].data.changes).toMatchObject([{ text: "new", x: -5 }]);
    expect(writes[2].data.changes).toMatchObject([{ text: "later", x: -4 }]);
  } finally {
    vi.useRealTimers();
  }
});
it("detaches pending decodes when switching libraries, including synchronous cache hits", async () => {
  let close = () => {};
  const release = vi.fn(),
    redraw = vi.fn(),
    clear = vi.fn();
  const a = make("asset", initial, { asset: 1 });
  const scene = new Scene([a], [{ id: 1, preview: 4 } as Asset]);
  vi.stubGlobal(
    "Image",
    class {
      set src(url: string) {
        if (url.startsWith("data:image/")) clear();
      }
    },
  );
  try {
    const cache = {
      onDispose(fn: () => void) {
        close = fn;
        return () => {};
      },
      load(_id: number, _tier: number, _p: number, cb: Function) {
        cb({ acquire: () => "blob:test", release });
      },
    } as unknown as Thumbs;
    const resources = new Resources(scene, cache, 1, redraw);
    resources.begin();
    resources.read(a, 400);
    resources.end();
    close();
    resources.dispose();
    await Promise.resolve();
    expect(clear).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(redraw).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("shares full tier decodes with export and drops offscreen large surfaces", async () => {
  const release = vi.fn(),
    clear = vi.fn();
  const a = make("asset", initial, { asset: 1 });
  const scene = new Scene([a], [{ id: 1, preview: 4 } as Asset]);
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1440;
      naturalHeight = 1440;

      onload?: () => void;
      set src(url: string) {
        if (url.startsWith("data:image/")) clear();
        this.onload?.();
      }
    },
  );
  try {
    const load = vi.fn((_id: number, _tier: number, _p: number, cb: Function) =>
      cb({ acquire: () => "blob:test", release }),
    );
    const r = new Resources(scene, { load } as unknown as Thumbs, 1, () => {});
    const first = await r.exact(a);
    const tx = r.exportSession();
    expect(await tx.exact(a)).toBe(first);
    tx.dispose();
    expect(load).toHaveBeenCalledOnce();
    expect(clear).not.toHaveBeenCalled();
    r.begin();
    r.end();
    expect(clear).toHaveBeenCalledOnce();
    r.dispose();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("bounds overscan and rejects uncovered or inaccurate camera reuse", () => {
  const v = { ...initial, x: 42.2, y: 15.5 };
  expect(reprojection(initial, v, 720, 540, 72)).toEqual({
    x: -42.2,
    y: -15.5,
    z: 1,
  });
  expect(
    reprojection(initial, { ...v, k: 0.92 }, 1024, 800, 72),
  ).toBeUndefined();
  expect(reprojection(initial, { ...v, k: 2 }, 720, 540, 72)).toBeUndefined();
  expect(surface(4096, 4096, 2)).toEqual({ ratio: 1, pad: 0 });
  const { ratio, pad } = surface(800, 600, 2);
  expect(ratio).toBe(2);
  expect(pad).toBe(72);
});
it("evicts by weight exactly once when lending memory to exports", () => {
  const free = vi.fn(),
    cache = new Lru<number, number>(48, (n) => n, free);
  cache.set(1, 12);
  cache.set(2, 8);
  cache.set(3, 28);
  cache.get(1);
  cache.resize(32);
  cache.delete(2);
  cache.clear();
  expect(free.mock.calls.map(([v]) => v)).toEqual([8, 28, 12]);
});
it("clears the backing store on encode failure and never publishes aborted work", async () => {
  const a = make("rect", initial),
    scene = new Scene([a]),
    abort = new AbortController();
  const draw = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    toBlob: (cb: Function) => cb(null),
    getContext: () => new Proxy({}, { get: () => draw }),
  };
  const create = vi
    .spyOn(document, "createElement")
    .mockReturnValue(canvas as unknown as HTMLCanvasElement);
  try {
    const render = () =>
      publish(
        scene,
        7,
        {} as Thumbs,
        "all",
        "png",
        1,
        "transparent",
        abort.signal,
      );
    await expect(render()).rejects.toThrow("24 MiB");
    expect([canvas.width, canvas.height]).toEqual([1, 1]);
    abort.abort();
    expect(await render()).toBe(false);
    expect(create).toHaveBeenCalledOnce();
  } finally {
    create.mockRestore();
  }
});

it("never interprets teardown of a dirty scene as a deletion", async () => {
  const a = make("text", initial);
  const s = new Scene([a]);
  const writer = new Writer(
    7,
    { id: 5, revision: 12 } as Board,
    s,
    () => initial,
    () => {},
  );
  const send = vi.mocked(invoke);
  send.mockClear();
  send.mockImplementation(async () => 13);
  s.changed = (ids, deltas, f) =>
    writer.change(ids, false, undefined, deltas, f);
  const edit = { ...a, text: "recovery" };
  s.commit([edit]);
  s.dispose();
  await writer.flush();
  expect(send).toHaveBeenCalledWith(
    "board_command",
    expect.objectContaining({
      session: 7,
      request: expect.objectContaining({
        id: 5,
        expected: 12,
        data: expect.objectContaining({ changes: [edit] }),
      }),
    }),
  );
});

it("drains a bounded decode window without needing intermediate screen repaints", async () => {
  const photos = Array.from({ length: 100 }, (_, i) =>
    make("asset", initial, { asset: i + 1 }),
  );
  const scene = new Scene(
    photos,
    photos.map((_, i) => ({ id: i + 1, preview: i + 1 }) as Asset),
  );
  const complete: Array<() => void> = [];
  const load = vi.fn(
    (_id: number, _tier: number, _p: number, cb: (image: null) => void) => {
      complete.push(() => cb(null));
      return () => {};
    },
  );
  const r = new Resources(scene, { load } as unknown as Thumbs, 1, () => {});
  r.begin();
  for (const a of photos) r.read(a, 90);
  r.end();
  expect(load).toHaveBeenCalledTimes(5);
  for (let n = 0; n < 48; n++) {
    expect(complete.length).toBeLessThanOrEqual(5);
    complete.shift()!();
    await Promise.resolve();
  }
  expect(load).toHaveBeenCalledTimes(48);
  expect(complete).toHaveLength(0);
  r.begin();
  for (const a of photos) r.read(a, 90);
  r.end();
  expect(load).toHaveBeenCalledTimes(53);
  r.dispose();
  complete.forEach((done) => done());
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(53);
});

it("skips a clean cover but invalidates it when a reference disappears", async () => {
  const { Controller } = await import("./controller");
  const a = make("asset", initial, { asset: 1 });
  const open = (removed: boolean) =>
    new Controller(
      {
        objects: [removed ? { ...a, asset: undefined } : a],
        assets: removed ? [] : [{ id: 1 }],
        view: "{}",
        background: "#ffffff",
        hasThumbnail: true,
      } as Board,
      1,
      {} as Thumbs,
      () => {},
      () => {},
      () => {},
    );
  const clean = open(false);
  expect(clean.snapshot()).toBeUndefined();
  clean.dispose();
  const stale = open(true);
  const ctx = new Proxy({}, { get: () => () => {} });
  const el = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toDataURL: () => "updated",
  };
  const create = vi
    .spyOn(document, "createElement")
    .mockReturnValue(el as unknown as HTMLCanvasElement);
  try {
    expect(stale.snapshot()).toBe("updated");
  } finally {
    create.mockRestore();
    stale.dispose();
  }
});

import RBush from "rbush";
import type { Asset } from "../library/types";

export type Kind =
  | "asset"
  | "text"
  | "note"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "palette"
  | "frame";
export type Point = { x: number; y: number };
export type View = Point & {
  k: number;
  grid: boolean;
  snap: boolean;
  map: boolean;
};
export type Item = Point & {
  uid: string;
  kind: Kind;
  layer: number;
  w: number;
  h: number;
  angle: number;
  opacity: number;
  asset?: number;
  font?: number;
  group?: string;
  locked?: boolean;
  ratio?: boolean;
  text?: string;
  family?: string;
  weight?: number;
  size?: number;
  italic?: boolean;
  underline?: boolean;
  align?: CanvasTextAlign;
  tracking?: number;
  leading?: number;
  fill: string;
  ink: string;
  stroke?: string;
  line?: number;
  radius?: number;
  colors?: string[];
};
export interface Board {
  hasThumbnail?: boolean;
  id: number;
  name: string;
  revision: number;
  view: string;
  background: string;
  cover: number | null;
  objects: Item[];
  assets: Asset[];
}
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export const initial: View = {
  x: 0,
  y: 0,
  k: 1,
  grid: true,
  snap: true,
  map: false,
};
export const uid = () => crypto.getRandomValues(new Uint32Array(3)).join("-");
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
export const rad = (deg: number) => (deg * Math.PI) / 180;
export function make(kind: Kind, p: Point, extra: Partial<Item> = {}): Item {
  const note = kind === "note",
    text = kind === "text",
    frame = kind === "frame",
    palette = kind === "palette";
  return {
    uid: uid(),
    kind,
    x: p.x,
    y: p.y,
    w: frame ? 780 : text ? 420 : palette ? 300 : 220,
    h: frame
      ? 530
      : text
        ? 94
        : palette
          ? 90
          : kind === "line" || kind === "arrow"
            ? 28
            : 180,
    layer: 0,
    angle: 0,
    opacity: 1,
    fill: note
      ? "#ffeda7"
      : text
        ? "transparent"
        : frame
          ? "#ffffff"
          : "#c5c1fd",
    ink: "#27243b",
    stroke: "#52468e",
    line: kind === "line" || kind === "arrow" ? 4 : 0,
    radius: note ? 4 : 0,
    ...(palette
      ? { colors: ["#24243b", "#a4b4d1", "#f8e7d8", "#fa774c"] }
      : {}),
    ...(note || text || frame
      ? {
          text: note ? "A new idea" : text ? "Headline" : "Frame",
          size: text ? 48 : 19,
          weight: text ? 700 : 400,
        }
      : {}),
    ...extra,
  };
}
export function specimen(a: Asset, p: Point) {
  if (/^(ttf|otf|woff2?)$/i.test(a.format))
    return make("text", p, {
      font: a.id,
      text: "Aa  The quick brown fox",
      weight: 400,
      w: 480,
      h: 168,
    });
  return make("asset", p, {
    asset: a.id,
    text: a.name,
    ratio: true,
    w: 260,
    h: clamp(Math.round((260 * (a.height || 3)) / (a.width || 4)), 45, 460),
    fill: "#e8e6e3",
  });
}
export function rotate(p: Point, o: Point, angle: number) {
  const c = Math.cos(rad(angle)),
    s = Math.sin(rad(angle)),
    x = p.x - o.x,
    y = p.y - o.y;
  return { x: o.x + c * x - s * y, y: o.y + s * x + c * y };
}
export const center = (a: Item) => ({ x: a.x + a.w / 2, y: a.y + a.h / 2 });
export function box(a: Item): Bounds {
  const r = rad(a.angle),
    c = Math.abs(Math.cos(r)),
    s = Math.abs(Math.sin(r)),
    { x, y } = center(a),
    w = (a.w * c + a.h * s) / 2,
    h = (a.w * s + a.h * c) / 2;
  return { minX: x - w, minY: y - h, maxX: x + w, maxY: y + h };
}
export function union(items: Iterable<Item>) {
  const b = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  for (const a of items) {
    const v = box(a);
    b.minX = Math.min(b.minX, v.minX);
    b.maxX = Math.max(b.maxX, v.maxX);
    b.minY = Math.min(b.minY, v.minY);
    b.maxY = Math.max(b.maxY, v.maxY);
  }
  return b;
}
export function fit(b: Bounds, w: number, h: number, padding = 64) {
  const width = b.maxX - b.minX,
    height = b.maxY - b.minY;
  if (!isFinite(width)) return { x: 0, y: 0, k: 1 };
  const k = clamp(
    Math.min((w - padding * 2) / width, (h - padding * 2) / height),
    0.001,
    8,
  );
  return { k, x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}
export const world = (v: View, p: Point) => ({
  x: v.x + p.x / v.k,
  y: v.y + p.y / v.k,
});
export function zoom(v: View, p: Point, k: number): View {
  const a = world(v, p);
  k = clamp(k, 0.001, 16);
  return { ...v, k, x: a.x - p.x / k, y: a.y - p.y / k };
}
export const order = (a: Item, b: Item) =>
  a.layer - b.layer || a.uid.localeCompare(b.uid);
const sameGeometry = (a: Item, b: Item) =>
  a.x === b.x &&
  a.y === b.y &&
  a.w === b.w &&
  a.h === b.h &&
  a.angle === b.angle;
export const intersects = (a: Bounds, b: Bounds) =>
  a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
export const shiftBounds = (b: Bounds, x: number, y: number) => ({
  minX: b.minX + x,
  maxX: b.maxX + x,
  minY: b.minY + y,
  maxY: b.maxY + y,
});
type Entry = Bounds & { node: Item };
export type Delta = { old?: Item; next?: Item };
export class Scene {
  items = new Map<string, Item>();
  refs = new Map<number, Asset>();
  index = new RBush<Entry>();
  private entries = new Map<string, Entry>();
  private groups = new Map<string, Set<string>>();
  private selection = new Set<string>();
  get selected(): ReadonlySet<string> {
    return this.selection;
  }
  private selectionCache?: { items: Item[]; bounds: Bounds; locked: boolean };
  private window?: { area: Bounds; entries: Entry[] };
  private layers?: Item[];
  private extent?: Bounds;
  get ordered(): readonly Item[] {
    return (this.layers ??= Array.from(this.items.values()).sort(order));
  }
  get bounds() {
    return (this.extent ??= union(this.items.values()));
  }
  get current() {
    if (!this.selectionCache) {
      const items: Item[] = [];
      let locked = false;
      for (const key of this.selection) {
        const a = this.items.get(key);
        if (a) {
          items.push(a);
          locked ||= !!a.locked;
        }
      }
      this.selectionCache = { items, locked, bounds: union(items) };
    }
    return this.selectionCache;
  }
  deselect(a?: Item) {
    if (a) for (const id of this.members(a)) this.selection.delete(id);
    else this.selection.clear();
    this.selectionCache = undefined;
  }
  dispose() {
    this.index.clear();
    this.entries.clear();
    this.groups.clear();
    this.refs.clear();
    this.items.clear();
    this.deselect();
    this.past = [];
    this.future = [];
    this.layers = undefined;
    this.window = undefined;
    this.extent = undefined;
  }
  past: Delta[][] = [];
  future: Delta[][] = [];
  changed = (_ids: string[], _changes: Delta[], _forward: boolean) => {};
  error: (message: string) => void = (message: string) => {
    throw Error(message);
  };
  constructor(objects: Item[] = [], assets: Asset[] = []) {
    for (const a of assets) this.refs.set(a.id, a);
    for (const a of objects) this.install(a.uid, a, false);
    this.index.load([...this.entries.values()]);
  }
  private install(id: string, a?: Item, update = true) {
    const old = this.entries.get(id);
    if (a) this.items.set(id, a);
    if (old?.node.group !== a?.group) {
      const g = old?.node.group;
      if (g) {
        const set = this.groups.get(g)!;
        set.delete(id);
        if (!set.size) this.groups.delete(g);
      }
      if (a?.group) {
        if (!this.groups.has(a.group)) this.groups.set(a.group, new Set());
        this.groups.get(a.group)!.add(id);
      }
    }
    // RBush stores the entry identity. A style, lock or layer change only
    // replaces the immutable item, leaving its spatial membership intact.
    if (old && a && sameGeometry(old.node, a)) {
      old.node = a;
      return;
    }
    this.extent = undefined;
    if (old && update) this.index.remove(old);
    if (!a) {
      this.items.delete(id);
      this.entries.delete(id);
      this.selection.delete(id);
      return;
    }
    const e = { ...box(a), node: a };
    this.entries.set(id, e);
    if (update) this.index.insert(e);
  }
  visible(b: Bounds) {
    return this.index
      .search(b)
      .map((e) => e.node)
      .sort(order);
  }
  // Cache one ordered neighborhood. Exact intersections still control drawing
  // and media admission, including items moved into view from outside it.
  viewport(b: Bounds) {
    const a = this.window?.area;
    if (
      !a ||
      a.minX > b.minX ||
      a.maxX < b.maxX ||
      a.minY > b.minY ||
      a.maxY < b.maxY
    ) {
      const dx = (b.maxX - b.minX) * 0.2,
        dy = (b.maxY - b.minY) * 0.2;
      const area = {
        minX: b.minX - dx,
        maxX: b.maxX + dx,
        minY: b.minY - dy,
        maxY: b.maxY + dy,
      };
      this.window = {
        area,
        entries: this.index.search(area).sort((x, y) => order(x.node, y.node)),
      };
    }
    const out: Item[] = [];
    for (const entry of this.window!.entries)
      if (intersects(entry, b)) out.push(entry.node);
    return out;
  }
  hit(p: Point, k: number) {
    const m = 4 / k;
    let best: Item | undefined;
    for (const { node: a } of this.index.search({
      minX: p.x - m,
      maxX: p.x + m,
      minY: p.y - m,
      maxY: p.y + m,
    })) {
      if (best && order(a, best) <= 0) continue;
      const v = rotate(p, center(a), -a.angle),
        dx = (v.x - a.x) / a.w,
        dy = (v.y - a.y) / a.h;
      const inside =
        a.kind === "ellipse"
          ? (dx - 0.5) ** 2 + (dy - 0.5) ** 2 <= 0.25
          : dx >= 0 &&
            dx <= 1 &&
            (a.kind === "line" || a.kind === "arrow"
              ? Math.abs(v.y - a.y - a.h / 2) <=
                m + Math.max(a.line || 1, a.h * 0.35)
              : dy >= 0 && dy <= 1);
      if (inside) best = a;
    }
    return best;
  }
  get chosen() {
    return this.current.items;
  }
  members(a: Item) {
    return a.group ? [...this.groups.get(a.group)!] : [a.uid];
  }
  select(items: Item[], add = false) {
    this.selectionCache = undefined;
    if (!add) this.selection.clear();
    for (const a of items)
      if (!this.selected.has(a.uid))
        for (const id of this.members(a)) this.selection.add(id);
  }
  private apply(changes: Delta[], forward: boolean) {
    const ids: string[] = [];
    this.selectionCache = undefined;
    this.layers = undefined;
    this.window = undefined;
    const bulk =
      changes.length > 1000 &&
      changes.length > this.items.size / 3 &&
      changes.some((d) => !d.old || !d.next || !sameGeometry(d.old, d.next));
    for (const d of changes) {
      const id = (d.old || d.next)!.uid;
      this.install(id, forward ? d.next : d.old, !bulk);
      ids.push(id);
    }
    if (bulk) this.index.clear().load([...this.entries.values()]);
    this.changed(ids, changes, forward);
  }
  commit(next: Item[], remove: string[] = []) {
    const changes: Delta[] = remove
      .filter((id) => this.items.has(id))
      .map((id) => ({ old: this.items.get(id) }));
    for (const a of next) {
      const old = this.items.get(a.uid);
      if (old !== a) changes.push({ old, next: a });
    }
    if (!changes.length) return;
    if (
      this.items.size + changes.filter((d) => !d.old).length - remove.length >
      20000
    )
      return this.error("This board holds up to 20,000 objects.");
    this.apply(changes, true);
    this.past.push(changes);
    this.future = [];
    while (
      this.past.length > 80 ||
      this.past.reduce((n, v) => n + v.length, 0) > 40000
    )
      this.past.shift();
  }
  undo(redo = false) {
    const d = (redo ? this.future : this.past).pop();
    if (!d) return;
    this.apply(d, redo);
    (redo ? this.past : this.future).push(d);
    this.selectionCache = undefined;
    this.selection = new Set(
      d
        .map((x) => (redo ? x.next : x.old)?.uid)
        .filter((v): v is string => !!v),
    );
  }
  modify(patch: Partial<Item>) {
    this.commit(
      this.chosen
        .filter((a) => !a.locked || "locked" in patch)
        .map((a) => ({ ...a, ...patch })),
    );
  }
  insert(items: Item[]) {
    if (this.items.size + items.length > 20000)
      return this.error("This board holds up to 20,000 objects.");
    let top = 0,
      bottom = 0;
    for (const a of this.items.values()) {
      top = Math.max(top, a.layer);
      bottom = Math.min(bottom, a.layer);
    }
    const next = items.map((a) => ({
      ...a,
      layer: a.kind === "frame" ? --bottom : ++top,
    }));
    this.commit(next);
    this.select(next);
  }
  paste(items: Item[], offset = 24) {
    const groups = new Map<string, string>();
    this.insert(
      items.map((a) => {
        if (a.group && !groups.has(a.group)) groups.set(a.group, uid());
        return {
          ...a,
          x: a.x + offset,
          y: a.y + offset,
          uid: uid(),
          group: a.group ? groups.get(a.group) : undefined,
        };
      }),
    );
  }
  stack(mode: string) {
    const list = [...this.ordered],
      sel = (a: Item) => this.selected.has(a.uid) && !a.locked;
    const front = mode === "front" || mode === "up";
    if (!front) list.reverse();
    if (mode === "front" || mode === "back")
      list.sort((a, b) => +sel(a) - +sel(b));
    else
      for (let i = list.length - 2; i >= 0; i--)
        if (sel(list[i]) && !sel(list[i + 1]))
          [list[i], list[i + 1]] = [list[i + 1], list[i]];
    if (!front) list.reverse();
    this.commit(
      list.flatMap((a, i) => (a.layer === i ? [] : [{ ...a, layer: i }])),
    );
  }
  arrange(mode: string, gap = 24) {
    const items = this.chosen.filter((a) => !a.locked).sort(order);
    if (!items.length) return;
    const rects = new Map(items.map((a) => [a, this.entries.get(a.uid)!]));
    const b = union(items),
      cols = Math.ceil(Math.sqrt(items.length));
    const w = Math.max(...items.map((a) => a.w)),
      h = Math.max(...items.map((a) => a.h));
    if (mode === "grid") {
      this.commit(
        items.map((a, i) => ({
          ...a,
          x: b.minX + (i % cols) * (w + gap),
          y: b.minY + Math.floor(i / cols) * (h + gap),
        })),
      );
      return;
    }
    const horizontal = ["left", "center", "right", "horizontal"].includes(mode);
    const field = horizontal ? "x" : "y",
      start = horizontal ? "minX" : "minY",
      end = horizontal ? "maxX" : "maxY";
    items.sort((a, b) => rects.get(a)![start] - rects.get(b)![start]);
    let cursor = b[start];
    const space =
      (b[end] -
        b[start] -
        items.reduce(
          (n, a) => n + rects.get(a)![end] - rects.get(a)![start],
          0,
        )) /
      Math.max(1, items.length - 1);
    this.commit(
      items.map((a) => {
        const rect = rects.get(a)!,
          n = rect[end] - rect[start];
        const goal = ["left", "top"].includes(mode)
          ? b[start]
          : ["bottom", "right"].includes(mode)
            ? b[end] - n
            : ["center", "middle"].includes(mode)
              ? (b[start] + b[end] - n) / 2
              : cursor;
        cursor += space + n;
        return { ...a, [field]: a[field] + goal - rect[start] };
      }),
    );
  }
}

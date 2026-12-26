import type { Preferences } from "../library/preferences";
import type { Asset } from "../library/types";

export function layout(
  width: number,
  zoom: number,
  total: number,
  gap = 16,
  caption = 48,
) {
  const columns = Math.max(
    1,
    Math.min(32, Math.round((width - 26) / (zoom + gap))),
  );
  const side = Math.max(1, (width - 40 - gap * (columns - 1)) / columns);
  const height = Math.ceil(side) + gap + caption;
  const rows = Math.ceil(total / columns);
  return {
    columns,
    side,
    height,
    rows,
    track: Math.min(32000000, height * rows),
  };
}

export interface Cell {
  index: number;
  top: number;
  left: number;
  w: number;
  h: number;
}
export interface Section {
  start: number;
  end: number;
  label: string;
  closed: boolean;
  top: number;
  body: number;
  bottom: number;
}
type Band = { cells: Cell[]; height: number };

// Arithmetic tracks for regular layouts. Masonry only measures bands that
// enter the viewport. Keep heights independent of decoded image sizes.
export class Flow {
  readonly groups: Section[] = [];
  readonly columns: number;
  readonly horizontal: boolean;
  readonly list: boolean;
  readonly masonry: boolean;
  readonly side: number;
  readonly step: number;
  readonly gap: number;
  readonly caption: number;
  readonly capacity: number;
  readonly header: number;
  readonly unit: number;
  readonly extent: number;
  private estimates = new Map<number, number>();
  private bands = new Map<number, Band>();
  private corrections: { pos: number; shift: number }[] = [];
  constructor(
    readonly width: number,
    readonly height: number,
    readonly total: number,
    p: Preferences,
    groups: [string, number][],
    closed: Set<string>,
    private readonly cardHeight?: number,
  ) {
    this.list = p.mode === "List";
    this.horizontal = p.mode === "Gallery";
    this.masonry = p.mode === "Masonry";
    this.caption =
      (p.names ? 26 : 0) + (p.meta ? 18 : 0) + (p.meta || p.names ? 4 : 0);
    this.gap = p.compact ? Math.max(5, p.gap - 6) : p.gap;
    const grid = layout(width, p.zoom, total, this.gap, this.caption);
    this.columns = this.list || this.horizontal ? 1 : grid.columns;
    this.side = this.horizontal ? p.strip : grid.side;
    this.step = this.list
      ? p.row - (p.compact ? 6 : 0)
      : this.horizontal
        ? p.strip + Math.min(this.gap, 12)
        : cardHeight
          ? cardHeight + this.gap
          : grid.height;
    this.capacity = this.columns * (this.masonry ? 7 : 1);
    this.unit = this.step * (this.capacity / this.columns);
    this.header = groups.length ? (this.horizontal ? 112 : 40) : 0;
    let top = this.list ? 0 : 16,
      start = 0;
    for (const [label, n] of groups.length
      ? groups
      : [["", total] as [string, number]]) {
      const body = top + this.header,
        hidden = closed.has(label),
        end = start + n;
      const bottom =
        body + (hidden ? 0 : Math.ceil(n / this.capacity) * this.unit);
      this.groups.push({
        start,
        end,
        label,
        closed: hidden,
        top,
        body,
        bottom,
      });
      top = bottom;
      start = end;
    }
    this.extent = top + (this.horizontal ? 16 : 12);
  }
  // Prefix deltas translate between estimated coordinates and measured offsets.
  at(pos: number) {
    let a = 0,
      b = this.corrections.length;
    while (a < b) {
      const m = (a + b) >>> 1;
      if (this.corrections[m].pos <= pos) a = m + 1;
      else b = m;
    }
    return pos + (a ? this.corrections[a - 1].shift : 0);
  }
  get length() {
    return this.at(this.extent);
  }
  get viewport() {
    return this.horizontal
      ? this.width
      : Math.max(1, this.height - (this.list ? 36 : 0));
  }
  get overscan() {
    return this.list
      ? this.step * 4
      : this.horizontal
        ? this.step * 2
        : Math.min(this.step, 360);
  }
  // The browser can move an uncompressed track between React commits.
  // Always refresh on the first movement, at boundaries and on scaled tracks.
  needsWindow(from: number, to: number) {
    return (
      from !== to &&
      (!from ||
        !to ||
        this.scale !== 1 ||
        Math.abs(to - from) >= this.overscan * 0.7 ||
        to + this.viewport >= this.track - 1)
    );
  }
  get track() {
    return Math.min(this.length, 32000000);
  }
  get scale() {
    return (
      Math.max(1, this.length - this.viewport) /
      Math.max(1, this.track - this.viewport)
    );
  }
  group(i: number) {
    return this.groups.find((g) => i >= g.start && i < g.end);
  }
  nearest(index: number, dir: number) {
    const i = Math.min(this.total - 1, Math.max(0, index));
    const g = this.group(i);
    if (g && !g.closed) return i;
    const active = this.groups.filter((s) => !s.closed);
    return dir > 0
      ? (active.find((s) => s.start >= i)?.start ??
          (active.at(-1)?.end ?? 0) - 1)
      : (active.filter((s) => s.end <= i).at(-1)?.end ??
          (active[0]?.start ?? -2) + 1) - 1;
  }
  private band(
    g: Section,
    row: number,
    read?: (i: number) => Asset | undefined,
  ): Band {
    const start = g.start + row * this.capacity,
      end = Math.min(g.end, start + this.capacity);
    const cells: Cell[] = [];
    if (!this.masonry) {
      for (let i = start; i < end; i++) {
        const left = this.horizontal
          ? 0
          : this.list
            ? 0
            : 20 + (i - start) * (this.side + this.gap);
        cells.push({
          index: i,
          left,
          top: 0,
          w: this.list ? this.width : this.side,
          h: this.horizontal
            ? this.side
            : this.list
              ? this.step
              : (this.cardHeight ?? this.side + this.caption),
        });
      }
      return { cells, height: this.step };
    }
    const hit = this.bands.get(start);
    if (hit) return hit;
    const lanes = Array<number>(this.columns).fill(0);
    let complete = true;
    for (let i = start; i < end; i++) {
      const a = read?.(i);
      if (!a) complete = false;
      const ratio = a?.width && a.height ? a.height / a.width : 1;
      const h =
        Math.max(34, Math.round(this.side * Math.min(4, ratio))) + this.caption;
      const col = lanes.indexOf(Math.min(...lanes));
      cells.push({
        index: i,
        top: lanes[col],
        left: 20 + col * (this.side + this.gap),
        w: this.side,
        h,
      });
      lanes[col] += h + this.gap;
    }
    const result = { cells, height: Math.max(...lanes) };
    if (complete) {
      if (this.bands.size >= 48)
        this.bands.delete(this.bands.keys().next().value!);
      this.bands.set(start, result);
    }
    return result;
  }
  offset(index: number) {
    const g = this.group(index);
    if (!g) return 0;
    if (g.closed) return this.at(g.top);
    const row = Math.floor((index - g.start) / this.capacity);
    return (
      this.at(g.body + row * this.unit) +
      (this.masonry
        ? (this.bands.get(g.start + row * this.capacity)?.cells[
            (index - g.start) % this.capacity
          ]?.top ?? 0)
        : 0)
    );
  }
  window(
    scroll: number,
    read: (i: number) => Asset | undefined,
  ): { cells: Cell[]; headers: Section[]; needed: Set<number> } {
    const cells: Cell[] = [],
      headers: Section[] = [],
      needed = new Set<number>();
    const over = this.overscan;
    const from = scroll - over,
      to = scroll + this.viewport + over;
    let changed = false;
    // Skip offscreen families without walking thousands of earlier groups.
    let first = 0,
      limit = this.groups.length;
    while (first < limit) {
      const mid = (first + limit) >>> 1;
      if (this.at(this.groups[mid].bottom) < from) first = mid + 1;
      else limit = mid;
    }
    for (let index = first; index < this.groups.length; index++) {
      const g = this.groups[index];
      if (this.at(g.top) > to) break;
      if (this.at(g.bottom) < from) continue;
      if (this.header && this.at(g.body) >= from) headers.push(g);
      if (g.closed) continue;
      const count = Math.ceil((g.end - g.start) / this.capacity);
      let lo = 0,
        hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.at(g.body + (mid + 1) * this.unit) < from) lo = mid + 1;
        else hi = mid;
      }
      for (let j = lo; j < count; j++) {
        const base = g.body + j * this.unit,
          y = this.at(base);
        if (y > to) break;
        const band = this.band(g, j, read);
        if (this.masonry && this.bands.has(g.start + j * this.capacity)) {
          const delta = band.height - this.unit;
          if ((this.estimates.get(base + this.unit) ?? 0) !== delta) {
            this.estimates.set(base + this.unit, delta);
            if (this.estimates.size > 1024)
              this.estimates.delete(this.estimates.keys().next().value!);
            changed = true;
          }
        }
        for (const c of band.cells) {
          needed.add(c.index);
          if (c.top + y + c.h < from || c.top + y > to) continue;
          cells.push(
            this.horizontal ? { ...c, left: y } : { ...c, top: y + c.top },
          );
        }
      }
    }
    if (changed) {
      let shift = 0;
      this.corrections = [...this.estimates]
        .sort(([a], [b]) => a - b)
        .map(([pos, d]) => ({ pos, shift: (shift += d) }));
      return this.window(
        Math.min(scroll, Math.max(0, this.length - this.viewport)),
        read,
      );
    }
    return { cells, headers, needed };
  }
}

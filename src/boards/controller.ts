import {
  Scene,
  uid,
  box,
  fit,
  initial,
  make,
  order,
  union,
  world,
  zoom,
  type Item,
  type Kind,
  type Point,
  type View,
  type Board,
  type Bounds,
} from "./model";
import {
  bounds,
  distance,
  gesture,
  handles,
  mid,
  snap,
  type Guide,
} from "./interaction";
import { Resources } from "./resources";
import { drawObject } from "./render";
import { Writer, type Status } from "./store";
import type { Thumbs } from "../library/resources";

type Drag = {
  start: Point;
  point: Point;
  view: View;
  mode: string;
  items: Item[];
  b: Bounds;
  handle: number;
  shift: boolean;
};
export class Controller {
  scene: Scene;
  view: View;
  save: Writer;
  media: Resources;
  canvas?: HTMLCanvasElement;
  private listener?: ResizeObserver;
  private animation = 0;
  private closed = false;
  private drag?: Drag;
  private motion?: PointerEvent;
  private pinch?: { v: View; p: Point; d: number };
  private touches = new Map<number, Point>();
  private preview = new Map<string, Item>();
  private marquee?: Bounds;
  private guides: Guide[] = [];
  private mapImage?: HTMLCanvasElement;
  private mapBounds?: Bounds;
  private mapScale = 1;
  private copied: Item[] = [];
  private stats = 0;
  width = 1;
  height = 1;
  tool: Kind | "select" | "hand" = "select";
  space = false;
  present = false;
  constructor(
    public board: Board,
    public session: number,
    cache: Thumbs,
    public ui: () => void,
    status: (s: Status, error?: string) => void,
    public error: (s: string) => void,
  ) {
    this.scene = new Scene(board.objects, board.assets);
    board.objects = [];
    board.assets = [];
    this.view = { ...initial, ...JSON.parse(board.view) };
    this.save = new Writer(session, board, this.scene, () => this.view, status);
    this.scene.error = error;
    this.scene.changed = (ids) => {
      this.mapImage = undefined;
      this.save.change(ids);
      this.draw();
      ui();
    };
    this.media = new Resources(this.scene, cache, session, this.draw);
  }
  mount(c: HTMLCanvasElement) {
    this.canvas = c;
    this.closed = false;
    const resize = () => {
      this.width = c.clientWidth;
      this.height = c.clientHeight;
      const ratio = Math.min(
        devicePixelRatio || 1,
        Math.sqrt(16777216 / (this.width * this.height)),
      );
      c.width = Math.max(1, Math.round(this.width * ratio));
      c.height = Math.max(1, Math.round(this.height * ratio));
      this.draw();
    };
    this.listener = new ResizeObserver(resize);
    this.listener.observe(c);
    resize();
    c.addEventListener("wheel", this.wheel, { passive: false });
  }
  dispose() {
    this.closed = true;
    this.listener?.disconnect();
    if (this.animation) cancelAnimationFrame(this.animation);
    this.animation = 0;
    this.media.dispose();
    this.mapImage = undefined;
    if (this.canvas) {
      this.canvas.removeEventListener("wheel", this.wheel);
      this.canvas.width = this.canvas.height = 1;
    }
  }
  draw = () => {
    if (!this.animation && !this.closed)
      this.animation = requestAnimationFrame(() => {
        const motion = this.motion;
        this.motion = undefined;
        if (motion) this.motionNow(motion);
        this.animation = 0;
        this.paint();
      });
  };
  setView(v: Partial<View>) {
    this.view = { ...this.view, ...v };
    this.draw();
    this.save.change();
  }
  fit(selection = false) {
    this.setView(
      fit(
        union(selection ? this.scene.chosen : this.scene.items.values()),
        this.width,
        this.height,
      ),
    );
    this.ui();
  }
  changeZoom(k: number) {
    this.setView(zoom(this.view, { x: 0, y: 0 }, k));
    this.ui();
  }
  point(client: Point) {
    const r = this.canvas!.getBoundingClientRect();
    return {
      x: client.x - r.left - this.width / 2,
      y: client.y - r.top - this.height / 2,
    };
  }
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.point({ x: e.clientX, y: e.clientY }),
      v = this.view;
    const f = e.deltaMode ? 16 : 1;
    if (
      e.ctrlKey ||
      e.metaKey ||
      (!e.shiftKey && !e.deltaX && Math.abs(e.deltaY) >= 80)
    )
      this.setView(
        zoom(v, p, v.k * Math.exp(-e.deltaY * f * (e.ctrlKey ? 0.008 : 0.002))),
      );
    else
      this.setView({
        x: v.x + (f * (e.shiftKey ? e.deltaY : e.deltaX)) / v.k,
        y: v.y + (e.shiftKey ? 0 : (f * e.deltaY) / v.k),
      });
  };
  private update() {
    this.draw();
    this.ui();
  }
  pick(tool: Controller["tool"]) {
    this.tool = tool;
    this.update();
  }
  insert(kind: Kind, p: Point, props: Partial<Item> = {}) {
    const a = make(kind, p, props);
    this.scene.insert([{ ...a, x: p.x - a.w / 2, y: p.y - a.h / 2 }]);
    this.pick("select");
  }
  down(e: PointerEvent) {
    if (e.button === 2) return;
    const p = this.point({ x: e.clientX, y: e.clientY }),
      start = world(this.view, p);
    this.canvas!.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, p);
    if (this.touches.size > 1) {
      this.clear();
      const [a, b] = this.touches.values();
      this.pinch = {
        v: this.view,
        p: mid(bounds(a, b)),
        d: Math.max(1, distance(a, b)),
      };
      return;
    }
    if (
      this.view.map &&
      !this.present &&
      this.mapBounds &&
      p.x > this.width / 2 - 196 &&
      p.y > this.height / 2 - 146
    ) {
      const offset = {
        x: p.x - this.width / 2 + 106,
        y: p.y - this.height / 2 + 86,
      };
      this.setView(
        world({ ...initial, ...mid(this.mapBounds), k: this.mapScale }, offset),
      );
      return;
    }
    const s = this.scene,
      shift = e.shiftKey || e.metaKey || e.ctrlKey;
    let mode = "pan",
      handle = -1;
    if (
      !this.present &&
      !this.space &&
      this.tool !== "hand" &&
      e.button !== 1
    ) {
      if (this.tool !== "select") {
        this.insert(this.tool, start);
        return;
      }
      const current = s.chosen;
      if (current.length && !current.some((a) => a.locked))
        handle = handles(union(current), this.view.k).findIndex(
          (q) => distance(start, q) * this.view.k < 10,
        );
      const item = s.hit(start, this.view.k);
      if (handle >= 0) mode = "transform";
      else if (item) {
        if (shift && s.selected.has(item.uid)) {
          s.members(item).forEach((id) => s.selected.delete(id));
          this.update();
          return;
        }
        if (!s.selected.has(item.uid)) s.select([item], shift);
        mode = "transform";
      } else {
        if (!shift) s.selected.clear();
        mode = "box";
      }
    }
    const items = s.chosen.filter((a) => !a.locked);
    this.drag = {
      mode,
      point: p,
      start,
      shift,
      items,
      handle,
      b: union(items),
      view: this.view,
    };
    this.update();
  }
  move(e: PointerEvent) {
    if (this.touches.has(e.pointerId)) {
      if (this.touches.size > 1) this.motionNow(e);
      else {
        this.motion = e;
        this.draw();
      }
    }
  }
  private motionNow(e: PointerEvent) {
    if (!this.touches.has(e.pointerId)) return;
    const p = this.point({ x: e.clientX, y: e.clientY });
    this.touches.set(e.pointerId, p);
    if (this.pinch && this.touches.size === 2) {
      const [a, b] = this.touches.values(),
        m = mid(bounds(a, b)),
        { v, p: anchor, d } = this.pinch;
      const out = zoom(v, anchor, (v.k * distance(a, b)) / d);
      this.setView({
        ...out,
        x: out.x + (anchor.x - m.x) / out.k,
        y: out.y + (anchor.y - m.y) / out.k,
      });
      return;
    }
    const g = this.drag;
    if (!g) return;
    if (g.mode === "pan") {
      this.setView({
        x: g.view.x + (g.point.x - p.x) / g.view.k,
        y: g.view.y + (g.point.y - p.y) / g.view.k,
      });
      return;
    }
    let end = world(g.view, p);
    if (g.mode === "box") {
      this.marquee = bounds(g.start, end);
      this.draw();
      return;
    }
    if (!g.items.length || (distance(g.point, p) < 2 && !this.preview.size))
      return;
    if (g.handle < 0 && g.view.snap && !e.altKey) {
      const { d, guides } = snap(
        this.scene,
        g.b,
        { x: end.x - g.start.x, y: end.y - g.start.y },
        g.view.k,
        g.view.grid,
      );
      end = { x: g.start.x + d.x, y: g.start.y + d.y };
      this.guides = guides;
    }
    const next = gesture(g.items, g.b, g.start, end, g.handle, e.shiftKey);
    this.preview = new Map(next.map((a) => [a.uid, a]));
    this.draw();
  }
  up(e: PointerEvent, cancel = false) {
    if (!cancel && this.motion?.pointerId === e.pointerId) this.motionNow(e);
    this.motion = undefined;
    if (!this.touches.delete(e.pointerId)) return;
    if (this.pinch) {
      if (this.touches.size < 2) this.pinch = undefined;
      return;
    }
    if (!cancel && this.drag) {
      if (this.preview.size) this.scene.commit([...this.preview.values()]);
      if (this.marquee)
        this.scene.select(this.scene.visible(this.marquee), this.drag.shift);
    }
    this.clear();
    this.update();
  }
  clear() {
    this.motion = undefined;
    this.drag = undefined;
    this.preview.clear();
    this.guides = [];
    this.marquee = undefined;
    this.draw();
  }
  action(mode: string) {
    const s = this.scene,
      items = s.chosen;
    if (mode === "copy" || mode === "cut") this.copied = items;
    if (mode === "delete" || mode === "cut")
      s.commit(
        [],
        items.filter((a) => !a.locked).map((a) => a.uid),
      );
    if (mode === "paste" && this.copied.length) s.paste(this.copied);
    if (mode === "duplicate") s.paste(items);
    if (mode === "all") s.select([...s.items.values()]);
    if (mode === "undo" || mode === "redo") s.undo(mode === "redo");
    this.update();
  }
  key(e: KeyboardEvent) {
    const s = this.scene,
      k = e.key.toLowerCase(),
      mod = e.ctrlKey || e.metaKey;
    if (mod && k === "v") {
      if (!this.copied.length || e.shiftKey) return;
      this.action("paste");
      e.preventDefault();
      return;
    }
    if (mod && k === "z") this.action(e.shiftKey ? "redo" : "undo");
    else if (mod && k === "y") this.action("redo");
    else if (mod && k === "g")
      s.modify({ group: e.shiftKey ? undefined : uid() });
    else if (mod && ["c", "x", "d", "a"].includes(k))
      this.action(
        (
          { c: "copy", x: "cut", d: "duplicate", a: "all" } as Record<
            string,
            string
          >
        )[k],
      );
    else if (k === "delete" || k === "backspace") this.action("delete");
    else if (k === " ") {
      this.space = true;
      this.canvas!.style.cursor = "grab";
    } else if (k === "0") this.setView({ x: 0, y: 0, k: 1 });
    else if (k === "1") this.fit();
    else if (k === "2") this.fit(true);
    else if (k === "+" || k === "=" || k === "-")
      this.changeZoom(this.view.k * (k === "-" ? 0.8 : 1.25));
    else if (k === "v" || k === "h") this.pick(k === "h" ? "hand" : "select");
    else if (k === "escape") {
      s.selected.clear();
      this.clear();
      this.pick("select");
    } else if (k.startsWith("arrow")) {
      const n = e.shiftKey ? 10 : 1;
      s.commit(
        s.chosen
          .filter((a) => !a.locked)
          .map((a) => ({
            ...a,
            x: a.x + (k === "arrowleft" ? -n : k === "arrowright" ? n : 0),
            y: a.y + (k === "arrowup" ? -n : k === "arrowdown" ? n : 0),
          })),
      );
    } else return;
    e.preventDefault();
    this.update();
  }
  snapshot() {
    const nodes = this.scene.items;
    if (!nodes.size) return "";
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const c = canvas.getContext("2d")!,
      v = fit(union(nodes.values()), 320, 200, 8);
    c.fillStyle = this.board.background;
    c.fillRect(0, 0, 320, 200);
    c.translate(160, 100);
    c.scale(v.k, v.k);
    c.translate(-v.x, -v.y);
    for (const a of [...nodes.values()].sort(order))
      drawObject(c, a, this.media.cached(a), a.w * v.k < 5);
    return canvas.toDataURL("image/jpeg", 0.7);
  }
  private minimap(c: CanvasRenderingContext2D) {
    const { width: w, height: h, view: v } = this;
    if (!this.mapImage) {
      const map = document.createElement("canvas");
      map.width = 180;
      map.height = 120;
      this.mapBounds = union(this.scene.items.values());
      const pos = fit(this.mapBounds, 180, 120, 6);
      this.mapScale = pos.k;
      const ctx = map.getContext("2d")!;
      ctx.translate(90, 60);
      ctx.scale(pos.k, pos.k);
      ctx.translate(-pos.x, -pos.y);
      for (const a of this.scene.items.values()) {
        ctx.fillStyle = a.kind === "asset" ? "#9081db" : a.fill;
        ctx.fillRect(a.x, a.y, a.w, a.h);
      }
      this.mapImage = map;
    }
    c.save();
    c.translate(w - 196, h - 146);
    c.fillStyle = "#ffffffee";
    c.fillRect(0, 0, 180, 120);
    c.drawImage(this.mapImage, 0, 0);
    c.beginPath();
    c.rect(0, 0, 180, 120);
    c.clip();
    const o = mid(this.mapBounds!),
      k = this.mapScale;
    c.strokeStyle = "#6155da";
    c.lineWidth = 2;
    c.strokeRect(
      90 + (v.x - w / 2 / v.k - o.x) * k,
      60 + (v.y - h / 2 / v.k - o.y) * k,
      (w / v.k) * k,
      (h / v.k) * k,
    );
    c.restore();
  }
  private paint() {
    const el = this.canvas;
    if (!el) return;
    const v = this.view,
      k = v.k,
      w = this.width,
      h = this.height,
      s = this.scene,
      c = el.getContext("2d", { alpha: false })!;
    c.setTransform(el.width / w, 0, 0, el.height / h, 0, 0);
    c.fillStyle = this.board.background;
    c.fillRect(0, 0, w, h);
    const range = {
      minX: v.x - w / (2 * k),
      minY: v.y - h / (2 * k),
      maxX: v.x + w / (2 * k),
      maxY: v.y + h / (2 * k),
    };
    c.save();
    c.translate(w / 2, h / 2);
    c.scale(k, k);
    c.translate(-v.x, -v.y);
    if (v.grid && !this.present) {
      let step = 24;
      while (step * k < 15) step *= 4;
      c.fillStyle = "#88849b60";
      for (
        let x = Math.ceil(range.minX / step) * step;
        x < range.maxX;
        x += step
      )
        for (
          let y = Math.ceil(range.minY / step) * step;
          y < range.maxY;
          y += step
        )
          c.fillRect(x, y, 1.45 / k, 1.45 / k);
    }
    const visible = s.visible(range).filter((a) => !this.preview.has(a.uid));
    if (this.preview.size)
      for (const a of this.preview.values()) {
        const b = box(a);
        if (
          b.maxX >= range.minX &&
          b.minX <= range.maxX &&
          b.maxY >= range.minY &&
          b.minY <= range.maxY
        )
          visible.push(a);
      }
    const count = visible.reduce((n, a) => n + Number(!!a.asset), 0);
    const ceiling =
      count <= 4 ? 1440 : count <= 30 ? 512 : count <= 80 ? 320 : 128;
    this.media.begin();
    for (const a of visible.sort(order)) {
      const tiny = Math.max(a.w, a.h) * k < 14;
      const ref = a.asset ? s.refs.get(a.asset) : undefined;
      const media = tiny
        ? undefined
        : this.media.read(
            a,
            Math.min(ceiling, Math.max(a.w, a.h) * k * devicePixelRatio),
          );
      drawObject(
        c,
        a,
        media,
        tiny,
        !ref
          ? "Missing asset"
          : ref.trashed
            ? "In Trash"
            : media || ref.preview === null
              ? ref.format
              : undefined,
      );
      if (
        !this.present &&
        !tiny &&
        (a.family === "missing" || (a.font && !media?.face))
      ) {
        c.fillStyle = "#9d4316";
        c.font = "12px system-ui";
        c.textBaseline = "bottom";
        c.fillText("Fallback font", a.x, a.y - 3 / k);
      }
      if (!this.present && a.kind === "frame") {
        c.fillStyle = "#817c92";
        c.font = "600 " + 12 / k + "px system-ui";
        c.textBaseline = "bottom";
        c.fillText(a.text || "Frame", a.x, a.y - 6 / k);
      }
    }
    this.media.end();
    if (!this.present) {
      c.lineWidth = 1.6 / k;
      c.strokeStyle = "#7261ed";
      const chosen = this.preview.size ? [...this.preview.values()] : s.chosen;
      if (chosen.length) {
        const b = union(chosen);
        c.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
        if (!chosen.some((a) => a.locked)) {
          c.beginPath();
          c.moveTo(mid(b).x, b.minY);
          c.lineTo(mid(b).x, b.minY - 30 / k);
          c.stroke();
          for (const q of handles(b, k)) {
            c.fillStyle = "white";
            c.beginPath();
            c.arc(q.x, q.y, 5 / k, 0, Math.PI * 2);
            c.fill();
            c.stroke();
          }
        }
      }
      if (this.marquee) {
        const b = this.marquee;
        c.fillStyle = "#7961ff22";
        c.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
        c.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      }
      c.strokeStyle = "#fc587f";
      for (const g of this.guides) {
        c.beginPath();
        if (g.axis === "x") {
          c.moveTo(g.v, range.minY);
          c.lineTo(g.v, range.maxY);
        } else {
          c.moveTo(range.minX, g.v);
          c.lineTo(range.maxX, g.v);
        }
        c.stroke();
      }
    }
    c.restore();
    if (!this.present && v.map && s.items.size) this.minimap(c);
    el.dataset.visible = String(visible.length);
    el.dataset.frames = String(++this.stats);
    const meter = el.parentElement?.querySelector("[data-zoom]");
    if (meter) meter.textContent = Number((k * 100).toFixed(1)) + "%";
  }
}

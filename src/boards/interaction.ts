import {
  box,
  center,
  clamp,
  rotate,
  union,
  type Bounds,
  type Point,
  type Item,
  type Scene,
} from "./model";

export const mid = (b: Bounds) => ({
  x: (b.minX + b.maxX) / 2,
  y: (b.minY + b.maxY) / 2,
});
export const bounds = (a: Point, b: Point) => ({
  minX: Math.min(a.x, b.x),
  maxX: Math.max(a.x, b.x),
  minY: Math.min(a.y, b.y),
  maxY: Math.max(a.y, b.y),
});
export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);
export function handles(b: Bounds, k: number) {
  const { x, y } = mid(b);
  return [
    { x: b.minX, y: b.minY },
    { x, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y },
    { x: b.maxX, y: b.maxY },
    { x, y: b.maxY },
    { x: b.minX, y: b.maxY },
    { x: b.minX, y },
    { x, y: b.minY - 30 / k },
  ];
}
export type Guide = { axis: "x" | "y"; v: number };
export function snap(
  scene: Scene,
  b: Bounds,
  delta: Point,
  k: number,
  grid: boolean,
) {
  const guides: Guide[] = [],
    d = { ...delta };
  const r = 7 / k;
  const near =
    scene.selected.size === scene.items.size
      ? []
      : scene.index.search({
          minX: b.minX + d.x - 100 / k,
          minY: b.minY + d.y - 100 / k,
          maxX: b.maxX + d.x + 100 / k,
          maxY: b.maxY + d.y + 100 / k,
        });
  for (const axis of ["x", "y"] as const) {
    const min = axis === "x" ? "minX" : "minY",
      max = axis === "x" ? "maxX" : "maxY";
    let best = r,
      adjust = 0,
      target = 0;
    for (const e of near) {
      if (scene.selected.has(e.node.uid)) continue;
      for (const v of [e[min], e[max], (e[min] + e[max]) / 2]) {
        for (const a of [b[min], b[max], (b[min] + b[max]) / 2]) {
          const diff = v - a - d[axis];
          if (Math.abs(diff) < best) {
            best = Math.abs(diff);
            target = v;
            adjust = diff;
          }
        }
      }
    }
    if (best < r) {
      guides.push({ axis, v: target });
      d[axis] += adjust;
    } else if (grid)
      d[axis] = Math.round((b[min] + d[axis]) / 24) * 24 - b[min];
  }
  return { d, guides };
}
export function gesture(
  items: Item[],
  b: Bounds,
  start: Point,
  end: Point,
  handle: number,
  shift = false,
) {
  const c = mid(b);
  if (handle === 8) {
    const direction = (p: Point) => Math.atan2(p.y - c.y, p.x - c.x);
    const theta = ((direction(end) - direction(start)) * 180) / Math.PI;
    const angle = shift ? Math.round(theta / 15) * 15 : theta;
    return items.map((a) => {
      const p = rotate(center(a), c, angle);
      return {
        ...a,
        x: p.x - a.w / 2,
        y: p.y - a.h / 2,
        angle: (a.angle + angle) % 360,
      };
    });
  }
  if (handle < 0)
    return items.map((a) => ({
      ...a,
      x: a.x + end.x - start.x,
      y: a.y + end.y - start.y,
    }));
  const opposite = handles(b, 1)[(handle + 4) % 8];
  const width = b.maxX - b.minX,
    height = b.maxY - b.minY;
  const side = handle === 1 || handle === 5,
    top = handle === 3 || handle === 7;
  let sx = side ? 1 : Math.abs(end.x - opposite.x) / width,
    sy = top ? 1 : Math.abs(end.y - opposite.y) / height;
  if (shift || items.some((a) => a.ratio)) {
    const f = side
      ? sy
      : top
        ? sx
        : Math.abs(sx - 1) > Math.abs(sy - 1)
          ? sx
          : sy;
    sx = sy = f;
  }
  sx = clamp(sx, 2 / width, Math.max(1, 1e6 / width));
  sy = clamp(sy, 2 / height, Math.max(1, 1e6 / height));
  return items.map((a) => ({
    ...a,
    x: opposite.x + (a.x - opposite.x) * sx,
    y: opposite.y + (a.y - opposite.y) * sy,
    w: clamp(a.w * sx, 1, 1e6),
    h: clamp(a.h * sy, 1, 1e6),
    size: a.size ? clamp(a.size * sy, 4, 4096) : undefined,
  }));
}

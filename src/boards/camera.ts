import type { View } from "./model";

// The backing store is centered in the viewport. Only composite a retained
// frame while its transformed edges still completely cover the viewport.
export function reprojection(
  base: View,
  next: View,
  width: number,
  height: number,
  pad: number,
) {
  const z = next.k / base.k;
  if (!pad || z < 0.91 || z > 1.09) return;
  const x = (base.x - next.x) * next.k,
    y = (base.y - next.y) * next.k;
  if (
    (width / 2 + pad) * z - Math.abs(x) < width / 2 + 1 ||
    (height / 2 + pad) * z - Math.abs(y) < height / 2 + 1
  )
    return;
  return { x, y, z };
}

export function surface(width: number, height: number, dpr: number) {
  const budget = 16777216;
  const ratio = Math.min(dpr, Math.sqrt(budget / (width * height)));
  // Keep the previous resolution even when there is no room for overscan.
  let pad = 72;
  while (
    pad &&
    Math.ceil((width + pad * 2) * ratio) *
      Math.ceil((height + pad * 2) * ratio) >
      budget
  )
    pad -= 8;
  return { ratio, pad };
}

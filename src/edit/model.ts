import { invoke } from "@tauri-apps/api/core";
import values from "./defaults.json";
export type Rect = [number, number, number, number];
export type Recipe = Omit<typeof values, "crop"> & { crop: Rect | null };
export const defaults: Recipe = values;
export interface History {
  past: Recipe[];
  now: Recipe;
  future: Recipe[];
  key?: string;
}
export function revise(
  h: History,
  action: "undo" | "redo" | Partial<Recipe>,
  key?: string,
): History {
  if (action === "undo")
    return !h.past.length
      ? h
      : {
          past: h.past.slice(0, -1),
          now: h.past.at(-1)!,
          future: [h.now, ...h.future],
        };
  if (action === "redo")
    return !h.future.length
      ? h
      : {
          past: [...h.past, h.now],
          now: h.future[0],
          future: h.future.slice(1),
        };
  return {
    past: key && key === h.key ? h.past : [...h.past.slice(-49), h.now],
    now: { ...h.now, ...action },
    future: [],
    key,
  };
}
export interface Frame {
  w: number;
  h: number;
  width: number;
  height: number;
  bytes: number;
  url: string;
}
let ticket = Date.now() * 100;
export const nextTicket = () => ++ticket;
export const release = (session: number, close = false) =>
  void invoke("edit_release", { session, close, ticket: nextTicket() }).catch(
    () => {},
  );
export async function textStamp(session: number, r: Recipe) {
  if (r.mark !== "text") return "";
  if (!r.text.trim()) throw Error("Enter watermark text");
  let face: FontFace | undefined;
  try {
    if (r.font) {
      const data = await invoke<ArrayBuffer>("font_bytes", {
        session,
        id: r.font,
      });
      face = await new FontFace("Stamp" + nextTicket(), data).load();
      document.fonts.add(face);
    }
    const canvas = document.createElement("canvas"),
      ctx = canvas.getContext("2d")!;
    function style() {
      ctx.font = "256px " + (face?.family ?? "sans-serif");
      ctx.letterSpacing = (r.tracking * 256) / Math.max(1, r.size) + "px";
      ctx.fillStyle = r.color;
    }
    style();
    const m = ctx.measureText(r.text),
      left = Math.ceil(Math.max(m.actualBoundingBoxLeft, 0)),
      top = Math.ceil(m.actualBoundingBoxAscent);
    const width = Math.ceil(
        Math.max(m.width, m.actualBoundingBoxRight) + left + 4,
      ),
      height = Math.ceil(top + m.actualBoundingBoxDescent + 4);
    if (width > 8192 || height > 960)
      throw Error("Shorten the watermark or reduce letter spacing");
    canvas.width = width;
    canvas.height = height;
    style();
    ctx.fillText(r.text, left + 2, top + 2);
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    if (face) document.fonts.delete(face);
  }
}
export function previewFrame(buffer: ArrayBuffer): Frame {
  const [w, h, width, height, bytes] = new Uint32Array(buffer, 0, 5);
  const url = URL.createObjectURL(new Blob([new Uint8Array(buffer, 20)]));
  return { w, h, width, height, bytes, url };
}
export function cropRect(
  start: Rect,
  handle: string,
  dx: number,
  dy: number,
  w: number,
  h: number,
  ratio: number,
): Rect {
  const [x, y, a, b] = start;
  const clamp = (n: number, max: number, min = 0) =>
    Math.max(min, Math.min(max, Math.round(n)));
  if (handle === "move")
    return [clamp(x + dx, w - a), clamp(y + dy, h - b), a, b];
  const west = handle.includes("w"),
    north = handle.includes("n");
  const maxW = west ? x + a : w - x,
    maxH = north ? y + b : h - y;
  let width = clamp(a + (west ? -dx : dx), maxW, 1),
    height = clamp(b + (north ? -dy : dy), maxH, 1);
  if (ratio > 0) {
    width = clamp(Math.min(width, maxH * ratio), maxW, 1);
    height = clamp(width / ratio, maxH, 1);
  }
  return [west ? x + a - width : x, north ? y + b - height : y, width, height];
}

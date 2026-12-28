import { invoke } from "@tauri-apps/api/core";
import type { Thumbs } from "../library/resources";
import {
  box,
  center,
  order,
  rad,
  union,
  type Bounds,
  type Item,
  type Scene,
} from "./model";
import { Resources } from "./resources";

type Ctx = CanvasRenderingContext2D;
export type Media = { image?: HTMLImageElement; face?: { family: string } };
function path(c: Ctx, a: Item) {
  c.beginPath();
  if (a.kind === "ellipse")
    c.ellipse(a.w / 2, a.h / 2, a.w / 2, a.h / 2, 0, 0, Math.PI * 2);
  else if (a.radius && typeof c.roundRect === "function")
    c.roundRect(0, 0, a.w, a.h, Math.min(a.radius, a.w / 2, a.h / 2));
  else c.rect(0, 0, a.w, a.h);
}
// Items are immutable. Reuse line breaks during navigation, invalidating on
// font load, edits, and resize. Weak keys let history eviction free the text.
const layout = new WeakMap<Item, { font: string; lines: string[] }>();
function text(c: Ctx, a: Item, font: string) {
  const pad = a.kind === "note" ? 16 : 6,
    size = a.size || 24;
  c.font =
    (a.italic ? "italic " : "") + (a.weight || 400) + " " + size + "px " + font;
  c.textAlign = a.align || "left";
  c.textBaseline = "top";
  c.fillStyle = a.ink;
  if ("letterSpacing" in c) c.letterSpacing = (a.tracking || 0) + "px";
  const width = Math.max(1, a.w - pad * 2),
    x = a.align === "center" ? a.w / 2 : a.align === "right" ? a.w - pad : pad;
  let y = pad;
  const cached = layout.get(a);
  const lines: string[] = cached?.font === font ? cached.lines : [];
  function draw(line: string) {
    if (cached?.font !== font) lines.push(line);
    c.fillText(line, x, y, width);
    if (a.underline) {
      const len = Math.min(width, c.measureText(line).width);
      c.fillRect(
        x - (a.align === "center" ? len / 2 : a.align === "right" ? len : 0),
        y + size,
        len,
        Math.max(1, size / 20),
      );
    }
    y += size * (a.leading || 1.25);
  }
  if (cached?.font === font) {
    for (const line of cached.lines) draw(line);
    return;
  }
  layout.set(a, { font, lines });
  for (const paragraph of (a.text || "").split("\n")) {
    if (y > a.h) return;
    let line = "";
    for (const word of paragraph.split(/(\s+)/)) {
      if (y > a.h) return;
      if (line && c.measureText(line + word).width > width) {
        draw(line.trimEnd());
        line = "";
      }
      if (c.measureText(word).width > width) {
        for (const ch of word) {
          if (y > a.h) return;
          if (line && c.measureText(line + ch).width > width) {
            draw(line);
            line = "";
          }
          line += ch;
        }
      } else line += word;
    }
    draw(line);
  }
}
export function drawObject(
  c: Ctx,
  a: Item,
  media?: Media,
  small = false,
  label?: string,
) {
  const { w, h } = a,
    { x, y } = center(a);
  c.save();
  c.globalAlpha = a.opacity;
  if (a.angle) {
    c.translate(x, y);
    c.rotate(rad(a.angle));
    c.translate(-w / 2, -h / 2);
  } else c.translate(a.x, a.y);
  c.fillStyle = a.fill;
  c.strokeStyle = a.stroke || a.ink;
  c.lineWidth = a.line || 1;
  if (a.kind === "line" || a.kind === "arrow") {
    c.beginPath();
    c.moveTo(0, h / 2);
    c.lineTo(w, h / 2);
    if (a.kind === "arrow") {
      const head = Math.min(w * 0.35, h / 2);
      c.lineTo(w - head, h / 2 - head);
      c.moveTo(w, h / 2);
      c.lineTo(w - head, h / 2 + head);
    }
    c.stroke();
  } else {
    path(c, a);
    c.fill();
    if (a.line) c.stroke();
    if (!["ellipse", "rect", "frame"].includes(a.kind)) c.clip();
    if (a.kind === "palette") {
      const colors = a.colors || [];
      colors.forEach((color, i) => {
        c.fillStyle = color;
        c.fillRect((i * w) / colors.length, 0, w / colors.length + 0.03, h);
      });
    } else if (a.kind === "asset") {
      const img = media?.image;
      if (img) {
        const f = Math.min(w / img.naturalWidth, h / img.naturalHeight);
        const iw = img.naturalWidth * f,
          ih = img.naturalHeight * f;
        c.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih);
      } else if (!small) {
        c.fillStyle = "#544f65";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.font = "600 15px system-ui";
        c.fillText(label || "Loading…", w / 2, h / 2 - 10, w * 0.86);
        c.font = "12px system-ui";
        c.fillText(a.text || "", w / 2, h / 2 + 12, w * 0.9);
      }
    } else if (!small && (a.kind === "text" || a.kind === "note"))
      text(c, a, media?.face?.family || a.family || "sans-serif");
  }
  c.restore();
}
export function dimensions(area: Bounds, scale: number) {
  const width = Math.ceil((area.maxX - area.minX) * scale),
    height = Math.ceil((area.maxY - area.minY) * scale);
  if (
    !Number.isFinite(width * height) ||
    width < 1 ||
    height < 1 ||
    width > 8192 ||
    height > 8192 ||
    width * height > 16777216
  )
    throw Error("Reduce export size to 16 MP and 8,192 pixels per edge.");
  return { width, height };
}
export function exportPlan(scene: Scene, scope: string) {
  const frame = scene.chosen.find((a) => a.kind === "frame");
  const nodes =
    scope === "selection"
      ? [...scene.chosen].sort(order)
      : scope === "frame" && frame
        ? scene.visible(box(frame))
        : scene.ordered;
  if (!nodes.length || (scope === "frame" && !frame))
    throw Error("Choose board content first.");
  const b =
    scope === "frame" && frame ? box({ ...frame, angle: 0 }) : union(nodes);
  if (scope !== "frame") {
    const pad = Math.max(0, ...nodes.map((a) => a.line || 0)) / 2;
    b.minX -= pad;
    b.maxX += pad;
    b.minY -= pad;
    b.maxY += pad;
  }
  return {
    nodes,
    bounds: b,
    frame: scope === "frame" ? frame : undefined,
  };
}
export async function publish(
  scene: Scene,
  session: number,
  cache: Thumbs,
  scope: string,
  format: string,
  scale: number,
  bg: string,
  signal: AbortSignal,
  screen?: Resources,
) {
  const { nodes, bounds: b, frame } = exportPlan(scene, scope);
  const { width, height } = dimensions(b, scale);
  if (signal.aborted) return false;
  const canvas = document.createElement("canvas");

  const assets =
    screen?.exportSession() ?? new Resources(scene, cache, session, () => {});
  const cancel = () => assets.dispose();
  signal.addEventListener("abort", cancel);
  try {
    canvas.width = width;
    canvas.height = height;
    const c = canvas.getContext("2d")!;
    if (bg !== "transparent") {
      c.fillStyle = bg;
      c.fillRect(0, 0, width, height);
    }
    c.imageSmoothingQuality = "high";
    c.scale(scale, scale);
    c.translate(-b.minX, -b.minY);
    if (frame?.angle) {
      const o = center(frame);
      c.translate(o.x, o.y);
      c.rotate(-rad(frame.angle));
      c.translate(-o.x, -o.y);
    }
    let n = 0,
      last = performance.now();
    for (const a of nodes) {
      if (signal.aborted) return false;
      if (
        (a.kind === "asset" &&
          (!a.asset || scene.refs.get(a.asset)?.trashed)) ||
        (a.font && scene.refs.get(a.font)?.trashed) ||
        a.family === "missing"
      )
        throw Error("Replace missing or trashed media before exporting.");
      const media = a.asset || a.font ? await assets.exact(a) : undefined;
      if (signal.aborted) return false;
      if (a.font && !media?.face)
        throw Error("Font unavailable. Choose another font.");
      drawObject(
        c,
        a,
        media,
        false,
        a.asset ? scene.refs.get(a.asset)?.format : undefined,
      );
      if ((++n % 16 === 0 || media) && performance.now() - last >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(
        resolve,
        format === "png" ? "image/png" : "image/jpeg",
        0.96,
      ),
    );
    // Release the backing store and export-only leases before encoding IPC
    // or awaiting a potentially long native save dialog.
    canvas.width = canvas.height = 1;
    assets.dispose();
    if (signal.aborted) return false;
    if (!blob || blob.size > 24 * 1048576)
      throw Error("Output exceeds 24 MiB. Reduce scale.");
    const image = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
    if (signal.aborted) return false;
    return await invoke<boolean>("board_export", { session, format, image });
  } catch (e) {
    if (signal.aborted) return false;
    throw e;
  } finally {
    signal.removeEventListener("abort", cancel);
    assets.dispose();
    canvas.width = canvas.height = 1;
  }
}

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useState, useLayoutEffect } from "react";
import { Lru, type Thumbs } from "../library/resources";
import type { Asset } from "../library/types";

export const imageType = (a: Asset) =>
  /^(JPE?G|PNG|WEBP|GIF|BMP|TIFF?|SVG|ICO|AVIF|HEIC|HEIF)$/.test(a.format);
export const kind = (a: Asset) =>
  imageType(a)
    ? "image"
    : a.format === "PDF"
      ? "pdf"
      : /^(MP4|MOV|WEBM|MKV|AVI|MP3|WAV|FLAC|AAC|OGG|M4A)$/.test(a.format)
        ? "media"
        : "other";
export type Source = {
  token: string;
  mime: string;
  stamp: string;
  bytes: number;
  codec: string;
  url: string;
};
export function useSource(session: number, a: Asset) {
  const [leaseState, update] = useState<{
    session: number;
    id: number;
    source: Source | null;
  }>();
  useLayoutEffect(() => {
    const set = (source: Source | null) =>
      update({ session, id: a.id, source });
    if (kind(a) === "other") {
      set(null);
      return;
    }
    let alive = true;
    let lease: Source | undefined;
    const release = (s: Source) => {
      if (s.token)
        void invoke("preview_close", { token: s.token }).catch(() => {});
    };
    invoke<Source>("preview_open", { session, id: a.id })
      .then((s) => {
        if (!s) throw Error();
        if (!alive) {
          release(s);
          return;
        }
        lease = s;
        set({ ...s, url: s.url || convertFileSrc(s.token, "dam") });
      })
      .catch(() => {
        if (alive) set(null);
      });
    return () => {
      alive = false;
      if (lease) release(lease);
    };
  }, [session, a.id]);
  return leaseState?.session === session && leaseState.id === a.id
    ? leaseState.source
    : undefined;
}

type Frame = { blob: Blob; ms: number };
export function unpack(data: ArrayBuffer, type: string): Frame[] {
  if (type !== "application/x-dam-frames")
    return [{ blob: new Blob([data], { type }), ms: 0 }];
  const view = new DataView(data),
    frames: Frame[] = [];
  for (let i = 0; i < data.byteLength; ) {
    const n = view.getUint32(i, true),
      ms = view.getUint32(i + 4, true);
    if (!n || n > data.byteLength - i - 8 || frames.length >= 241)
      throw Error("Invalid animation");
    frames.push({
      blob: new Blob([new Uint8Array(data, i + 8, n)], { type: "image/png" }),
      ms,
    });
    i += 8 + n;
  }
  return frames;
}
export class Frames {
  cache: Lru<string, Frame[]>;
  active = new Map<
    string,
    { request: Promise<Frame[]>; abort: AbortController; refs: number }
  >();
  constructor(limit: number) {
    this.cache = new Lru(limit, (frames) =>
      Math.max(
        65536,
        frames.reduce((n, f) => n + f.blob.size, 0),
      ),
    );
  }
  fetch(key: string, url: string) {
    const hit = this.cache.get(key);
    if (hit) return { request: Promise.resolve(hit), release: () => {} };
    let job = this.active.get(key);
    if (!job) {
      const abort = new AbortController();
      const request = fetch(url, { signal: abort.signal })
        .then(async (res) => {
          if (!res.ok) throw Error();
          if (abort.signal.aborted) return [];
          const bytes = await res.arrayBuffer();
          if (abort.signal.aborted) return [];
          const frames = unpack(
            bytes,
            res.headers.get("Content-Type")?.split(";")[0] || "image/jpeg",
          );
          if (!abort.signal.aborted) this.cache.set(key, frames);
          return frames;
        })
        .finally(() => {
          if (this.active.get(key)?.abort === abort) this.active.delete(key);
        });
      job = { request, abort, refs: 0 };
      this.active.set(key, job);
    }
    const current = job;
    current.refs++;
    return {
      request: current.request,
      release: () => {
        if (!--current.refs && this.active.get(key) === current) {
          current.abort.abort();
          this.active.delete(key);
        }
      },
    };
  }
  clear() {
    for (const job of this.active.values()) job.abort.abort();
    this.active.clear();
    this.cache.clear();
  }
}

export const budget = () =>
  [32, 64, 128].find((n) => n === Number(localStorage.getItem("previewMB"))) ??
  64;
export function tier(edge: number, mb: number, pair: boolean) {
  const max =
    (pair ? mb / 2 : mb) <= 16
      ? 1536
      : (pair ? mb / 2 : mb) <= 32
        ? 2048
        : mb >= 128 && !pair
          ? 4096
          : 3072;
  return Math.min(max, [768, 1536, 2048, 3072].find((n) => edge <= n) ?? 4096);
}
export type Pose = {
  scale: number;
  x: number;
  y: number;
  angle: number;
  fx: number;
  fy: number;
  fit: "window" | "width" | "actual";
};
export const home: Pose = {
  scale: 1,
  x: 0,
  y: 0,
  angle: 0,
  fx: 1,
  fy: 1,
  fit: "window",
};
export function zoom(p: Pose, factor: number, x = 0, y = 0) {
  const scale = Math.min(64, Math.max(0.02, p.scale * factor));
  return {
    ...p,
    scale,
    x: x + ((p.x - x) * scale) / p.scale,
    y: y + ((p.y - y) * scale) / p.scale,
  };
}

// Keep only encoded blobs briefly across repeated Space presses. A library
// switch or a thumbnail cache reset cannot revive another library's entries.
const pools = new WeakMap<
  Thumbs,
  { mb: number; pool: Frames; timer: number; detach: () => void }
>();
export function sharedFrames(owner: Thumbs, mb: number) {
  let entry = pools.get(owner);
  if (!entry || entry.mb !== mb) {
    if (entry) {
      clearTimeout(entry.timer);
      entry.detach();
      entry.pool.clear();
    }
    const pool = new Frames((mb * 1024 * 1024) / 4);
    entry = {
      pool,
      mb,
      timer: 0,
      detach: owner.onDispose(() => {
        clearTimeout(entry!.timer);
        pool.clear();
        pools.delete(owner);
      }),
    };
    pools.set(owner, entry);
  }
  clearTimeout(entry.timer);
  return entry.pool;
}
export function retire(owner: Thumbs, pool: Frames) {
  const entry = pools.get(owner);
  if (entry?.pool === pool)
    entry.timer = window.setTimeout(() => pool.clear(), 12000);
}

// One URL per displayed frame for the active sequence. Pausing, changing
// speed or moving focus between comparisons must not re-register all blobs.
export function frameURLs(frames: Frame[]) {
  const urls: string[] = [];
  return {
    at(index: number) {
      return (urls[index] ??= URL.createObjectURL(frames[index].blob));
    },
    dispose() {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.length = 0;
    },
  };
}

import { pool } from "../fonts/resources";
import { Lru, type Thumbs } from "../library/resources";
import type { Item, Scene } from "./model";

type Loaded = {
  image?: HTMLImageElement;
  face?: { family: string };
  release?: () => void;
  bytes: number;
};
export const tier = (edge: number) =>
  edge <= 128 ? 128 : edge <= 320 ? 320 : edge <= 512 ? 512 : 1440;
export class Resources {
  private cache = new Lru<string, Loaded>(
    48 << 20,
    (v) => v.bytes,
    (v) => {
      v.release?.();
      if (v.image) v.image.removeAttribute("src");
    },
  );
  private live = new Map<string, () => void>();
  private wanted = new Set<string>();
  private closed = false;
  private decoding = 0;
  private requests = new Map<string, () => void>();
  constructor(
    private scene: Scene,
    private thumbs: Thumbs,
    private session: number,
    private draw: () => void,
  ) {}
  private budget = 0;
  cached(a: Item) {
    for (const tier of [320, 512, 128, 1440]) {
      const result = this.cache.peek(this.key(a, tier));
      if (result) return result;
    }
  }
  begin() {
    this.budget = 42 << 20;
    this.wanted.clear();
    this.requests.clear();
  }
  end() {
    for (const [k, cancel] of this.live) if (!this.wanted.has(k)) cancel();
    for (const start of this.requests.values()) {
      if (this.decoding >= 5) break;
      start();
    }
  }
  private key(a: Item, edge: number) {
    const src = a.asset == null ? undefined : this.scene.refs.get(a.asset);
    if (
      a.font &&
      this.scene.refs.has(a.font) &&
      !this.scene.refs.get(a.font)?.trashed
    )
      return "f:" + a.font;
    if (!src || src.trashed || src.preview == null) return "";
    return src.preview + ":" + tier(edge);
  }
  read(a: Item, edge: number) {
    const key = this.key(a, edge);
    if (!key) return;
    const value = this.cache.get(key);
    if (!this.wanted.has(key)) {
      const cost = value?.bytes ?? (a.font ? 4 << 20 : 4 * tier(edge) ** 2);
      if (this.budget < cost) return this.cached(a);
      this.budget -= cost;
      this.wanted.add(key);
    }
    if (value) return value;
    if (this.live.has(key)) return this.cached(a);
    this.requests.set(key, () => {
      void this.load(key).then(this.draw);
    });
    if (a.asset) {
      const preview = this.scene.refs.get(a.asset)?.preview;
      for (const n of [320, 512, 128, 1440]) {
        const fallback = this.cache.peek(preview + ":" + n);
        if (fallback?.image) return fallback;
      }
    }
  }
  async exact(a: Item) {
    const key = this.key(a, 1440);
    if (!key) return;
    const loaded = this.cache.get(key) ?? (await this.load(key));
    if (!loaded?.image && !loaded?.face)
      throw Error(
        "Media unavailable. Check " + (a.text || "the selected item"),
      );
    return loaded;
  }
  private load(key: string): Promise<Loaded | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    this.decoding++;
    return new Promise((resolve) => {
      let stopped = false,
        release: (() => void) | undefined,
        stop: (() => void) | undefined;
      const done = (value?: Loaded) => {
        if (stopped) return;
        stopped = true;
        this.live.delete(key);
        release?.();
        this.decoding--;
        if (value && !this.closed) {
          this.cache.set(key, value);
        }
        resolve(value);
      };
      this.live.set(key, () => {
        stop?.();
        done();
      });
      const [src, n] = key.split(":");
      const failed = () => done({ bytes: 4096 });
      if (src === "f") {
        const unsubscribe = pool(this.thumbs, this.session).subscribe(
          Number(n),
          3,
          (state) => {
            queueMicrotask(() => {
              if (stopped) return;
              if (state.error) {
                unsubscribe();
                failed();
              } else if (state.family)
                done({
                  face: { family: state.family },
                  bytes: 4 << 20,
                  release: unsubscribe,
                });
            });
          },
        );
        stop = unsubscribe;
      } else {
        stop = this.thumbs.load(Number(src), Number(n), 3, (data) => {
          if (stopped) return;
          if (!data) return failed();
          const img = new Image();
          release = () => data.release();
          img.onload = () => {
            img.onload = img.onerror = null;
            done({
              image: img,
              bytes: Math.max(16384, 4 * img.naturalWidth * img.naturalHeight),
            });
          };
          img.onerror = failed;
          img.src = data.acquire();
        });
      }
    });
  }
  dispose() {
    this.closed = true;
    for (const cancel of this.live.values()) cancel();
    this.cache.clear();
    this.requests.clear();
    this.wanted.clear();
  }
}

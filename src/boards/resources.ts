import { pool } from "../fonts/resources";
import { Lru, type Thumbs } from "../library/resources";
import type { Item, Scene } from "./model";

// Clearing src creates broken-image shadow DOM. Blink can retain detached
// elements through its viewport listener for the document lifetime. Replace
// the decoded surface with one shared, valid local pixel instead.
function retire(img: HTMLImageElement) {
  img.onload = img.onerror = null;
  img.src =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
}
type Loaded = {
  key?: string;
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
      if (v.key) this.large.delete(v.key);
      v.release?.();
      if (v.image) retire(v.image);
    },
  );
  private live = new Map<string, () => void>();
  private wanted = new Set<string>();
  private closed = false;
  private decoding = 0;
  private requests = new Set<string>();
  private large = new Set<string>();
  private exporting = false;

  private detach?: () => void;
  private parent?: Resources;
  constructor(
    private scene: Scene,
    private thumbs: Thumbs,
    private session: number,
    private draw: () => void,
  ) {
    this.detach = thumbs.onDispose?.(() => this.dispose());
  }
  // Borrow the screen's best tier when possible. Never give export a second
  // full-sized budget, or let background preview decodes compete with it.
  exportSession() {
    if (this.closed || this.exporting) throw Error("Board unavailable");
    this.exporting = true;
    for (const stop of this.live.values()) stop();
    this.cache.resize(32 << 20);
    const temp = new Resources(this.scene, this.thumbs, this.session, () => {});
    temp.parent = this;
    temp.cache.resize(16 << 20);
    return temp;
  }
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
    if (this.closed || this.exporting) return;
    for (const key of this.large)
      if (!this.wanted.has(key)) this.cache.delete(key);
    this.pump();
  }
  private pump() {
    // Drain a small window without needing a full scene redraw to
    // discover the next five keys. begin() replaces obsolete requests.
    while (
      !this.closed &&
      !this.exporting &&
      this.decoding < 5 &&
      this.requests.size
    ) {
      const key = this.requests.values().next().value!;
      this.requests.delete(key);
      void this.load(key).then((value) => {
        if (!value || this.closed || this.exporting) return;
        this.pump();
        this.draw();
      });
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
    if ((!a.asset && !a.font) || this.closed) return;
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
    if (this.requests.size < 48) this.requests.add(key);
    if (a.asset) {
      const preview = this.scene.refs.get(a.asset)?.preview;
      for (const n of [320, 512, 128, 1440]) {
        const fallback = this.cache.peek(preview + ":" + n);
        if (fallback?.image) {
          if (fallback.key) this.wanted.add(fallback.key);
          return fallback;
        }
      }
    }
  }
  async exact(a: Item) {
    const key = this.key(a, 1440);
    if (!key) return;
    const borrowed = this.parent?.cache.peek(key);
    const loaded =
      borrowed?.image || borrowed?.face
        ? borrowed
        : (this.cache.get(key) ?? (await this.load(key)));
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
        cancelImage: (() => void) | undefined,
        stop: (() => void) | undefined;
      const done = (value?: Loaded) => {
        if (stopped) return;
        stopped = true;
        this.live.delete(key);
        release?.();
        this.decoding--;
        if (value && !this.closed) {
          if (value.face || (value.image && key.endsWith(":1440"))) {
            value.key = key;
            this.large.add(key);
          }
          this.cache.set(key, value);
        }
        resolve(value);
      };
      this.live.set(key, () => {
        stop?.();
        cancelImage?.();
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
          cancelImage = () => retire(img);
          release = () => data.release();
          img.onload = () => {
            img.onload = img.onerror = null;
            done({
              image: img,
              bytes: Math.max(16384, 4 * img.naturalWidth * img.naturalHeight),
            });
          };
          img.onerror = () => {
            retire(img);
            failed();
          };
          img.src = data.acquire();
        });
      }
    });
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.detach?.();
    this.detach = undefined;

    if (this.parent) {
      const p = this.parent;
      p.exporting = false;
      p.cache.resize(48 << 20);
      if (!p.closed) p.draw();
      this.parent = undefined;
    }
    for (const cancel of this.live.values()) cancel();
    this.cache.clear();
    this.requests.clear();
    this.wanted.clear();
  }
}

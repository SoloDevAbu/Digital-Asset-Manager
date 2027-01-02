import { invoke } from "@tauri-apps/api/core";
import type { Page, Query } from "./types";

export class Lru<K, V> {
  private values = new Map<K, V>();
  private weight = 0;
  constructor(
    private limit: number,
    private cost: (v: V) => number = () => 1,
    private release?: (v: V) => void,
  ) {}
  peek(key: K) {
    return this.values.get(key);
  }
  get(key: K) {
    const value = this.values.get(key);
    if (value !== undefined) {
      this.values.delete(key);
      this.values.set(key, value);
    }
    return value;
  }
  delete(key: K) {
    const value = this.values.get(key);
    if (value !== undefined) {
      this.values.delete(key);
      this.weight -= this.cost(value);
      this.release?.(value);
    }
  }
  resize(bytes: number) {
    this.limit = bytes;
    while (this.weight > bytes && this.values.size)
      this.delete(this.values.keys().next().value!);
  }
  set(key: K, value: V) {
    const old = this.values.get(key);
    if (old !== undefined) {
      this.weight -= this.cost(old);
      this.release?.(old);
      this.values.delete(key);
    }
    this.values.set(key, value);
    this.weight += this.cost(value);
    while (this.weight > this.limit && this.values.size) {
      const [first, item] = this.values.entries().next().value!;
      this.values.delete(first);
      this.release?.(item);
      this.weight -= this.cost(item);
    }
  }
  entries() {
    return this.values.values();
  }
  clear() {
    if (this.release) this.values.forEach(this.release);
    this.values.clear();
    this.weight = 0;
  }
}
export const PAGE = 80;
// An instrumented WebView may sample phase boundaries without retaining
// performance entries, query text or catalog data in normal sessions.
export function tracePage(stage: string) {
  (window as Window & { __pageStage?: (name: string) => void }).__pageStage?.(
    stage,
  );
}
let serial = 0;
export class Pages {
  static begin(session: number, query: Query) {
    const pages = new Pages(session, query);
    // Grid joins this request, or retries a failed read through its normal
    // error path. No speculative search on individual keystrokes.
    void pages.read(0).catch(() => {});
    return pages;
  }
  matches(session: number, query: Query) {
    return (
      this.session === session &&
      JSON.stringify(this.query) === JSON.stringify(query)
    );
  }
  cache = new Lru<number, Page>(12);
  private fresh = new WeakSet<Page>();
  pinned?: number;
  private count?: number;
  private listeners = new Set<() => void>();
  subscribeCount = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  readCount = () => this.count;
  publishCount(n: number) {
    if (this.count === n) return;
    this.count = n;
    this.listeners.forEach((fn) => fn());
  }
  revision = 0;
  total = 0;
  groups: [string, number][] = [];
  requests = 0;
  item = (index: number) =>
    this.cache.peek(Math.floor(index / PAGE))?.items[index % PAGE];
  patch(
    id: number,
    changes: Partial<import("./types").Asset>,
    revision: number,
  ) {
    this.revision = revision;
    for (const page of this.cache.entries()) {
      page.revision = revision;
      const i = page.items.findIndex((x) => x.id === id);
      if (i >= 0) page.items[i] = { ...page.items[i], ...changes };
    }
  }
  // A prepended page may reach the cache before React commits its tiles.
  // Use the page attached to the click, including its original revision.
  pinRendered(index: number, page: Page) {
    const q = this.query;
    if (
      q.scope !== "all" ||
      q.order !== "added" ||
      q.direction !== "desc" ||
      q.group ||
      q.text ||
      q.format ||
      q.rules ||
      this.pinned !== undefined
    )
      return false;
    this.pinned = page.total;
    if (this.total === page.total && this.cache.peek(index) === page)
      return false;
    this.cache.clear();
    this.fresh = new WeakSet([page]);
    this.cache.set(index, page);
    this.revision = page.revision;
    this.total = page.total;
    this.publishCount(page.total);
    return true;
  }
  invalidate() {
    this.pinned = undefined;
    this.fresh = new WeakSet<Page>();
  }
  constructor(
    public session: number,
    public query: Query,
  ) {}
  isFresh(index: number) {
    const page = this.cache.get(index);
    return !!page && this.fresh.has(page);
  }
  private reading?: {
    index: number;
    serial: number;
    generation: WeakSet<Page>;
    promise: Promise<Page>;
  };
  async read(index: number): Promise<Page> {
    const pending = this.reading;
    if (
      pending &&
      pending.serial === serial &&
      pending.generation === this.fresh &&
      pending.index === index
    )
      return pending.promise;
    const promise = this.fetchPage(index);
    this.reading = { index, serial, generation: this.fresh, promise };
    try {
      return await promise;
    } finally {
      if (this.reading?.promise === promise) this.reading = undefined;
    }
  }
  private async fetchPage(index: number): Promise<Page> {
    const cached = this.cache.get(index);
    if (cached && this.fresh.has(cached)) return cached;
    const generation = this.fresh;
    this.requests++;
    const request = ++serial;
    const snapshot = this.pinned;
    if (!index) tracePage("invoke");
    const result = await invoke<Page>("page", {
      session: this.session,
      query: this.query,
      request,
      snapshot,
      start: index * PAGE,
      limit: PAGE,
    });
    if (request === serial && generation === this.fresh) {
      if (!index) tracePage("response");
      // A selection can pin the visible rows while an import refresh is in
      // flight. Never publish the prepended rows under the selected indices.
      if (
        snapshot === undefined &&
        this.pinned !== undefined &&
        result.total > this.pinned
      )
        return this.fetchPage(index);
      this.revision = result.revision;
      this.total = result.total;
      this.publishCount(result.total);
      if (!index) this.groups = result.groups ?? [];
      this.cache.set(index, result);
      generation.add(result);
    }
    return result;
  }
}

// Cache encoded bytes independently of WebView resources. A mounted tile
// owns a lease. Preload alone never creates a URL or a decoded surface.
class CachedImage {
  private url?: string;
  private leases = 0;
  constructor(
    private bytes: ArrayBuffer | undefined,
    readonly edge: number,
  ) {}
  // A tiny encoded string fits within the original minimum entry charge.
  // Keep the weight stable even after surrendering its input ArrayBuffer.
  get charge() {
    return Math.max(
      this.bytes?.byteLength ?? 0,
      this.edge > 512 ? 3 * 1048576 : 65536,
    );
  }
  get inline() {
    return !this.bytes ? this.url : undefined;
  }
  acquire() {
    if (!this.url) {
      const buffer = this.bytes!;
      const bytes = new Uint8Array(buffer) as Uint8Array & {
        toBase64?: () => string;
      };
      const type = bytes[0] === 137 ? "image/png" : "image/jpeg";
      // Small previews can skip WebKit's per-Blob registration and IPC.
      // Bound string expansion and fall back on older desktop WebViews.
      this.url =
        bytes.byteLength <= 32 * 1024 && bytes.toBase64
          ? `data:${type};base64,${bytes.toBase64()}`
          : URL.createObjectURL(new Blob([buffer], { type }));
      if (bytes.byteLength <= 16 * 1024 && this.url.startsWith("data:"))
        this.bytes = undefined;
    }
    this.leases++;
    return this.url;
  }
  release() {
    if (--this.leases === 0 && this.url) {
      if (this.url.startsWith("blob:")) URL.revokeObjectURL(this.url);
      else if (!this.bytes) return;
      this.url = undefined;
    }
  }
}

type Task = {
  key: number;
  edge: number;
  priority: number;
  listeners: Set<(data: CachedImage | null) => void>;
};
export class Thumbs {
  private cache: Lru<string, CachedImage>;
  private queue = new Map<string, Task>();
  private active = new Set<string>();
  hits = 0;
  requests = 0;
  private scheduled = false;
  private closed = false;
  private listeners = new Set<() => void>();
  constructor(
    private session: number,
    private workers: number,
    private disk: number,
    memory: number,
  ) {
    this.cache = new Lru(memory * 1048576, (item) => item.charge);
  }
  // Inline URLs are immutable. Blob URLs must still acquire a lease
  // before use, so never expose those during a speculative render.
  inline(key: number, edge: number) {
    return this.cache.peek(key + ":" + edge)?.inline;
  }
  subscribe = (cb: () => void) => {
    if (this.closed) return () => {};
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  pending = () => this.queue.size;
  private frame = 0;
  private resume?: ReturnType<typeof setTimeout>;
  // While moving, reserve one worker for newly visible rows. Keep the
  // other slots available for prefetch, and restore the full pool at rest.
  scrolling() {
    if (this.closed) return;
    clearTimeout(this.resume);
    this.resume = setTimeout(() => {
      this.resume = undefined;
      this.pump();
    }, 80);
  }
  private notify() {
    if (!this.frame && this.listeners.size) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.listeners.forEach((fn) => fn());
      });
    }
  }
  private cleanup = new Set<() => void>();
  onDispose(fn: () => void) {
    if (this.closed) {
      // A lazy module may finish initializing after its library has closed.
      // Let constructors finish assigning their disposer before invoking it.
      queueMicrotask(fn);
      return () => false;
    }
    this.cleanup.add(fn);
    return () => this.cleanup.delete(fn);
  }
  dispose() {
    if (this.frame) cancelAnimationFrame(this.frame);
    clearTimeout(this.resume);
    this.closed = true;
    this.cleanup.forEach((fn) => fn());
    this.cleanup.clear();
    this.listeners.clear();
    this.cache.clear();
    // In-flight IPC owns the Task until it settles. Break references to
    // unmounted consumers immediately, including canceled prefetch leases.
    for (const task of this.queue.values()) task.listeners.clear();
    this.queue.clear();
  }
  promote(key: number, edge: number, priority: number) {
    const entry = this.queue.get(key + ":" + edge);
    if (entry && entry.priority < priority) {
      entry.priority = priority;
      this.pump();
    }
  }
  load(
    key: number,
    edge: number,
    priority: number,
    cb: (data: CachedImage | null) => void,
  ) {
    if (this.closed) {
      cb(null);
      return;
    }
    const id = key + ":" + edge;
    const hit = this.cache.get(id);
    if (hit) {
      this.hits++;
      cb(hit);
      return;
    }
    let task = this.queue.get(id);
    if (!task) {
      if (this.queue.size >= 256) {
        cb(null);
        return;
      }
      task = { key, edge, priority, listeners: new Set() };
      this.queue.set(id, task);
    }
    task.priority = Math.max(priority, task.priority);
    task.listeners.add(cb);
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        this.pump();
      });
    }
    return () => {
      task.listeners.delete(cb);
      if (
        !this.closed &&
        !task.listeners.size &&
        !this.active.has(id) &&
        this.queue.get(id) === task
      ) {
        this.queue.delete(id);
        this.notify();
      }
    };
  }
  private pump() {
    if (this.closed) return;
    this.notify();
    while (this.active.size < this.workers) {
      let best: string | undefined;
      for (const [id, t] of this.queue) {
        if (
          !this.active.has(id) &&
          (!best || t.priority > this.queue.get(best)!.priority)
        )
          best = id;
      }
      if (!best) break;
      if (
        this.resume &&
        this.active.size === this.workers - 1 &&
        this.queue.get(best)!.priority < 2
      )
        break;
      this.active.add(best);
      void this.run(best, this.queue.get(best)!);
    }
  }
  private async run(id: string, task: Task) {
    let data: CachedImage | null = null;
    try {
      this.requests++;
      const bytes = await invoke<ArrayBuffer>("thumbnail", {
        session: this.session,
        key: task.key,
        edge: task.edge,
        limit: this.disk,
      });
      if (!this.closed && task.listeners.size) {
        data = new CachedImage(bytes, task.edge);
        this.cache.set(id, data);
      }
    } catch {
      /* Missing previews use the tile fallback. */
    }
    if (!this.closed) task.listeners.forEach((cb) => cb(data));
    this.active.delete(id);
    this.queue.delete(id);
    this.pump();
  }
}

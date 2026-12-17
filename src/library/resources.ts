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
  clear() {
    if (this.release) this.values.forEach(this.release);
    this.values.clear();
    this.weight = 0;
  }
}
export const PAGE = 80;
let serial = 0;
export class Pages {
  cache = new Lru<number, Page>(12);
  private fresh = new WeakSet<Page>();
  pinned?: number;
  revision = 0;
  total = 0;
  groups: [string, number][] = [];
  requests = 0;
  item = (index: number) =>
    this.cache.peek(Math.floor(index / PAGE))?.items[index % PAGE];
  invalidate() {
    this.pinned = undefined;
    this.fresh = new WeakSet<Page>();
  }
  constructor(
    public session: number,
    public query: Query,
  ) {}
  async read(index: number) {
    const cached = this.cache.get(index);
    if (cached && this.fresh.has(cached)) return cached;
    const generation = this.fresh;
    this.requests++;
    const request = ++serial;
    const result = await invoke<Page>("page", {
      session: this.session,
      query: this.query,
      request,
      snapshot: this.pinned,
      start: index * PAGE,
      limit: PAGE,
    });
    if (request === serial && generation === this.fresh) {
      this.revision = result.revision;
      this.total = result.total;
      if (!index) this.groups = result.groups ?? [];
      this.cache.set(index, result);
      generation.add(result);
    }
    return result;
  }
}

// Keep one URL per cached preview. Mounted tiles hold leases across LRU eviction.
class CachedImage {
  readonly url: string;
  private leases = 1;
  constructor(
    readonly blob: Blob,
    readonly edge: number,
  ) {
    this.url = URL.createObjectURL(blob);
  }
  acquire() {
    this.leases++;
    return this.url;
  }
  release() {
    if (--this.leases === 0) URL.revokeObjectURL(this.url);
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
    this.cache = new Lru(
      memory * 1048576,
      (item) => Math.max(item.blob.size, item.edge > 512 ? 3 * 1048576 : 65536),
      (item) => item.release(),
    );
  }
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  pending = () => this.queue.size;
  private notify() {
    this.listeners.forEach((fn) => fn());
  }
  dispose() {
    this.closed = true;
    this.cache.clear();
    this.queue.clear();
  }
  promote(key: number, edge: number, priority: number) {
    const entry = this.queue.get(key + ":" + edge);
    if (entry) entry.priority = Math.max(entry.priority, priority);
  }
  load(
    key: number,
    edge: number,
    priority: number,
    cb: (data: CachedImage | null) => void,
  ) {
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
      if (!task.listeners.size && !this.active.has(id)) {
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
        data = new CachedImage(
          new Blob([bytes], {
            type: new Uint8Array(bytes)[0] === 137 ? "image/png" : "image/jpeg",
          }),
          task.edge,
        );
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

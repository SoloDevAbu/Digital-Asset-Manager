import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Thumbs } from "../library/resources";

export interface Metadata {
  family: string;
  style: string;
  full: string;
  postscript: string;
  weight: number | null;
  mono: boolean | null;
  designer: string;
  manufacturer: string;
  version: string;
  copyright: string;
  license: string;
  license_url: string;
  features: string[];
  scripts: string[];
  characters: number;
  glyphs: number;
  ranges: [number, number][];
  axes: {
    tag: string;
    min: number;
    max: number;
    initial: number;
    name: string;
  }[];
}
export interface Loaded {
  meta?: Metadata;
  family?: string;
  error?: string;
  active?: boolean;
}
type Listener = (state: Loaded) => void;
interface Entry {
  id: number;
  listeners: Set<Listener>;
  face?: FontFace;
  state: Loaded;
  cost: number;
  ticket?: number;
  loading: boolean;
  priority: number;
}
let serial = 0;
const budget = 48 * 1024 * 1024;
// The platform owns decoded glyphs. Account for the encoded input, a floor
// per registration and a hard cap on simultaneous decodes. No object URLs.
export class FontPool {
  private entries = new Map<number, Entry>();
  private bytes = 0;
  private running = 0;
  private closed = false;
  constructor(private session: number) {}
  private announce(e: Entry, patch: Loaded) {
    e.state = { ...e.state, ...patch };
    e.listeners.forEach((fn) => fn(e.state));
  }
  private drop(e: Entry) {
    if (this.entries.get(e.id) !== e) return;
    if (e.ticket)
      void invoke("cancel_font", {
        session: this.session,
        ticket: e.ticket,
      }).catch(() => {});
    if (e.face) document.fonts.delete(e.face);
    this.bytes -= e.cost;
    this.entries.delete(e.id);
  }
  private pump() {
    if (this.closed) return;
    const queue = [...this.entries.values()]
      .filter((e) => !e.loading && !e.face && !e.state.error)
      .sort((a, b) => b.priority - a.priority);
    for (const e of queue) {
      if (this.running >= 2) break;
      this.running++;
      e.loading = true;
      void this.start(e)
        .catch(() =>
          this.announce(e, { error: "This font could not be rendered." }),
        )
        .finally(() => {
          e.loading = false;
          this.running--;
          this.pump();
        });
    }
  }
  private async start(e: Entry) {
    const args = { session: this.session, id: e.id };
    const live = () => this.entries.get(e.id) === e;
    e.ticket = ++serial;
    const meta = await invoke<Metadata>("font_info", {
      ...args,
      ticket: e.ticket,
    });
    e.ticket = undefined;
    if (!live()) return;
    this.announce(e, { meta });
    const data = await invoke<ArrayBuffer>("font_bytes", args);
    if (!live()) return;
    const cost = Math.max(256 * 1024, data.byteLength);
    if (this.bytes + cost > budget) {
      this.announce(e, {
        error: "Font memory limit. Close other samples or deactivate fonts.",
      });
      return;
    }
    this.bytes += cost;
    e.cost = cost;
    const family = "DAMFace" + ++serial;
    const face = new FontFace(family, data);
    await face.load();
    if (!live()) return;
    document.fonts.add(face);
    e.face = face;
    this.announce(e, { family });
  }
  subscribe(id: number, priority: number, fn: Listener) {
    let e = this.entries.get(id);
    if (!e) {
      if (this.closed || this.entries.size >= 80) {
        fn({ error: "Preview capacity reached" });
        return () => {};
      }
      e = {
        id,
        listeners: new Set(),
        state: {},
        cost: 0,
        loading: false,
        priority,
      };
      this.entries.set(id, e);
    }
    e.listeners.add(fn);
    e.priority = Math.max(e.priority, priority);
    fn(e.state);
    this.pump();
    return () => {
      e.listeners.delete(fn);
      if (!e.listeners.size && !e.state.active) this.drop(e);
    };
  }
  activate(id: number) {
    const e = this.entries.get(id);
    if (!e?.face) return;
    if (
      !e.state.active &&
      [...this.entries.values()].filter((x) => x.state.active).length >= 4
    )
      throw Error(
        "Deactivate another face first (four active fonts per session).",
      );
    this.announce(e, { active: !e.state.active });
  }
  releaseAll() {
    for (const e of this.entries.values())
      if (e.state.active) {
        this.announce(e, { active: false });
        if (!e.listeners.size) this.drop(e);
      }
  }
  dispose() {
    this.closed = true;
    for (const e of this.entries.values()) this.drop(e);
  }
}
const owners = new WeakMap<Thumbs, FontPool>();
export function pool(cache: Thumbs, session: number) {
  let value = owners.get(cache);
  if (!value) {
    const created = new FontPool(session);
    cache.onDispose(() => {
      created.dispose();
      owners.delete(cache);
    });
    owners.set(cache, created);
    value = created;
  }
  return value;
}
export function useFont(
  cache: Thumbs,
  session: number,
  id: number,
  priority = 3,
) {
  const [current, set] = useState<{
    id: number;
    cache: Thumbs;
    data: Loaded;
  }>();
  useEffect(() => {
    let stop: (() => void) | undefined;
    const timer = setTimeout(
      () => {
        stop = pool(cache, session).subscribe(id, priority, (data) =>
          set({ id, cache, data }),
        );
      },
      priority === 1 ? 100 : 0,
    );
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [cache, session, id, priority]);
  return current?.id === id && current.cache === cache ? current.data : {};
}
export function covers(m: Metadata, cp: number) {
  let lo = 0,
    hi = m.ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = m.ranges[mid];
    if (cp < a) hi = mid;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}
export const code = (cp: number) =>
  "U+" + cp.toString(16).toUpperCase().padStart(4, "0");
export function missing(m: Metadata, text: string) {
  return [...new Set(text)].filter(
    (ch) =>
      !/[\r\n\t\u200c\u200d\ufe0e\ufe0f]/.test(ch) &&
      !covers(m, ch.codePointAt(0)!),
  );
}
// A local-only exact-name hint. The OS viewer makes the final conflict check.
// Only a literal, quoted font name can enter the CSS source.
export async function installed(meta: Metadata) {
  const names = [meta.postscript, meta.full].filter(
    (n) => n && n.length <= 250 && !/["\\\n\r\f]/.test(n),
  );
  for (const name of names) {
    try {
      await new FontFace("DAMCheck", 'local("' + name + '")').load();
      return true;
    } catch {
      /* absent or private */
    }
  }
  return false;
}

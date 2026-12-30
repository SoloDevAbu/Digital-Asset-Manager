import { invoke } from "@tauri-apps/api/core";
import { request, type Config } from "./bridge";
import type { Edit } from "../organization/store";
import type { Reader } from "./ocr";
type Item = {
  id: number;
  digest: string;
  pdf: boolean;
  vision: boolean;
  ocr: boolean;
};

// Resolve on foreground completion, cancellation or playback node removal.
// Detached WebKit media elements need not dispatch a final pause event.
function waitFor(signal: AbortSignal, target: number | HTMLMediaElement) {
  return new Promise<void>((resolve) => {
    let timer: number | undefined;
    let observer: MutationObserver | undefined;
    const events = ["pause", "ended", "emptied", "error", "abort", "seeked"];
    function finish() {
      if (timer !== undefined) window.clearTimeout(timer);
      observer?.disconnect();
      if (typeof target !== "number")
        for (const name of events) target.removeEventListener(name, finish);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    if (signal.aborted) return finish();
    signal.addEventListener("abort", finish);
    if (typeof target === "number") timer = window.setTimeout(finish, target);
    else {
      for (const name of events) target.addEventListener(name, finish);
      observer = new MutationObserver(() => {
        if (!target.isConnected) finish();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  });
}

// One consumer per active library. Committed version rows are the restart
// cursor. No polling or resident OCR worker once the queue drains.
export class Indexer {
  private aborter = new AbortController();
  private busy = false;
  private after = 0;
  private priority = 0;
  private dirty = false;
  private rewind = false;
  private reader?: Reader;
  constructor(
    private session: number,
    private epoch: number,
    private config: Config,
    private apply: Edit,
    private update: (status: string, id?: number) => void,
  ) {}
  stop() {
    this.aborter.abort();
  }
  wake(id = 0, rewind = false) {
    if (this.aborter.signal.aborted) return;
    this.rewind ||= rewind;
    if (id) this.priority = id;
    else this.dirty = true;
    if (!this.busy) void this.run();
  }
  private async run() {
    this.busy = true;
    const { session, epoch, config } = this;
    const { signal } = this.aborter;
    const { vision, ocr, labels } = config;
    const memory = (navigator as Navigator & { deviceMemory?: number })
      .deviceMemory;
    const constrained =
      (memory ?? 8) <= 4 || navigator.hardwareConcurrency <= 2;
    const balanced = config.balanced && !constrained;
    let rows: Item[] = [];
    let n = 0;
    // Yield during scrolling without starving a long import. Stop entirely
    // between assets while a media player owns the foreground.
    let scrolled = -Infinity;
    const scroll = () => {
      scrolled = performance.now();
    };
    const events = ["scroll", "pointerdown", "keydown", "wheel"];
    for (const name of events)
      window.addEventListener(name, scroll, { capture: true, passive: true });
    const yieldToBrowser = async () => {
      const start = performance.now();
      while (!signal.aborted) {
        const now = performance.now();
        const playing = [
          ...document.querySelectorAll<HTMLMediaElement>("video,audio"),
        ].find((e) => !e.error && (e.seeking || (!e.paused && !e.ended)));
        if (!playing && (now - scrolled > 180 || now - start > 1000)) return;
        await waitFor(signal, playing || 180);
      }
      signal.throwIfAborted();
    };
    try {
      this.update("Checking index…");
      while (!signal.aborted) {
        const selected = this.priority;
        if (!selected && !rows.length) {
          // Imports allocate increasing asset IDs. Only restorations or
          // deletions can introduce work below the completed cursor.
          if (this.rewind) this.after = 0;
          this.rewind = false;
          this.dirty = false;
          rows = await request<Item[]>(session, "next", {
            vision,
            ocr,
            epoch,
            after: this.after,
          });
          if (!rows.length && !this.priority && !this.dirty) break;
          continue;
        }
        this.priority = 0;
        const item = selected
          ? (
              await request<Item[]>(session, "next", {
                vision,
                ocr,
                epoch,
                id: selected,
              })
            )[0]
          : rows.shift();
        if (!item) continue;
        if (selected) rows = rows.filter((r) => r.id !== item.id);
        else this.after = item.id;
        const data = { id: item.id, digest: item.digest, epoch };
        signal.throwIfAborted();
        await yieldToBrowser();
        signal.throwIfAborted();
        if (item.vision) {
          const scores = await request<[string, number][]>(session, "embed", {
            ...data,
            balanced,
            labels,
          });
          signal.throwIfAborted();
          const best = scores[0];
          if (config.auto > 0 && best && best[1] >= config.auto) {
            const ok = await this.apply({
              action: "aiAccept",
              kind: "tag",
              ids: [item.id],
              name: best[0],
              description: best[0],
            });
            if (!ok) throw Error("Review pending tags before resuming.");
          }
        }
        if (item.ocr) {
          if (!selected && item.vision) await yieldToBrowser();
          const bytes = (payload: object) =>
            invoke<ArrayBuffer>("ai_bytes", { session, data: payload });
          const { Reader } = await import("./ocr");
          this.reader ??= new Reader(
            () => bytes({ epoch }),
            signal,
            yieldToBrowser,
          );
          let result;
          try {
            result = await this.reader.read(await bytes(data), item.pdf);
          } catch (e) {
            signal.throwIfAborted();
            if (
              typeof e === "string" &&
              !/exceeds|Unsupported|preview/i.test(e)
            )
              throw e;
            result = { text: null };
          }
          signal.throwIfAborted();
          await request(session, "recognized", { ...data, ...result });
        }
        this.update("Indexed " + ++n + " this run", item.id);
        const importing = document.querySelector(
          '.transfer[data-stage]:not([data-stage="Complete"],[data-stage="Cancelled"],[data-stage="Paused"])',
        );
        await waitFor(
          signal,
          importing || constrained ? 450 : balanced ? 25 : 250,
        );
      }
      if (!signal.aborted) this.update("Index up to date");
    } catch (e) {
      if (!signal.aborted) this.update("Stopped · " + String(e));
    } finally {
      for (const name of events) window.removeEventListener(name, scroll, true);
      this.busy = false;
      this.reader?.dispose();
      this.reader = undefined;
    }
  }
}

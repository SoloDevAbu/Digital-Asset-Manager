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

// One consumer per active library. Committed version rows are the restart
// cursor. No polling or resident OCR worker once the queue drains.
export class Indexer {
  private aborter = new AbortController();
  private busy = false;
  private after = 0;
  private priority = 0;
  private dirty = false;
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
  wake(id = 0) {
    if (id) this.priority = id;
    else this.dirty = true;
    if (!this.busy) void this.run();
  }
  private async run() {
    this.busy = true;
    const { session, epoch, config } = this;
    const { signal } = this.aborter;
    const { vision, ocr, labels, balanced } = config;
    let rows: Item[] = [];
    let n = 0;
    // Yield during scrolling without starving a long import. Stop entirely
    // between assets while a media player owns the foreground.
    let scrolled = -Infinity;
    const scroll = () => {
      scrolled = performance.now();
    };
    window.addEventListener("scroll", scroll, { capture: true, passive: true });
    const yieldToBrowser = async () => {
      const start = performance.now();
      while (!signal.aborted) {
        const now = performance.now();
        const playing = [
          ...document.querySelectorAll<HTMLMediaElement>("video,audio"),
        ].some((e) => !e.paused && !e.ended);
        if (!playing && (now - scrolled > 180 || now - start > 1000)) return;
        await new Promise((r) => setTimeout(r, playing ? 750 : 180));
      }
      signal.throwIfAborted();
    };
    try {
      this.update("Checking index…");
      while (!signal.aborted) {
        const selected = this.priority;
        if (!selected && !rows.length) {
          if (this.dirty) {
            this.after = 0;
            this.dirty = false;
          }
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
        if (!selected) await yieldToBrowser();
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
          this.reader ??= new Reader(() => bytes({ epoch }), signal);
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
        await new Promise((r) => setTimeout(r, balanced ? 25 : 250));
      }
      if (!signal.aborted) this.update("Index up to date");
    } catch (e) {
      if (!signal.aborted) this.update("Stopped · " + String(e));
    } finally {
      window.removeEventListener("scroll", scroll, true);
      this.busy = false;
      this.reader?.dispose();
      this.reader = undefined;
    }
  }
}

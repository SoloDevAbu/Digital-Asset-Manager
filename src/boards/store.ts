import { invoke } from "@tauri-apps/api/core";
import type { Board, Scene, View, Delta, Item } from "./model";

export const command = <T>(session: number, request: object) =>
  invoke<T>("board_command", { session, request });
export type Card = Pick<Board, "id" | "name" | "background"> & {
  favorite: boolean;
  thumbnail: string;
  modified: number;
  preview: number | null;
  count: number;
};
export type Status = "Saved" | "Unsaved" | "Saving" | "Save failed";
// Only coordinates may differ. Any styling change, insertion, asset swap or
// incompatible shape must take the complete item path.
function moved(old: Item, a: Item) {
  for (const key in old)
    if (
      key !== "x" &&
      key !== "y" &&
      old[key as keyof Item] !== a[key as keyof Item]
    )
      return false;
  for (const key in a) if (!(key in old)) return false;
  return old.x !== a.x || old.y !== a.y;
}
export class Writer {
  private originals = new Map<string, Item | undefined>();
  // Hold immutable references at edit time. A library teardown can clear
  // Scene.items before the debounced writer runs. Absence there must never
  // turn an update into a delete.
  private pendingItems = new Map<string, Item | undefined>();
  private revision: number;
  private dirty = false;
  private content = false;
  private thumb?: string;
  private running?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private guard: Promise<unknown> = Promise.resolve();
  private pending = false;
  constructor(
    private session: number,
    private board: Board,
    private scene: Scene,
    private view: () => View,
    private status: (s: Status, error?: string) => void,
  ) {
    this.revision = board.revision;
  }
  private protect(dirty: boolean) {
    if (this.pending === dirty) return;
    this.pending = dirty;
    this.guard = this.guard
      .catch(() => {})
      .then(() => invoke("board_pending", { session: this.session, dirty }));
  }
  change(
    ids: string[] = [],
    content = false,
    thumbnail?: string,
    deltas?: Delta[],
    forward = true,
  ) {
    if (deltas)
      for (let i = 0; i < deltas.length; i++) {
        if (!this.originals.has(ids[i]))
          this.originals.set(ids[i], forward ? deltas[i].old : deltas[i].next);
      }
    ids.forEach((id) => this.pendingItems.set(id, this.scene.items.get(id)));
    this.content ||= content || ids.length > 0;
    this.thumb = thumbnail ?? this.thumb;
    if (!this.dirty) {
      this.dirty = true;
      this.protect(true);
      this.status("Unsaved");
    }
    // Continuous trackpad input must not postpone an object edit.
    if (
      this.content &&
      this.timer &&
      !ids.length &&
      !content &&
      thumbnail === undefined
    )
      return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(() => {}), 360);
  }
  private async send() {
    while (this.dirty) {
      const items = this.pendingItems,
        origins = this.originals,
        content = this.content,
        thumbnail = this.thumb;
      this.dirty = false;
      this.pendingItems = new Map();
      this.originals = new Map();
      this.content = false;
      this.thumb = undefined;
      this.status("Saving");
      try {
        const changes: (Item | string)[] = [],
          positions: [string, number, number][] = [];
        for (const [key, item] of items) {
          const old = origins.get(key);
          if (origins.has(key) && item === old) continue;
          if (items.size >= 64 && item && old && moved(old, item))
            positions.push([key, item.x, item.y]);
          else changes.push(item ?? key);
        }
        this.revision = await command<number>(this.session, {
          action: "save",
          id: this.board.id,
          expected: this.revision,
          color: this.board.background,
          cover: this.board.cover,
          data: {
            changes,
            positions,
            view: { ...this.view() },
            content,
            thumbnail,
          },
        });
      } catch (error) {
        for (const [id, item] of items)
          if (!this.pendingItems.has(id)) this.pendingItems.set(id, item);
        for (const [key, old] of origins) this.originals.set(key, old);
        this.content ||= content;
        this.thumb ??= thumbnail;
        this.dirty = true;
        this.status("Save failed", String(error));
        throw error;
      }
    }
    clearTimeout(this.timer);
    this.protect(false);
    await this.guard;
    if (!this.dirty) this.status("Saved");
  }
  async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    do {
      if (!this.running)
        this.running = this.send().finally(() => {
          this.running = undefined;
        });
      await this.running;
    } while (this.dirty);
  }
  async discard() {
    clearTimeout(this.timer);
    this.dirty = false;
    await this.running?.catch(() => {});
    this.dirty = false;
    this.pendingItems.clear();
    this.originals.clear();
    this.protect(false);
    await this.guard;
  }
}

import { invoke } from "@tauri-apps/api/core";
import type { Board, Scene, View } from "./model";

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
export class Writer {
  private ids = new Set<string>();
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
  change(ids: string[] = [], content = false, thumbnail?: string) {
    ids.forEach((id) => this.ids.add(id));
    this.content ||= content || ids.length > 0;
    this.thumb = thumbnail ?? this.thumb;
    if (!this.dirty) {
      this.dirty = true;
      this.protect(true);
      this.status("Unsaved");
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(() => {}), 360);
  }
  private async send() {
    while (this.dirty) {
      const ids = this.ids,
        content = this.content,
        thumbnail = this.thumb;
      this.dirty = false;
      this.ids = new Set();
      this.content = false;
      this.thumb = undefined;
      this.status("Saving");
      try {
        const changes = [...ids].map((key) => this.scene.items.get(key) ?? key);
        this.revision = await command<number>(this.session, {
          action: "save",
          id: this.board.id,
          expected: this.revision,
          color: this.board.background,
          cover: this.board.cover,
          data: { changes, view: { ...this.view() }, content, thumbnail },
        });
      } catch (error) {
        ids.forEach((id) => this.ids.add(id));
        this.content ||= content;
        this.thumb ??= thumbnail;
        this.dirty = true;
        this.status("Save failed", String(error));
        throw error;
      }
    }
    this.protect(false);
    await this.guard;
    if (!this.dirty) this.status("Saved");
  }
  async flush() {
    clearTimeout(this.timer);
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
    this.protect(false);
    await this.guard;
  }
}

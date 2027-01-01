import { Channel, invoke } from "@tauri-apps/api/core";

export type Mode = "full" | "incremental";
export type Preferences = {
  destination: string | null;
  mode: Mode;
  caches: boolean;
  intervalHours: number;
  remind: boolean;
  keep: number;
  last: number;
  lastError: string;
};
export type Point = {
  id: string;
  library: string;
  source: string;
  mode: string;
  created: number;
  count: number;
  bytes: number;
  added: number;
  caches: boolean;
  pinned: boolean;
  status: "verified" | "partial" | "damaged" | "incomplete" | "unchecked";
};
export type Health = { checked: number; bytes: number; issues: string[] };
export type View = {
  prefs: Preferences;
  location: string | null;
  available: number | null;
  sameVolume: boolean;
  points: Point[];
  message: string;
  health?: Health | null;
  external: boolean;
};
export const tasks = {
  list: "Reading backup history",
  choose: "Choosing destination",
  browse: "Opening backups",
  save: "Saving backup plan",
  full: "Creating full backup",
  incremental: "Creating incremental backup",
  scheduled: "Creating scheduled backup",
  quick: "Checking backup",
  verify: "Verifying backup",
  pin: "Updating pin",
  restore: "Restoring a new library",
  health: "Checking library health",
  thumbnails: "Refreshing thumbnails",
  search: "Rebuilding search",
};
export type Action = keyof typeof tasks;
type Options = { id?: string; name?: string; prefs?: Preferences };

type Status = {
  view?: View;
  prefs?: Preferences;
  action?: Action;
  progress?: [number, number];
  stopping?: boolean;
  error?: string;
  notice?: string;
  message?: string;
};

const hour = 3_600_000;
export function nextBackup(prefs?: Preferences) {
  if (!prefs?.destination || !prefs.intervalHours) return;
  return prefs.last ? prefs.last * 1000 + prefs.intervalHours * hour : 0;
}

// A session owns its timer, preferences, progress channel and subscribers.
// No drive probes or timers are needed for libraries with scheduling off.
export class BackupSession {
  constructor(readonly session: number) {}
  private status: Status = {};
  private subscribers = new Set<() => void>();
  private timer?: number;
  private retryAt = 0;
  private generation = 0;
  private visible = false;
  private disposed = false;

  subscribe = (fn: () => void) => {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  };
  read = () => this.status;
  private set(change: Partial<Status>) {
    this.status = { ...this.status, ...change };
    this.subscribers.forEach((fn) => fn());
  }

  start(load: boolean) {
    this.disposed = false;
    const token = ++this.generation;
    if (load && !this.visible) {
      void invoke<View>("backup_action", {
        session: this.session,
        action: "settings",
        onProgress: new Channel(),
      })
        .then((view) => {
          if (this.generation !== token || this.disposed) return;
          this.set({
            prefs: view.prefs,
            notice: view.prefs.lastError ? "Backup needs attention" : undefined,
          });
          this.schedule();
        })
        .catch(() => {
          if (!this.disposed && token === this.generation)
            this.set({ notice: "Check backup settings" });
        });
    }
    return () => {
      this.disposed = true;
      this.generation++;
      window.clearTimeout(this.timer);
    };
  }

  private schedule() {
    window.clearTimeout(this.timer);
    const { prefs, action } = this.status;
    const due = nextBackup(prefs);
    if (this.disposed || action || due === undefined || this.visible) return;
    const wait = Math.max(due, this.retryAt) - Date.now();
    if (wait <= 0 && prefs?.remind) {
      this.set({ notice: "Backup due" });
      return;
    }
    // Browser timers cannot represent intervals longer than 2^31-1 ms.
    // Recheck the deadline after sleep or changes to the wall clock.
    this.timer = window.setTimeout(
      () => {
        if (prefs?.remind || Date.now() < Math.max(due, this.retryAt))
          this.schedule();
        else void this.run("scheduled");
      },
      Math.max(0, Math.min(2_147_483_647, wait)),
    );
  }

  open() {
    this.visible = true;
    window.clearTimeout(this.timer);
    if (!this.status.action) void this.run("list");
    return () => {
      this.visible = false;
      this.set({ view: undefined, error: undefined });
      this.schedule();
    };
  }

  async cancel() {
    if (!this.status.action || this.status.stopping) return;
    this.set({ stopping: true });
    const token = this.generation;
    try {
      await invoke("cancel_storage", { session: this.session });
    } catch (error) {
      if (!this.disposed && this.generation === token && this.status.action)
        this.set({ error: String(error), stopping: false });
    }
  }

  async run(action: Action, options: Options = {}) {
    if (this.disposed || this.status.action) return;
    window.clearTimeout(this.timer);
    const token = ++this.generation;
    const backup =
      action === "scheduled" || action === "full" || action === "incremental";
    this.set({
      action,
      message: undefined,
      error: undefined,
      stopping: false,
      progress: undefined,
    });
    let channel: Channel<[number, number]> | undefined;
    try {
      channel = new Channel<[number, number]>((progress) => {
        if (token === this.generation && !this.disposed) this.set({ progress });
      });
      const view = await invoke<View | null>("backup_action", {
        session: this.session,
        action,
        ...options,
        onProgress: channel,
      });
      if (this.disposed || token !== this.generation) return;
      if (!view) {
        if (backup) this.retryAt = Date.now() + hour;
        return;
      }
      if (backup || action === "save" || action === "choose")
        this.retryAt =
          backup && (nextBackup(view.prefs) ?? Infinity) <= Date.now()
            ? Date.now() + hour
            : 0;
      this.set({
        view: this.visible
          ? ["health", "thumbnails", "search"].includes(action)
            ? this.status.view
            : view
          : undefined,
        message: view.message,
        prefs: view.prefs,
        notice: view.prefs.lastError ? "Backup needs attention" : undefined,
      });
      return view;
    } catch (error) {
      if (this.disposed || token !== this.generation) return;
      if (backup) this.retryAt = Date.now() + hour;
      // Never leave a failed check showing an old verified badge.
      const view = this.status.view;
      if (["list", "browse", "choose"].includes(action)) {
        this.set({ view: undefined });
      } else if (view && (action === "verify" || action === "quick")) {
        this.set({ view: { ...view, points: view.points.map(point =>
          point.id === options.id ? { ...point, status: this.status.stopping ? "unchecked" : "damaged" } : point
        ) } });
      }
      this.set({
        error: String(error),
        notice: backup ? "Backup needs attention" : this.status.notice,
      });
    } finally {
      if (channel) channel.onmessage = () => {};
      if (!this.disposed && token === this.generation) {
        this.set({ action: undefined, progress: undefined, stopping: false });
        this.schedule();
      }
    }
  }
}

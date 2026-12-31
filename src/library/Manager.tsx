import { useEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  ArrowRight,
  BriefcaseBusiness,
  Camera,
  Check,
  CircleCheck,
  Copy,
  Database,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  HardDrive,
  Heart,
  House,
  LibraryBig,
  Link2,
  LogOut,
  Palette,
  Pencil,
  Pin,
  RefreshCw,
  Search,
  Unlink,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "../shell/Settings";
import { Icon } from "../shell/controls";
import { count, date, type Library } from "./types";
import "./manager.css";

const icons = {
  library: LibraryBig,
  folder: Folder,
  camera: Camera,
  palette: Palette,
  briefcase: BriefcaseBusiness,
  heart: Heart,
};
const colors = [
  "#7362de",
  "#397cde",
  "#169992",
  "#61a33a",
  "#d48a28",
  "#d75c6b",
  "#be59bb",
  "#73829c",
];
const statuses = {
  cached: "Unconfirmed",
  available: "Available",
  missing: "Drive or folder unavailable",
  readOnly: "Read-only",
  unsupported: "Unsupported version",
  invalid: "Invalid library",
  changed: "Different library at this location",
};
const categories = {
  originals: ["Originals", "#7966dc"],
  database: ["Database & indexes", "#3e91dd"],
  thumbnails: ["Thumbnails", "#2ba199"],
  previews: ["Previews", "#93b450"],
  ai: ["Local AI data", "#e29b3f"],
  trash: ["Trash", "#d56572"],
  other: ["Other managed data", "#9195a6"],
};
type Storage = Record<keyof typeof categories, number>;
type Entry = {
  id: string;
  path: string;
  name: string;
  pinned: boolean;
  color: string;
  icon: keyof typeof icons;
  opened: number;
  count: number;
  bytes: number;
  status: keyof typeof statuses;
  schema: number;
  storage: Storage | null;
};
type Patch = Partial<Pick<Entry, "name" | "color" | "icon" | "pinned">>;
type Registry = {
  entries: Entry[];
  active: Library | null;
  default: string | null;
  last: string | null;
};
type Props = {
  lib: Library | null;
  close: () => void;
  action: (
    action: "open" | "create" | "switch" | "relink" | "close",
    id?: string,
  ) => Promise<void>;
  reopen: boolean;
  setReopen: (value: boolean) => void;
  refresh: (lib: Library, resetCache?: boolean) => void;
};
const jobs = {
  copy: [
    "Copying and verifying",
    "Verified copy added. Set up watched folders separately.",
  ],
  relocate: [
    "Relocating and verifying",
    "Location updated. The original library is intact. Review watched folders.",
  ],
  measure: ["Measuring library", ""],
  clean: [
    "Clearing thumbnails",
    "Cleared cached thumbnails. New thumbnails generate as you browse.",
  ],
};
type Job = keyof typeof jobs;
type Panel =
  | "overview"
  | "storage"
  | "edit"
  | "remove"
  | "relink"
  | Exclude<Job, "measure">;

function bytes(n: number) {
  const level = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10));
  return (
    (n / 1024 ** level).toLocaleString("en-US", { maximumFractionDigits: 1 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][level]
  );
}

function Badge({ item }: { item: Pick<Entry, "icon" | "color"> }) {
  const Symbol = icons[item.icon] ?? LibraryBig;
  return (
    <span className="lm-badge" style={{ color: item.color }}>
      <Symbol />
    </span>
  );
}

function Customize({
  entry,
  save,
  cancel,
}: {
  entry: Entry;
  save: (patch: Patch) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState(entry.name);
  const [icon, setIcon] = useState(entry.icon);
  const [color, setColor] = useState(entry.color);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save({ name: name.trim(), icon, color });
      }}
    >
      <label>
        Display name
        <input
          autoFocus
          value={name}
          required
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <p>Shown on this device. Your library folder keeps its name.</p>
      <div>Library icon</div>
      <div className="lm-choices">
        {Object.entries(icons).map(([key, Glyph]) => (
          <Icon
            key={key}
            type="button"
            label={key + " icon"}
            icon={Glyph}
            aria-pressed={icon === key}
            onClick={() => setIcon(key as Entry["icon"])}
          />
        ))}
      </div>
      <div>Accent color</div>
      <div className="lm-choices">
        {colors.map((c) => (
          <button
            type="button"
            key={c}
            aria-label={c}
            aria-pressed={color === c}
            onClick={() => setColor(c)}
            style={{ backgroundColor: c }}
          >
            {color === c && <Check />}
          </button>
        ))}
        <input
          type="color"
          aria-label="Custom accent color"
          value={color}
          onChange={(e) => setColor(e.target.value)}
        />
      </div>
      <div className="lm-row">
        <Button disabled={!name.trim()}>Save changes</Button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Transfer({
  entry,
  mode,
  start,
  cancel,
}: {
  entry: Entry;
  mode: "copy" | "relocate";
  start: (name: string) => void;
  cancel: () => void;
}) {
  const copy = mode === "copy";
  const [name, setName] = useState(
    copy ? entry.name + " copy" : entry.path.split(/[\\/]/).pop() || entry.name,
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(name.trim());
      }}
    >
      <h3>{copy ? "Copy library" : "Relocate library"}</h3>
      <p>
        {copy
          ? "Create an independent library with a new identity."
          : "Switch to the new location after verification."}{" "}
        The original stays intact. Set up watched folders separately.
      </p>
      <label>
        New folder name
        <input
          autoFocus
          value={name}
          required
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <p>
        Choose a parent folder on a local drive with SQLite locking support.
        Avoid network or cloud-synced folders. Keep both drives connected
        through verification.
      </p>
      <div className="lm-row">
        <Button disabled={!name.trim()}>Choose destination…</Button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Usage({
  data,
  active,
  measure,
  clean,
}: {
  data: Storage | null;
  active: boolean;
  measure: () => void;
  clean: () => void;
}) {
  const total = data && Object.values(data).reduce((sum, n) => sum + n, 0);
  const keys = Object.keys(categories) as (keyof Storage)[];
  return (
    <>
      <div className="lm-row">
        <h3>
          {total === null ? "Storage overview" : bytes(total) + " on disk"}
        </h3>
        {active && (
          <button className="secondary" onClick={measure}>
            <RefreshCw />
            {data ? "Refresh usage" : "Calculate usage"}
          </button>
        )}
      </div>
      {data && (
        <>
          <div className="lm-bar" aria-hidden="true">
            {keys.map((k) => (
              <span
                key={k}
                style={{
                  width: (data[k] * 100) / (total || 1) + "%",
                  backgroundColor: categories[k][1],
                }}
              />
            ))}
          </div>
          {keys.map((k) => (
            <div className="lm-usage" key={k}>
              <i style={{ backgroundColor: categories[k][1] }} />
              {categories[k][0]}
              <span>{bytes(data[k])}</span>
            </div>
          ))}
        </>
      )}
      <p>
        {data
          ? "Last calculated sizes. Trash and database breakdowns are estimates."
          : "Sizes are calculated on demand to keep library startup fast."}{" "}
        {!active && "Open this library to refresh storage or clear thumbnails."}
      </p>
      {active && (
        <button className="secondary" onClick={clean}>
          Clear thumbnails…
        </button>
      )}
    </>
  );
}

const confirmations = {
  remove: {
    title: "Remove from this list?",
    help: "This forgets the location on this device. The library and all files stay on disk.",
    button: "Remove from list",
  },
  relink: {
    title: "Reconnect a moved library",
    help: "Choose the moved library folder. Its identity must match. Reauthorize watched folders after switching.",
    button: "Choose library folder…",
  },
  clean: {
    title: "Clear cached thumbnails?",
    help: "Only tracked thumbnails are cleared. They regenerate as you browse. Originals, previews and edits stay intact. Cancelling stops future batches.",
    button: "Clear thumbnails",
  },
};

function Overview({
  entry,
  active,
  disconnected,
  show,
  action,
  check,
}: {
  entry: Entry;
  active: boolean;
  disconnected: boolean;
  show: (page: Panel) => void;
  action: Props["action"];
  check: () => void;
}) {
  return (
    <>
      <dl>
        <dt>Last opened</dt>
        <dd>{entry.opened ? date(entry.opened) : "Never"}</dd>
        <dt>Catalog</dt>
        <dd>
          {entry.schema
            ? (active ? "Schema " : "Last known schema ") +
              entry.schema +
              " · " +
              (entry.schema === 12 &&
              !["invalid", "changed", "unsupported"].includes(entry.status)
                ? "Compatible"
                : entry.schema >= 1 && entry.schema < 12
                  ? "Upgrade on open"
                  : "Unsupported")
            : "Unknown"}
        </dd>
        <dt>Access</dt>
        <dd>
          {active && !disconnected
            ? "Open · Read and write"
            : statuses[entry.status]}
        </dd>
      </dl>
      {active ? (
        <div className="lm-row">
          <button
            className="secondary"
            disabled={disconnected}
            onClick={() => show("copy")}
          >
            <Copy />
            Copy library…
          </button>
          <button
            className="secondary"
            disabled={disconnected}
            onClick={() => show("relocate")}
          >
            <ArrowRight />
            Relocate library…
          </button>
        </div>
      ) : (
        <div className="lm-row">
          <Button onClick={() => action("switch", entry.id)}>
            Open library
          </Button>
          <button className="secondary" onClick={check}>
            <RefreshCw />
            Check access
          </button>
          <button onClick={() => show("relink")}>
            <Link2 />
            Relink…
          </button>
        </div>
      )}
      <p>
        {disconnected
          ? "Close the library and reconnect the drive before reopening. If the folder moved, use Relink after closing."
          : active
            ? "Use local storage with SQLite WAL and file locking. Avoid network and synced folders. Close before ejecting a drive."
            : "Details are cached. Reconnect the drive and check access, or relink if the folder moved."}
      </p>
      {active ? (
        <div className="lm-row">
          <button onClick={() => action("close")}>
            <LogOut />
            Close library
          </button>
          <button onClick={check}>
            <RefreshCw />
            Check access
          </button>
        </div>
      ) : (
        <button onClick={() => show("remove")}>
          <Unlink />
          Remove from list…
        </button>
      )}
    </>
  );
}

export default function Manager({
  lib,
  close,
  action,
  reopen,
  setReopen,
  refresh,
}: Props) {
  const session = lib?.session ?? 0;
  const [registry, setRegistry] = useState<Registry>();
  const [selection, select] = useState(lib?.library_id);
  const [panel, view] = useState<Panel>("overview");
  const [query, search] = useState("");
  const [sort, order] = useState("Recent");
  const [notice, tell] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const lock = useRef(false);
  const [job, run] = useState<Job>();
  const [[done, total], progress] = useState<[number, number]>([0, 0]);
  const [cancelling, stop] = useState(false);

  const matches = useMemo(() => {
    const needle = query.toLowerCase().trim();
    return (
      registry?.entries
        .filter(
          (e) =>
            !needle ||
            e.name.toLowerCase().includes(needle) ||
            e.path.toLowerCase().includes(needle),
        )
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            (sort === "Recent"
              ? b.opened - a.opened
              : sort === "Assets"
                ? b.count - a.count
                : 0) ||
            a.name.localeCompare(b.name),
        ) ?? []
    );
  }, [query, registry, sort]);
  const entry = matches.find((e) => e.id === selection) || matches[0];
  const active = !!entry && entry.id === lib?.library_id;
  const disconnected =
    active && !["cached", "available"].includes(entry.status);
  function show(page: Panel) {
    view(page);
    tell("");
    fail("");
  }
  function overview() {
    show("overview");
  }
  function back() {
    if (lock.current) return;
    if (panel === "overview" || panel === "storage") close();
    else show(panel === "clean" ? "storage" : "overview");
  }
  async function request(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    fail("");
    tell("");
    try {
      await work();
    } catch (e) {
      fail(String(e));
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  function manage(
    command: "list" | "check" | "update" | "remove" | "reveal" | "default",
    id?: string,
    patch?: Patch,
  ) {
    return request(async () => {
      const result = await invoke<Registry>("library_manager", {
        session,
        action: command,
        id,
        patch,
      });
      // Access probes are per-session. Preserve their result across unrelated
      // appearance or preference writes for unchanged locations.
      const previous = new Map(registry?.entries.map((e) => [e.id, e]));
      for (const e of result.entries) {
        const prior = previous.get(e.id);
        if (
          prior?.path === e.path &&
          !(command === "check" && id === e.id) &&
          (e.status === "cached" ||
            !["available", "cached"].includes(prior.status))
        )
          e.status = prior.status;
      }
      setRegistry(result);
      if (command === "update") {
        if (result.active && id === lib?.library_id) refresh(result.active);
        if (patch?.name) search("");
        select(id);
        overview();
      } else if (command === "remove") {
        select(lib?.library_id);
        overview();
        tell("Removed from this device’s list. The library remains on disk.");
      } else if (command === "default") setReopen(true);
    });
  }
  useEffect(() => {
    void manage("list");
  }, []);
  function storage(command: Job, name?: string) {
    void request(async () => {
      run(command);
      progress([0, 0]);
      stop(false);
      let onProgress: Channel<[number, number]> | undefined;
      try {
        onProgress = new Channel<[number, number]>(progress);
        const next = await invoke<Registry | null>("library_storage", {
          session,
          action: command,
          name,
          onProgress,
        });
        if (!next) return;
        setRegistry(next);
        if (next.active) refresh(next.active, command === "clean");
        if (command === "copy" || command === "relocate") {
          const previous = new Set(registry?.entries.map((e) => e.id));
          search("");
          select(
            command === "relocate"
              ? next.active?.library_id
              : next.entries.find((e) => !previous.has(e.id))?.id,
          );
          overview();
        } else show("storage");
        tell(jobs[command][1]);
      } finally {
        if (onProgress) onProgress.onmessage = () => {};
        run(undefined);
      }
    });
  }
  function cancel() {
    stop(true);
    void invoke("cancel_storage", { session }).catch((e) => {
      stop(false);
      fail(String(e));
    });
  }
  const names = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of registry?.entries ?? [])
      counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  }, [registry]);
  const startup = reopen ? (registry?.default ?? "last") : "none";
  return (
    <Modal title="Library Manager" close={back}>
      <div className="lm">
        <fieldset className="lm-rail" disabled={busy}>
          <div className="lm-row">
            <label className="lm-search">
              <Search />
              <input
                aria-label="Search libraries"
                placeholder="Search libraries"
                type="search"
                value={query}
                onChange={(e) => {
                  overview();
                  search(e.target.value);
                }}
              />
            </label>
            <select
              aria-label="Sort libraries"
              value={sort}
              onChange={(e) => {
                overview();
                order(e.target.value);
              }}
            >
              {["Recent", "Name", "Assets"].map((key) => (
                <option key={key}>{key}</option>
              ))}
            </select>
          </div>
          <div className="lm-list">
            {[true, false].map((pinned) => {
              const rows = matches.filter((e) => e.pinned === pinned);
              return (
                rows.length > 0 && (
                  <section key={String(pinned)}>
                    <h3>
                      {pinned ? (
                        <>
                          <Pin />
                          Pinned
                        </>
                      ) : sort === "Recent" ? (
                        "Recently opened"
                      ) : (
                        "Libraries"
                      )}
                    </h3>
                    {rows.map((e) => (
                      <button
                        key={e.id}
                        aria-pressed={entry?.id === e.id}
                        title={e.path}
                        onClick={() => {
                          select(e.id);
                          overview();
                        }}
                      >
                        <Badge item={e} />
                        <span>
                          <strong>{e.name}</strong>
                          <small>
                            {!["cached", "available"].includes(e.status)
                              ? statuses[e.status]
                              : count(e.count) + " assets"}
                          </small>
                        </span>
                        {e.id === startup && <House aria-label="Default" />}
                        {e.id === lib?.library_id && (
                          <span className="lm-open">Open</span>
                        )}
                      </button>
                    ))}
                  </section>
                )
              );
            })}
            {registry && !matches.length && (
              <p>{query ? "No matches" : "No libraries yet"}</p>
            )}
          </div>
          <div className="lm-row">
            <button className="secondary" onClick={() => action("open")}>
              <FolderOpen />
              Open library…
            </button>
            <Button onClick={() => action("create")}>
              <FolderPlus />
              New library
            </Button>
          </div>
        </fieldset>
        <div className="lm-main">
          <div className="lm-body" key={entry?.id}>
            {error && (
              <div role="alert">
                {error}
                <Icon
                  label="Dismiss message"
                  icon={X}
                  onClick={() => fail("")}
                />
              </div>
            )}
            {notice && (
              <p role="status">
                <CircleCheck />
                {notice}
              </p>
            )}
            {job ? (
              <div className="lm-job">
                <h3>{jobs[job][0]}</h3>
                <progress
                  aria-label={jobs[job][0]}
                  value={total ? done : undefined}
                  max={total || 1}
                />
                <p role="status">
                  {total
                    ? bytes(done) + " of " + bytes(total)
                    : done
                      ? bytes(done) + " checked"
                      : "Checking files…"}
                </p>
                <button
                  className="secondary"
                  disabled={cancelling}
                  onClick={cancel}
                >
                  {cancelling ? "Cancelling…" : "Cancel operation"}
                </button>
              </div>
            ) : !entry ? (
              <div className="lm-empty">
                <LibraryBig />
                <h3>
                  {registry
                    ? query
                      ? "No matching libraries"
                      : "Your libraries"
                    : "Library Manager"}
                </h3>
                {registry ? (
                  <p>
                    {query
                      ? "Search by display name or folder location."
                      : "Create a library or open an existing folder on this device or an external drive."}
                  </p>
                ) : busy ? (
                  <p>Loading libraries…</p>
                ) : (
                  <button className="secondary" onClick={() => manage("list")}>
                    Retry
                  </button>
                )}
              </div>
            ) : (
              <fieldset disabled={busy}>
                <div className="lm-row lm-identity">
                  <Badge item={entry} />
                  <div>
                    <h2>{entry.name}</h2>
                    <span>
                      {count(entry.count)} assets · {bytes(entry.bytes)}{" "}
                      originals
                    </span>
                  </div>
                  <Icon
                    label={entry.pinned ? "Unpin library" : "Pin library"}
                    icon={Pin}
                    aria-pressed={entry.pinned}
                    onClick={() =>
                      manage("update", entry.id, { pinned: !entry.pinned })
                    }
                  />
                  <Icon
                    label="Customize library"
                    icon={Pencil}
                    onClick={() => show("edit")}
                  />
                </div>
                <div className="lm-row lm-path">
                  <span>{entry.path}</span>
                  <Icon
                    icon={FolderSearch}
                    label="Reveal library location"
                    onClick={() => manage("reveal", entry.id)}
                  />
                </div>
                {panel === "edit" ? (
                  <Customize
                    entry={entry}
                    save={(patch) => manage("update", entry.id, patch)}
                    cancel={overview}
                  />
                ) : panel === "copy" || panel === "relocate" ? (
                  <Transfer
                    entry={entry}
                    mode={panel}
                    start={(name) => storage(panel, name)}
                    cancel={overview}
                  />
                ) : panel === "remove" ||
                  panel === "relink" ||
                  panel === "clean" ? (
                  <>
                    <h3>{confirmations[panel].title}</h3>
                    <p>{confirmations[panel].help}</p>
                    <div className="lm-row">
                      <Button
                        onClick={() =>
                          panel === "remove"
                            ? manage("remove", entry.id)
                            : panel === "relink"
                              ? action("relink", entry.id)
                              : storage("clean")
                        }
                      >
                        {confirmations[panel].button}
                      </Button>
                      <button onClick={back}>Cancel</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="lm-tabs">
                      <button
                        aria-pressed={panel === "overview"}
                        onClick={overview}
                      >
                        <Database />
                        Overview
                      </button>
                      <button
                        aria-pressed={panel === "storage"}
                        onClick={() => show("storage")}
                      >
                        <HardDrive />
                        Storage
                      </button>
                    </div>
                    {panel === "storage" ? (
                      <Usage
                        data={entry.storage}
                        active={active && !disconnected}
                        measure={() => storage("measure")}
                        clean={() => show("clean")}
                      />
                    ) : (
                      <Overview
                        entry={entry}
                        active={active}
                        disconnected={disconnected}
                        action={action}
                        show={show}
                        check={() => manage("check", entry.id)}
                      />
                    )}
                  </>
                )}
              </fieldset>
            )}
          </div>
          {registry && (
            <label className="lm-start">
              <House />
              On startup
              <select
                disabled={busy}
                value={startup}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === "none") setReopen(false);
                  else
                    void manage(
                      "default",
                      value === "last" ? undefined : value,
                    );
                }}
              >
                <option value="none">No library</option>
                <option value="last">Last active library</option>
                <optgroup label="Open a specific library">
                  {registry.entries.map((e) => (
                    <option key={e.id} value={e.id} title={e.path}>
                      {names.get(e.name) === 1
                        ? e.name
                        : e.name + " · " + e.path}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          )}
        </div>
      </div>
    </Modal>
  );
}

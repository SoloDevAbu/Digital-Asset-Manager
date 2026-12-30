import { Channel } from "@tauri-apps/api/core";
import { useEffect, useState, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ScanText,
  ScanSearch,
  ShieldCheck,
  Download,
  Search,
  Tag,
  Settings2,
} from "lucide-react";
import { Modal } from "../shell/Settings";
import { useOrg } from "../organization/store";
import { Preview } from "../assets/Preview";
import { size } from "../library/types";
import {
  key,
  request,
  settings,
  type Config,
  type Counts,
  type Details,
  type Hit,
} from "./bridge";
import { Indexer } from "./indexer";
import "./workspace.css";

const models = [
  {
    kind: "vision",
    icon: ScanSearch,
    name: "OpenCLIP · ViT-B/32",
    version: "LAION-400M e32 · MIT",
    bytes: 606516762,
    usage:
      "Search by meaning, match images and suggest tags. Allow 512 MB free for Compact or 1 GB for FP32.",
  },
  {
    kind: "ocr",
    icon: ScanText,
    name: "English OCR",
    version: "Tesseract fast 4.1.0 · Apache 2.0",
    bytes: 4113088,
    usage: "Read text in images and PDFs. Allow 256 MB of free RAM.",
  },
] as const;
type Kind = "vision" | "ocr";
export default function Workspace({
  view,
  close,
  refresh,
}: {
  view?: { tab: string; id: number };
  close: () => void;
  refresh: () => void;
}) {
  const { lib, edit } = useOrg();
  const { session } = lib;
  const [config, setConfig] = useState(() => settings(lib));
  const [installed, setInstalled] = useState({
    vision: false,
    ocr: false,
    compact: false,
  });
  const [compact, choose] = useState(true);
  const [tab, setTab] = useState("Settings");
  const [status, setStatus] = useState("");
  const [issue, error] = useState("");
  const [stats, statsSet] = useState<Counts>();
  const [transfer, setTransfer] = useState<Kind>();
  const [done, progress] = useState(0);
  const [epoch, start] = useState(0);
  const runner = useRef<Indexer | undefined>(undefined);
  const current = useRef({ edit, refresh, view });
  current.current = { edit, refresh, view };
  const last = useRef(lib.counts);
  const fail = (e: unknown) => error(String(e));
  function save(c: Config) {
    localStorage.setItem(key(lib), JSON.stringify(c));
    setConfig(c);
    window.dispatchEvent(new Event("ai-settings"));
  }
  function counts() {
    void request<Counts>(session, "status").then(statsSet).catch(fail);
  }
  function packages() {
    void request<typeof installed>(session, "packages")
      .then(setInstalled)
      .catch(fail);
  }
  useEffect(() => {
    if (view) {
      setTab(config.enabled ? view.tab : "Settings");
      counts();
      packages();
    }
  }, [view]);
  useEffect(() => {
    if (!transfer) return;
    const off = listen<[Kind, number]>("ai-transfer", ({ payload: [k, n] }) => {
      if (k === transfer) progress(n);
    }).catch(() => undefined);
    return () => {
      void off.then((f) => f?.());
    };
  }, [transfer]);
  useEffect(() => {
    if (!config.enabled) return;
    let live = true;
    setStatus("Opening index…");
    let changed = false;
    const begin = async () => {
      const n = await request<number>(session, "activate", config);
      if (!live) return;
      start(n);
      if (config.paused) {
        setStatus("Indexing paused");
        return;
      }
      runner.current = new Indexer(
        session,
        n,
        config,
        (r) => current.current.edit(r),
        (s, id) => {
          if (!live) return;
          setStatus(s);
          window.dispatchEvent(new CustomEvent("ai-index", { detail: id }));
          if (id) changed = true;
          if (changed && !id && s !== "Checking index…") {
            changed = false;
            current.current.refresh();
            if (current.current.view) counts();
          }
        },
      );
      runner.current.wake();
    };
    const priority = (e: Event) =>
      runner.current?.wake((e as CustomEvent<number>).detail);
    window.addEventListener("ai-priority", priority);
    void begin().catch((e) => {
      if (live) {
        fail(e);
        setStatus("Unavailable");
      }
    });
    return () => {
      live = false;
      runner.current?.stop();
      runner.current = undefined;
      window.removeEventListener("ai-priority", priority);
    };
  }, [config]);
  useEffect(() => {
    const previous = last.current;
    last.current = lib.counts;
    runner.current?.wake(
      0,
      lib.counts.trash !== previous.trash || lib.counts.all < previous.all,
    );
  }, [lib.counts.all, lib.counts.trash]);
  useEffect(() => {
    if (
      view &&
      status.startsWith("Indexed ") &&
      Number(status.split(" ")[1]) % 128 === 0
    )
      counts();
  }, [status]);
  async function change(action: string, kind: Kind) {
    error("");
    const install = ["download", "local"].includes(action);
    const converting = action === "optimize";
    if (
      converting &&
      !confirm(
        "Convert the shared model to Compact and remove FP32? Each enabled library will reindex images on its next activation. Existing tags stay. Reinstall the full package to switch back.",
      )
    )
      return;
    if (install || converting) {
      progress(0);
      setTransfer(kind);
    }
    try {
      await request(session, action, { kind, compact });
      if (install || converting || action === "remove") counts();
      if (converting) window.dispatchEvent(new Event("ai-settings"));
      if (install || action === "remove") save({ ...config, [kind]: install });
    } catch (e) {
      if (!String(e).includes("Transfer stopped")) fail(e);
    } finally {
      if (install || converting) setTransfer(undefined);
      packages();
    }
  }
  async function stop() {
    save({ ...config, enabled: false, paused: false });
    start(0);
    setStatus("");
    await request(session, "disable");
  }
  async function clear(rebuild: boolean) {
    if (
      !confirm(
        rebuild
          ? "Delete the derived indexes and process the selected models again?"
          : "Delete all generated text, vectors and suggestion decisions in this library? Accepted tags and originals stay.",
      )
    )
      return;
    await stop();
    await request(session, "clear", { kind: "all" });
    counts();
    current.current.refresh();
    if (rebuild) save({ ...config, enabled: true, paused: false });
  }
  if (!view) return null;
  const available =
    (config.vision && installed.vision) || (config.ocr && installed.ocr);
  return (
    <Modal title="Local AI" close={close}>
      <div className="local-ai">
        <div className="ai-tabs" role="group" aria-label="Local AI views">
          {(["Search", "Suggestions", "Settings"] as const).map((t, i) => {
            const Icon = [Search, Tag, Settings2][i];
            return (
              <button
                key={t}
                aria-pressed={t === tab}
                onClick={() => setTab(t)}
              >
                <Icon size={15} />
                {t}
              </button>
            );
          })}
          <small>
            <ShieldCheck size={15} />
            On this device
          </small>
        </div>
        {issue && <p role="alert">{issue}</p>}
        {tab === "Settings" ? (
          <>
            <div className="ai-heading">
              <div>
                <h3>Intelligence for {lib.name}</h3>
                <p>
                  Optional and private. Only Download contacts the model
                  publisher.
                </p>
              </div>
              <button
                className="ai-main"
                disabled={!!transfer || (!config.enabled && !available)}
                onClick={() => {
                  error("");
                  if (config.enabled) void stop().catch(fail);
                  else save({ ...config, enabled: true, paused: false });
                }}
              >
                {config.enabled ? "Disable AI" : "Enable AI"}
              </button>
            </div>
            <div className="ai-packages">
              {models.map(
                ({ kind, name, version, usage, bytes, icon: Icon }) => (
                  <article key={kind}>
                    <Icon size={23} />
                    <h3>{name}</h3>
                    <small>{version}</small>
                    <p>{usage}</p>
                    <strong>
                      {installed[kind]
                        ? kind === "vision" && installed.compact
                          ? "Compact · 172.1 MB installed"
                          : size(bytes) + " installed"
                        : kind === "vision" && compact
                          ? "606.5 MB download · 172.1 MB installed"
                          : size(bytes) + " download & installed"}
                    </strong>
                    {transfer === kind ? (
                      <>
                        {kind === "vision" &&
                          (installed.vision || (done === bytes && compact)) && (
                            <small>Converting locally…</small>
                          )}
                        <progress
                          max={bytes}
                          value={installed[kind] ? undefined : done}
                        />
                        <div>
                          <button onClick={() => void change("pause", kind)}>
                            Pause
                          </button>
                          <button onClick={() => void change("cancel", kind)}>
                            Cancel
                          </button>
                        </div>
                      </>
                    ) : installed[kind] ? (
                      <div>
                        <label>
                          <input
                            type="checkbox"
                            disabled={config.enabled}
                            checked={config[kind]}
                            onChange={(e) =>
                              save({ ...config, [kind]: e.target.checked })
                            }
                          />
                          Use in library
                        </label>
                        {kind === "vision" && !installed.compact && (
                          <button
                            disabled={config.enabled || !!transfer}
                            onClick={() => void change("optimize", kind)}
                          >
                            Convert to Compact
                          </button>
                        )}
                        <button
                          disabled={config.enabled || !!transfer}
                          onClick={() => void change("remove", kind)}
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <>
                        {kind === "vision" && (
                          <>
                            <label>
                              Storage
                              <select
                                aria-label="Vision model storage"
                                value={compact ? "compact" : "full"}
                                disabled={config.enabled || !!transfer}
                                onChange={(e) =>
                                  choose(e.target.value === "compact")
                                }
                              >
                                <option value="compact">Compact · INT8</option>
                                <option value="full">Original · FP32</option>
                              </select>
                            </label>
                            {compact && (
                              <small>
                                Download converts locally. Allow 800 MB free, or
                                select an unpacked compact folder.
                              </small>
                            )}
                          </>
                        )}
                        <div>
                          <button
                            disabled={config.enabled || !!transfer}
                            onClick={() => void change("download", kind)}
                          >
                            <Download size={14} />
                            Download / resume
                          </button>
                          <button
                            disabled={config.enabled || !!transfer}
                            onClick={() => void change("local", kind)}
                          >
                            Local folder
                          </button>
                        </div>
                        <button
                          disabled={!!transfer}
                          onClick={() => void change("cancel", kind)}
                        >
                          Discard partial download
                        </button>
                      </>
                    )}
                  </article>
                ),
              )}
            </div>
            <div className="ai-heading">
              <h3>Library index</h3>
              <small>
                {status || "Disabled"} · {size(stats?.bytes || 0)} of derived
                content
              </small>
            </div>
            {stats && (
              <p>
                {stats.vision} / {stats.images} images indexed · {stats.ocr} /{" "}
                {stats.total} text scans · {stats.errors[0] + stats.errors[1]}{" "}
                failed
              </p>
            )}
            <div className="ai-row">
              <select
                aria-label="CPU use"
                value={config.balanced ? "balanced" : "low"}
                onChange={(e) =>
                  save({ ...config, balanced: e.target.value === "balanced" })
                }
              >
                <option value="low">Low CPU · 1 thread</option>
                <option value="balanced">Balanced · 2 threads</option>
              </select>
              {config.enabled && (
                <>
                  <button
                    onClick={() => save({ ...config, paused: !config.paused })}
                  >
                    {config.paused ? "Resume" : "Pause"}
                  </button>
                  <button onClick={() => void stop().catch(fail)}>
                    Cancel indexing
                  </button>
                </>
              )}
              <button
                disabled={!available}
                onClick={() => void clear(true).catch(fail)}
              >
                Rebuild
              </button>
              <button onClick={() => void clear(false).catch(fail)}>
                Delete AI data
              </button>
            </div>
            <p>
              Completed items survive cancellation. Disable AI to change
              packages. Search recognized text with <code>ocr:"Sign up"</code>.
            </p>
            <Rules config={config} save={save} />
          </>
        ) : !config.enabled || !config.vision || !epoch ? (
          <p>Enable OpenCLIP in Settings to use {tab.toLowerCase()}.</p>
        ) : tab === "Search" ? (
          <Find
            id={view.id}
            epoch={epoch}
            config={config}
            stats={stats}
            close={close}
          />
        ) : (
          <Suggestions id={view.id} close={close} />
        )}
      </div>
    </Modal>
  );
}
function Rules({
  config,
  save,
}: {
  config: Config;
  save: (c: Config) => void;
}) {
  const [labels, set] = useState(config.labels.join(", "));
  const [auto, rule] = useState(config.auto);
  const names = [
    ...new Set(
      labels
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  return (
    <details>
      <summary>Category vocabulary & automatic tags</summary>
      <p>
        Up to 32 comma-separated labels. New analyses use these labels. Rebuild
        to update older suggestions.
      </p>
      <textarea
        value={labels}
        aria-label="Categories"
        onChange={(e) => set(e.target.value)}
      />
      <div className="ai-row">
        <select
          value={auto}
          aria-label="Automatic tagging"
          onChange={(e) => rule(+e.target.value)}
        >
          <option value={0}>Review before tagging</option>
          {[0.25, 0.3, 0.35, 0.4].map((n) => (
            <option key={n} value={n}>
              Add best tag at cosine ≥ {n}
            </option>
          ))}
        </select>
        <button
          disabled={
            names.length > 32 ||
            names.some((x) => new TextEncoder().encode(x).length > 96)
          }
          onClick={() => {
            if (
              !auto ||
              confirm(
                "Automatically add qualifying tags to newly analyzed images? You can undo tag changes.",
              )
            )
              save({ ...config, labels: names, auto });
          }}
        >
          Save rules
        </button>
      </div>
    </details>
  );
}

function Find({
  id,
  epoch,
  config,
  stats,
  close,
}: {
  id: number;
  epoch: number;
  config: Config;
  stats?: Counts;
  close: () => void;
}) {
  const { lib, cache, go, pages } = useOrg();
  const [source, setSource] = useState(id);
  const [text, set] = useState("");
  const [hits, result] = useState<Hit[]>();
  const [min, threshold] = useState(id ? 0.65 : 0.18);
  const [skip, exclude] = useState(false);
  const [filter, scope] = useState(!id);
  const [busy, working] = useState(false);
  const [issue, error] = useState("");
  const ticket = useRef(0);
  const stop = () => {
    ticket.current++;
    working(false);
    void request(lib.session, "stopSearch").catch(() => {});
  };
  const run = async (limit = 40) => {
    const n = ++ticket.current;
    working(true);
    error("");
    const query = filter
      ? pages.query
      : { scope: "all", order: "added", text: "", format: "" };
    try {
      const progress =
        "transformCallback" in
        ((window as Window & { __TAURI_INTERNALS__?: object })
          .__TAURI_INTERNALS__ || {})
          ? new Channel<Hit[]>()
          : undefined;
      if (progress)
        progress.onmessage = (batch) => {
          if (ticket.current === n) result(batch);
        };
      const items = await request<Hit[]>(lib.session, "search", {
        progress,
        epoch,
        id: source,
        text,
        min,
        query,
        skip,
        limit,
        balanced: config.balanced,
      });
      if (n === ticket.current) result(items);
    } catch (e) {
      if (n === ticket.current) error(String(e));
    } finally {
      if (n === ticket.current) working(false);
    }
  };
  useEffect(() => {
    if (source) void run();
    return stop;
  }, []);
  return (
    <>
      <form
        className="ai-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        {source ? (
          <button
            type="button"
            onClick={() => {
              stop();
              setSource(0);
              threshold(0.18);
              result(undefined);
            }}
          >
            Related to image #{source} ×
          </button>
        ) : (
          <input
            type="search"
            autoFocus
            placeholder="Describe a scene, layout or subject…"
            aria-label="Semantic query"
            value={text}
            onChange={(e) => set(e.target.value)}
          />
        )}
        <button
          className="ai-main"
          disabled={busy || (!source && !text.trim())}
        >
          Search by meaning
        </button>
        {busy && (
          <button type="button" onClick={stop}>
            Cancel
          </button>
        )}
      </form>
      <div className="ai-row">
        <label>
          Minimum similarity {min.toFixed(2)}
          <input
            type="range"
            value={min}
            onChange={(e) => threshold(+e.target.value)}
            min="0"
            max="1"
            step=".01"
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={filter}
            onChange={(e) => scope(e.target.checked)}
          />
          Current scope & filters
        </label>
        {!!source && (
          <label>
            <input
              type="checkbox"
              checked={skip}
              onChange={(e) => exclude(e.target.checked)}
            />
            Hide near-duplicates
          </label>
        )}
      </div>
      <p>
        {stats ? stats.images - stats.vision + " images unindexed · " : ""}
        Ranked by semantic cosine similarity. Color and duplicate searches are
        separate.
      </p>
      {issue && <p role="alert">{issue}</p>}
      {busy ? (
        <p role="status">Searching locally…</p>
      ) : hits?.length === 0 ? (
        <p>No matches. Try a lower threshold or a wider scope.</p>
      ) : null}
      <div className="ai-results">
        {hits?.map((h) => (
          <button
            key={h.id}
            onClick={() => {
              close();
              go("asset:" + h.id);
            }}
          >
            <Preview cache={cache} source={h.preview} />
            <span>{h.name}</span>
            <strong>{h.score.toFixed(3)}</strong>
          </button>
        ))}
      </div>
      {!!hits?.length && hits.length % 40 === 0 && hits.length < 1000 && (
        <button onClick={() => void run(hits.length + 40)}>Show more</button>
      )}
    </>
  );
}

function Suggestions({ id, close }: { id: number; close: () => void }) {
  const { lib, cache, edit, go, fail } = useOrg();
  const [items, set] = useState<Details["items"]>([]);
  const [label, filter] = useState("");
  const [only, select] = useState(id);
  const [version, reload] = useState(0);
  const [names, rename] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void request<Details>(lib.session, "details", { id: only, label })
      .then((d) => {
        if (live) set(d.items.filter((s) => s.decision === null));
      })
      .catch((e) => fail(String(e)));
    return () => {
      live = false;
    };
  }, [version, label, only]);
  async function accept(ids: number[], label: string, name: string) {
    if (
      await edit({
        action: "aiAccept",
        kind: "tag",
        ids,
        name,
        description: label,
      })
    )
      reload((v) => v + 1);
  }
  return (
    <>
      <h3>Suggested categories</h3>
      <p>
        Scores measure relevance. Accepting adds a tag and keeps existing
        organization intact.
      </p>
      <div className="ai-row">
        {!!only && <button onClick={() => select(0)}>Show all assets</button>}
        {label && (
          <>
            <button onClick={() => filter("")}>{label} ×</button>
            <button
              className="ai-main"
              disabled={!items.length}
              onClick={() => {
                if (
                  confirm(
                    "Add " + label + " to " + items.length + " listed assets?",
                  )
                )
                  void accept(
                    items.map((i) => i.id),
                    label,
                    label,
                  );
              }}
            >
              Accept listed ({items.length})
            </button>
          </>
        )}
      </div>
      {!items.length && <p>No pending suggestions. Reopen after indexing.</p>}
      {items.map((s) => {
        const k = s.id + "/" + s.label;
        const name = names[k] ?? s.label;
        return (
          <div className="ai-review" key={k}>
            <button
              onClick={() => {
                close();
                go("asset:" + s.id);
              }}
            >
              <Preview cache={cache} source={s.preview} />
              <span>{s.name}</span>
            </button>
            <button
              title="Review this category together"
              onClick={() => filter(s.label)}
            >
              {s.label} · {s.score.toFixed(3)}
            </button>
            <input
              aria-label="Tag name"
              value={name}
              onChange={(e) => rename({ ...names, [k]: e.target.value })}
            />
            <button
              disabled={!name.trim()}
              onClick={() => void accept([s.id], s.label, name)}
            >
              Accept
            </button>
            <button
              onClick={() =>
                void request(lib.session, "reject", {
                  id: s.id,
                  label: s.label,
                })
                  .then(() => reload((v) => v + 1))
                  .catch((e) => fail(String(e)))
              }
            >
              Reject
            </button>
          </div>
        );
      })}
    </>
  );
}

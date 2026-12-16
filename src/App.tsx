import { Imports } from "./import/Imports";
import { SelectionBar } from "./assets/SelectionBar";
import "./import/import.css";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  CircleCheck,
  Database,
  FolderOpen,
  FolderPlus,
  Images,
  LoaderCircle,
  X,
} from "lucide-react";
import { Sidebar, type Action } from "./shell/Sidebar";
import { Toolbar } from "./shell/Toolbar";
import { Handle, Icon } from "./shell/controls";
import { Settings, Create } from "./shell/Settings";
import { shortcut } from "./shell/shortcuts";
import { Grid } from "./assets/Grid";
import { Inspector } from "./assets/Inspector";
import {
  count,
  defaultQuery,
  sections,
  type Library,
  type Query,
  type Selection,
  type Update,
} from "./library/types";
import { usePreferences } from "./library/preferences";
import { Pages, Thumbs } from "./library/resources";
import { Button } from "@/components/ui/button";

function Activity({ cache }: { cache: Thumbs }) {
  const pending = useSyncExternalStore(cache.subscribe, cache.pending);
  return (
    <span>
      {pending ? (
        <>
          <LoaderCircle />
          Loading {pending} previews
        </>
      ) : (
        <>
          <CircleCheck className="ready" />
          Ready
        </>
      )}
    </span>
  );
}

export function App() {
  const { prefs, change } = usePreferences();
  const [lib, setLib] = useState<Library | null>(null);
  const [busy, setBusy] = useState(prefs.reopen && isTauri());
  const switching = useRef(false);
  const [error, fail] = useState("");
  const [dialog, setDialog] = useState("");
  const [history, move] = useState({ list: ["all"], index: 0 });
  const scope = history.list[history.index];
  const [options, setOptions] = useState(defaultQuery);
  const [text, type] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const [total, setTotal] = useState(0);
  const [chosen, setChosen] = useState(new Map<number, Selection>());
  const selection = [...chosen.values()].at(-1) ?? null;
  const choose = useCallback((next: Selection | null, extend = false) => {
    setChosen((old) => {
      const items = extend ? new Map(old) : new Map<number, Selection>();
      if (next) {
        if (items.has(next.asset.id)) items.delete(next.asset.id);
        else if (items.size < 1000) items.set(next.asset.id, next);
      }
      return items;
    });
  }, []);
  const [revision, refresh] = useState(0);
  const [epoch, reset] = useState(0);
  const session = lib?.session || 0;
  const query = useMemo(() => ({ ...options, scope }), [options, scope]);
  const pages = useMemo(() => new Pages(session, query), [session, query]);
  const cache = useMemo(
    () => new Thumbs(session, prefs.workers, prefs.disk, prefs.memory),
    [session, prefs.workers, prefs.disk, prefs.memory, epoch],
  );
  useEffect(() => () => cache.dispose(), [cache]);
  const filter = useCallback((patch: Partial<Query>) => {
    choose(null);
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);
  useEffect(() => {
    if (options.text === text.trim()) return;
    const delay = setTimeout(() => filter({ text: text.trim() }), 60);
    return () => clearTimeout(delay);
  }, [text, options.text, filter]);
  function go(next: string, index?: number) {
    const list =
      index === undefined
        ? [...history.list.slice(0, history.index + 1), next].slice(-80)
        : history.list;
    move({ list, index: index ?? list.length - 1 });
    type("");
    filter({ format: "", text: "" });
  }
  async function action(a: Action, name?: string) {
    if (switching.current || !isTauri()) return;
    if (a === "create" && !name) {
      setDialog("create");
      return;
    }
    setDialog("");
    switching.current = true;
    setBusy(true);
    fail("");
    try {
      const result = await invoke<Library | null>("library_action", {
        action: a,
        name,
      });
      if (result || a === "close") {
        setLib(result);
        setTotal(result?.counts.all || 0);
        choose(null);
        move({ list: ["all"], index: 0 });
        type("");
        setOptions(defaultQuery);
      }
    } catch (err) {
      fail(String(err));
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (prefs.reopen && isTauri()) void action("restore");
  }, []);
  function apply(result: Library) {
    setLib((old) => (old?.session === result.session ? result : old));
    pages.invalidate();
    refresh((n) => n + 1);
  }
  async function manage(action: string, confirm = false) {
    try {
      const result = await invoke<Library>("manage_assets", {
        session,
        action,
        ids: [...chosen.keys()],
        confirm,
      });
      if (!["name", "path", "open", "reveal"].includes(action)) {
        apply(result);
        choose(null);
      }
    } catch (e) {
      fail(String(e));
    }
  }
  const update: Update = async (id, changes) => {
    try {
      const result = await invoke<Library>("update", {
        session,
        id,
        ...changes,
      });
      setLib((prev) => (prev?.session === session ? result : prev));
      if (changes.favorite !== undefined) pages.invalidate();
      setChosen((prev) => {
        const old = prev.get(id);
        if (!old) return prev;
        const next = new Map(prev);
        if (scope === "favorites" && changes.favorite === false)
          next.delete(id);
        else next.set(id, { ...old, asset: { ...old.asset, ...changes } });
        return next;
      });
      refresh((n) => n + 1);
    } catch (err) {
      fail(String(err));
    }
  };
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog || document.querySelector('[role="dialog"]')) return;
      switch (shortcut(e)) {
        case "search":
          search.current?.focus();
          search.current?.select();
          break;
        case "settings":
          setDialog("General");
          break;
        case "sidebar":
          change({ sidebar: !prefs.sidebar });
          break;
        case "inspector":
          change({ inspector: !prefs.inspector });
          break;
        case "larger":
          change({ zoom: Math.min(320, prefs.zoom + 12) });
          break;
        case "smaller":
          change({ zoom: Math.max(112, prefs.zoom - 12) });
          break;
        case "escape":
          if (document.activeElement === search.current) {
            type("");
            search.current?.blur();
          } else choose(null);
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [prefs, dialog]);
  const group = scope.startsWith("tag:") ? lib?.tags : lib?.folders;
  const title =
    (scope.startsWith("asset:") ? "Existing asset" : sections[scope]) ||
    group?.find(([id]) => scope.endsWith(":" + id))?.[1] ||
    "Assets";
  return (
    <div
      className="app"
      style={
        {
          "--left": prefs.left + "px",
          "--right": prefs.right + "px",
        } as React.CSSProperties
      }
    >
      <div className="workspace">
        {prefs.sidebar && (
          <aside className="sidebar">
            <Sidebar
              lib={lib}
              scope={scope}
              go={go}
              settings={setDialog}
              toggle={() => change({ sidebar: false })}
              action={action}
            />
            <Handle side="left" prefs={prefs} change={change} />
          </aside>
        )}
        <main>
          <Toolbar
            onImport={() => setDialog("import")}
            title={title}
            lib={lib}
            query={query}
            filter={filter}
            search={search}
            text={text}
            type={type}
            back={history.index ? () => go("", history.index - 1) : undefined}
            forward={
              history.index < history.list.length - 1
                ? () => go("", history.index + 1)
                : undefined
            }
            prefs={prefs}
            change={change}
            settings={setDialog}
            action={action}
          />
          {error && (
            <div role="alert">
              {error}
              <Icon label="Dismiss error" icon={X} onClick={() => fail("")} />
            </div>
          )}
          <div className="content">
            {busy ? (
              <div className="empty">
                <LoaderCircle />
                Opening library…
              </div>
            ) : lib ? (
              <Grid
                liveTotal={lib.counts.all}
                chosen={chosen}
                onImport={() => setDialog("import")}
                key={JSON.stringify([session, query])}
                pages={pages}
                cache={cache}
                zoom={prefs.zoom}
                selection={selection}
                choose={choose}
                total={total}
                setTotal={setTotal}
                revision={revision}
              />
            ) : (
              <div className="empty welcome">
                <div className="illustration">
                  <Images size={38} />
                </div>
                <h2>Welcome to Asset Manager</h2>
                <p>
                  {isTauri()
                    ? "Create a local library or open an existing one."
                    : "Open the desktop app to manage local libraries."}
                </p>
                <div>
                  <Button
                    disabled={!isTauri()}
                    onClick={() => action("create")}
                  >
                    <FolderPlus />
                    New library
                  </Button>
                  <button
                    className="secondary"
                    disabled={!isTauri()}
                    onClick={() => action("open")}
                  >
                    <FolderOpen />
                    Open library
                  </button>
                </div>
              </div>
            )}
            {lib && prefs.inspector && (
              <aside className="inspector">
                <Handle side="right" prefs={prefs} change={change} />
                <Inspector
                  key={session + ":" + selection?.asset.id}
                  asset={selection?.asset}
                  session={session}
                  cache={cache}
                  close={() => change({ inspector: false })}
                  update={update}
                  revision={revision}
                />
              </aside>
            )}
          </div>
        </main>
      </div>
      {lib && (
        <>
          <SelectionBar
            key={session + ":" + scope + ":" + [...chosen.keys()].join(",")}
            selected={chosen}
            clear={() => choose(null)}
            trash={scope === "trash"}
            trashCount={lib.counts.trash}
            act={manage}
          />
          <Imports
            key={session}
            session={session}
            workers={prefs.workers}
            open={dialog === "import"}
            close={() => setDialog("")}
            update={(result) => {
              if (pages.pinned !== undefined)
                setLib((old) =>
                  old?.session === result.session ? result : old,
                );
              else apply(result);
            }}
            locate={(id) => go("asset:" + id)}
            fail={fail}
          />
        </>
      )}
      <footer>
        <span>
          <Database />
          {count(lib?.counts.all)} assets
        </span>
        <span>{chosen.size} selected</span>
        <span className="path" title={lib?.path}>
          {lib?.path || "No library open"}
        </span>
        <div className="spacer" />
        <Activity cache={cache} />
        <span>{prefs.zoom} px</span>
      </footer>
      {dialog === "create" ? (
        <Create
          create={(name) => action("create", name)}
          close={() => setDialog("")}
        />
      ) : (
        dialog &&
        dialog !== "import" && (
          <Settings
            tab={dialog}
            setTab={setDialog}
            prefs={prefs}
            change={change}
            lib={lib}
            resetCache={() => reset((n) => n + 1)}
          />
        )
      )}
    </div>
  );
}

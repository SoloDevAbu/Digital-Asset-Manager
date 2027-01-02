import { lazy, Suspense } from "react";
import { listen } from "@tauri-apps/api/event";
import { containsColor } from "./colors/palette";
import { pending } from "./assets/properties";
import { Discovery, useSearch } from "./discovery/store";
import { Editor } from "./discovery/Editor";
import { Chips } from "./discovery/Search";
import "./discovery/discovery.css";
import { Imports } from "./import/Imports";
import { SelectionBar } from "./assets/SelectionBar";
import "./import/import.css";
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  OrganizationContext,
  selection,
  type Request,
} from "./organization/store";
import { Gestures } from "./organization/Gestures";
import { Breadcrumbs } from "./organization/Tree";
import { TagManager } from "./organization/Tags";
import "./organization/organization.css";
import { invoke, isTauri, Channel } from "@tauri-apps/api/core";
import {
  CircleCheck,
  Database,
  FolderOpen,
  FolderPlus,
  Images,
  ShieldCheck,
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
  sections,
  type Library,
  type Query,
  type Update,
} from "./library/types";
import { Picks, usePick } from "./library/selection";
import { defaultQuery, modes, type Asset } from "./library/types";
import { sizing, usePreferences, type Change } from "./library/preferences";
import { Pages, Thumbs } from "./library/resources";
import { Button } from "@/components/ui/button";
import { BackupSession } from "./library/backup/session";

const BackupManager = lazy(() => import("./library/backup/Manager"));
function BackupStatus({
  service,
  open,
}: {
  service: BackupSession;
  open: () => void;
}) {
  const { notice, action } = useSyncExternalStore(
    service.subscribe,
    service.read,
  );
  const running =
    action === "scheduled" || action === "full" || action === "incremental";
  if (!notice && !running) return null;
  return (
    <button onClick={open} aria-live="polite">
      <ShieldCheck />
      {running ? "Backing up…" : notice}
    </button>
  );
}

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

function Count({ picks }: { picks: Picks }) {
  const { count: n } = usePick(picks);
  return <span>{count(n)} selected</span>;
}
import { enabled as aiEnabled } from "./ai/bridge";
const LibraryManager = lazy(() => import("./library/Manager"));
const AIWorkspace = lazy(() => import("./ai/Workspace"));
const FontWorkspace = lazy(() => import("./fonts/Workspace"));
const Integrations = lazy(() => import("./shell/Integrations"));
const Review = lazy(() => import("./batch/Review"));
const Boards = lazy(() => import("./boards/Workspace"));
const ImageEditor = lazy(() => import("./edit/Editor"));
const Batch = lazy(() => import("./batch/Batch"));
function Actions({
  picks,
  ...props
}: { picks: Picks } & Omit<
  React.ComponentProps<typeof SelectionBar>,
  "selected" | "clear"
>) {
  const { focus, count, spans } = usePick(picks);
  return (
    <SelectionBar
      key={focus?.asset.id + ":" + count + ":" + spans[0]?.[0]}
      selected={focus ? new Map([[focus.asset.id, focus]]) : new Map()}
      amount={count}
      clear={picks.clear}
      {...props}
    />
  );
}
function Details({
  picks,
  ...props
}: { picks: Picks } & React.ComponentProps<typeof Inspector>) {
  const { focus, count } = usePick(picks);
  return (
    <Inspector
      key={count > 1 ? "many" : (focus?.asset.id ?? "empty")}
      multiple={count > 1}
      asset={focus?.asset}
      {...props}
    />
  );
}
export function App() {
  const { prefs, change: save } = usePreferences();
  const [lib, setLib] = useState<Library | null>(null);
  const [busy, setBusy] = useState(prefs.reopen && isTauri());
  const switching = useRef(false);
  const [error, fail] = useState("");
  const [dialog, setDialog] = useState("");
  const currentDialog = useRef(dialog);
  currentDialog.current = dialog;
  const [boardDrop, setBoardDrop] = useState<Record<string, unknown>>();
  useEffect(() => {
    function open(e: Event) {
      if (
        ["libraries", "backup"].includes(currentDialog.current) ||
        switching.current
      )
        return;
      if (pending()) return fail("Save or cancel your inspector edit first.");
      setBoardDrop((e as CustomEvent).detail);
      setDialog("boards");
    }
    window.addEventListener("dam-board-drop", open);
    return () => window.removeEventListener("dam-board-drop", open);
  }, []);
  const search = useRef<HTMLInputElement>(null);

  const importing = useMemo(() => ({ current: false }), [lib?.session]);
  const picks = useMemo(() => new Picks(), [lib?.session]);
  const finder = useSearch(lib, picks.clear, fail);
  const { options, history, filter, go } = finder;
  const { scope } = options;
  const change: Change = useCallback(
    (patch) => {
      if (patch.inspector === false && pending()) {
        fail("Save or cancel your inspector edit first.");
        return;
      }
      if (
        (patch.order && patch.order !== prefs.order) ||
        (patch.direction && patch.direction !== prefs.direction) ||
        (patch.group !== undefined && patch.group !== prefs.group)
      )
        picks.clear();
      if (options.text && options.relevance && (patch.order || patch.direction))
        filter({ relevance: false });
      save(patch);
    },
    [picks, prefs.order, prefs.direction, prefs.group, save, options],
  );
  const [version, changed] = useState<Record<string, number>>({ all: 0 });
  function invalidateOrganization(section?: string, summary = true) {
    changed((previous): Record<string, number> => {
      const next = (previous.latest ?? 0) + 1;
      if (!section) return { all: next, latest: next };
      return {
        ...previous,
        latest: next,
        [section]: next,
        ...(summary ? { summary: next } : {}),
      };
    });
  }
  const [progress, setProgress] = useState<number>();
  const editing = useRef(false);
  const [revision, refresh] = useState(0);
  const [epoch, reset] = useState(0);
  const session = lib?.session || 0;
  const backup = useMemo(() => new BackupSession(session), [session]);
  useEffect(() => backup.start(!!lib?.device_key), [backup]);
  const compose = useCallback(
    (location: Query, mapped = finder.mapped): Query => ({
      ...location,
      fuzzy: finder.prefs.fuzzy,
      mapped,
      order: prefs.order,
      direction: prefs.direction,
      group: location.scope === "fonts" ? "family" : prefs.group,
    }),
    [
      finder.prefs.fuzzy,
      finder.mapped,
      prefs.order,
      prefs.direction,
      prefs.group,
    ],
  );
  const query = useMemo(() => compose(options), [compose, options]);
  // Start only a committed navigation, after debounce. Overlap the first
  // page IPC with React reconciliation and measuring the new scrollport.
  const pendingPage = useRef<Pages | undefined>(undefined);
  const execute = useCallback(
    (value: string, explicit = false) => {
      const next = finder.execute(value, explicit);
      if (next && session && next.scope !== "fonts")
        pendingPage.current = Pages.begin(session, compose(next));
      return next;
    },
    [finder.execute, session, compose],
  );
  const [aiView, showAI] = useState<{ id: number; tab: string }>();
  const [mountedAI, mountAI] = useState(0);
  useEffect(() => {
    showAI(undefined);
    if (!lib) return;
    if (aiEnabled(lib)) mountAI(session);
    const open = (e: Event) => {
      if (pending()) {
        fail("Finish the inspector edit first.");
        return;
      }
      mountAI(session);
      showAI((e as CustomEvent).detail);
      setDialog("ai");
    };
    window.addEventListener("dam-ai", open);
    return () => window.removeEventListener("dam-ai", open);
  }, [session]);
  const [imageId, setEditing] = useState<number>();
  useEffect(() => {
    const start = (e: Event) => {
      if (!session || pending()) {
        fail("Finish the inspector edit first.");
        return;
      }
      setDialog("");
      setEditing((old) => old ?? (e as CustomEvent<number>).detail);
    };
    window.addEventListener("dam-edit-image", start);
    return () => window.removeEventListener("dam-edit-image", start);
  }, [session]);
  useEffect(() => setEditing(undefined), [session]);
  const Browser = scope === "fonts" ? FontWorkspace : Grid;
  const pages = useMemo(() => {
    const early = pendingPage.current;
    return early?.matches(session, query) ? early : new Pages(session, query);
  }, [session, query]);
  useLayoutEffect(() => {
    pendingPage.current = undefined;
  }, [pages]);
  const currentPages = useRef(pages);
  currentPages.current = pages;
  useEffect(() => {
    if (!session) return;
    let live = true;
    const stop = listen<number>("colors-changed", (e) => {
      if (!live || session !== e.payload) return;
      window.dispatchEvent(new Event("palette-index"));
      const current = currentPages.current;
      const q = current.query;
      if (
        containsColor(q.rules) ||
        /(?:color|dominant|palette|brightness|saturation|grayscale|temperature|indexed):/i.test(
          q.text,
        )
      ) {
        current.invalidate();
        picks.clear();
        refresh((n) => n + 1);
      }
    }).catch(() => undefined);
    return () => {
      live = false;
      void stop.then((fn) => fn?.());
    };
  }, [session, picks]);
  const cache = useMemo(
    () => new Thumbs(session, prefs.workers, prefs.disk, prefs.memory),
    [session, prefs.workers, prefs.disk, prefs.memory, epoch],
  );
  useEffect(() => () => cache.dispose(), [cache]);
  function showSettings(tab: string) {
    if (
      pending() &&
      ["duplicates", "boards", "libraries", "backup"].includes(tab)
    ) {
      fail("Save or cancel the inspector edit first.");
      return;
    }
    setDialog(tab);
  }
  useEffect(() => {
    if (!isTauri()) return;
    const off = listen("manage-libraries", () => {
      if (
        !switching.current &&
        !currentDialog.current &&
        !document.querySelector('[role="dialog"],[role="alertdialog"]')
      )
        showSettings("libraries");
    }).catch(() => undefined);
    const busy = listen("library-busy", () =>
      fail("Finish or cancel the library operation before closing."),
    ).catch(() => undefined);
    return () => {
      void off.then((fn) => fn?.());
      void busy.then((fn) => fn?.());
    };
  }, []);
  function replaceLibrary(result: Library | null) {
    pendingPage.current = result
      ? Pages.begin(result.session, compose(defaultQuery, false))
      : undefined;
    setLib(result);
    setBoardDrop(undefined);
    picks.clear();
    finder.reset();
    invalidateOrganization();
  }
  async function action(a: Action, name?: string) {
    if (switching.current || !isTauri()) return;
    if (pending()) {
      fail(
        "Save or cancel the pending inspector edit before switching libraries.",
      );
      return;
    }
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
        session,
        name,
      });
      if (result || a === "close") {
        replaceLibrary(result);
      }
    } catch (err) {
      fail(String(err));
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }
  useLayoutEffect(() => {
    if (prefs.reopen && isTauri()) void action("restore");
  }, []);
  function apply(result: Library) {
    setLib((old) => (old?.session === result.session ? result : old));
    pages.invalidate();
    invalidateOrganization();
    refresh((n) => n + 1);
  }
  async function pasteAssets() {
    if (pending()) throw Error("Save or cancel your inspector edit first.");
    const [kind, id] = scope.split(":");
    const destination =
      ["folder", "nested", "collection"].includes(kind) && Number(id)
        ? [kind === "nested" ? "folder" : kind, Number(id)]
        : undefined;
    const result = await invoke<{
      info: Library;
      duplicates: number;
      failed: number;
      items: Asset[];
    }>("board_import", {
      session,
      clipboard: true,
      dropped: false,
      destination,
    });
    apply(result.info);
    return (
      result.items.length +
      " available · " +
      result.duplicates +
      " duplicates · " +
      result.failed +
      " skipped"
    );
  }
  useEffect(() => {
    if (!session || !isTauri()) return;
    let alive = true;
    // Keep the newest import snapshot. Continuous transfers should not
    // force the grid to discard its pages for every individual image.
    let pendingInfo: Library | undefined;
    let timer: number | undefined;
    const flush = () => {
      timer = undefined;
      const next = pendingInfo;
      pendingInfo = undefined;
      if (!alive || !next || currentPages.current.session !== session) return;
      setLib((old) =>
        old?.session === session && (old.revision ?? 0) <= (next.revision ?? 0)
          ? next
          : old,
      );
      if (currentPages.current.pinned === undefined) {
        currentPages.current.invalidate();
        invalidateOrganization();
        refresh((n) => n + 1);
      }
    };
    const off = listen<{ info?: Library }>(
      "integration-update",
      ({ payload: { info } }) => {
        if (!alive || info?.session !== session) return;
        if ((pendingInfo?.revision ?? 0) <= (info.revision ?? 0))
          pendingInfo = info;
        timer ??= window.setTimeout(flush, 240);
      },
    ).catch(() => undefined);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      void off.then((f) => f?.());
    };
  }, [session]);
  async function edit(request: Request): Promise<boolean> {
    if (!lib) return false;
    if (editing.current) {
      fail("An edit is still running. Try again when it finishes.");
      return false;
    }
    fail("");
    const pick = picks.read();
    const { action, kind, value } = request;
    const assign = action === "assign";
    if (assign && !request.ids && !request.selection) {
      if (!pick.count) return false;
      request = { ...request, ...selection({ pages, picks }) };
    }
    editing.current = true;
    const timer = window.setTimeout(() => setProgress(0), 300);
    const real =
      "transformCallback" in
      ((window as Window & { __TAURI_INTERNALS__?: object })
        .__TAURI_INTERNALS__ || {});
    const channel = real ? new Channel<number>() : undefined;
    if (channel)
      channel.onmessage = (n) =>
        setProgress((x) => (x === undefined ? undefined : n));
    try {
      const result = await invoke<Library>("organize", {
        session,
        request,
        progress: channel,
      });
      if (!result || currentPages.current.session !== session) return false;
      setLib(result);
      invalidateOrganization(
        kind ? String(kind) : undefined,
        !["expand", "expandAll", "nested"].includes(String(action)),
      );
      if (["expand", "expandAll", "nested"].includes(String(action)))
        return true;
      const current = currentPages.current;
      const q = current.query;
      const stable =
        action !== "batchRename" &&
        q.scope === "all" &&
        !q.text &&
        !q.rules &&
        !["favorite", "stars"].includes(q.order) &&
        !(
          q.order === "name" &&
          (request.name === "name" || action === "undo" || action === "redo")
        );
      const direct = (request.ids as number[] | undefined)?.[0];
      const simple =
        stable &&
        current === pages &&
        (pick.count <= 1 ||
          pick.revision === (result.revision ?? 0) - 1 ||
          !real);
      const patch =
        action === "property" && request.name === "name"
          ? { name: String(request.description).trim().replace(/\s+/g, " ") }
          : kind === "favorite"
            ? { favorite: value === 2 ? !pick.focus?.asset.favorite : !!value }
            : kind === "rating"
              ? { stars: Number(value) }
              : kind === "label"
                ? { label: Number(value) || null }
                : {};
      if (simple && direct !== undefined && value !== 2) {
        current.patch(direct, patch, result.revision || current.revision);
      } else if (
        !assign ||
        !simple ||
        ["rating", "favorite", "label"].includes(String(kind))
      )
        current.invalidate();
      else current.revision = result.revision || current.revision;
      if (picks.read() === pick && pick.count) {
        if (simple) {
          const focus = pick.focus;
          picks.set(
            pick.spans,
            result.revision || pick.revision,
            focus && (direct === undefined || focus.asset.id === direct)
              ? { ...focus, asset: { ...focus.asset, ...patch } }
              : focus,
            pick.anchor,
          );
        } else picks.clear();
      }
      refresh((n) => n + 1);
      return true;
    } catch (e) {
      fail(String(e));
      return false;
    } finally {
      editing.current = false;
      clearTimeout(timer);
      setProgress(undefined);
    }
  }
  async function manage(action: string, confirm = false) {
    if (action === "favorite" || action === "unfavorite") {
      await edit({
        action: "assign",
        kind: "favorite",
        value: action === "favorite" ? 1 : 0,
      });
      return;
    }
    const { focus, spans, count, revision } = picks.read();
    const single = count === 1 && focus;
    try {
      if (action === "image" || action === "drag") {
        await invoke("share_assets", {
          session,
          request: {
            action,
            ids: single ? [single.asset.id] : [],
            selection: single
              ? undefined
              : { ranges: spans, query, revision, total: pages.total },
          },
        });
        return;
      }
      const result = await invoke<Library>("manage_assets", {
        session,
        action,
        confirm,
        ids: single ? [single.asset.id] : [],
        selection:
          !single && count && action !== "empty"
            ? { ranges: spans, query, revision, total: pages.total }
            : undefined,
      });
      if (!["name", "path", "paths", "open", "reveal"].includes(action)) {
        apply(result);
        picks.clear();
      }
    } catch (e) {
      fail(String(e));
      if (action === "delete" || action === "empty" || count > 1000) {
        picks.clear();
        try {
          apply(await invoke<Library>("storage_info", { session }));
        } catch {
          /* closed */
        }
      }
    }
  }
  const update: Update = (id, changes) => {
    void edit({
      action: "assign",
      ids: [id],
      kind: changes.favorite === undefined ? "rating" : "favorite",
      value: changes.stars ?? Number(changes.favorite),
    });
  };
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog || document.querySelector('[role="dialog"]')) return;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector(".popup,.context")
      )
        return;
      if (lib && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (e.shiftKey) {
          search.current?.blur();
          finder.open("filters");
        } else {
          search.current?.focus();
          search.current?.select();
        }
        return;
      }
      const { key, min, max } = sizing(prefs);
      if (
        !(e.target as HTMLElement)?.closest?.(
          "input,textarea,select,[contenteditable=true]",
        )
      ) {
        if (lib && !e.altKey) {
          const letter = e.key.toLowerCase();
          if (letter === "v" && (e.ctrlKey || e.metaKey) && isTauri()) {
            e.preventDefault();
            void pasteAssets()
              .then((msg) => {
                if (!msg.endsWith("· 0 skipped")) fail(msg);
              })
              .catch((e) => fail(String(e)));
            return;
          }
          if (
            (e.metaKey || e.ctrlKey) &&
            (letter === "z" || (letter === "y" && e.ctrlKey))
          ) {
            e.preventDefault();
            const redo = e.shiftKey || letter === "y";
            if (redo ? lib.redo : lib.undo)
              void edit({ action: redo ? "redo" : "undo" });
            return;
          }
          if (
            !e.metaKey &&
            !e.ctrlKey &&
            !e.shiftKey &&
            picks.read().count &&
            scope !== "trash" &&
            /^[0-5f]$/.test(letter)
          ) {
            e.preventDefault();
            void edit({
              action: "assign",
              kind: letter === "f" ? "favorite" : "rating",
              value: letter === "f" ? 2 : Number(letter),
            });
            return;
          }
        }
        if ((e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) {
          e.preventDefault();
          change({ mode: modes[+e.key - 1] });
          return;
        }
        if (
          (e.key === "Delete" || (e.metaKey && e.key === "Backspace")) &&
          picks.read().count
        ) {
          e.preventDefault();
          if (scope !== "trash" && !picks.read().focus?.asset.trashed)
            void manage("trash");
          return;
        }
      }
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
          change({ [key]: Math.min(max, prefs[key] + 12) });
          break;
        case "smaller":
          change({ [key]: Math.max(min, prefs[key] - 12) });
          break;
        case "escape":
          if (document.activeElement === search.current) {
            finder.execute("");
            search.current?.blur();
          } else if (picks.read().count) picks.clear();
          else if (options.text || options.rules || options.format) go(scope);
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [prefs, dialog, pages, lib]);
  const title =
    sections[scope] ||
    (scope.startsWith("asset:")
      ? "Existing asset"
      : scope.startsWith("rating:")
        ? scope.split(":")[1] + " stars"
        : scope.startsWith("tag:")
          ? "Tag"
          : scope.startsWith("collection:")
            ? "Collection"
            : scope.startsWith("label:")
              ? "Color label"
              : "Folder");
  return (
    <OrganizationContext.Provider
      value={
        lib
          ? { lib, go, pages, picks, cache, edit, scope, version, fail, error }
          : null
      }
    >
      <Discovery.Provider value={{ ...finder, execute }}>
        {lib && mountedAI === session && (
          <Suspense>
            <AIWorkspace
              key={session}
              view={dialog === "ai" ? aiView : undefined}
              close={() => setDialog("")}
              refresh={() => {
                const current = currentPages.current;
                if (
                  /ocr:/i.test(current.query.text) ||
                  JSON.stringify(current.query.rules || {}).includes('"ocr"')
                ) {
                  current.invalidate();
                  picks.clear();
                  refresh((n) => n + 1);
                }
              }}
            />
          </Suspense>
        )}
        {lib && (
          <Gestures
            key={session}
            viewed={(n) =>
              setLib((old) =>
                old?.session === session && old.counts.viewed !== n
                  ? { ...old, counts: { ...old.counts, viewed: n } }
                  : old,
              )
            }
          />
        )}
        {progress !== undefined && (
          <div className="org-progress" role="status">
            Updating library… {progress}%{" "}
            <button onClick={() => invoke("cancel_edit", { session })}>
              Cancel
            </button>
          </div>
        )}
        <div
          className="app"
          style={
            {
              ...Object.fromEntries(
                (lib?.labels || []).map(([id, , c]) => ["--label-" + id, c]),
              ),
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
                  settings={showSettings}
                  toggle={() => change({ sidebar: false })}
                  action={action}
                />
                <Handle side="left" prefs={prefs} change={change} />
              </aside>
            )}
            <main>
              <Toolbar
                onImport={() => setDialog("import")}
                title={finder.active?.name || title}
                lib={lib}
                query={query}
                filter={filter}
                search={search}
                back={
                  history.index ? () => go("", history.index - 1) : undefined
                }
                forward={
                  history.index < history.list.length - 1
                    ? () => go("", history.index + 1)
                    : undefined
                }
                prefs={prefs}
                change={change}
                settings={showSettings}
                action={action}
              />
              {lib && <Breadcrumbs />}
              {lib && <Chips pages={pages} />}
              {error && (
                <div role="alert">
                  {error}
                  <Icon
                    label="Dismiss error"
                    icon={X}
                    onClick={() => fail("")}
                  />
                </div>
              )}
              <div className="content">
                {busy ? (
                  <div className="empty">
                    <LoaderCircle />
                    Opening library…
                  </div>
                ) : lib ? (
                  <Suspense
                    fallback={<div className="empty">Opening fonts…</div>}
                  >
                    <Browser
                      restore={finder.scroll}
                      liveTotal={lib.counts.all}
                      importing={importing}
                      picks={picks}
                      prefs={prefs}
                      change={change}
                      act={manage}
                      update={update}
                      directImport={setDialog}
                      onImport={() => setDialog("import")}
                      key={
                        scope === "fonts"
                          ? session
                          : JSON.stringify([session, query])
                      }
                      pages={pages}
                      cache={cache}
                      revision={revision}
                    />
                  </Suspense>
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
                    {isTauri() && (
                      <button onClick={() => showSettings("backup")}>
                        <ShieldCheck /> Backup &amp; Recovery
                      </button>
                    )}
                  </div>
                )}
                {lib && prefs.inspector && (
                  <aside className="inspector">
                    <Handle side="right" prefs={prefs} change={change} />
                    <Details
                      picks={picks}
                      key={session}
                      session={session}
                      cache={cache}
                      close={() => change({ inspector: false })}
                      manage={manage}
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
              <Actions
                key={session + ":" + scope}
                picks={picks}
                openBatch={() =>
                  pending()
                    ? fail("Save or cancel the inspector edit first.")
                    : setDialog("batch")
                }
                trash={scope === "trash"}
                trashCount={lib.counts.trash}
                act={manage}
              />
              <Imports
                active={importing}
                key={session}
                session={session}
                workers={prefs.workers}
                open={dialog === "import"}
                direct={
                  ["files", "folders"].includes(dialog) ? dialog : undefined
                }
                close={() => setDialog("")}
                update={(result, destinationKind) => {
                  if (pages.pinned !== undefined) {
                    setLib((old) =>
                      old?.session === result.session ? result : old,
                    );
                    if (destinationKind)
                      invalidateOrganization(destinationKind, false);
                  } else {
                    picks.clear();
                    apply(result);
                  }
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
            <Count picks={picks} />
            <span className="path" title={lib?.path}>
              {lib?.path || "No library open"}
            </span>
            <div className="spacer" />
            <BackupStatus
              service={backup}
              open={() => showSettings("backup")}
            />
            <Activity cache={cache} />
            <span>{prefs[sizing(prefs).key]} px</span>
          </footer>
          {lib && imageId !== undefined && (
            <Suspense>
              <ImageEditor
                key={session}
                initial={imageId}
                close={() => setEditing(undefined)}
                saved={(info) => {
                  picks.clear();
                  apply(info);
                }}
              />
            </Suspense>
          )}
          {dialog === "backup" ? (
            <Suspense>
              <BackupManager
                key={session}
                service={backup}
                lib={lib}
                close={() => setDialog("")}
                libraries={() => setDialog("libraries")}
                repaired={(kind) => {
                  if (kind === "thumbnails") reset((n) => n + 1);
                  else {
                    pages.invalidate();
                    picks.clear();
                    refresh((n) => n + 1);
                  }
                }}
              />
            </Suspense>
          ) : dialog === "libraries" ? (
            <Suspense>
              <LibraryManager
                lib={lib}
                close={() => setDialog("")}
                action={action}
                backup={() => showSettings("backup")}
                reopen={prefs.reopen}
                setReopen={(reopen) => change({ reopen })}
                refresh={(info, resetCache) => {
                  if (info.session !== session) replaceLibrary(info);
                  else setLib(info);
                  if (resetCache) reset((n) => n + 1);
                }}
              />
            </Suspense>
          ) : dialog === "boards" && lib ? (
            <Suspense>
              <Boards
                key={session}
                drop={boardDrop}
                close={() => {
                  setBoardDrop(undefined);
                  setDialog("");
                }}
                saved={(info) => {
                  picks.clear();
                  apply(info);
                }}
              />
            </Suspense>
          ) : dialog === "duplicates" && lib ? (
            <Suspense>
              <Review
                key={session}
                close={() => setDialog("")}
                update={(result) => {
                  picks.clear();
                  apply(result);
                }}
              />
            </Suspense>
          ) : dialog === "integrations" && lib ? (
            <Suspense>
              <Integrations
                key={session}
                session={session}
                paste={pasteAssets}
                close={() => setDialog("")}
              />
            </Suspense>
          ) : dialog === "batch" && lib ? (
            <Suspense>
              <Batch key={session} close={() => setDialog("")} />
            </Suspense>
          ) : dialog === "tagManager" && lib ? (
            <TagManager close={() => setDialog("")} />
          ) : dialog === "create" ? (
            <Create
              create={(name) => action("create", name)}
              close={() => setDialog("")}
            />
          ) : (
            dialog &&
            !["import", "files", "folders", "ai"].includes(dialog) && (
              <Settings
                tab={dialog}
                setTab={showSettings}
                prefs={prefs}
                change={change}
                lib={lib}
                resetCache={() => reset((n) => n + 1)}
              />
            )
          )}
        </div>
        {lib && finder.screen && <Editor />}
      </Discovery.Provider>
    </OrganizationContext.Provider>
  );
}

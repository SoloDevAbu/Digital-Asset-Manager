import { highlightTerms } from "../discovery/model";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { Images, SearchX, ChevronDown, ChevronRight } from "lucide-react";
import { Pages, PAGE, Thumbs, tracePage } from "../library/resources";
import {
  type Selection,
  type Asset,
  type Update,
  count,
} from "../library/types";
import {
  Picks,
  includes,
  union,
  usePick,
  type Span,
} from "../library/selection";
import type { Options } from "../shell/ViewOptions";
import { ListHead, Stage, Tile } from "./Views";
import { Context, type Target } from "./Context";
import { Flow, type Cell } from "./layout";
export { layout } from "./layout";

const Quick = lazy(() => import("../preview/Quick"));
interface Props extends Options {
  tile?: typeof Tile;
  compareFonts?: () => void;
  liveTotal: number;
  importing: { current: boolean };
  pages: Pages;
  cache: Thumbs;
  picks: Picks;
  onImport: () => void;
  directImport: (mode: string) => void;
  act: (action: string) => void;
  update: Update;
  restore: number;

  revision: number;
}

const clamp = (n: number, max: number) =>
  Math.min(Math.max(n, 0), Math.max(0, max));
const same = (a: Span[], b: Span[]) =>
  a.length === b.length &&
  a.every(([s, e], i) => s === b[i][0] && e === b[i][1]);

export function Grid({
  tile: Card = Tile,
  compareFonts,
  liveTotal,
  importing,
  pages,
  prefs: p,
  change,
  picks,
  cache,
  restore,
  revision,
  update,
  act,
  onImport,
  directImport,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const pick = usePick(picks);
  const [bounds, resize] = useState({ width: 800, height: 600 });
  const [scroll, scrollTo] = useState(0);
  const [error, fail] = useState("");
  const [retry, reload] = useState(0);
  const [total, setTotal] = useState(0);
  const [ready, setReady] = useState(false);
  const [loaded, render] = useState(0);
  const [closed, collapse] = useState(new Set<string>());
  const [context, menu] = useState<Target>();
  const [target, aim] = useState<{ index: number; extend: boolean }>();
  const [cursor, point] = useState(0);
  const [zoom, settle] = useState(p.zoom);
  const last = useRef<
    | {
        flow: Flow;
        anchor: number;
        delta: number;
        end: boolean;
        length: number;
        scroll: number;
      }
    | undefined
  >(undefined);
  const latest = useRef({ update, change });
  latest.current = { update, change };
  const favorite = useCallback(
    (asset: Asset) =>
      latest.current.update(asset.id, { favorite: !asset.favorite }),
    [],
  );
  const [preview, show] = useState<number[]>();
  const open = useCallback((index: number) => show([index]), []);
  function compare() {
    if (compareFonts) {
      compareFonts();
      return;
    }
    if (pick.count === 2)
      show(pick.spans.flatMap(([a, b]) => (b - a === 2 ? [a, a + 1] : [a])));
  }
  const choose = useCallback(
    (s: Selection, e: MouseEvent, source?: import("../library/types").Page) => {
      if (
        source &&
        importing.current &&
        pages.pinRendered(Math.floor(s.index / PAGE), source)
      ) {
        setTotal(source.total);
        reload((n) => n + 1);
      }
      ref.current?.focus({ preventScroll: true });
      picks.pick(s, pages.revision, e.shiftKey, e.metaKey || e.ctrlKey);
      point(s.index);
      aim(undefined);
    },
    [pages, picks, importing],
  );
  const tilePrefs = useMemo(
    () => p,
    [p.mode, p.fields, p.widths, p.names, p.meta, p.badges, p.ratings],
  );
  const strip = p.mode === "Gallery";
  const list = p.mode === "List";
  const tableWidth = list ? p.fields.reduce((n, k) => n + p.widths[k], 0) : 0;
  const flow = useMemo(
    () =>
      new Flow(
        bounds.width,
        bounds.height,
        ready ? total : 0,
        p,
        pages.groups,
        closed,
        Card !== Tile ? 210 : undefined,
      ),
    [
      pages,
      ready,
      total,
      bounds,
      p.mode,
      p.zoom,
      p.fit,
      p.strip,
      p.row,
      p.gap,
      p.compact,
      p.names,
      p.meta,
      pages.groups,
      closed,
      revision,
    ],
  );
  useLayoutEffect(() => {
    if (ready) tracePage("commit");
  }, [ready]);
  const logical = clamp(scroll * flow.scale, flow.length - flow.viewport);
  const { cells, headers, needed } = useMemo(
    () => flow.window(logical, pages.item),
    [flow, logical, pages, loaded],
  );
  const offset = scroll - logical;
  const startOf = (c: Cell) => (strip ? c.left : c.top);
  const sizeOf = (c: Cell) => (strip ? c.w : c.h);
  const visible = (c: Cell) =>
    startOf(c) + sizeOf(c) > logical && startOf(c) < logical + flow.viewport;
  const current = flow.nearest(pick.focus?.index ?? cursor, 1);
  const sole = pick.count === 1 && !pick.focus ? pick.spans[0][0] : undefined;
  const resolved = sole !== undefined ? pages.item(sole) : undefined;
  useLayoutEffect(() => {
    if (sole !== undefined && resolved)
      picks.pick({ asset: resolved, index: sole }, pages.revision);
  }, [sole, resolved]);
  const focused = pick.focus && pages.item(pick.focus.index);
  useLayoutEffect(() => {
    if (
      focused &&
      pick.focus &&
      focused.id === pick.focus.asset.id &&
      focused !== pick.focus.asset &&
      pages.isFresh(Math.floor(pick.focus.index / PAGE))
    ) {
      picks.set(
        pick.spans,
        pick.revision,
        { ...pick.focus, asset: focused },
        pick.anchor,
      );
    }
  }, [focused, pick.focus]);
  const next = target && pages.item(target.index);
  const position = (i: number) => flow.offset(i);
  const setPosition = (y: number) => {
    const next = clamp(y / flow.scale, flow.track - flow.viewport);
    const node = ref.current!;
    if (strip) node.scrollLeft = next;
    else node.scrollTop = next;
    scrollTo(next);
  };
  useLayoutEffect(() => {
    const node = ref.current!;
    const measure = () =>
      resize((b) =>
        node.clientWidth === b.width && node.clientHeight === b.height
          ? b
          : { width: node.clientWidth, height: node.clientHeight },
      );
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [strip, list]);
  useEffect(() => {
    if (zoom === p.zoom) return;
    const t = setTimeout(() => settle(p.zoom), 130);
    return () => clearTimeout(t);
  }, [p.zoom]);
  useLayoutEffect(() => {
    const old = last.current;
    if (target && next) {
      const top = flow.offset(target.index);
      if (target.index === total - 1) setPosition(flow.length);
      else if (top < logical || top >= logical + flow.viewport)
        setPosition(top - (flow.viewport - flow.step) / 2);
    }
    const focus = pick.focus?.index;
    const changed =
      old &&
      (old.flow !== flow ||
        (old.length !== flow.length && scroll === old.scroll));
    let desired = logical;
    if (changed && total && ready && !target) {
      const index = clamp(old.anchor, total - 1);
      const switchMode = old.flow.horizontal !== strip;
      if (switchMode) {
        ref.current!.scrollTop = 0;
        ref.current!.scrollLeft = 0;
        point(index);
      }
      desired = switchMode
        ? position(index) - flow.viewport / 2 + flow.step / 2
        : old.end
          ? flow.length - flow.viewport
          : position(index) + old.delta;
      if (!old.flow.total) desired = 0;
      desired = clamp(desired, flow.length - flow.viewport);
      setPosition(desired);
      if (old.flow.total && Math.abs(desired - logical) > 2) {
        last.current = {
          ...old,
          flow,
          length: flow.length,
          scroll: desired / flow.scale,
        };
        return;
      }
    }
    const first =
      (focus === undefined
        ? undefined
        : cells.find((c) => c.index === focus && visible(c))) ??
      cells.find(visible);
    const anchor = strip && current >= 0 ? current : (first?.index ?? 0);
    last.current = {
      scroll,
      anchor,
      delta: desired - position(anchor),
      end: scroll > 0 && scroll + flow.viewport >= flow.track - 2,
      flow,
      length: flow.length,
    };
  });
  const q = pages.query;
  const highlight = useMemo(() => highlightTerms(q.text, q.rules), [q]);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (ready && !restored.current && ref.current) {
      restored.current = true;
      if (restore > 0 && !strip) {
        ref.current.scrollTop = restore;
        scrollTo(ref.current.scrollTop);
      }
    }
  }, [ready, restore, strip]);
  const pinned =
    q.scope === "all" &&
    !q.text &&
    !q.rules &&
    !q.format &&
    !(q.order === "name" && q.direction === "asc" && !q.group);
  // Keep the viewport and preview on the same ordering while imports prepend
  // rows. At the top, retain it until the user releases the selection or
  // explicitly asks for the new assets.
  const holdSelection = useRef(false);
  // A new pick during import must stay attached to the clicked row even
  // if a progress event arrives before the user presses Space.
  useLayoutEffect(() => {
    if (importing.current && pick.count) holdSelection.current = true;
  }, [importing, pick]);
  useLayoutEffect(() => {
    if (!pinned || !ready) return;
    if (preview) holdSelection.current = true;
    else if (!pick.count || (!importing.current && liveTotal === total))
      holdSelection.current = false;
    if ((preview || holdSelection.current || scroll > 0) && total > 0)
      pages.pinned ??= total;
    else if (pages.pinned !== undefined) {
      const changed = liveTotal > pages.pinned;
      pages.pinned = undefined;
      if (changed) {
        pages.invalidate();
        picks.clear();
        reload((n) => n + 1);
      }
    }
  }, [
    scroll > 0,
    ready,
    total,
    liveTotal,
    pages,
    pinned,
    revision,
    preview,
    pick,
    importing,
  ]);

  const wanted = new Set<number>();
  if (
    !ready ||
    (q.group && revision && pages.pinned === undefined && !pages.groups.length)
  )
    wanted.add(0);
  if (sole !== undefined) wanted.add(Math.floor(sole / PAGE));
  if (target) wanted.add(Math.floor(target.index / PAGE));
  if (strip && current >= 0) wanted.add(Math.floor(current / PAGE));
  for (const index of needed) wanted.add(Math.floor(index / PAGE));
  if (!wanted.size) wanted.add(0);
  const key = [...wanted].join(",");

  useLayoutEffect(() => {
    let alive = true;
    fail("");
    async function load() {
      if (q.group) wanted.add(0);
      for (const page of wanted) {
        if (ready && pages.isFresh(page)) continue;
        const result = await pages.read(page);
        if (!alive) return;
        setTotal(result.total);
        setReady(true);
        render((v) => v + 1);
      }
    }
    load().catch((err) => {
      if (alive) {
        pages.publishCount(0);
        setTotal(0);
        fail(String(err));
      }
    });
    return () => {
      alive = false;
    };
  }, [pages, key, revision, retry]);

  useLayoutEffect(() => {
    if (target && next) {
      picks.pick(
        { asset: next, index: target.index },
        pages.revision,
        target.extend,
      );
      point(target.index);
      aim(undefined);
    }
  }, [target, next]);
  const large = strip && current >= 0 ? pages.item(current) : undefined;
  const previousStage = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousStage.current;
    previousStage.current = strip && large ? current : null;
    if (!strip || !large) return;
    // The usual 160 ms dwell exceeds a single arrow-key step. Warm only
    // the next image in the direction of travel, at background priority.
    const step = previous === null ? 0 : current - previous;
    const stops: ((() => void) | undefined)[] = [];
    const timers = [-1, 1].map((delta) =>
      setTimeout(
        () => {
          const neighbor = pages.item(current + delta);
          if (neighbor?.preview != null)
            stops.push(cache.load(neighbor.preview, 1440, 0, () => {}));
        },
        step === delta ? 24 : 160,
      ),
    );
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      stops.forEach((stop) => stop?.());
    };
  }, [cache, large, current, strip, pages]);
  function jump(i: number, extend = false) {
    if (!ready || !total) return;
    const index = flow.nearest(i, i < (pick.focus?.index ?? cursor) ? -1 : 1);
    if (index < 0) return;
    const y = position(index);
    if (y < logical || y + flow.step > logical + flow.viewport)
      setPosition(
        index === total - 1 ? flow.length : y - (flow.viewport - flow.step) / 2,
      );
    aim({ index, extend });
  }
  // Keep one native listener through all scroll, resize and page commits.
  // An effect event still sees the latest cells and selection.
  const keydown = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      context ||
      document.querySelector('[role="dialog"],.popup') ||
      (e.target as Element).closest?.(
        "input,select,textarea,[contenteditable=true],[role=separator],.list-head",
      )
    )
      return;
    if (!ready || !total) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        const index = pick.focus?.index ?? cells.find(visible)?.index ?? 0;
        const asset = pages.item(index);
        picks.set(
          [[0, total]],
          pages.revision,
          asset ? { asset, index } : undefined,
          index,
        );
      }
      return;
    }
    if (
      !e.shiftKey &&
      (e.key === " " || e.key.toLowerCase() === "c") &&
      !(e.target as Element).closest?.("button:not(.tile)")
    ) {
      if (e.key === " " && (pick.focus || strip)) {
        e.preventDefault();
        if (!e.repeat) open(pick.focus?.index ?? current);
      } else if (
        e.key.toLowerCase() === "c" &&
        (compareFonts ? pick.count >= 2 && pick.count <= 6 : pick.count === 2)
      ) {
        e.preventDefault();
        compare();
      }
      return;
    }
    const cols = flow.columns;
    const step = Math.max(1, Math.floor(flow.viewport / flow.step)) * cols;
    const from = target?.index ?? pick.focus?.index ?? (strip ? current : -1);
    const destinations: Record<string, number> = {
      Home: 0,
      End: total - 1,
      PageDown: from + step,
      PageUp: from - step,
      ArrowLeft: from - 1,
      ArrowRight: from + 1,
      ArrowDown: from + cols,
      ArrowUp: from - cols,
    };
    if (e.key in destinations) {
      e.preventDefault();
      let dest = destinations[e.key];
      if (flow.masonry && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const c = cells.find((c) => c.index === from);
        if (c)
          dest =
            cells
              .filter(
                (b) =>
                  b.left === c.left &&
                  (e.key === "ArrowDown" ? b.top > c.top : b.top < c.top),
              )
              .sort(
                (a, b) => Math.abs(a.top - c.top) - Math.abs(b.top - c.top),
              )[0]?.index ?? dest;
      }
      jump(dest, e.shiftKey);
    } else if (e.key === "Escape") aim(undefined);
  });
  useEffect(() => {
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  const drag = useRef<{
    x: number;
    y: number;
    cx: number;
    cy: number;
    id: number;
    active: boolean;
    base: Span[];
    past: Map<number, Cell>;
    raf: number;
  } | null>(null);
  const marquee = useRef<HTMLDivElement>(null);
  const cancelClick = useRef(false);
  const live = useRef({ cells, flow });
  live.current = { cells, flow };
  function start(e: PointerEvent<HTMLDivElement>) {
    cancelClick.current = false;
    if (
      e.button !== 0 ||
      strip ||
      !total ||
      context ||
      (e.target as HTMLElement).closest(
        ".group-head,.list-head,.heart,.new-items,.tile",
      )
    )
      return;
    const box = ref.current!.getBoundingClientRect();
    drag.current = {
      x: e.clientX - box.left + ref.current!.scrollLeft,
      y: e.clientY - box.top + logical - (list ? 36 : 0),
      cx: e.clientX,
      cy: e.clientY,
      id: e.pointerId,
      active: false,
      base: e.metaKey || e.ctrlKey ? pick.spans : [],
      past: new Map(),
      raf: 0,
    };
  }
  function draw() {
    const d = drag.current,
      node = ref.current,
      rect = marquee.current;
    if (!d || !node || !rect) return;
    d.raf = 0;
    const { cells, flow } = live.current;
    const box = node.getBoundingClientRect(),
      edge = list ? 36 : 0;
    const x = d.cx - box.left + node.scrollLeft,
      y = d.cy - box.top - edge + node.scrollTop * flow.scale;
    const left = Math.min(x, d.x),
      top = Math.min(y, d.y),
      right = Math.max(x, d.x),
      bottom = Math.max(y, d.y);
    const a = clamp(top - node.scrollTop * flow.scale, node.clientHeight),
      b = clamp(bottom - node.scrollTop * flow.scale, node.clientHeight);
    Object.assign(rect.style, {
      display: "block",
      left: box.left + left - node.scrollLeft + "px",
      top: box.top + edge + a + "px",
      width: right - left + "px",
      height: b - a + "px",
    });
    // Keep only a sliding window of exact rectangles. Older hits become
    // compact intervals as auto-scroll leaves the current viewport.
    for (const c of cells) d.past.set(c.index, c);
    if (d.past.size > 1024) {
      const archived: Span[] = [];
      for (const [i, c] of d.past) {
        if (d.past.size <= 768) break;
        if (
          c.top <= bottom &&
          c.top + c.h >= top &&
          c.left <= right &&
          c.left + c.w >= left
        )
          archived.push([i, i + 1]);
        d.past.delete(i);
      }
      d.base = union([...d.base, ...archived]);
    }
    const spans: Span[] = [...d.base];
    let focus: Selection | undefined;
    for (const [i, c] of d.past) {
      if (c.top > bottom || c.top + c.h < top) {
        d.past.delete(i);
        continue;
      }
      if (c.left <= right && c.left + c.w >= left) {
        spans.push([i, i + 1]);
        const asset = pages.item(i);
        if (asset) focus = { index: i, asset };
      }
    }
    const next = union(spans);
    if (next.length > 16384) {
      end();
      return;
    }
    if (!same(next, picks.read().spans)) picks.set(next, pages.revision, focus);
    const speed =
      d.cy > box.bottom - 40 ? 1 : d.cy < box.top + 40 + edge ? -1 : 0;
    if (speed) {
      node.scrollTop += speed * Math.max(1, 18 / flow.scale);
      d.raf = requestAnimationFrame(draw);
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    if (!d.active && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 5) {
      d.active = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      cancelClick.current = true;
    }
    if (!d.active) return;
    d.cx = e.clientX;
    d.cy = e.clientY;
    if (!d.raf) d.raf = requestAnimationFrame(draw);
  }
  function end() {
    if (drag.current) cancelAnimationFrame(drag.current.raf);
    drag.current = null;
    if (marquee.current) marquee.current.style.display = "none";
  }
  useEffect(() => end, [flow]);
  function popup(e: MouseEvent, asset?: Asset) {
    e.preventDefault();
    const tile = (e.target as Element).closest<HTMLElement>("[data-index]");
    const index = tile ? Number(tile.dataset.index) : current;
    const item = asset ?? (tile ? pages.item(index) : undefined);
    if (item && (!includes(pick.spans, index) || pick.count === 1))
      picks.pick({ asset: item, index }, pages.revision);
    if (!item) picks.clear();
    menu({ x: e.clientX, y: e.clientY, asset: item });
  }
  function command(action: string) {
    if (action === "gallery") change({ mode: "Gallery" });
    else if (action === "semantic" && pick.focus)
      window.dispatchEvent(
        new CustomEvent("dam-ai", {
          detail: { tab: "Search", id: pick.focus.asset.id },
        }),
      );
    else if (action === "editImage" && pick.focus)
      window.dispatchEvent(
        new CustomEvent("dam-edit-image", { detail: pick.focus.asset.id }),
      );
    else if (action === "preview" && pick.focus) open(pick.focus.index);
    else if (action === "compare") compare();
    else if (action === "info") change({ inspector: true });
    else if (action === "delete")
      document
        .querySelector<HTMLButtonElement>(
          '.selection-bar [aria-label="Delete permanently"]',
        )
        ?.click();
    else act(action);
  }
  const size = strip ? p.strip : list ? p.row : zoom;
  const edge = size * Math.min(2, window.devicePixelRatio || 1);
  const edgeFor = (item: Asset) => {
    return item.preview != null && item.preview < 0
      ? edge <= 128
        ? 128
        : edge <= 256
          ? 256
          : 512
      : edge <= 208
        ? 160
        : 320;
  };
  const active =
    pick.focus && cells.some((c) => c.index === pick.focus?.index)
      ? pick.focus.index
      : undefined;
  const filtered = q.text || q.format || q.rules;
  return (
    <div
      className={
        "browser mode-" +
        p.mode +
        " fit-" +
        p.fit +
        (p.compact ? " compact" : "")
      }
    >
      {strip && ready && total > 0 && (
        <div
          onDoubleClick={(e) => {
            if ((e.target as Element).closest(".stage-picture")) open(current);
          }}
          className="stage-wrap"
          onContextMenu={(e) => popup(e, large)}
        >
          <Stage
            highlight={highlight}
            asset={large}
            index={current}
            total={total}
            cache={cache}
            move={jump}
          />
        </div>
      )}
      <div
        ref={ref}
        className="grid-scroll"
        role="listbox"
        data-requests={pages.requests}
        data-hits={cache.hits}
        data-thumbnails={cache.requests}
        data-scope={q.scope}
        data-search={ready ? q.text : undefined}
        aria-busy={!ready && !error}
        aria-multiselectable="true"
        aria-label="Assets"
        aria-activedescendant={
          active === undefined ? undefined : "cell-" + active
        }
        tabIndex={0}
        style={
          strip && total ? { flex: "none", height: p.strip + 32 } : undefined
        }
        onScroll={(e) => {
          const n = strip
            ? e.currentTarget.scrollLeft
            : e.currentTarget.scrollTop;
          if (flow.needsWindow(scroll, n)) {
            cache.scrolling();
            scrollTo(n);
          }
          if (context) menu(undefined);
        }}
        onWheel={(e) => {
          if (strip && Math.abs(e.deltaY) > Math.abs(e.deltaX))
            e.currentTarget.scrollLeft += e.deltaY;
        }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onClickCapture={(e) => {
          if (cancelClick.current) {
            cancelClick.current = false;
            e.stopPropagation();
          }
        }}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("button,.list-head"))
            picks.clear();
        }}
        onContextMenu={(e) => popup(e)}
      >
        {pages.pinned !== undefined && liveTotal > pages.pinned && (
          <button
            className="new-items"
            onClick={() => {
              holdSelection.current = false;
              pages.invalidate();
              picks.clear();
              setPosition(0);
              reload((n) => n + 1);
            }}
          >
            ↑ Show {count(liveTotal - pages.pinned)} new
          </button>
        )}
        {error ? (
          <div className="empty" role="alert">
            {error}
            <button onClick={() => reload((n) => n + 1)}>Retry</button>
          </div>
        ) : !ready ? (
          <div className="empty">Loading assets…</div>
        ) : !total ? (
          <div className="empty">
            {filtered ? (
              <>
                <SearchX />
                <h2>No matching assets</h2>
                <p>Try a different search or file format.</p>
              </>
            ) : (
              <>
                <Images />
                <h2>
                  {q.scope === "all"
                    ? "Your library is empty"
                    : "No assets here yet"}
                </h2>
                <p>
                  {q.scope === "all"
                    ? "Drop files or folders here to make local copies."
                    : "Choose another section to keep browsing."}
                </p>
                {q.scope === "all" && (
                  <button className="import" onClick={onImport}>
                    Choose files or folders
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="surface" style={{ minWidth: tableWidth }}>
            {list && Card === Tile && <ListHead prefs={p} change={change} />}
            <div
              className="canvas"
              style={
                strip
                  ? { width: flow.track, height: p.strip }
                  : { height: flow.track }
              }
            >
              {headers.map((g) => (
                <button
                  key={g.label}
                  className="group-head"
                  aria-expanded={!g.closed}
                  style={
                    strip
                      ? {
                          left: flow.at(g.top) + offset,
                          width: 110,
                          height: p.strip,
                        }
                      : { top: flow.at(g.top) + offset }
                  }
                  onClick={() => {
                    const next = new Set(closed);
                    if (g.closed) next.delete(g.label);
                    else next.add(g.label);
                    collapse(next);
                  }}
                >
                  {g.closed ? <ChevronRight /> : <ChevronDown />}
                  {groupName(g.label, q.group)}
                  <span>{count(g.end - g.start)}</span>
                </button>
              ))}
              {cells.map((c) => {
                const i = c.index,
                  item = pages.item(i);
                return (
                  <div
                    key={i}
                    id={"cell-" + i}
                    className={list && i % 2 ? "asset-row stripe" : "asset-row"}
                    style={{
                      top: c.top + (strip ? 0 : offset),
                      left: c.left + (strip ? offset : 0),
                      height: c.h,
                      width: list ? "100%" : c.w,
                    }}
                  >
                    {item ? (
                      <Card
                        highlight={highlight}
                        index={i}
                        item={item}
                        selected={includes(pick.spans, i)}
                        cache={cache}
                        source={pages.cache.peek(Math.floor(i / PAGE))}
                        choose={choose}
                        favorite={favorite}
                        open={open}
                        edge={edgeFor(item)}
                        priority={visible(c) ? 2 : 1}
                        p={tilePrefs}
                      />
                    ) : (
                      <span className="skeleton" />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <div className="marquee" ref={marquee} />
      {preview && (
        <Suspense fallback={null}>
          <Quick
            initial={preview}
            close={() => {
              show(undefined);
              // Preview navigation can evict the original rows from the page LRU.
              if ([...wanted].some((page) => !pages.isFresh(page)))
                reload((n) => n + 1);
              ref.current?.focus({ preventScroll: true });
            }}
          />
        </Suspense>
      )}
      {context && (
        <Context
          prefs={p}
          change={change}
          target={context}
          count={pick.count}
          close={() => {
            menu(undefined);
            ref.current?.focus({ preventScroll: true });
          }}
          act={command}
          importSource={directImport}
        />
      )}
    </div>
  );
}
function groupName(label: string, group: string) {
  if (group === "bytes") return label.slice(2);
  if ((group === "added" || group === "modified") && /^\d{4}-\d\d$/.test(label))
    return new Date(label + "-01T00:00Z").toLocaleDateString("en-US", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    });
  return label;
}

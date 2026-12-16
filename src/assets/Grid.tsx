import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Heart, Images, SearchX } from "lucide-react";
import { Pages, PAGE, Thumbs } from "../library/resources";
import type { Asset, Selection } from "../library/types";
import { Preview } from "./Preview";

export function layout(width: number, zoom: number, total: number) {
  const columns = Math.max(1, Math.round((width - 26) / (zoom + 16)));
  const side = Math.max(1, (width - 40 - 16 * (columns - 1)) / columns);
  const height = Math.ceil(side) + 64;
  const rows = Math.ceil(total / columns);
  // Stay below the 33,554,432px layout limit in Blink and WebKit. Premature
  // compression multiplies the number of previews needed per wheel tick.
  const track = Math.min(32_000_000, height * rows);
  return { columns, height, rows, track };
}

const Tile = memo(function Tile({
  item,
  selected,
  index,
  cache,
  choose,
  edge,
  priority,
}: {
  item: Asset;
  selected: boolean;
  index: number;
  cache: Thumbs;
  choose: (s: Selection, extend?: boolean) => void;
  edge: number;
  priority: number;
}) {
  return (
    <button
      role="option"
      aria-selected={selected}
      title={item.name}
      className="tile"
      onClick={(e) => {
        e.currentTarget.parentElement
          ?.closest<HTMLElement>(".grid-scroll")
          ?.focus({ preventScroll: true });
        choose({ asset: item, index }, e.ctrlKey || e.metaKey || e.shiftKey);
      }}
      tabIndex={-1}
      data-index={index}
      data-managed={
        item.preview != null && item.preview < 0 ? "true" : undefined
      }
    >
      <div className="photo">
        <Preview
          cache={cache}
          source={item.preview}
          format={item.format}
          priority={priority}
          edge={edge}
        />
        {item.favorite && (
          <span className="heart">
            <Heart size={13} fill="currentColor" />
          </span>
        )}
      </div>
      <strong>{item.name}</strong>
      <small>
        {item.format} <i />{" "}
        {item.width
          ? item.width + " × " + item.height
          : (item.bytes / 1024).toFixed(1) + " KB"}
      </small>
    </button>
  );
});

interface Props {
  liveTotal: number;
  pages: Pages;
  cache: Thumbs;
  zoom: number;
  selection: Selection | null;
  chosen: Map<number, Selection>;
  onImport: () => void;
  choose: (s: Selection | null, extend?: boolean) => void;
  total: number;
  setTotal: (n: number) => void;
  revision: number;
}
export function Grid({
  liveTotal,
  chosen,
  onImport,
  pages,
  zoom,
  selection,
  choose,
  cache,
  total,
  setTotal,
  revision,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState(false);
  const [, render] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const { columns, height, rows, track } = layout(width, zoom, total);
  const stride = track / Math.max(rows, 1);
  const estimateSize = useCallback(() => stride, [stride]);
  const virtual = useVirtualizer({
    count: rows,
    getScrollElement: () => ref.current,
    estimateSize,
    overscan: 1,
  });
  useLayoutEffect(() => {
    const node = ref.current!;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    virtual.measure();
  }, [stride, virtual]);
  const visible = virtual.getVirtualItems();
  const top = virtual.scrollOffset || 0;
  // Preserve a stable window of assets when imports prepend the newest rows.
  useLayoutEffect(() => {
    const q = pages.query;
    if (
      !ready ||
      q.scope !== "all" ||
      q.order !== "added" ||
      q.text ||
      q.format
    )
      return;
    if (top > 0 && total > 0) {
      pages.pinned ??= total;
    } else if (top === 0 && pages.pinned !== undefined) {
      const changed = liveTotal > pages.pinned;
      pages.pinned = undefined;
      if (changed) {
        pages.invalidate();
        setRetry((n) => n + 1);
      }
    }
  }, [top > 0, pages, ready, total, liveTotal, revision]);
  const view = virtual.scrollRect?.height || 600;
  const first = Math.max(
    0,
    Math.floor(
      (top / Math.max(1, track - view)) * Math.max(0, rows - view / height),
    ) - 1,
  );
  const end = Math.min(rows, first + Math.ceil(view / height) + 3);
  const startPage = Math.floor((first * columns) / PAGE);
  const endPage = Math.max(startPage, Math.floor((end * columns - 1) / PAGE));

  useEffect(() => {
    let alive = true;
    setError("");
    async function load() {
      for (let i = startPage; i <= endPage; i++) {
        const result = await pages.read(i);
        if (!alive) return;
        setTotal(result.total);
        setReady(true);
        render((t) => t + 1);
        if (result.total <= (i + 1) * PAGE) break;
      }
    }
    load().catch((err) => {
      if (alive) setError(String(err));
    });
    return () => {
      alive = false;
    };
  }, [pages, startPage, endPage, setTotal, retry, revision]);
  const itemAt = (i: number) =>
    pages.cache.get(Math.floor(i / PAGE))?.items[i % PAGE];
  const next = target === null ? undefined : itemAt(target);
  useEffect(() => {
    if (next && target !== null) {
      choose({ asset: next, index: target });
      setTarget(null);
    }
  }, [target, next, choose]);
  function navigate(key: string) {
    if (!total) return;
    const delta: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: columns,
      ArrowUp: -columns,
      Home: -total,
      End: total,
    };
    if (!(key in delta)) return;
    const index = Math.max(
      0,
      Math.min(total - 1, (target ?? selection?.index ?? -1) + delta[key]),
    );
    setTarget(index);
    const offset = Math.floor(index / columns) * height;
    const logical =
      (top / Math.max(1, track - view)) * Math.max(0, rows * height - view);
    if (offset < logical || offset + height > logical + view) {
      virtual.scrollToOffset(
        (Math.max(0, offset - (view - height) / 2) *
          Math.max(0, track - view)) /
          Math.max(1, rows * height - view),
      );
    }
  }
  const offset =
    top - (Math.max(0, rows * height - view) * top) / Math.max(1, track - view);
  const compressed = stride < height;
  const rowIndexes = compressed
    ? Array.from({ length: end - first }, (_, i) => first + i)
    : visible.map((row) => row.index);
  const active = selection ? itemAt(selection.index) : null;
  return (
    <div
      ref={ref}
      className="grid-scroll"
      data-scope={pages.query.scope}
      role="listbox"
      aria-multiselectable="true"
      aria-label="Assets"
      tabIndex={0}
      aria-activedescendant={
        active && selection ? "cell-" + selection.index : undefined
      }
      onKeyDown={(e) => {
        if (!e.metaKey && !e.ctrlKey && /^(Arrow|Home|End)/.test(e.key)) {
          e.preventDefault();
          navigate(e.key);
        }
      }}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button")) choose(null);
      }}
    >
      {pages.pinned !== undefined && liveTotal > pages.pinned && (
        <button className="new-items" onClick={() => virtual.scrollToOffset(0)}>
          ↑ Show {(liveTotal - pages.pinned).toLocaleString("en-US")} new
        </button>
      )}
      {error ? (
        <div className="empty" role="alert">
          {error}
          <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
        </div>
      ) : ready && !total ? (
        <div className="empty">
          {pages.query.text || pages.query.format ? (
            <>
              <SearchX />
              <h2>No matching assets</h2>
              <p>Try a different search or file format.</p>
            </>
          ) : (
            <>
              <Images />
              <h2>
                {pages.query.scope === "all"
                  ? "Your library is empty"
                  : "No assets here yet"}
              </h2>
              <p>
                {pages.query.scope === "all"
                  ? "Drop files or folders here to make local copies."
                  : "Choose another section to keep browsing."}
              </p>
              {pages.query.scope === "all" && (
                <button className="import" onClick={onImport}>
                  Choose files or folders
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="canvas" style={{ height: track || height }}>
          {(ready ? rowIndexes : [0, 1]).map((row) => (
            <div
              key={row}
              className="asset-row"
              style={{
                transform:
                  "translateY(" + Math.round(row * height + offset) + "px)",
                gridTemplateColumns: "repeat(" + columns + ",minmax(0,1fr))",
              }}
            >
              {Array.from({ length: columns }, (_, column) => {
                const index = row * columns + column;
                if (ready && index >= total) return null;
                const item = itemAt(index);
                return (
                  <div key={index} id={"cell-" + index}>
                    {item ? (
                      <Tile
                        item={item}
                        selected={chosen.has(item.id)}
                        index={index}
                        cache={cache}
                        choose={choose}
                        edge={
                          item.preview && item.preview < 0
                            ? height <= 192
                              ? 128
                              : height <= 320
                                ? 256
                                : 512
                            : height <= 268
                              ? 160
                              : 320
                        }
                        priority={
                          row * height + offset + height > top &&
                          row * height + offset < top + view
                            ? 2
                            : 1
                        }
                      />
                    ) : (
                      <div className="photo">
                        <span className="skeleton" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

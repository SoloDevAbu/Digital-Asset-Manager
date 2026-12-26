import { memo, useRef, type MouseEvent } from "react";
import {
  ArrowUp,
  ArrowDown,
  Heart,
  GripVertical,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  columns,
  date,
  size,
  type Asset,
  type Page,
  type Column,
  type Selection,
  type Update,
} from "../library/types";
import type { Preferences } from "../library/preferences";
import type { Thumbs } from "../library/resources";
import { sortBy, type Options } from "../shell/ViewOptions";
import { Icon } from "../shell/controls";
import { Preview } from "./Preview";

export const template = (p: Preferences) =>
  p.fields
    .map((k) =>
      k === "name" ? "minmax(" + p.widths[k] + "px,1fr)" : p.widths[k] + "px",
    )
    .join(" ");
export function ListHead({ prefs: p, change }: Options) {
  const ref = useRef<HTMLDivElement>(null);
  function reorder(key: Column, dest: Column) {
    if (key === dest) return;
    const fields = p.fields.filter((k) => k !== key);
    fields.splice(p.fields.indexOf(dest), 0, key);
    change({ fields });
  }
  return (
    <div
      className="list-head"
      ref={ref}
      style={{ gridTemplateColumns: template(p) }}
    >
      {p.fields.map((k, i) => (
        <div key={k} data-field={k}>
          <button
            onClick={() => change(sortBy(p, k))}
            aria-label={"Sort by " + columns[k]}
          >
            {columns[k]}
            {p.order === k &&
              (p.direction === "asc" ? <ArrowUp /> : <ArrowDown />)}
          </button>
          <button
            className="reorder"
            aria-label={"Reorder " + columns[k]}
            title="Drag or use arrow keys to reorder"
            onKeyDown={(e) => {
              const dest =
                p.fields[
                  i +
                    (e.key === "ArrowRight"
                      ? 1
                      : e.key === "ArrowLeft"
                        ? -1
                        : 0)
                ];
              if (dest) reorder(k, dest);
            }}
            onPointerDown={(e) =>
              e.currentTarget.setPointerCapture(e.pointerId)
            }
            onPointerUp={(e) => {
              const target = document
                .elementFromPoint(e.clientX, e.clientY)
                ?.closest<HTMLElement>("[data-field]")?.dataset.field as Column;
              if (target) reorder(k, target);
            }}
          >
            <GripVertical />
          </button>
          <div
            className="resize"
            tabIndex={0}
            role="separator"
            aria-orientation="vertical"
            aria-label={"Resize " + columns[k]}
            onKeyDown={(e) => {
              if (e.key.startsWith("Arrow"))
                change({
                  widths: {
                    ...p.widths,
                    [k]: Math.max(
                      80,
                      Math.min(
                        610,
                        p.widths[k] + (e.key === "ArrowLeft" ? -10 : 10),
                      ),
                    ),
                  },
                });
            }}
            onPointerDown={(e) => {
              e.currentTarget.dataset.origin = String(
                e.currentTarget.parentElement!.offsetWidth - e.clientX,
              );
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                change({
                  widths: {
                    ...p.widths,
                    [k]: Math.max(
                      80,
                      Math.min(
                        610,
                        +e.currentTarget.dataset.origin! + e.clientX,
                      ),
                    ),
                  },
                });
            }}
          />
        </div>
      ))}
    </div>
  );
}

function marked(name: string, re?: RegExp) {
  return re
    ? name
        .split(re)
        .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
    : name;
}
type ItemProps = {
  highlight?: RegExp;
  item: Asset;
  selected: boolean;
  index: number;
  cache: Thumbs;
  source?: Page;
  choose: (s: Selection, e: MouseEvent, source?: Page) => void;
  edge: number;
  priority: number;
  p: Preferences;
  favorite: (a: Asset) => void;
  open: (index: number) => void;
};
export const Tile = memo(function Tile({
  item: a,
  source,
  highlight,
  selected,
  index,
  cache,
  choose,
  edge,
  priority,
  p,
  favorite,
  open,
}: ItemProps) {
  const list = p.mode === "List",
    strip = p.mode === "Gallery";
  const star = (
    <span
      title={a.favorite ? "Unfavorite" : "Add to favorites"}
      className={"heart" + (a.favorite ? " active" : "")}
      onClick={(e) => {
        e.stopPropagation();
        favorite(a);
      }}
    >
      <Heart fill={a.favorite ? "currentColor" : "none"} />
    </span>
  );
  const photo = (
    <div className="photo">
      <Preview
        cache={cache}
        source={a.preview}
        format={a.format}
        priority={priority}
        edge={edge}
      />
      {!!a.label && <i className={"label-dot label-" + a.label} />}
      {!list && !strip && (
        <>
          {p.ratings && !!a.stars && (
            <span className="card-stars">★ {a.stars}</span>
          )}
          {p.badges && <span className="badge">{a.format}</span>}
          {star}
        </>
      )}
    </div>
  );
  const dimensions = a.width ? a.width + " × " + a.height : "—";
  return (
    <button
      role="option"
      aria-selected={selected}
      title={a.name}
      aria-label={a.name}
      className="tile"
      tabIndex={-1}
      onClick={(e) => choose({ asset: a, index }, e, source)}
      onDoubleClick={() => open(index)}
      data-index={index}
      data-trashed={!!a.trashed}
      data-managed={a.preview != null && a.preview < 0 ? "true" : undefined}
      style={list ? { gridTemplateColumns: template(p) } : undefined}
    >
      {list ? (
        p.fields.map((k) => (
          <span key={k} className={"field " + k}>
            {k === "name" ? (
              <>
                {photo}
                <strong>{marked(a.name, highlight)}</strong>
              </>
            ) : k === "stars" ? (
              a.stars ? (
                <span className="gold">{"★".repeat(a.stars)}</span>
              ) : (
                "—"
              )
            ) : k === "favorite" ? (
              star
            ) : k === "width" ? (
              dimensions
            ) : k === "bytes" ? (
              size(a.bytes)
            ) : k === "format" ? (
              a.format
            ) : a[k] ? (
              date(a[k])
            ) : (
              "—"
            )}
          </span>
        ))
      ) : (
        <>
          {photo}
          {!strip && p.names && <strong>{marked(a.name, highlight)}</strong>}
          {!strip && p.meta && (
            <small>
              {a.format} <i /> {a.width ? dimensions : size(a.bytes)}
            </small>
          )}
        </>
      )}
    </button>
  );
});

export function Stage({
  highlight,
  asset,
  cache,
  index,
  total,
  move,
}: {
  highlight?: RegExp;
  asset?: Asset;
  cache: Thumbs;
  index: number;
  total: number;
  move: (i: number) => void;
}) {
  return (
    <div className="stage">
      <div className="stage-picture" key={asset?.id}>
        {asset ? (
          <Preview
            source={asset.preview}
            format={asset.format}
            edge={1440}
            priority={5}
            cache={cache}
          />
        ) : (
          <span className="skeleton" />
        )}
      </div>
      <Icon
        icon={ChevronLeft}
        label="Previous asset"
        disabled={index <= 0}
        onClick={() => move(index - 1)}
      />
      <Icon
        icon={ChevronRight}
        label="Next asset"
        disabled={index >= total - 1}
        onClick={() => move(index + 1)}
      />
      <div className="stage-title">
        <strong>{marked(asset?.name ?? "", highlight)}</strong>
        <span>
          {(index + 1).toLocaleString("en-US")} /{" "}
          {total.toLocaleString("en-US")}
        </span>
      </div>
    </div>
  );
}

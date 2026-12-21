import { useEffect, useState } from "react";
import {
  Bookmark,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Folder,
  Heart,
  Plus,
  Sparkles,
  Star,
} from "lucide-react";
import { Icon } from "../shell/controls";
import { count } from "../library/types";
import { useFinder } from "./store";
import type { Summary } from "./model";

export const icons = {
  spark: Sparkles,
  star: Star,
  heart: Heart,
  folder: Folder,
  camera: Camera,
  bookmark: Bookmark,
};
type Listing = {
  items: (Summary & { relative?: boolean; chromatic?: boolean })[];
  more: boolean;
};
function Section({ kind }: { kind: Summary["kind"] }) {
  const { lib, call, run, version, active, create } = useFinder();
  const smart = kind === "smart",
    title = smart ? "Smart folders" : "Saved searches";
  const [expanded, toggle] = useState(smart);
  const [start, page] = useState(0);
  const [text, search] = useState("");
  const [list, set] = useState<Listing>({ items: [], more: false });
  const [counts, update] = useState<Record<number, number>>({});
  const [tick, change] = useState(0);
  useEffect(() => {
    if (!expanded) return;
    let live = true;
    const timer = setTimeout(
      () =>
        call<Listing>("list", { kind, start, text })
          .then((result) => {
            if (!live || !result) return;
            if (start && !result.items.length) page(start - 12);
            else set(result);
          })
          .catch(() => {}),
      text ? 80 : 0,
    );
    return () => {
      clearTimeout(timer);
      live = false;
    };
  }, [text, start, version, expanded, kind, call]);
  useEffect(() => {
    if (!expanded || !smart || !list.items.length) return;
    let live = true;
    const timer = setTimeout(
      () =>
        call<[number, number][]>("counts", { ids: list.items.map((i) => i.id) })
          .then((rows) => {
            if (live) update(Object.fromEntries(rows));
          })
          .catch(() => {
            if (live) update({});
          }),
      150,
    );
    const next = list.items.some((i) => i.relative)
      ? setTimeout(() => change((t) => t + 1), 60025 - (Date.now() % 60000))
      : undefined;
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(next);
    };
  }, [list, expanded, lib?.revision, call, smart, tick]);
  useEffect(() => {
    const ids = list.items.filter((i) => i.chromatic).map((i) => i.id);
    if (!smart || !expanded || !ids.length) return;
    let live = true,
      timer: number | undefined;
    function schedule() {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        call<[number, number][]>("counts", { ids })
          .then((rows) => {
            if (live)
              update((old) => ({ ...old, ...Object.fromEntries(rows) }));
          })
          .catch(() => {});
      }, 1500);
    }
    window.addEventListener("palette-index", schedule);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("palette-index", schedule);
    };
  }, [smart, expanded, list, call, lib?.revision]);
  return (
    <section className="saved">
      <div>
        <button
          className="section"
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {title}
        </button>
        <Icon
          icon={Plus}
          label={smart ? "New smart folder" : "New saved search"}
          onClick={() => {
            toggle(true);
            void create(kind);
          }}
        />
      </div>
      {expanded && (
        <>
          {(start > 0 || text || list.more) && (
            <input
              aria-label={"Find " + title}
              placeholder="Find by name…"
              value={text}
              onChange={(e) => {
                page(0);
                search(e.target.value);
              }}
            />
          )}
          {list.items.map((item, i) => {
            const I = icons[item.icon as keyof typeof icons] || Folder;
            return (
              <div className="saved-item" key={item.id}>
                {item.category &&
                  list.items[i - 1]?.category !== item.category && (
                    <b>{item.category}</b>
                  )}
                <button
                  aria-current={active?.id === item.id ? "page" : undefined}
                  onClick={() => run(item)}
                  title={item.name}
                >
                  <I style={{ color: item.color }} />
                  <span>{item.name}</span>
                  {smart && (
                    <small>
                      {counts[item.id] === undefined
                        ? "…"
                        : count(counts[item.id])}
                    </small>
                  )}
                </button>
                <Icon
                  icon={Ellipsis}
                  label={"Edit " + item.name}
                  onClick={() => run(item, true)}
                />
              </div>
            );
          })}
          {(start > 0 || list.more) && (
            <div>
              <Icon
                icon={ChevronLeft}
                label={"Previous " + title}
                disabled={!start}
                onClick={() => page(start - 12)}
              />
              <small>
                {start + 1} – {start + list.items.length}
              </small>
              <Icon
                icon={ChevronRight}
                label={"Next " + title}
                disabled={!list.more}
                onClick={() => page(start + 12)}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
export function Saved() {
  return (
    <>
      <Section kind="smart" />
      <Section kind="saved" />
    </>
  );
}

import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Columns2,
  Grid2X2,
  Heart,
  List,
  Maximize,
  Rows2,
  X,
} from "lucide-react";
import { Grid } from "../assets/Grid";
import type { Tile } from "../assets/Views";
import { usePick } from "../library/selection";
import { PAGE } from "../library/resources";
import { useOrg } from "../organization/store";
import { Controls, defaults, Sample, useSettings } from "./Type";
import { pool, useFont } from "./resources";
import { Specimen } from "./Specimen";

const Styles = createContext(defaults);
const FontCard = memo(function FontCard({
  item,
  cache,
  priority,
  choose,
  index,
  selected,
  favorite,
  open,
}: ComponentProps<typeof Tile>) {
  const s = useContext(Styles);
  const { lib } = useOrg();
  const face = useFont(cache, lib.session, item.id, priority);
  const m = face.meta;
  return (
    <div className="font-card">
      <button
        className="tile"
        role="option"
        aria-label={item.name}
        title={item.name}
        tabIndex={-1}
        aria-selected={selected}
        data-index={index}
        data-managed="true"
        onClick={(e) => choose({ asset: item, index }, e)}
        onDoubleClick={() => open(index)}
      >
        <Sample face={face} s={s} compact />
        <span className="font-caption">
          <strong>
            {m?.style || item.name} {m?.weight}
          </strong>
          <small>
            {item.format}
            {!!m?.axes.length && " · Variable"}
            {m?.mono && " · Mono"}
            {!!item.stars && " · " + "★".repeat(item.stars)}
          </small>
        </span>
      </button>
      <button
        className={"heart" + (item.favorite ? " active" : "")}
        aria-label={(item.favorite ? "Unfavorite " : "Favorite ") + item.name}
        onClick={() => favorite(item)}
      >
        <Heart size={14} fill={item.favorite ? "currentColor" : "none"} />
      </button>
    </div>
  );
});
function Compare({ ids, close }: { ids: number[]; close: () => void }) {
  const [entries, set] = useState(ids.map((id, key) => ({ id, key })));
  const [stack, arrange] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const { settings, patch, deferred } = useSettings();
  const [full, expand] = useState(false);
  const native = useRef(false);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => {
      node.close();
      if (native.current)
        void getCurrentWindow()
          .setFullscreen(false)
          .catch(() => {});
    };
  }, []);
  const fullscreen = () => {
    expand(!full);
    try {
      const win = getCurrentWindow();
      native.current = !full;
      void win.setFullscreen(!full).catch(() => {
        native.current = false;
      });
    } catch {
      /* Browser preview fills the app window */
    }
  };
  return (
    <dialog
      className={"font-ui font-compare" + (full ? " full" : "")}
      ref={ref}
      role="dialog"
      aria-label="Font comparison"
      onCancel={close}
    >
      <header>
        <strong>Compare fonts · {entries.length}</strong>
        <button onClick={() => arrange(!stack)}>
          {stack ? <Columns2 size={15} /> : <Rows2 size={15} />}
          {stack ? "Side by side" : "Stacked"}
        </button>
        <button
          aria-label="Full screen comparison"
          aria-pressed={full}
          onClick={fullscreen}
        >
          <Maximize size={16} />
        </button>
        <button aria-label="Close comparison" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <Controls s={settings} patch={patch} />
      <div
        className="font-pairs"
        style={{
          gridTemplateColumns: stack
            ? "1fr"
            : "repeat(" + entries.length + ",minmax(300px,1fr))",
        }}
      >
        {entries.map(({ id, key }, i) => (
          <article key={key}>
            <header>
              <small>FACE {i + 1}</small>
              <button
                aria-label={"Remove face " + (i + 1)}
                onClick={() =>
                  entries.length === 1
                    ? close()
                    : set(entries.filter((e) => e.key !== key))
                }
              >
                Remove
              </button>
            </header>
            <Specimen
              compare
              key={id}
              id={id}
              s={deferred}
              change={(next) =>
                set(
                  entries.map((e) => (e.key === key ? { ...e, id: next } : e)),
                )
              }
            />
          </article>
        ))}
      </div>
    </dialog>
  );
}
let serial = 0;
export default function Workspace(props: ComponentProps<typeof Grid>) {
  const { pages, picks, cache } = props;
  const { fail } = useOrg();
  const selection = usePick(picks);
  const { settings, patch, deferred } = useSettings(true);
  const [ids, compare] = useState<number[]>();
  const [progress, set] = useState<number>();
  const [cycle, restart] = useState(0);
  const [refresh, update] = useState(0);
  const current = useRef(pages);
  current.current = pages;
  const ticket = useRef(0);
  const session = pages.session;
  const stop = () =>
    invoke("stop_fonts", { session, ticket: ticket.current }).catch(() => {});
  useEffect(() => {
    let live = true;
    const t = ++serial;
    ticket.current = t;
    const off = listen<[number, number, number]>(
      "font-progress",
      ({ payload: [s, k, n] }) => {
        if (live && s === session && t === k) set(n);
      },
    ).catch(() => undefined);
    const timer = setTimeout(() => {
      set(0);
      invoke<[number, number]>("index_fonts", { session, ticket: t })
        .then(([count, failed]) => {
          if (live && failed)
            fail(
              failed +
                " fonts could not be read. Check managed files or unsupported formats.",
            );
          if (
            !live ||
            (!count &&
              !current.current.groups.some(
                ([name]) => name === "Unidentified fonts",
              ))
          )
            return;
          current.current.invalidate();
          picks.clear();
          update((n) => n + 1);
        })
        .catch((err) => {
          if (live && !String(err).includes("stopped")) fail(String(err));
        })
        .finally(() => {
          if (live) set(undefined);
        });
    }, 60);
    return () => {
      live = false;
      clearTimeout(timer);
      void off.then((fn) => fn?.());
      void stop();
    };
  }, [session, cycle]);
  async function start() {
    if (selection.count < 2 || selection.count > 6) return;
    const chosen: number[] = [];
    try {
      for (const [start, end] of selection.spans)
        for (let i = start; i < end; i++) {
          const item =
            pages.item(i) ??
            (await pages.read(Math.floor(i / PAGE))).items[i % PAGE];
          if (
            !item ||
            selection !== picks.read() ||
            pages !== current.current ||
            pages.revision !== selection.revision
          )
            throw Error("Selection changed. Select the fonts again.");
          chosen.push(item.id);
        }
      compare(chosen);
    } catch (e) {
      fail(String(e));
    }
  }
  return (
    <div className="font-ui font-space">
      <header>
        <div className="font-switch">
          {[false, true].map((list) => (
            <button
              key={String(list)}
              aria-label={list ? "Font list" : "Font grid"}
              aria-pressed={settings.list === list}
              onClick={() => patch({ list })}
            >
              {list ? <List size={16} /> : <Grid2X2 size={16} />}
            </button>
          ))}
        </div>
        {progress !== undefined ? (
          <button onClick={stop}>Indexing · {progress}　Stop</button>
        ) : (
          <button
            title="Read missing metadata in this library"
            onClick={() => restart((n) => n + 1)}
          >
            Index fonts
          </button>
        )}
        <button onClick={() => pool(cache, session).releaseAll()}>
          Deactivate all
        </button>
        <button
          className="font-primary"
          disabled={selection.count < 2 || selection.count > 6}
          onClick={start}
        >
          <Columns2 size={15} /> Compare{" "}
          {selection.count > 1 ? selection.count : "2–6"}
        </button>
      </header>
      <Controls s={settings} patch={patch} />
      <Styles.Provider value={deferred}>
        <Grid
          {...props}
          key={JSON.stringify(pages.query)}
          revision={props.revision + refresh}
          tile={FontCard}
          compareFonts={start}
          prefs={{
            ...props.prefs,
            fields: [],
            compact: false,
            mode: settings.list ? "List" : "Grid",
            row: 148,
            zoom: 344,
            meta: false,
            names: false,
          }}
        />
      </Styles.Provider>
      {ids && <Compare ids={ids} close={() => compare(undefined)} />}
    </div>
  );
}

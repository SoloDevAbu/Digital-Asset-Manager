import { ScanSearch } from "lucide-react";
import { openAI } from "../ai/bridge";
import { editable, editImage } from "../edit/open";
import { Crop } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  Maximize,
  Minimize,
  X,
  Heart,
  Star,
  Tag,
  RotateCw,
  RotateCcw,
  FlipHorizontal2,
  FlipVertical2,
  ZoomIn,
  ZoomOut,
  Scan,
  GalleryHorizontal,
  Link2,
  Unlink,
  SlidersHorizontal,
  Undo2,
} from "lucide-react";
import { Preview } from "../assets/Preview";
import { Icon } from "../shell/controls";
import { useOrg, useRead, assignment, type Entry } from "../organization/store";
import { size, type Asset } from "../library/types";
import { PAGE } from "../library/resources";
import { Picture } from "./Picture";
import {
  sharedFrames,
  retire,
  home,
  budget,
  kind,
  imageType,
  zoom,
  type Pose,
} from "./resources";
import Player from "./Player";
import "./viewer.css";
function nativeWindow() {
  const api = (
    window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
  ).__TAURI_INTERNALS__;
  return typeof api?.transformCallback === "function"
    ? getCurrentWindow()
    : undefined;
}
const FontPreview = lazy(() => import("../fonts/FontPreview"));
const Document = lazy(() => import("./Document"));
function Info({ a }: { a: Asset }) {
  return (
    <div className="pv-name">
      <strong title={a.name}>{a.name}</strong>
      <small>
        {a.format}　{a.width ? a.width + " × " + a.height + " px　" : ""}
        {size(a.bytes)}
      </small>
    </div>
  );
}
function Tags({ id }: { id: number }) {
  const { edit } = useOrg();
  const tags = useRead<{ tag: Entry[] }>({ action: "summary", ids: [id] });
  const [text, type] = useState("");
  return (
    <form
      className="pv-options"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          text.trim() &&
          (await edit({ action: "assign", kind: "tag", name: text, ids: [id] }))
        )
          type("");
      }}
    >
      <b>Tags</b>
      <div className="row">
        {tags?.tag.map((t) => (
          <button
            type="button"
            key={t.id}
            aria-label={"Remove " + t.name}
            onClick={() =>
              edit({ ...assignment("tag", t.id, true), ids: [id] })
            }
          >
            {t.name}
            <X size={12} />
          </button>
        ))}
      </div>
      <input
        autoFocus
        value={text}
        placeholder="Add a tag and press Enter"
        aria-label="Tag this asset"
        onChange={(e) => type(e.target.value)}
      />
    </form>
  );
}
function Rating({ a }: { a: Asset }) {
  const { edit } = useOrg();
  const [favorite, like] = useState(a.favorite),
    [stars, rate] = useState(a.stars ?? 0);
  async function change(kind: string, value: number) {
    if (await edit({ action: "assign", kind, value, ids: [a.id] })) {
      if (kind === "favorite") like(!!value);
      else rate(value);
    }
  }
  return (
    <div className="pv-rating row">
      <button
        aria-label="Favorite preview"
        aria-pressed={favorite}
        onClick={() => change("favorite", +!favorite)}
      >
        <Heart size={17} fill={favorite ? "currentColor" : "none"} />
      </button>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          aria-label={"Rate preview " + n}
          aria-pressed={n === stars}
          onClick={() => change("rating", stars === n ? 0 : n)}
        >
          <Star size={14} fill={n <= stars ? "currentColor" : "none"} />
        </button>
      ))}
    </div>
  );
}
export default function Quick({
  fixed,
  initial,
  close,
}: {
  fixed?: Asset[];
  initial: number[];
  close: () => void;
}) {
  const { pages: catalog, cache, lib, error } = useOrg();
  const pages = fixed
    ? {
        item: (i: number) => fixed[i],
        total: fixed.length,
        read: catalog.read.bind(catalog),
      }
    : catalog;
  const dialog = useRef<HTMLDialogElement>(null);
  const [at, move] = useState(initial);
  const [side, activate] = useState(0);
  const pair = initial.length === 2;
  const [layout, arrange] = useState("Across");
  const [divider, split] = useState(50);
  const [sync, link] = useState(true);
  const [strip, toggle] = useState(
    localStorage.getItem("previewStrip") !== "off",
  );
  const [panel, show] = useState("");
  const [hidden, hide] = useState(document.hidden);
  const [message, report] = useState("");
  const [full, expand] = useState(false);
  const isFull = useRef(false);
  const [bg, background] = useState(
    localStorage.getItem("previewBG") || "Checker",
  );
  const [color, tint] = useState(
    localStorage.getItem("previewColor") || "#535962",
  );
  const [mb, limit] = useState(budget);
  const manager = useMemo(() => sharedFrames(cache, mb), [cache, mb]);
  const [poses, transform] = useState([home, home]);
  const [held, hold] = useState(() => at.map((i) => pages.item(i)));
  const [, refresh] = useState(0);
  const index = at[side],
    a = held[side],
    p = poses[side];
  const total = pages.total;
  const visibleAsset = pages.item(index);
  const rated = visibleAsset?.id === a?.id ? visibleAsset : a;
  const start = Math.max(0, Math.min(index - 4, total - 9));
  const list = Array.from(
    { length: Math.max(0, Math.min(total - start, 9)) },
    (_, i) => start + i,
  );
  const both = pair && held.every((item) => item && imageType(item));
  const mode = a ? kind(a) : "";
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus();
    return () => {
      el.close();
      if (isFull.current)
        void nativeWindow()
          ?.setFullscreen(false)
          .catch(() => {});
    };
  }, []);
  useEffect(() => {
    const visibility = () => {
      hide(document.hidden);
      if (document.hidden) manager.clear();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      retire(cache, manager);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [manager]);
  useEffect(() => {
    let alive = true;
    async function load() {
      const wanted = [...at, ...(strip ? list : [])];
      for (const i of wanted) {
        if (!alive) return;
        if (!pages.item(i)) {
          const page = await pages.read(Math.floor(i / PAGE));
          if (!alive) return;
          if (!pages.item(i)) throw Error("Library changed. Reopen preview.");
          if (!page.items.length) break;
          hold((old) => old.map((item, j) => item ?? pages.item(at[j])));
          refresh((v) => v + 1);
        }
      }
    }
    void load().catch((e) => {
      if (alive) report(String(e));
    });
    return () => {
      alive = false;
    };
  }, [at, strip]);
  useEffect(() => {
    if (strip) return;
    const stops = [index - 1, index + 1].map((i) => {
      const next = pages.item(i)?.preview;
      if (next != null)
        return cache.load(next, next < 0 ? 128 : 160, 0, () => {});
    });
    return () => stops.forEach((stop) => stop?.());
  }, [index, strip]);
  function go(i: number) {
    if (i < 0 || i >= total || at.includes(i)) return;
    const item = pages.item(i);
    if (pair && item && !imageType(item)) {
      report("Choose an image to compare.");
      return;
    }
    report("");
    show("");
    move(at.map((v, j) => (j === side ? i : v)));
    hold(held.map((v, j) => (j === side ? item : v)));
    if (!pair || !sync) transform(poses.map((v, j) => (j === side ? home : v)));
  }
  function step(dir: number) {
    let i = index + dir;
    while (
      i >= 0 &&
      i < total &&
      (at.includes(i) || (pair && pages.item(i) && !imageType(pages.item(i)!)))
    )
      i += dir;
    go(i);
  }
  function set(pose: Pose, i = side) {
    transform((old) =>
      old.map((v, j) => (j === i || (pair && sync) ? pose : v)),
    );
  }
  function fit(f: Pose["fit"]) {
    transform((old) =>
      old.map((v, j) =>
        pair || j === side ? { ...v, fit: f, scale: 1, x: 0, y: 0 } : v,
      ),
    );
  }
  function changeFull() {
    const next = !full;
    void nativeWindow()
      ?.setFullscreen(next)
      .catch((e) => {
        isFull.current = !next;
        expand(!next);
        report(String(e));
      });
    isFull.current = next;
    expand(next);
  }
  function external(action: string) {
    invoke("manage_assets", {
      session: lib.session,
      action,
      ids: [a!.id],
    }).catch((e) => report(String(e)));
  }
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      const k = e.key.toLowerCase(),
        el = e.target as Element;
      if (e.isComposing || e.altKey) return;
      if (k === "escape") {
        if (panel) show("");
        else if (full) changeFull();
        else close();
      } else if (el.closest?.("input,textarea,select,[contenteditable=true]"))
        return;
      else if (e.metaKey || e.ctrlKey) {
        if (mode === "pdf") return;
        if (mode !== "image") return;
        if (k === "0" || k === "1") fit(k === "0" ? "window" : "actual");
        else if (["+", "=", "-"].includes(k))
          set(zoom(p, k === "-" ? 0.8 : 1.25));
        else return;
      } else if (k === " ") {
        const player = dialog.current?.querySelector<HTMLButtonElement>(
          '[data-player="active"]',
        );
        if (!e.repeat) {
          if (player) player.click();
          else if (el.closest?.("button:focus-visible")) return;
          else close();
        }
      } else if (k === "m" && mode === "media")
        dialog.current
          ?.querySelector<HTMLButtonElement>("[data-mute]")
          ?.click();
      else if (
        (k === "arrowright" || k === "arrowleft") &&
        !el.closest?.(".transport")
      )
        step(k === "arrowright" ? 1 : -1);
      else if (k === "r" && mode === "image")
        set({ ...p, angle: p.angle + 90 });
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  const label = pair ? "Compare images" : "Quick preview";
  const back =
    bg === "Checker" && held.every((x) => x && /^JPE?G$/.test(x.format))
      ? "var(--soft)"
      : bg === "Light"
        ? "#fafafa"
        : bg === "Dark"
          ? "#101115"
          : bg === "Custom"
            ? color
            : "";
  return createPortal(
    <dialog
      ref={dialog}
      role="dialog"
      aria-label={label}
      className={"pv " + (full ? "expanded" : "")}
      onCancel={(e) => {
        e.preventDefault();
        if (full) changeFull();
        else close();
      }}
      onPointerDown={(e) => {
        if (!(e.target as Element).closest(".pv-options,.pv-more")) show("");
      }}
    >
      <div className="pv-top row">
        <Icon
          icon={ChevronLeft}
          label="Previous preview"
          disabled={!index}
          onClick={() => step(-1)}
        />
        <small>
          {index + 1} / {total.toLocaleString()}
        </small>
        <Icon
          icon={ChevronRight}
          label="Next preview"
          disabled={index >= total - 1}
          onClick={() => step(1)}
        />
        {a && (
          <>
            <Info a={a} />
            {!a.trashed && editable(a.format) && (
              <Icon
                icon={ScanSearch}
                label="Find Visually Similar"
                onClick={() => {
                  close();
                  openAI(a.id);
                }}
              />
            )}
            {!a.trashed && editable(a.format) && (
              <Icon
                icon={Crop}
                label="Edit Image"
                onClick={() => {
                  close();
                  editImage(a.id);
                }}
              />
            )}
            <Rating key={a.id} a={rated ?? a} />
            <div className="pv-more">
              <Icon
                icon={Tag}
                label="Tag preview"
                aria-pressed={panel === "tags"}
                onClick={() => show(panel === "tags" ? "" : "tags")}
              />
              {panel === "tags" && <Tags key={a.id} id={a.id} />}
            </div>
            <Icon
              icon={ExternalLink}
              label="Open externally"
              onClick={() => external("open")}
            />
            <Icon
              icon={FolderOpen}
              label="Reveal original"
              onClick={() => external("reveal")}
            />
          </>
        )}
        <Icon
          icon={GalleryHorizontal}
          label="Toggle filmstrip"
          aria-pressed={strip}
          onClick={() => {
            localStorage.setItem("previewStrip", strip ? "off" : "on");
            toggle(!strip);
          }}
        />
        <div className="pv-more">
          <Icon
            icon={SlidersHorizontal}
            label="Preview settings"
            aria-pressed={panel === "prefs"}
            onClick={() => show(panel === "prefs" ? "" : "prefs")}
          />
          {panel === "prefs" && (
            <div className="pv-options">
              <b>Preview settings</b>
              <label>
                Background
                <select
                  value={bg}
                  onChange={(e) => {
                    background(e.target.value);
                    localStorage.setItem("previewBG", e.target.value);
                  }}
                >
                  {["Checker", "Light", "Dark", "Custom"].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
              {bg === "Custom" && (
                <input
                  aria-label="Custom background"
                  type="color"
                  value={color}
                  onChange={(e) => {
                    tint(e.target.value);
                    localStorage.setItem("previewColor", e.target.value);
                  }}
                />
              )}
              <label>
                Image budget
                <select
                  value={mb}
                  onChange={(e) => {
                    limit(+e.target.value);
                    localStorage.setItem("previewMB", e.target.value);
                  }}
                >
                  {[32, 64, 128].map((n) => (
                    <option value={n} key={n}>
                      {n} MiB
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>
        <Icon
          icon={full ? Minimize : Maximize}
          label={full ? "Exit full screen" : "Full screen"}
          onClick={changeFull}
        />
        <Icon icon={X} label="Close preview" onClick={close} />
      </div>
      {pair && (
        <div className="pv-pair row">
          {held.map(
            (item, i) =>
              item && (
                <button
                  key={item.id}
                  aria-pressed={side === i}
                  onClick={() => activate(i)}
                  title="Select a side to replace or rate"
                >
                  <b>{i ? "B" : "A"}</b>
                  <Info a={item} />
                </button>
              ),
          )}
          <select
            aria-label="Comparison layout"
            value={layout}
            onChange={(e) => arrange(e.target.value)}
          >
            {["Across", "Stacked", "Slider"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <Icon
            label="Link transforms"
            icon={sync ? Link2 : Unlink}
            aria-pressed={sync}
            onClick={() => {
              if (!sync) transform([p, p]);
              link(!sync);
            }}
          />
          <Icon
            label="Swap images"
            icon={ArrowLeftRight}
            onClick={() => {
              move([...at].reverse());
              hold([...held].reverse());
              transform([...poses].reverse());
              activate(1 - side);
            }}
          />
        </div>
      )}
      <div
        className={"pv-stage " + (back ? "" : "checker") + " " + layout}
        style={
          { backgroundColor: back, "--split": divider + "%" } as CSSProperties
        }
      >
        {!hidden &&
          (held.some((x) => !x) ? (
            <div className="pv-fallback">Opening…</div>
          ) : pair && !both ? (
            <div className="pv-fallback">Choose two images to compare.</div>
          ) : a && /^(TTF|OTF|WOFF2?)$/.test(a.format) ? (
            <Suspense fallback={null}>
              <FontPreview key={a.id} id={a.id} />
            </Suspense>
          ) : mode === "image" ? (
            held.map((asset, i) => (
              <Picture
                key={asset!.id}
                a={asset!}
                {...{ pair, manager, mb }}
                p={poses[i]}
                active={side === i}
                select={() => activate(i)}
                set={(v) => set(v, i)}
              />
            ))
          ) : mode === "media" ? (
            <Player key={a!.id} a={a!} full={changeFull} />
          ) : mode === "pdf" ? (
            <Suspense
              fallback={<div className="pv-fallback">Opening document…</div>}
            >
              <Document key={a!.id} a={a!} />
            </Suspense>
          ) : (
            a && (
              <div className="pv-fallback">
                <Preview cache={cache} source={a.preview} format={a.format} />
                <Info a={a} />
                <p>Internal preview unavailable for this format.</p>
                <button onClick={() => external("open")}>
                  Open externally
                </button>
              </div>
            )
          ))}
        {both && (
          <input
            type="range"
            aria-label="Comparison divider"
            className="divider"
            min={8}
            max={92}
            value={divider}
            onChange={(e) => split(+e.target.value)}
          />
        )}
        {(message || error) && (
          <button className="pv-note" onClick={() => report("")}>
            {message || error}
          </button>
        )}
      </div>
      {mode === "image" && (
        <div className="pv-tools row">
          <Icon
            icon={ZoomOut}
            label="Zoom out"
            onClick={() => set(zoom(p, 0.8))}
          />
          <Icon
            icon={ZoomIn}
            label="Zoom in"
            onClick={() => set(zoom(p, 1.25))}
          />
          <button title="Fit to window" onClick={() => fit("window")}>
            <Scan size={15} />
            Fit
          </button>
          <button title="Fit to width" onClick={() => fit("width")}>
            Width
          </button>
          <button title="Actual size" onClick={() => fit("actual")}>
            100%
          </button>
          <i />
          <Icon
            icon={RotateCcw}
            label="Rotate left"
            onClick={() => set({ ...p, angle: p.angle - 90 })}
          />
          <Icon
            icon={RotateCw}
            label="Rotate right"
            onClick={() => set({ ...p, angle: p.angle + 90 })}
          />
          <Icon
            icon={FlipHorizontal2}
            label="Flip horizontal"
            onClick={() => set({ ...p, fx: -p.fx })}
          />
          <Icon
            icon={FlipVertical2}
            label="Flip vertical"
            onClick={() => set({ ...p, fy: -p.fy })}
          />
          <i />
          <Icon
            icon={Undo2}
            label="Reset transforms"
            onClick={() => transform([home, home])}
          />
        </div>
      )}
      {strip && (
        <div className="pv-strip row">
          {list.map((i) => {
            const item = pages.item(i);
            return (
              item && (
                <button
                  key={item.id}
                  aria-label={"Preview " + item.name}
                  title={item.name}
                  aria-pressed={index === i}
                  disabled={pair && !imageType(item)}
                  onClick={() => {
                    if (pair && at.includes(i)) activate(at.indexOf(i));
                    else go(i);
                  }}
                >
                  <Preview
                    cache={cache}
                    source={item.preview}
                    format={item.format}
                    edge={item.preview != null && item.preview < 0 ? 128 : 160}
                    priority={i === index ? 6 : 1}
                  />
                </button>
              )
            );
          })}
        </div>
      )}
    </dialog>,
    document.body,
  );
}

import { useMemo, useEffect, useState, useRef, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { colord } from "colord";
import {
  X,
  Copy,
  Trash2,
  Group,
  Ungroup,
  Lock,
  Unlock,
  ChevronUp,
  ChevronDown,
  ChevronsUp,
  ChevronsDown,
  Plus,
  Upload,
  ArrowLeft,
  ArrowRight,
  type LucideIcon,
} from "lucide-react";
import { useOrg } from "../organization/store";
import { Preview } from "../assets/Preview";
import { Pages, PAGE } from "../library/resources";
import { defaultQuery, type Asset, type Page } from "../library/types";
import { parseColor, type Palette } from "../colors/palette";
import { nextPalette } from "../colors/PalettePanel";
import { uid, world, type Point, type Item } from "./model";
import { dimensions, exportPlan, publish } from "./render";
import type { Controller } from "./controller";

export function Icon({
  icon: I,
  label,
  click,
  active,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  click: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className="mb-icon"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={click}
      disabled={disabled}
    >
      <I size={17} strokeWidth={1.8} />
    </button>
  );
}
export function Drawer({
  c,
  add,
  bring,
  hide,
}: {
  c: Controller;
  add: (items: Asset[], p?: Point) => void;
  bring: () => void;
  hide: () => void;
}) {
  const { lib, cache } = useOrg();
  const [text, find] = useState(""),
    [index, move] = useState(0),
    [page, show] = useState<Page>(),
    [font, fonts] = useState(false);
  const [drag, set] = useState<Asset>();
  const ghost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () =>
        new Pages(lib.session, {
          ...defaultQuery,
          text,
          scope: font ? "fonts" : "all",
        })
          .read(index)
          .then((page) => {
            if (current) show(page);
          })
          .catch((e) => {
            if (current) c.error(String(e));
          }),
      text ? 160 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [lib, c, index, text, font]);
  function place(a: Asset, p?: Point) {
    try {
      add([a], p);
    } catch (e) {
      c.error(String(e));
    }
  }
  function release(e: PointerEvent) {
    set(undefined);
    if (!drag) return;
    const { clientX: x, clientY: y } = e,
      r = c.canvas!.parentElement!.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
      place(drag, world(c.view, c.point({ x, y })));
    else if (e.currentTarget.contains(document.elementFromPoint(x, y)))
      place(drag);
  }
  const selected = c.scene.chosen;
  const target =
    selected.length === 1 && !selected[0].locked ? selected[0] : undefined;
  return (
    <section className="mb-panel mb-drawer">
      <div className="mb-row">
        <h3>Library</h3>
        <span className="spacer" />
        <Icon icon={Upload} label="Import files" click={bring} />
        <Icon icon={X} label="Hide library" click={hide} />
      </div>
      <input
        placeholder="Search assets"
        type="search"
        value={text}
        onChange={(e) => {
          find(e.target.value);
          move(0);
        }}
      />
      <div className="mb-row">
        <button
          aria-pressed={!font}
          onClick={() => {
            fonts(false);
            move(0);
          }}
        >
          All assets
        </button>
        <button
          aria-pressed={font}
          onClick={() => {
            fonts(true);
            move(0);
          }}
        >
          Fonts
        </button>
      </div>
      <small>Click to add or drag onto the canvas.</small>
      <div className="mb-assets">
        {page?.items.map((a) => {
          const type = /^(ttf|otf|woff2?)$/i.test(a.format);
          const replace =
            target &&
            ((target.kind === "asset" && !type) ||
              (["text", "note"].includes(target.kind) && type));
          return (
            <div key={a.id}>
              <button
                title={a.name}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  set(a);
                }}
                onPointerMove={(e) => {
                  if (ghost.current)
                    ghost.current.style.transform =
                      "translate(" +
                      (e.clientX + 10) +
                      "px," +
                      (e.clientY + 8) +
                      "px)";
                }}
                onPointerUp={release}
                onPointerCancel={() => set(undefined)}
                onClick={(e) => {
                  if (!e.detail) place(a);
                }}
              >
                <span>
                  <Preview
                    source={a.preview}
                    format={a.format}
                    cache={cache}
                    edge={128}
                  />
                </span>
                <small>{a.name}</small>
              </button>
              {replace && (
                <button
                  onClick={() => {
                    c.scene.refs.set(a.id, a);
                    c.scene.modify(
                      type
                        ? { font: a.id, family: undefined }
                        : { asset: a.id, text: a.name },
                    );
                  }}
                >
                  {type ? "Apply font" : "Replace"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {drag && (
        <div ref={ghost} className="mb-ghost">
          {drag.name}
        </div>
      )}
      <div className="mb-row">
        <Icon
          icon={ArrowLeft}
          label="Previous assets"
          disabled={!index}
          click={() => move(index - 1)}
        />
        <span>
          {index + 1} / {Math.max(1, Math.ceil((page?.total || 0) / PAGE))}
        </span>
        <Icon
          icon={ArrowRight}
          label="Next assets"
          disabled={(index + 1) * PAGE >= (page?.total || 0)}
          click={() => move(index + 1)}
        />
      </div>
    </section>
  );
}
function Color({
  name,
  value,
  set,
}: {
  name: string;
  value: string;
  set: (s: string) => void;
}) {
  const [raw, input] = useState(value);
  useEffect(() => input(value), [value]);
  return (
    <div className="mb-row">
      <span>{name}</span>
      <span className="spacer" />
      <input
        type="color"
        aria-label={name}
        value={value === "transparent" ? "#ffffff" : value}
        onChange={(e) => set(e.target.value)}
      />
      <input
        aria-label={name + " HEX or RGB"}
        title={value === "transparent" ? value : colord(value).toRgbString()}
        className="mb-hex"
        value={raw}
        onChange={(e) => input(e.target.value)}
        onBlur={() => {
          const v = parseColor(raw);
          if (v) set(v);
          else input(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </div>
  );
}

export function Properties({
  c,
  quick,
  reveal,
  drawer,
  hide,
}: {
  c: Controller;
  quick: (a: Asset) => void;
  reveal: (id: number) => void;
  drawer: () => void;
  hide: () => void;
}) {
  const s = c.scene,
    list = s.chosen,
    a = list.length === 1 ? list[0] : undefined;
  const patch = (v: Partial<Item>) => s.modify(v);
  const [gap, space] = useState(24);
  const [palette, colors] = useState<{ id: number; hex: string[] }>();
  const [copied, copy] = useState("");
  const title = a?.kind || (list.length ? list.length + " objects" : "Canvas");
  const ref = a?.asset ? s.refs.get(a.asset) : undefined;
  async function extract(id: number) {
    try {
      const result = await invoke<Palette | null>("palette_info", {
        session: c.session,
        id,
        ticket: nextPalette(),
        refresh: false,
      });
      if (!result?.colors.length)
        throw Error("No palette available for this asset.");
      colors({ id, hex: result.colors.map((v) => v.hex) });
    } catch (e) {
      c.error(String(e));
    }
  }
  function number(
    field: keyof Item,
    label: string,
    min = 0,
    max = 10000,
    step = 1,
  ) {
    return (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number(
            Number(a?.[field] ?? (field === "leading" ? 1.2 : 0)).toFixed(2),
          )}
          onChange={(e) => {
            const n = e.target.valueAsNumber;
            if (isFinite(n) && n >= min && n <= max)
              patch({
                [field]: n,
                ...(a?.ratio && field === "w"
                  ? { h: (a.h * n) / a.w }
                  : a?.ratio && field === "h"
                    ? { w: (a.w * n) / a.h }
                    : {}),
              });
          }}
        />
      </label>
    );
  }
  function swatch(hex: string) {
    c.insert("palette", c.view, { colors: [hex], w: 110, h: 110 });
  }
  return (
    <section className="mb-panel mb-properties">
      <div className="mb-row">
        <h3>{title}</h3>
        <span className="spacer" />
        <Icon icon={X} label="Hide properties" click={hide} />
      </div>
      {list.length === 0 ? (
        <>
          <Color
            name="Background"
            value={c.board.background}
            set={(v) => {
              c.board.background = v;
              c.draw();
              c.save.change([], true);
              c.ui();
            }}
          />
          {c.board.cover != null && (
            <button
              onClick={() => {
                c.board.cover = null;
                c.save.change([], true);
                c.ui();
              }}
            >
              Use automatic cover
            </button>
          )}
          <button onClick={() => swatch("#8874ed")}>
            <Plus size={15} />
            Color swatch
          </button>
          <h4>{s.items.size} objects</h4>
          <small>
            Shift-click to select more. Drag empty space to select an area. Hold
            Space to pan and Alt to bypass snapping.
          </small>
          <small>
            1 &nbsp; Fit board
            <br />2 &nbsp; Fit selection
            <br />0 &nbsp; Reset view
          </small>
        </>
      ) : (
        <>
          <div className="mb-row">
            <Icon
              icon={list.some((x) => x.locked) ? Unlock : Lock}
              label={list.some((x) => x.locked) ? "Unlock" : "Lock"}
              click={() => patch({ locked: !list.some((x) => x.locked) })}
            />
            <Icon
              icon={Copy}
              label="Duplicate"
              click={() => c.action("duplicate")}
            />
            <Icon
              icon={Group}
              label="Group"
              disabled={list.length < 2}
              click={() => patch({ group: uid() })}
            />
            <Icon
              icon={Ungroup}
              label="Ungroup"
              disabled={!list.some((x) => x.group)}
              click={() => patch({ group: undefined })}
            />
            <Icon
              icon={Trash2}
              label="Delete objects"
              click={() => c.action("delete")}
            />
          </div>
          <fieldset disabled={list.every((x) => x.locked)}>
            {a && (
              <>
                {["text", "note", "frame"].includes(a.kind) && (
                  <textarea
                    aria-label="Content"
                    maxLength={3600}
                    value={a.text}
                    onChange={(e) => patch({ text: e.target.value })}
                  />
                )}
                {a.kind === "asset" && (
                  <>
                    <b>{a.text}</b>
                    {ref && !ref.trashed ? (
                      <>
                        <div className="mb-row">
                          <button onClick={() => quick(ref)}>Preview</button>
                          <button onClick={() => reveal(ref.id)}>Reveal</button>
                        </div>
                        <button
                          onClick={() => {
                            c.board.cover = ref.id;
                            c.save.change([], true);
                            c.ui();
                          }}
                        >
                          {c.board.cover === ref.id
                            ? "Board cover"
                            : "Set as cover"}
                        </button>
                        <button onClick={() => extract(ref.id)}>
                          Extract palette
                        </button>
                        {palette?.id === ref.id && (
                          <>
                            <div className="mb-swatches">
                              {palette.hex.map((v, i) => (
                                <button
                                  key={i}
                                  title={"Insert " + v}
                                  style={{ background: v }}
                                  onClick={() => swatch(v)}
                                />
                              ))}
                            </div>
                            <button
                              onClick={() =>
                                c.insert("palette", c.view, {
                                  colors: palette.hex,
                                })
                              }
                            >
                              Insert palette
                            </button>
                          </>
                        )}
                      </>
                    ) : (
                      <p>{ref ? "In Trash" : "Missing asset"}</p>
                    )}
                    <button onClick={drawer}>Replace from library</button>
                  </>
                )}
                {a.kind === "palette" &&
                  a.colors?.map((v, i) => (
                    <div key={i}>
                      <Color
                        name={"#" + (i + 1)}
                        value={v}
                        set={(hex) =>
                          patch({
                            colors: a.colors!.map((x, j) =>
                              i === j ? hex : x,
                            ),
                          })
                        }
                      />
                      <button
                        onClick={() =>
                          navigator.clipboard
                            .writeText(v)
                            .then(() => copy(v))
                            .catch((e) => c.error(String(e)))
                        }
                      >
                        {copied === v ? "Copied" : colord(v).toRgbString()}
                      </button>
                    </div>
                  ))}
                {["text", "note"].includes(a.kind) && (
                  <>
                    <select
                      aria-label="Typeface"
                      value={a.font ? "custom" : a.family || "sans-serif"}
                      onChange={(e) =>
                        patch({ font: undefined, family: e.target.value })
                      }
                    >
                      {a.family === "missing" && (
                        <option value="missing">Missing font</option>
                      )}
                      {a.font && (
                        <option value="custom">
                          {s.refs.get(a.font)?.name || "Missing font"}
                        </option>
                      )}
                      {[
                        "sans-serif",
                        "serif",
                        "monospace",
                        "Georgia",
                        "Arial",
                        "system-ui",
                      ].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                    <button onClick={drawer}>Choose library font</button>
                    <div className="mb-nums">
                      {number("size", "Size", 1, 2000)}
                      {number("weight", "Weight", 100, 900, 100)}
                      {number("tracking", "Tracking", -10, 200, 0.5)}
                      {number("leading", "Line height", 0.4, 6, 0.1)}
                    </div>
                    <div className="mb-row">
                      <button
                        aria-pressed={a.weight === 700}
                        onClick={() =>
                          patch({ weight: a.weight === 700 ? 400 : 700 })
                        }
                      >
                        <b>B</b>
                      </button>
                      <button
                        aria-pressed={!!a.italic}
                        onClick={() => patch({ italic: !a.italic })}
                      >
                        <i>I</i>
                      </button>
                      <button
                        aria-pressed={!!a.underline}
                        onClick={() => patch({ underline: !a.underline })}
                      >
                        <u>U</u>
                      </button>
                      <select
                        aria-label="Text alignment"
                        value={a.align || "left"}
                        onChange={(e) =>
                          patch({ align: e.target.value as CanvasTextAlign })
                        }
                      >
                        <option>left</option>
                        <option>center</option>
                        <option>right</option>
                      </select>
                    </div>
                    <Color
                      name="Text"
                      value={a.ink}
                      set={(v) => patch({ ink: v })}
                    />
                  </>
                )}
                {a.kind !== "palette" && (
                  <>
                    <Color
                      name="Fill"
                      value={a.fill}
                      set={(v) => patch({ fill: v })}
                    />
                    <button onClick={() => patch({ fill: "transparent" })}>
                      No fill
                    </button>
                  </>
                )}
                {["rect", "ellipse", "arrow", "line"].includes(a.kind) && (
                  <>
                    <Color
                      name="Stroke"
                      value={a.stroke || a.ink}
                      set={(v) => patch({ stroke: v })}
                    />
                    <div className="mb-nums">
                      {number("line", "Stroke")}
                      {a.kind === "rect" && number("radius", "Radius")}
                    </div>
                  </>
                )}
                <h4>Transform</h4>
                <div className="mb-nums">
                  {number("x", "X", -1e8, 1e8)}
                  {number("y", "Y", -1e8, 1e8)}
                  {number("w", "Width", 1, 1e6)}
                  {number("h", "Height", 1, 1e6)}
                  {number("angle", "Angle", -3600, 3600)}
                  <button
                    aria-pressed={!!a.ratio}
                    onClick={() => patch({ ratio: !a.ratio })}
                  >
                    Lock ratio
                  </button>
                </div>
              </>
            )}
            <label>
              Opacity {a && Math.round(a.opacity * 100) + "%"}
              <input
                type="range"
                aria-label="Opacity"
                min={0}
                max={1}
                step={0.01}
                value={a?.opacity ?? list[0].opacity}
                onChange={(e) => patch({ opacity: +e.target.value })}
              />
            </label>
            {list.length > 1 && (
              <>
                <h4>Align and arrange</h4>
                <div className="mb-nums">
                  {[
                    "left",
                    "center",
                    "right",
                    "top",
                    "middle",
                    "bottom",
                    "horizontal",
                    "vertical",
                    "grid",
                  ].map((v) => (
                    <button key={v} onClick={() => s.arrange(v, gap)}>
                      {v}
                    </button>
                  ))}
                  <label>
                    Grid gap
                    <input
                      type="number"
                      value={gap}
                      min={0}
                      max={1000}
                      onChange={(e) =>
                        space(Math.min(1000, Math.max(0, +e.target.value)))
                      }
                    />
                  </label>
                </div>
              </>
            )}
            <h4>Layer</h4>
            <div className="mb-row">
              {(
                [
                  ["front", ChevronsUp],
                  ["up", ChevronUp],
                  ["down", ChevronDown],
                  ["back", ChevronsDown],
                ] as const
              ).map(([k, I]) => (
                <Icon key={k} icon={I} label={k} click={() => s.stack(k)} />
              ))}
            </div>
          </fieldset>
          <div className="mb-row">
            {["cut", "copy", "paste"].map((mode) => (
              <button key={mode} onClick={() => c.action(mode)}>
                {mode}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function Export({ c, close }: { c: Controller; close: () => void }) {
  const { cache } = useOrg();
  const [scope, what] = useState("all"),
    [format, choose] = useState("png"),
    [scale, resize] = useState(1),
    [bg, fill] = useState(c.board.background),
    [alpha, transparent] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const abort = useRef(new AbortController());
  useEffect(() => () => abort.current.abort(), []);
  const plan = useMemo(() => {
    try {
      return exportPlan(c.scene, scope).bounds;
    } catch (e) {
      return String(e);
    }
  }, [scope, c]);
  let size = "",
    invalid = false;
  try {
    if (typeof plan === "string") throw plan;
    const { width, height } = dimensions(plan, scale);
    size = width + " × " + height + " px";
  } catch (e) {
    size = String(e);
    invalid = true;
  }
  async function run() {
    wait(true);
    fail("");
    try {
      if (
        await publish(
          c.scene,
          c.session,
          cache,
          scope,
          format,
          scale,
          format === "png" && alpha ? "transparent" : bg,
          abort.current.signal,
          c.media,
        )
      )
        close();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="mb-shade">
      <section className="mb-panel mb-output">
        <div className="mb-row">
          <h2>Export board</h2>
          <span className="spacer" />
          <Icon icon={X} label="Cancel export" click={close} />
        </div>
        <fieldset disabled={busy}>
          <select
            aria-label="Export content"
            value={scope}
            onChange={(e) => what(e.target.value)}
          >
            <option value="all">Entire board</option>
            <option value="selection">Selection</option>
            <option value="frame">Selected frame</option>
          </select>
          <div className="mb-row">
            {["png", "jpg", "pdf"].map((f) => (
              <button
                key={f}
                aria-pressed={format === f}
                onClick={() => choose(f)}
              >
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="mb-row">
            {[0.5, 1, 2, 4].map((k) => (
              <button
                key={k}
                aria-pressed={k === scale}
                onClick={() => resize(k)}
              >
                {k}×
              </button>
            ))}
            <input
              aria-label="Output scale"
              type="number"
              min=".01"
              step=".1"
              value={scale}
              onChange={(e) => resize(+e.target.value)}
            />
          </div>
          <Color name="Background" value={bg} set={fill} />
          {format === "png" && (
            <label>
              <input
                type="checkbox"
                checked={alpha}
                onChange={(e) => transparent(e.target.checked)}
              />{" "}
              Transparent background
            </label>
          )}
          <small>
            Uses library previews up to 1,440 px. Text is rasterized. Check font
            usage rights before sharing.
          </small>
          <b>{size}</b>
          {error && <p role="alert">{error}</p>}
          <button className="mb-primary" disabled={invalid} onClick={run}>
            {busy ? "Rendering…" : "Save " + format.toUpperCase()}
          </button>
        </fieldset>
      </section>
    </div>
  );
}

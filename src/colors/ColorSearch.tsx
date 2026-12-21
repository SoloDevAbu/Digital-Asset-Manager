import { useState, useEffect, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { colord } from "colord";
import { Palette, Star } from "lucide-react";
import { useFinder } from "../discovery/store";
import type { Rule } from "../discovery/model";
import { Icon } from "../shell/controls";
import { Modal } from "../shell/Settings";
import { parseColor, presets, withRule } from "./palette";

type Progress = {
  session: number;
  state: string;
  done: number;
  total: number;
  failed: number;
};
function saved(key: string): string[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(values))
      return values
        .filter((x) => typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x))
        .slice(0, 24);
  } catch {}
  return [];
}
function remember(key: string, colors: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(colors.slice(0, 24)));
  } catch {}
}
function Picker({ close }: { close: () => void }) {
  const { options, filter } = useFinder();
  const recent = saved("recentColors");
  const [stars, favorites] = useState(() => saved("favoriteColors"));
  const [input, edit] = useState(recent[0] ?? "#2563EB");
  const [hsv, set] = useState(() => colord(input).toHsv());
  const [selected, pick] = useState<string[]>([]);
  const [all, match] = useState(true),
    [dominant, mode] = useState(false);
  const [tol, tune] = useState(6),
    [coverage, minimum] = useState(0);
  const [temp, warmth] = useState(""),
    [gray, grayscale] = useState(false),
    [include, useColor] = useState(true);
  const [ranges, range] = useState([
    [0, 100],
    [0, 100],
  ]);
  const hex = parseColor(input);
  const current = hex ?? colord(hsv).toHex().toUpperCase();
  function choose(text: string) {
    edit(text);
    if (parseColor(text)) set(colord(text).toHsv());
  }
  function adjust(changes: Partial<typeof hsv>) {
    const next = { ...hsv, ...changes };
    set(next);
    edit(colord(next).toHex().toUpperCase());
  }
  function plane(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const clamp = (f: number) =>
      Math.max(0, Math.min(100, Math.round(f * 100)));
    adjust({
      s: clamp((e.clientX - r.left) / r.width),
      v: clamp(1 - (e.clientY - r.top) / r.height),
    });
  }
  const colors = include ? [...new Set([...selected, current])] : [];
  const rules: Rule[] = [];
  if (colors.length) {
    const children = colors.map(
      (value): Rule => ({
        field: dominant ? "dominant" : "color",
        value,
        end: tol + "," + coverage,
      }),
    );
    rules.push(
      children.length === 1
        ? children[0]
        : { field: all ? "all" : "any", children },
    );
  }
  if (temp) rules.push({ field: "temperature", value: temp });
  if (gray) rules.push({ field: "grayscale", value: "true" });
  ranges.forEach(([a, b], i) => {
    if (a || b < 100)
      rules.push({
        field: i ? "saturation" : "brightness",
        op: "between",
        value: String(a),
        end: String(b),
      });
  });
  function apply() {
    if (include)
      remember(
        "recentColors",
        [...new Set([current, ...colors, ...recent])].slice(0, 12),
      );
    filter({
      rules: withRule(
        options.rules,
        rules.length === 1 ? rules[0] : { field: "all", children: rules },
      ),
      relevance: true,
    });
    close();
  }
  const chips = (title: string, values: string[], remove = false) =>
    values.length > 0 && (
      <div className="pig-chips">
        <small>{title}</small>
        {values.map((v) => (
          <button
            key={v}
            title={remove ? "Remove " + v : v}
            style={{ background: v }}
            aria-label={(remove ? "Remove " : "Pick ") + v}
            onClick={() =>
              remove ? pick(selected.filter((c) => c !== v)) : choose(v)
            }
          />
        ))}
      </div>
    );
  const star = stars.includes(current);
  return (
    <>
      <div className="pig-grid">
        <div>
          <div
            className="pig-plane"
            style={{ backgroundColor: "hsl(" + hsv.h + ",100%,50%)" }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              plane(e);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) plane(e);
            }}
          >
            <i
              style={{
                left: hsv.s + "%",
                top: 100 - hsv.v + "%",
                background: current,
              }}
            />
          </div>
          <input
            className="pig-hue"
            aria-label="Hue"
            type="range"
            max={359}
            value={hsv.h}
            onChange={(e) => adjust({ h: +e.target.value })}
          />
          <div className="pig-row">
            {(["s", "v"] as const).map((k) => (
              <label key={k}>
                {k === "s" ? "Saturation" : "Brightness"}{" "}
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={hsv[k]}
                  onChange={(e) =>
                    adjust({ [k]: Math.min(100, Math.max(0, +e.target.value)) })
                  }
                />
              </label>
            ))}
          </div>
          <div className="pig-row">
            <i className="pig-dot" style={{ background: current }} />
            <input
              aria-label="HEX, RGB or HSL"
              maxLength={80}
              aria-invalid={!hex}
              value={input}
              onChange={(e) => choose(e.target.value)}
            />
            <button
              title="Favorite color"
              aria-label="Favorite color"
              aria-pressed={star}
              onClick={() => {
                const values = star
                  ? stars.filter((v) => v !== current)
                  : [current, ...stars].slice(0, 24);
                favorites(values);
                remember("favoriteColors", values);
              }}
            >
              <Star size={15} fill={star ? "currentColor" : "none"} />
            </button>
          </div>
          <small>
            {hex ? "Enter HEX, RGB or HSL" : "Enter a valid opaque color"}
          </small>
          {chips("Presets", presets)}
          {chips("Favorites", stars)}
          {chips("Recent", recent)}
        </div>
        <div>
          <label>
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => useColor(e.target.checked)}
            />{" "}
            Match current color
          </label>
          <div className="pig-row">
            <select
              aria-label="Color match"
              value={dominant ? "dominant" : "color"}
              onChange={(e) => mode(e.target.value === "dominant")}
            >
              <option value="color">Any swatch</option>
              <option value="dominant">Dominant only</option>
            </select>
            <button
              disabled={
                !include ||
                !hex ||
                selected.length >= 7 ||
                selected.includes(current)
              }
              onClick={() => pick([...selected, current])}
            >
              Pin color
            </button>
          </div>
          {chips("Pinned · click to remove", selected, true)}
          {!!selected.length && (
            <select
              aria-label="Combine colors"
              value={all ? "all" : "any"}
              onChange={(e) => match(e.target.value === "all")}
            >
              <option value="all">Match all colors</option>
              <option value="any">Match any color</option>
            </select>
          )}
          <label>
            Tolerance · {tol}
            <input
              type="range"
              min="0"
              max="25"
              value={tol}
              onChange={(e) => tune(+e.target.value)}
            />
          </label>
          <label>
            Minimum coverage · {coverage}%
            <input
              type="range"
              value={coverage}
              onChange={(e) => minimum(+e.target.value)}
            />
          </label>
          {ranges.map((pair, i) => (
            <div className="pig-row" key={i}>
              {i ? "Saturation" : "Brightness"}
              {pair.map((v, j) => (
                <input
                  key={j}
                  type="number"
                  aria-label={
                    (i ? "Saturation" : "Brightness") +
                    (j ? " maximum" : " minimum")
                  }
                  value={v}
                  min={0}
                  max={100}
                  onChange={(e) =>
                    range(
                      ranges.map((p, n) =>
                        n === i
                          ? p.map((w, k) =>
                              j === k
                                ? Math.min(100, Math.max(0, +e.target.value))
                                : w,
                            )
                          : p,
                      ),
                    )
                  }
                />
              ))}{" "}
              %
            </div>
          ))}
          <div className="pig-row">
            <select
              aria-label="Temperature"
              value={temp}
              onChange={(e) => warmth(e.target.value)}
            >
              <option value="">Any tone</option>
              {["warm", "cool", "neutral"].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <label>
              <input
                type="checkbox"
                checked={gray}
                onChange={(e) => grayscale(e.target.checked)}
              />{" "}
              Grayscale
            </label>
          </div>
        </div>
      </div>
      <div className="pig-row">
        <small>Indexed images only · Adds to current filters</small>
        <button
          className="pig-apply"
          disabled={
            !rules.length || (include && !hex) || ranges.some(([a, b]) => a > b)
          }
          onClick={apply}
        >
          Search assets
        </button>
      </div>
    </>
  );
}

export function ColorSearch({ session }: { session: number }) {
  const [open, show] = useState(false);
  const [p, report] = useState<Progress>();
  const call = (action: string) =>
    invoke<Progress>("color_index", { session, action });
  useEffect(() => {
    let live = true,
      received = false;
    const stop = listen<Progress>("color-progress", ({ payload }) => {
      if (live && payload.session === session) {
        received = true;
        report(payload);
      }
    }).catch(() => undefined);
    void call("status")
      .then((v) => {
        if (live && !received) report(v);
      })
      .catch(() => {});
    return () => {
      live = false;
      void stop.then((fn) => fn?.());
    };
  }, [session]);
  const running = p?.state === "running",
    paused = p?.state === "paused";
  const action = (a: string, title: string) => (
    <button
      onClick={() =>
        call(a).then(report, () =>
          report({ session, state: "error", done: 0, total: 0, failed: 0 }),
        )
      }
    >
      {title}
    </button>
  );
  return (
    <>
      <Icon
        icon={Palette}
        label="Search by color"
        data-color-state={p?.state}
        onClick={() => show(true)}
      />
      {open && (
        <Modal title="Color search" close={() => show(false)}>
          <div className="pig-search">
            <Picker close={() => show(false)} />
            <div className="pig-row pig-index">
              <strong>Color index</strong>
              <span role="status">
                {p?.state &&
                  p.state +
                    " · " +
                    p.done +
                    " / " +
                    p.total +
                    " · " +
                    Math.max(0, p.total - p.done) +
                    " remaining"}{" "}
                {p?.failed ? " · " + p.failed + " failed" : ""}
              </span>
              {running
                ? action("pause", "Pause")
                : paused
                  ? action("resume", "Resume")
                  : action("start", "Index images")}
              {(running || paused) && action("cancel", "Cancel")}
            </div>
            <small>
              Use indexed:false for pending or unsupported assets and
              indexed:failed for failed extractions.
            </small>
          </div>
        </Modal>
      )}
    </>
  );
}

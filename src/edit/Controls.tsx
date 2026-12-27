import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { defaults, type Frame, type Recipe, type Rect } from "./model";

type Set = (v: Partial<Recipe>, key?: string) => void;
function Choice({
  session,
  kind,
  value,
  set,
}: {
  session: number;
  kind: string;
  value: number;
  set: (id: number) => void;
}) {
  const [search, type] = useState(""),
    [items, show] = useState<[number, string][]>([]),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    const t = setTimeout(
      () =>
        void invoke<[number, string][]>("edit_data", {
          session,
          request: { action: "choices", kind, search },
        }).then(
          (x) => active && show(x),
          (e) => active && fail(String(e)),
        ),
      160,
    );
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [session, kind, search]);
  return (
    <>
      <input
        type="search"
        placeholder={"Find a library " + kind}
        value={search}
        onChange={(e) => type(e.target.value)}
      />
      <select
        aria-label={"Library " + kind}
        value={value}
        onChange={(e) => set(+e.target.value)}
      >
        <option value={0}>
          {kind === "font" ? "System sans" : "Choose image…"}
        </option>
        {!!value && !items.some(([id]) => id === value) && (
          <option value={value}>Asset #{value}</option>
        )}
        {items.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      {error}
    </>
  );
}
export function Controls({
  r,
  set,
  tab,
  frame,
  ratio,
  setRatio,
  session,
}: {
  r: Recipe;
  set: Set;
  tab: string;
  frame?: Frame;
  ratio: number;
  setRatio: (n: number) => void;
  session: number;
}) {
  const [locked, lock] = useState(true),
    [aspect, preset] = useState("0");
  const w = frame?.w ?? 1,
    h = frame?.h ?? 1,
    c: Rect = r.crop ?? [0, 0, w, h];
  function num(k: keyof Recipe, label: string, min = 0, max = 32768, step = 1) {
    return (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number(r[k])}
          onChange={(e) => {
            const v = +e.target.value;
            const next: Partial<Recipe> = { [k]: v };
            if (locked && r.mode === "exact") {
              if (k === "width") next.height = Math.round((v * c[3]) / c[2]);
              if (k === "height") next.width = Math.round((v * c[2]) / c[3]);
            }
            set(next);
          }}
        />
      </label>
    );
  }
  function range(
    k: keyof Recipe,
    label: string,
    min: number,
    max: number,
    step = 1,
  ) {
    return (
      <div className="ed-slider">
        <div>
          <button
            title={"Reset " + label}
            onClick={() => set({ [k]: defaults[k] })}
          >
            ↺
          </button>
          {num(k, label, min, max, step)}
        </div>
        <input
          aria-label={label + " slider"}
          type="range"
          min={min}
          max={max}
          step={step}
          value={Number(r[k])}
          onChange={(e) => set({ [k]: +e.target.value }, String(k))}
        />
      </div>
    );
  }
  const check = (k: keyof Recipe, label: string) => (
    <label className="ed-check">
      <input
        type="checkbox"
        checked={!!r[k]}
        onChange={() => set({ [k]: !r[k] })}
      />
      {label}
    </label>
  );
  const color = (k: "color" | "background", label: string) => (
    <label>
      {label}
      <input
        type="color"
        value={r[k]}
        onChange={(e) => set({ [k]: e.target.value }, k)}
      />
    </label>
  );
  function constrain(n: number) {
    setRatio(n);
    if (n > 0) {
      const a = Math.max(1, Math.round(Math.min(w, h * n))),
        b = Math.max(1, Math.round(Math.min(h, w / n)));
      set({ crop: [Math.floor((w - a) / 2), Math.floor((h - b) / 2), a, b] });
    }
  }
  if (tab === "Crop")
    return (
      <>
        <select
          aria-label="Crop ratio"
          value={aspect}
          onChange={(e) => {
            const v = e.target.value;
            preset(v);
            constrain(v === "custom" ? 1 : +v);
          }}
        >
          {[
            [0, "Freeform"],
            [1, "1:1"],
            [4 / 3, "4:3"],
            [1.5, "3:2"],
            [16 / 9, "16:9"],
            [9 / 16, "9:16"],
            ["custom", "Custom"],
          ].map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
        {aspect === "custom" && (
          <label>
            Width / height
            <input
              type="number"
              value={ratio}
              min={0.01}
              step={0.01}
              onChange={(e) => constrain(+e.target.value)}
            />
          </label>
        )}
        {["Left", "Top", "Width", "Height"].map((label, i) => (
          <label key={label}>
            {label}
            <input
              type="number"
              min={i < 2 ? 0 : 1}
              value={c[i]}
              onChange={(e) => {
                const crop: Rect = [...c];
                crop[i] = +e.target.value;
                if (ratio && i >= 2)
                  crop[i === 2 ? 3 : 2] = Math.round(
                    i === 2 ? crop[2] / ratio : crop[3] * ratio,
                  );
                set({ crop });
              }}
            />
          </label>
        ))}
        <button
          onClick={() => {
            preset("0");
            setRatio(0);
            set({ crop: null });
          }}
        >
          Reset crop
        </button>
        <small>
          Drag corners or move the selection. Coordinates use the oriented
          original. Switch tools to see the result.
        </small>
      </>
    );
  if (tab === "Resize")
    return (
      <>
        <select
          aria-label="Resize method"
          value={r.mode}
          onChange={(e) =>
            set({ mode: e.target.value, width: c[2], height: c[3] })
          }
        >
          {Object.entries({
            original: "Keep dimensions",
            exact: "Exact dimensions",
            percent: "Percentage",
            fit: "Fit inside",
            fill: "Fill and crop",
            long: "Longest edge",
            short: "Shortest edge",
          }).map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
        {r.mode === "percent"
          ? range("percent", "Scale %", 0.1, 1000, 0.1)
          : r.mode !== "original" && (
              <>
                {num(
                  "width",
                  ["long", "short"].includes(r.mode) ? "Edge" : "Width",
                  1,
                )}
                {["exact", "fit", "fill"].includes(r.mode) &&
                  num("height", "Height", 1)}
              </>
            )}
        {r.mode === "exact" && (
          <label className="ed-check">
            <input
              type="checkbox"
              checked={locked}
              onChange={() => lock(!locked)}
            />
            Lock aspect ratio
          </label>
        )}
        {check("limit", "Prevent upscaling")}
        <h4>Rotation & reflection</h4>
        <div className="ed-row">
          <button onClick={() => set({ angle: (r.angle - 90) % 360 })}>
            ↶ 90°
          </button>
          <button onClick={() => set({ angle: (r.angle + 90) % 360 })}>
            ↷ 90°
          </button>
        </div>
        {range("angle", "Angle °", -360, 360, 0.1)}
        {check("flip_x", "Flip horizontally")}
        {check("flip_y", "Flip vertically")}
        {check("clear", "Transparent corners")}
        {color("background", "Canvas / JPEG matte")}
      </>
    );
  if (tab === "Adjust")
    return (
      <>
        {range("exposure", "Exposure EV", -5, 5, 0.05)}
        {range("brightness", "Brightness", -100, 100)}
        {range("contrast", "Contrast", -100, 100)}
        {range("saturation", "Saturation", -100, 100)}
        {check("gray", "Grayscale")}
        {range("sharp", "Sharpness", 0, 200)}
        {range("blur", "Blur", 0, 20, 0.1)}
        <button
          onClick={() =>
            set({
              exposure: 0,
              brightness: 0,
              contrast: 0,
              saturation: 0,
              gray: false,
              sharp: 0,
              blur: 0,
            })
          }
        >
          Reset adjustments
        </button>
      </>
    );
  if (tab === "Watermark")
    return (
      <>
        <div className="ed-row">
          {["off", "text", "image"].map((mark) => (
            <button
              key={mark}
              aria-pressed={r.mark === mark}
              onClick={() => set({ mark })}
            >
              {mark}
            </button>
          ))}
        </div>
        {r.mark === "text" && (
          <>
            <input
              aria-label="Watermark text"
              value={r.text}
              onChange={(e) => set({ text: e.target.value }, "text")}
            />
            <Choice
              key="font"
              kind="font"
              session={session}
              value={r.font}
              set={(font) => set({ font })}
            />
            {num("size", "Font size", 1, 1024)}
            {color("color", "Text color")}
            {num("tracking", "Letter spacing", -10, 100)}
          </>
        )}
        {r.mark === "image" && (
          <>
            <Choice
              key="image"
              kind="image"
              session={session}
              value={r.logo}
              set={(logo) => set({ logo })}
            />
            {range("scale", "Width %", 1, 100)}
          </>
        )}
        {r.mark !== "off" && (
          <>
            {range("opacity", "Opacity %", 0, 100)}
            {range("turn", "Rotation °", -180, 180)}
            <div className="ed-place">
              {Array.from({ length: 9 }, (_, i) => {
                const x = (i % 3) * 50,
                  y = Math.floor(i / 3) * 50;
                return (
                  <button
                    key={i}
                    aria-label={"Position " + x + " " + y}
                    aria-pressed={r.x === x && r.y === y}
                    onClick={() => set({ x, y })}
                  >
                    •
                  </button>
                );
              })}
            </div>
            {num("x", "Horizontal %", 0, 100)}
            {num("y", "Vertical %", 0, 100)}
            {num("margin", "Inset px")}
            {check("repeat", "Repeat pattern")}
            {r.repeat && num("gap", "Gap px")}
          </>
        )}
      </>
    );
  return (
    <>
      <div className="ed-row">
        {["jpg", "png", "webp"].map((format) => (
          <button
            key={format}
            aria-pressed={r.format === format}
            onClick={() => set({ format })}
          >
            {format.toUpperCase()}
          </button>
        ))}
      </div>
      {r.format !== "webp" &&
        range(
          "quality",
          r.format === "jpg" ? "Quality" : "Compression effort",
          1,
          100,
        )}
      {r.format === "jpg" ? (
        color("background", "JPEG matte")
      ) : (
        <small>Lossless · alpha preserved</small>
      )}
      {num("target", "Target KiB", 0, 131072)}
      <small>
        Zero disables the limit. JPEG tries up to eight quality levels. Lossless
        files over the limit are skipped with an error.
      </small>
      <h4>Embedded information</h4>
      <select
        aria-label="Metadata policy"
        value={r.privacy}
        onChange={(e) => set({ privacy: e.target.value })}
      >
        <option value="strip">Web · strip metadata</option>
        <option value="gps">Keep selected EXIF without GPS</option>
        <option value="keep">Keep selected EXIF and GPS</option>
      </select>
      <small>
        {r.privacy === "strip"
          ? "No EXIF retained."
          : "Keeps available artist, copyright, description, capture date, camera, lens and exposure fields. " +
            (r.privacy === "keep" ? "Includes GPS." : "Drops GPS tags.")}{" "}
        All formats discard thumbnails, XMP, IPTC and private camera blocks. RGB
        profiles convert to untagged sRGB.
      </small>
    </>
  );
}

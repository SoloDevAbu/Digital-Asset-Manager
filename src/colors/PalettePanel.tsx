import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useState } from "react";
import { colord } from "colord";
import { RefreshCw, Search } from "lucide-react";
import { useFinder } from "../discovery/store";
import { withRule, type Palette } from "./palette";
import "./colors.css";

export function Export({ colors }: { colors: string[] }) {
  const { lib } = useFinder();
  const [format, set] = useState("hex"),
    [msg, note] = useState("");
  async function run(copy: boolean) {
    try {
      note("");
      if (
        await invoke<boolean>("save_palette", {
          session: lib!.session,
          colors,
          format,
          copy,
        })
      )
        note(copy ? "Copied" : "Saved");
    } catch (e) {
      note(String(e));
    }
  }
  return (
    <div className="pig-row">
      <select
        value={format}
        aria-label="Palette format"
        onChange={(e) => {
          set(e.target.value);
          note("");
        }}
      >
        {["hex", "css", "json", "gpl"].map((f) => (
          <option key={f} value={f}>
            {f.toUpperCase()}
          </option>
        ))}
      </select>
      <button onClick={() => run(true)}>Copy palette</button>
      <button onClick={() => run(false)}>Save…</button>
      <small role="status">{msg}</small>
    </div>
  );
}
export function ColorActions({ hex }: { hex: string }) {
  const { lib, filter, options } = useFinder();
  const [msg, note] = useState("");
  const c = colord(hex);
  return (
    <div className="pig-values">
      {[hex, c.toRgbString(), c.toHslString()].map((value) => (
        <button
          key={value}
          title={"Copy " + value}
          onClick={() =>
            invoke("copy_text", { session: lib!.session, text: value }).then(
              () => note("Copied " + value),
              () => note("Copy failed"),
            )
          }
        >
          {value}
        </button>
      ))}
      <button
        onClick={() =>
          filter({
            rules: withRule(options.rules, { field: "color", value: hex }),
            relevance: true,
          })
        }
      >
        <Search size={13} />
        Find color
      </button>
      <small role="status">{msg}</small>
    </div>
  );
}
let request = 0;
export const nextPalette = () => ++request;
export function PalettePanel({ session, id }: { session: number; id: number }) {
  const [data, put] = useState<Palette | null>();
  const [error, fail] = useState(false),
    [index, select] = useState(0),
    [pass, refresh] = useState(0);
  const { filter, options } = useFinder();
  useLayoutEffect(() => {
    let alive = true;
    void invoke<Palette | null>("palette_info", {
      session,
      id,
      ticket: nextPalette(),
      refresh: pass > 0,
    }).then(
      (v) => {
        if (alive) put(v ?? null);
      },
      () => {
        if (alive) fail(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [session, id, pass]);
  const colors = data?.colors ?? [];
  const active = colors[index];
  return (
    <div className="pig-panel">
      {error ? (
        <span role="alert">Could not load this palette.</span>
      ) : data === undefined ? (
        <span role="status">Reading colors…</span>
      ) : !data ? (
        <span>
          No palette available. A supported image with visible pixels is
          required.
        </span>
      ) : (
        <>
          <div className="pig-row">
            <i className="pig-dot" style={{ background: colors[0].hex }} />
            Dominant <b>{colors[0].hex}</b>
          </div>
          <div className="pig-strip">
            {colors.map(({ hex, share }, i) => (
              <button
                key={hex}
                style={{ background: hex, flex: share }}
                title={hex}
                aria-label={"Show " + hex}
                onClick={() => select(i)}
              />
            ))}
          </div>
          <div className="pig-swatches">
            {colors.map(({ hex, share }, i) => (
              <button
                key={hex}
                title={hex}
                aria-label={"Select " + hex}
                aria-pressed={index === i}
                onClick={() => select(i)}
              >
                <i style={{ background: hex }} />
                {+(share / 100).toFixed(1)}%
              </button>
            ))}
          </div>
          <ColorActions key={active.hex} hex={active.hex} />
          <small>
            {data.gray ? "Grayscale · " : ""}Brightness {data.brightness}% ·
            Saturation {data.saturation}%
          </small>
          <Export colors={colors.map((s) => s.hex)} />
        </>
      )}
      <div className="pig-row">
        {data && (
          <button
            onClick={() =>
              filter({
                rules: withRule(options.rules, {
                  field: "palette",
                  value: colors.map((s) => s.hex + "@" + s.share).join(","),
                }),
                relevance: true,
              })
            }
          >
            Find similar palettes
          </button>
        )}
        <button
          title="Refresh colors"
          disabled={!error && data === undefined}
          onClick={() => {
            put(undefined);
            fail(false);
            select(0);
            refresh(pass + 1);
          }}
        >
          <RefreshCw size={13} />
          Refresh
        </button>
      </div>
    </div>
  );
}

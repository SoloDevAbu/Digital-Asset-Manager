import {
  useEffect,
  useState,
  useDeferredValue,
  type CSSProperties,
} from "react";
import { ArrowLeftRight, RotateCcw } from "lucide-react";
import { code, missing, type Loaded } from "./resources";
import "./fonts.css";
const samples = {
  Heading: "The shape of ideas",
  Paragraph:
    "Between the quiet lines of a page, small details set the rhythm. A little space changes how the whole story feels.",
  Branding: "Forma Studio®",
  Interface: "Save changes   •   Continue →",
  Uppercase: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  Lowercase: "abcdefghijklmnopqrstuvwxyz",
  Numbers: "0123456789   ¼ ½ ¾   $ € £ ¥",
  Symbols: "& @ ? ! # % * ± ÷ < > { } [ ]",
  Multilingual: "Hello · Καλημέρα · Привет · مرحبا · 你好 · नमस्ते",
};
export const defaults = {
  text: samples.Heading,
  size: 42,
  line: 1.25,
  spacing: 0,
  ink: "#242333",
  paper: "#fbfaf7",
  list: false,
};
export type Settings = typeof defaults;
export type SetStyle = (patch: Partial<Settings>) => void;
export function useSettings(save = false) {
  const [settings, set] = useState<Settings>(() => {
    try {
      return {
        ...defaults,
        ...JSON.parse(localStorage.getItem("type.preferences") || "{}"),
      };
    } catch {
      return defaults;
    }
  });
  useEffect(() => {
    if (!save) return;
    const id = requestAnimationFrame(() =>
      localStorage.setItem("type.preferences", JSON.stringify(settings)),
    );
    return () => cancelAnimationFrame(id);
  }, [settings, save]);
  const deferred = useDeferredValue(settings);
  return {
    settings,
    patch: (p: Partial<Settings>) => set((old) => ({ ...old, ...p })),
    deferred,
  };
}
export function Controls({ s, patch }: { s: Settings; patch: SetStyle }) {
  return (
    <div className="type-controls">
      <div>
        <select
          aria-label="Text presets"
          value=""
          onChange={(e) =>
            patch({ text: samples[e.target.value as keyof typeof samples] })
          }
        >
          <option value="" disabled>
            Samples
          </option>
          {Object.keys(samples).map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <textarea
          rows={Math.min(4, s.text.split("\n").length)}
          spellCheck={false}
          dir="auto"
          maxLength={1200}
          placeholder="Type your own sample"
          aria-label="Preview text"
          value={s.text}
          onChange={(e) => patch({ text: e.target.value })}
        />
        <button
          title="Reset typography"
          aria-label="Reset typography"
          onClick={() => patch({ ...defaults, list: s.list })}
        >
          <RotateCcw size={15} />
        </button>
      </div>
      <div>
        <label>
          Size
          <input
            aria-label="Font size"
            type="range"
            min={10}
            max={128}
            value={s.size}
            onChange={(e) => patch({ size: +e.target.value })}
          />
          <output>{s.size}px</output>
        </label>
        <label>
          Leading
          <input
            aria-label="Line height"
            type="number"
            min=".8"
            max="3"
            step=".05"
            value={s.line}
            onChange={(e) =>
              patch({ line: Math.max(0.8, Math.min(+e.target.value, 3)) })
            }
          />
        </label>
        <label>
          Tracking
          <input
            aria-label="Letter spacing"
            type="number"
            min="-5"
            max="30"
            step=".5"
            value={s.spacing}
            onChange={(e) =>
              patch({ spacing: Math.max(-5, Math.min(+e.target.value, 30)) })
            }
          />
          px
        </label>
        <label title="Text color">
          Aa
          <input
            aria-label="Text color"
            type="color"
            value={s.ink}
            onChange={(e) => patch({ ink: e.target.value })}
          />
        </label>
        <button
          aria-label="Swap colors"
          onClick={() => patch({ ink: s.paper, paper: s.ink })}
        >
          <ArrowLeftRight size={14} />
        </button>
        <input
          type="color"
          title="Background"
          aria-label="Background color"
          value={s.paper}
          onChange={(e) => patch({ paper: e.target.value })}
        />
      </div>
    </div>
  );
}
export function Sample({
  face,
  s,
  style,
  compact = false,
}: {
  face: Loaded;
  s: Settings;
  style?: CSSProperties;
  compact?: boolean;
}) {
  const text = s.text || "Aa";
  const absent = face.meta ? missing(face.meta, text) : [];
  return (
    <div className="type-paper" style={{ background: s.paper, color: s.ink }}>
      {face.family ? (
        <>
          <div
            dir="auto"
            data-specimen=""
            style={{
              fontFamily: face.family,
              fontSize: s.size,
              letterSpacing: s.spacing,
              lineHeight: s.line,
              fontSynthesis: "none",
              ...style,
            }}
          >
            {text}
          </div>
          {!!absent.length && (
            <small
              title={absent
                .slice(0, 32)
                .map((c) => code(c.codePointAt(0)!))
                .join(" ")}
            >
              {absent.length} missing · fallback possible
              {!compact && " · " + absent.slice(0, 8).join(" ")}
            </small>
          )}
        </>
      ) : (
        <span role="status">{face.error || "Loading font…"}</span>
      )}
    </div>
  );
}

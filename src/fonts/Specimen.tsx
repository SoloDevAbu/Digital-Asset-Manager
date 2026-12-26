import { invoke } from "@tauri-apps/api/core";
import {
  useState,
  useEffect,
  useDeferredValue,
  type CSSProperties,
} from "react";
import { useOrg } from "../organization/store";
import { Sample, type Settings } from "./Type";
import { code, covers, useFont, type Metadata } from "./resources";

type Choice = {
  id: number;
  family: string;
  style: string;
  weight: number | null;
  name: string;
};
function Choices({
  id,
  meta,
  change,
}: {
  id: number;
  meta: Metadata;
  change: (id: number) => void;
}) {
  const { lib } = useOrg();
  const [all, show] = useState(false);
  const [starts, page] = useState([0]);
  const [options, set] = useState<Choice[]>([]);
  const [error, fail] = useState(false);
  useEffect(() => {
    let live = true;
    set([]);
    fail(false);
    invoke<Choice[]>("font_choices", {
      session: lib.session,
      family: all ? null : meta.family,
      after: starts.at(-1),
    })
      .then((data) => {
        if (live) set(data);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [lib.session, meta.family, all, starts]);
  return (
    <div className="type-choices">
      <select
        aria-label="Change font style"
        value={id}
        onChange={(e) => change(+e.target.value)}
      >
        <option value={id}>
          {meta.family} · {meta.style} {meta.weight}
        </option>
        {options
          .filter((o) => o.id !== id)
          .map((o) => (
            <option key={o.id} value={o.id}>
              {o.family} · {o.style} {o.weight} — {o.name}
            </option>
          ))}
      </select>
      <button
        onClick={() => {
          show(!all);
          page([0]);
        }}
      >
        {all ? "Family only" : "All fonts"}
      </button>
      {starts.length > 1 && (
        <button
          aria-label="Previous styles"
          onClick={() => page(starts.slice(0, -1))}
        >
          ‹
        </button>
      )}
      {options.length === 80 && (
        <button
          aria-label="More styles"
          onClick={() => page([...starts, options[79].id])}
        >
          ›
        </button>
      )}
      {error && <small>Could not load alternatives</small>}
    </div>
  );
}

export function glyphPage(m: Metadata, search: string, offset: number) {
  const term = search.trim();
  if (term) {
    const n = /^U\+[a-f\d]{1,6}$/i.test(term)
      ? parseInt(term.slice(2), 16)
      : undefined;
    const points =
      n !== undefined
        ? [n]
        : [...new Set(Array.from(term, (c) => c.codePointAt(0)!))];
    return points
      .filter((x) => x <= 0x10ffff && !(x >= 0xd800 && x <= 0xdfff))
      .slice(0, 96);
  }
  let skip = offset;
  const points: number[] = [];
  for (const [a, b] of m.ranges) {
    if (skip > b - a) {
      skip -= b - a + 1;
      continue;
    }
    for (let cp = a + skip; cp <= b && points.length < 96; cp++)
      points.push(cp);
    if (points.length === 96) break;
    skip = 0;
  }
  return points;
}
function Glyphs({
  m,
  family,
  style,
}: {
  m: Metadata;
  family: string;
  style: CSSProperties;
}) {
  const [query, search] = useState("");
  const [offset, page] = useState(0);
  const [notice, notify] = useState("");
  const points = glyphPage(m, query, offset);
  return (
    <div className="type-glyphs">
      <div className="type-choices">
        <input
          aria-label="Find glyph"
          placeholder="Character or U+03A9"
          maxLength={96}
          value={query}
          onChange={(e) => {
            page(0);
            search(e.target.value);
          }}
        />
        {!query && (
          <>
            <button disabled={!offset} onClick={() => page(offset - 96)}>
              Previous
            </button>
            {offset + 1}–{Math.min(m.characters, offset + 96)} of {m.characters}
            <button
              disabled={offset + 96 >= m.characters}
              onClick={() => page(offset + 96)}
            >
              Next
            </button>
          </>
        )}
        <span role="status">{notice}</span>
      </div>
      <div className="type-glyph-grid">
        {points.map((cp) => {
          const present = covers(m, cp),
            ch = String.fromCodePoint(cp);
          return (
            <button
              key={cp}
              disabled={!present}
              aria-label={(present ? "Copy " : "Missing ") + code(cp)}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(ch);
                  notify(code(cp) + " copied");
                } catch {
                  notify("Clipboard unavailable");
                }
              }}
            >
              <span style={{ fontFamily: family, ...style }}>
                {present ? ch : "—"}
              </span>
              <small>{code(cp)}</small>
              {!present && "Missing"}
            </button>
          );
        })}
      </div>
      {!points.length && <p>Enter a valid Unicode code point.</p>}
    </div>
  );
}
export function Specimen({
  id,
  s,
  change,
  compare = false,
}: {
  id: number;
  s: Settings;
  change: (id: number) => void;
  compare?: boolean;
}) {
  const { lib, cache } = useOrg();
  const face = useFont(cache, lib.session, id);
  const [axes, adjust] = useState<Record<string, number>>({});
  const [features, toggle] = useState<Record<string, boolean>>({});
  const [glyphs, show] = useState(false);
  const positions = useDeferredValue(axes);
  const m = face.meta;
  if (!m || !face.family)
    return <div className="type-wait">{face.error || "Loading specimen…"}</div>;
  const tags = (values: Record<string, boolean | number>) =>
    Object.entries(values)
      .filter(([tag]) => /^[a-zA-Z0-9]{4}$/.test(tag))
      .map(([tag, val]) => '"' + tag + '" ' + Number(val))
      .join(", ") || "normal";
  const style: CSSProperties = {
    fontVariationSettings: tags(positions),
    fontFeatureSettings: tags(features),
  };
  return (
    <section className="type-specimen">
      <Choices id={id} meta={m} change={change} />
      {m.axes.length > 0 && (
        <div className="type-axes">
          {m.axes.map((a) => (
            <label key={a.tag}>
              {a.name || a.tag}
              <input
                aria-label={a.tag + " axis"}
                type="range"
                min={a.min}
                max={a.max}
                step="any"
                value={axes[a.tag] ?? a.initial}
                onChange={(e) => adjust({ ...axes, [a.tag]: +e.target.value })}
              />
              <output>{+(axes[a.tag] ?? a.initial).toFixed(2)}</output>
            </label>
          ))}
          <button onClick={() => adjust({})}>Reset axes</button>
        </div>
      )}
      <div className="type-tabs">
        {!compare && (
          <>
            <button aria-pressed={!glyphs} onClick={() => show(false)}>
              Specimen
            </button>
            <button aria-pressed={glyphs} onClick={() => show(true)}>
              Glyphs · {m.characters}
            </button>
          </>
        )}
        {m.features.length > 0 && (
          <details>
            <summary>OpenType · {m.features.length}</summary>
            <div>
              {m.features.map((t) => (
                <button
                  key={t}
                  aria-label={t + " feature"}
                  aria-pressed={
                    features[t] === undefined ? "mixed" : features[t]
                  }
                  onClick={() => toggle({ ...features, [t]: !features[t] })}
                >
                  {t}{" "}
                  {features[t] === undefined ? "·" : features[t] ? "on" : "off"}
                </button>
              ))}
              <button onClick={() => toggle({})}>Font defaults</button>
            </div>
          </details>
        )}
      </div>
      {glyphs ? (
        <Glyphs m={m} family={face.family} style={style} />
      ) : (
        <>
          <Sample face={face} s={s} style={style} />
          {!compare &&
            [16, 24, 36, 64]
              .filter((n) => n !== s.size)
              .map((size) => (
                <div className="type-scale" key={size}>
                  <small>{size}px</small>
                  <Sample
                    face={face}
                    style={style}
                    s={{ ...s, size }}
                    compact
                  />
                </div>
              ))}
        </>
      )}
    </section>
  );
}

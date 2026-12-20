import { useEffect, useState } from "react";
import { useOrg } from "../organization/store";
import { kind } from "../preview/resources";
import {
  change,
  pending,
  types,
  type Draft,
  type Mark,
  type Definition,
} from "./properties";
import { Preview } from "./Preview";

export function Markers({
  marks,
  scale = 1,
}: {
  marks: Mark[];
  scale?: number;
}) {
  return (
    <>
      {marks.map((m, i) =>
        m.type === "point" || m.type === "rectangle" ? (
          <div
            className={"dam-mark " + m.type}
            key={i}
            style={{
              left: m.x * 100 + "%",
              top: m.y * 100 + "%",
              borderWidth: 2 / scale,
              width: m.w ? m.w * 100 + "%" : 12 / scale,
              height: m.h ? m.h * 100 + "%" : 12 / scale,
            }}
          />
        ) : null,
      )}
    </>
  );
}
export function Editor({ d, saved }: { d: Draft; saved: () => void }) {
  const {
    edit,
    cache,
    error,
    fail,
    lib: { session },
  } = useOrg();
  const schema = d.key === "field",
    note = d.key === "notes",
    field = d.field;
  const [start, setStart] = useState<number[]>();
  const patch = (p: Partial<Draft>) => {
    if (pending() === d && !d.busy)
      change({ ...d, ...p, dirty: true, failed: false });
  };
  const input = {
    value: d.text,
    "aria-label": d.label,
    onChange: (e: { target: { value: string } }) =>
      patch({ text: e.target.value }),
  };
  const asset = d.asset,
    medium = asset && kind(asset),
    m = d.mark;
  const type =
    field?.kind ||
    (["source", "licenseUrl"].includes(d.key)
      ? "url"
      : note || ["description", "attribution", "restrictions"].includes(d.key)
        ? "multiline"
        : "text");
  const auto = !!asset && !note && !schema;
  async function save() {
    if (pending() !== d || d.busy || !d.dirty) return;
    if (d.session !== session) {
      fail("Library changed. Cancel and select the asset again.");
      return;
    }
    const saving = { ...d, busy: true };
    change(saving);
    const ok = await edit(
      schema
        ? {
            action: "field",
            id: field!.id,
            name: d.text,
            data: {
              ...field,
              options: ["single", "multi"].includes(type)
                ? d.options
                    ?.split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean) || []
                : [],
            },
          }
        : {
            action: "property",
            ...d.selection,
            name: d.key,
            description: d.text,
            id: d.index || 0,
            data: { before: d.before, mark: m },
          },
    );
    if (pending() !== saving) return;
    if (ok) {
      change();
      saved();
    } else change({ ...d, failed: true });
  }
  useEffect(() => {
    if (auto && d.dirty && !d.failed && !d.busy) {
      const id = setTimeout(save, 1200);
      return () => clearTimeout(id);
    }
  }, [d]);
  function config(p: Partial<Definition>) {
    patch({ field: { ...field!, ...p } });
  }
  return (
    <fieldset
      disabled={d.busy}
      className="property-edit"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !d.busy) {
          e.preventDefault();
          e.stopPropagation();
          change();
        }
        if (
          e.key === "Enter" &&
          !e.nativeEvent.isComposing &&
          (e.metaKey || e.ctrlKey)
        ) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <legend>{d.label}</legend>
      {schema ? (
        <>
          <input autoFocus {...input} placeholder="Field name" />
          <select
            aria-label="Field type"
            value={type}
            onChange={(e) =>
              config({ kind: e.target.value as Definition["kind"] })
            }
          >
            {Object.entries(types).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
          {["multi", "single"].includes(type) && (
            <textarea
              value={d.options || ""}
              aria-label="Options"
              placeholder="One option per line"
              onChange={(e) => patch({ options: e.target.value })}
            />
          )}
          <label>
            <input
              type="checkbox"
              checked={field?.hidden}
              onChange={(e) => config({ hidden: e.target.checked })}
            />{" "}
            Hide field from inspector
          </label>
        </>
      ) : type === "multiline" ? (
        <textarea autoFocus {...input} rows={4} />
      ) : type === "checkbox" ? (
        <label>
          <input
            autoFocus
            type="checkbox"
            checked={d.text === "true"}
            onChange={(e) => patch({ text: String(e.target.checked) })}
          />{" "}
          {d.text === "true" ? "Yes" : d.text === "false" ? "No" : "Unset"}{" "}
        </label>
      ) : type === "single" || type === "multi" ? (
        <select
          autoFocus
          multiple={type === "multi"}
          {...input}
          value={type === "multi" ? d.text.split("\n") : d.text}
          onChange={(e) =>
            patch({
              text: Array.from(e.target.selectedOptions, (o) => o.value).join(
                "\n",
              ),
            })
          }
        >
          {type === "single" && <option value="">Unset</option>}
          {field?.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : (
        <input autoFocus {...input} type={type} step="any" />
      )}
      {note && asset && (
        <>
          <select
            aria-label="Note position"
            value={m?.type || ""}
            onChange={(e) => {
              const t = e.target.value;
              setStart(undefined);
              patch({
                mark:
                  t === "page"
                    ? { type: t, page: 1 }
                    : t === "time"
                      ? { type: t, seconds: 0 }
                      : t === "point" || t === "rectangle"
                        ? {
                            type: t,
                            x: 0.35,
                            y: 0.35,
                            ...(t === "rectangle" ? { w: 0.3, h: 0.3 } : {}),
                          }
                        : null,
              });
            }}
          >
            <option value="">General note</option>
            {medium === "image" && asset.width > 0 && (
              <>
                <option value="point">Image point</option>
                <option value="rectangle">Image rectangle</option>
              </>
            )}
            {medium === "pdf" && <option value="page">Page</option>}
            {medium === "media" && <option value="time">Time</option>}
          </select>
          {m?.type === "page" && (
            <label>
              Page
              <input
                type="number"
                min={1}
                value={m.page}
                onChange={(e) =>
                  patch({ mark: { ...m, page: +e.target.value } })
                }
              />
            </label>
          )}
          {m?.type === "time" && (
            <label>
              Seconds
              <input
                type="number"
                min={0}
                step={0.1}
                value={m.seconds}
                onChange={(e) =>
                  patch({ mark: { ...m, seconds: +e.target.value } })
                }
              />
            </label>
          )}
          {(m?.type === "point" || m?.type === "rectangle") && (
            <>
              <p>
                {m.type === "point"
                  ? "Click to position"
                  : "Click two opposite corners"}{" "}
                or enter percentages.
              </p>
              <div
                className="mark-canvas"
                style={{ aspectRatio: asset.width + "/" + asset.height }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect(),
                    x = (e.clientX - rect.left) / rect.width,
                    y = (e.clientY - rect.top) / rect.height;
                  if (m.type === "point") patch({ mark: { ...m, x, y } });
                  else if (start) {
                    patch({
                      mark: {
                        type: "rectangle",
                        x: Math.min(x, start[0]),
                        y: Math.min(y, start[1]),
                        w: Math.abs(x - start[0]),
                        h: Math.abs(y - start[1]),
                      },
                    });
                    setStart(undefined);
                  } else setStart([x, y]);
                }}
              >
                <Preview
                  cache={cache}
                  source={asset.preview}
                  edge={320}
                  format={asset.format}
                />
                <Markers
                  marks={
                    start ? [{ type: "point", x: start[0], y: start[1] }] : [m]
                  }
                />
              </div>
              <div className="meta-actions">
                {(["x", "y", "w", "h"] as const).map(
                  (k) =>
                    m[k] !== undefined && (
                      <label key={k}>
                        {k.toUpperCase()} %
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="any"
                          value={+(100 * m[k]!).toFixed(3)}
                          onChange={(e) =>
                            patch({
                              mark: { ...m, [k]: +e.target.value / 100 },
                            })
                          }
                        />
                      </label>
                    ),
                )}
              </div>
            </>
          )}
        </>
      )}
      <div className="meta-actions">
        <button className="meta-primary" disabled={!d.dirty} onClick={save}>
          Save
        </button>
        <button
          onClick={() => {
            fail("");
            change();
          }}
        >
          Cancel
        </button>
        {!schema && !note && d.key !== "name" && (
          <button onClick={() => patch({ text: "" })}>Clear</button>
        )}
      </div>
      <p role="status">
        {d.busy
          ? "Saving…"
          : d.failed
            ? error || "Save failed. Try again."
            : d.dirty
              ? auto
                ? "Saving shortly…"
                : "Unsaved changes"
              : ""}
      </p>
    </fieldset>
  );
}

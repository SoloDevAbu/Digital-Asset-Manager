import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  Crop,
  ImageDown,
  Maximize2,
  SlidersHorizontal,
  Stamp,
  Undo2,
  Redo2,
  X,
  History as Versions,
} from "lucide-react";
import { selection, useOrg } from "../organization/store";
import { task } from "../batch/api";
import { size, type Library } from "../library/types";
import { Canvas } from "./Canvas";
import { Controls } from "./Controls";
import {
  defaults,
  nextTicket,
  previewFrame,
  release,
  revise,
  textStamp,
  type Frame,
  type History,
  type Recipe,
} from "./model";
import "./editor.css";

interface Info {
  format: string;
  id: number;
  name: string;
  bytes: number;
  parent?: number;
  revision: number;
  recipes: { id: number; name: string; asset: number | null; recipe: string }[];
}
interface Summary {
  derived?: boolean;
  done: number;
  written: number;
  bytes: number;
  skipped: number;
  child?: number;
  failed: [number, string, string][];
  cancelled: boolean;
  limited: boolean;
}
const tools = {
  Adjust: SlidersHorizontal,
  Crop,
  Resize: Maximize2,
  Watermark: Stamp,
  Output: ImageDown,
  Recipes: Versions,
};
export default function Editor({
  initial,
  close,
  saved,
}: {
  initial: number;
  close: () => void;
  saved: (lib: Library) => void;
}) {
  const org = useOrg(),
    session = org.lib.session;
  const [{ snapshot, n }] = useState(() =>
    initial
      ? { snapshot: { ids: [initial] }, n: 1 }
      : { snapshot: selection(org), n: org.picks.read().count },
  );
  const [id, select] = useState(initial),
    [info, load] = useState<Info>(),
    [history, change] = useState<History>({
      now: defaults,
      past: [],
      future: [],
    }),
    [tab, tool] = useState("Adjust"),
    [mode, view] = useState("after"),
    [ratio, setRatio] = useState(0),
    [name, rename] = useState("Studio edit"),
    [note, say] = useState(""),
    [error, fail] = useState(""),
    [fault, warn] = useState(""),
    [frame, paint] = useState<Frame>(),
    [pending, loading] = useState(true),
    [proof, remember] = useState<{ recipe: Recipe; bytes: number }>();
  const [template, pattern] = useState("{name}-edit"),
    [conflict, handle] = useState("number"),
    [working, work] = useState(false),
    [paused, pause] = useState(false),
    [done, progress] = useState(0),
    [total, count] = useState(n),
    [summary, finish] = useState<Summary>(),
    [mini, minimize] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    r = history.now,
    batch = !initial,
    active = info?.id;
  function update(action: "undo" | "redo" | Partial<Recipe>, key?: string) {
    change((h) => revise(h, action, key));
    finish(undefined);
    fail("");
    say("");
    view("after");
  }
  function choose(label: string) {
    if (label !== "Crop") setRatio(0);
    say("");
    tool(label);
    view("after");
  }
  function data(request: object) {
    return invoke<Info>("edit_data", { session, request });
  }
  useEffect(() => {
    let live = true;
    void data(id ? { id } : snapshot).then(
      (v) => {
        if (live) load(v);
      },
      (e) => live && fail(String(e)),
    );
    return () => {
      live = false;
    };
  }, [id, session, snapshot]);
  useEffect(() => {
    const d = dialog.current!;
    if (!mini) d.showModal();
    return () => d.close();
  }, [mini]);
  useEffect(() => () => release(session, true), [session]);
  const display = tab === "Crop" ? "before" : mode;
  const recipe = display === "before" ? defaults : r;
  useEffect(() => {
    if (!active) return;
    let live = true;
    const ticket = nextTicket();
    loading(true);
    warn("");
    const timer = setTimeout(
      async () => {
        try {
          const png =
            display === "before" ? "" : await textStamp(session, recipe);
          if (!live) return;
          const buffer = await invoke<ArrayBuffer>("edit_preview", {
            session,
            id: active,
            recipe,
            ticket,
            png,
            mode: display,
          });
          if (!live) return;
          const f = previewFrame(buffer);
          paint(f);
          if (display === "proof") remember({ recipe, bytes: f.bytes });
        } catch (e) {
          if (live) warn(String(e));
        } finally {
          if (live) loading(false);
        }
      },
      display === "after" ? 105 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
      release(session);
    };
  }, [active, recipe, session, display]);
  useEffect(
    () => () => {
      if (frame) URL.revokeObjectURL(frame.url);
    },
    [frame],
  );
  async function store(kind: string) {
    try {
      load(await data({ id: active, action: "save", kind, name, data: r }));
      say("Saved “" + name + "”");
      fail("");
    } catch (e) {
      fail(String(e));
    }
  }
  async function run(derive = false, retry?: number[]) {
    if (!info || working) return;
    work(true);
    progress(0);
    count(retry?.length ?? n);
    fail("");
    say("");
    pause(false);
    try {
      const req = {
        ...(batch ? snapshot : { ids: [info.id] }),
        action: derive ? "derive" : "export",
        expected: info.revision,
        data: {
          template,
          conflict,
          pad: 4,
          first: 1,
          retry,
          recipe: r,
          png: await textStamp(session, r),
        },
      };
      const result = await task<Summary | null>(
        session,
        "edit_output",
        req,
        progress,
      );
      if (!result) return;
      if (derive) result.derived = true;
      finish(result);
      if (result.child) {
        saved(await invoke<Library>("storage_info", { session }));
        load(await data({ id: info.id }));
      }
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
      pause(false);
    }
  }
  async function control(action: string) {
    try {
      await invoke("control_import", { session, action });
      pause(action === "pause");
    } catch (e) {
      fail(String(e));
    }
  }
  const actual = proof?.recipe === r ? proof.bytes : undefined;
  const output = actual ?? frame?.bytes ?? 0;
  const blocked =
    working || !info || pending || !!fault || display === "before";
  const current =
    frame && tab === "Crop"
      ? (r.crop ??
        ([0, 0, frame.w, frame.h] as [number, number, number, number]))
      : undefined;
  const invalid = !!actual && r.target > 0 && actual > r.target * 1024;
  const pct = (bytes: number) =>
    info && info.bytes
      ? " (" + Math.round((1 - bytes / info.bytes) * 100) + "% saved)"
      : "";
  return createPortal(
    <>
      {mini && (
        <button className="ed-mini" onClick={() => minimize(false)}>
          Image processing · {working ? done + " / " + total : "View results"}
        </button>
      )}
      <dialog
        ref={dialog}
        role={mini ? undefined : "dialog"}
        aria-label="Edit Image"
        className="editor"
        onCancel={(e) => {
          e.preventDefault();
          if (!working) close();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (
            working ||
            /INPUT|TEXTAREA|SELECT/.test((e.target as Element).tagName)
          )
            return;
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
            e.preventDefault();
            update(e.shiftKey ? "redo" : "undo");
          }
          if (e.key === "b" && tab !== "Crop")
            view(mode === "before" ? "after" : "before");
        }}
      >
        <div className="ed-top">
          <strong>
            {batch ? "Process " + n.toLocaleString() + " images" : "Edit Image"}
          </strong>
          <span className="ed-name">{info?.name}</span>
          <button
            aria-label="Undo edit"
            disabled={!history.past.length || working}
            onClick={() => update("undo")}
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="Redo edit"
            disabled={!history.future.length || working}
            onClick={() => update("redo")}
          >
            <Redo2 size={16} />
          </button>
          <button
            disabled={working}
            onClick={() => {
              setRatio(0);
              update(defaults);
            }}
          >
            Reset all
          </button>
          {working && <button onClick={() => minimize(true)}>Browse</button>}
          <button aria-label="Close editor" disabled={working} onClick={close}>
            <X size={18} />
          </button>
        </div>
        <nav>
          {Object.entries(tools).map(([label, Icon]) => (
            <button
              disabled={working}
              key={label}
              aria-pressed={tab === label}
              onClick={() => choose(label)}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </nav>
        <div className="ed-center">
          <div className="ed-switch">
            {tab === "Crop" ? (
              <button onClick={() => choose("Adjust")}>Finish crop</button>
            ) : (
              Object.entries({
                before: "Original",
                after: "Edited",
                proof: "Compression proof",
              }).map(([v, label]) => (
                <button
                  key={v}
                  disabled={working}
                  aria-pressed={mode === v}
                  onClick={() => view(v)}
                >
                  {label}
                </button>
              ))
            )}
          </div>
          <Canvas
            frame={frame}
            crop={current}
            ratio={ratio}
            setCrop={(crop, key) => update({ crop }, key)}
          />
          <div className="ed-status" role="status">
            {error ||
              fault ||
              note ||
              (pending
                ? "Rendering…"
                : display === "proof"
                  ? "Full-resolution encode · scaled to fit"
                  : display === "before"
                    ? "Oriented original"
                    : "Interactive preview · sRGB")}
          </div>
        </div>
        <fieldset disabled={working} className="ed-side">
          <h3>{tab}</h3>
          {tab === "Recipes" ? (
            <>
              {info?.parent && !batch && (
                <button
                  onClick={() => {
                    select(info.parent!);
                    load(undefined);
                    paint(undefined);
                    remember(undefined);
                    change({ now: defaults, past: [], future: [] });
                  }}
                >
                  Open source #{info.parent}
                </button>
              )}
              <label>
                Version name
                <input
                  value={name}
                  maxLength={100}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <button onClick={() => store("recipe")}>Save recipe</button>
              <button onClick={() => store("preset")}>
                Save reusable preset
              </button>
              <small>
                Load a version to adjust it. Save under a new name to duplicate
                it. Presets are available throughout this library.
              </small>
              {info?.recipes.map((v) => (
                <button
                  key={v.id}
                  onClick={() => {
                    update(JSON.parse(v.recipe));
                    rename(v.name + " copy");
                    setRatio(0);
                  }}
                >
                  {v.asset ? "Edit" : "Preset"} · {v.name}
                </button>
              ))}
            </>
          ) : (
            <Controls
              {...{ r, tab, frame, session, ratio, setRatio }}
              set={update}
            />
          )}
          {tab === "Output" && (
            <>
              <h4>Delivery</h4>
              <label>
                Filename
                <input
                  value={template}
                  onChange={(e) => pattern(e.target.value)}
                />
              </label>
              <small>
                {"{name} · {original} · {n} · {date} · {width} · {height}"}
              </small>
              <select
                aria-label="Filename conflicts"
                value={conflict}
                onChange={(e) => handle(e.target.value)}
              >
                <option value="number">Number conflicts</option>
                <option value="skip">Skip existing</option>
              </select>
              <small>
                Destination opens on export. No existing file is replaced.
              </small>
              {batch && (
                <small>
                  Sample image shown. Allow about {size(output * n)} for {n}{" "}
                  similar outputs plus staging space. Actual sizes vary. Crops
                  use pixels.
                </small>
              )}
            </>
          )}
        </fieldset>
        <div className="ed-bottom">
          <div>
            <small>Original</small>
            <b>
              {frame?.w} × {frame?.h} · {size(info?.bytes ?? 0)}
            </b>
          </div>
          {frame && display !== "before" && (
            <div>
              <small>
                {actual ? "Encoded" : "Estimated"} · {r.format.toUpperCase()}
              </small>
              <b>
                {frame.width} × {frame.height} · {size(output)}
                {pct(output)}
              </b>
            </div>
          )}
          <div className="ed-fill" />
          {working ? (
            <>
              <progress max={total} value={done} />
              {done} / {total}
              <button onClick={() => control(paused ? "resume" : "pause")}>
                {paused ? "Resume" : "Pause"}
              </button>
              <button onClick={() => control("cancel")}>Cancel job</button>
            </>
          ) : (
            <>
              {!batch && (
                <button disabled={blocked || invalid} onClick={() => run(true)}>
                  Save as New Asset
                </button>
              )}
              <button
                className="ed-primary"
                disabled={blocked || (!batch && invalid)}
                onClick={() => (tab === "Output" ? run() : choose("Output"))}
              >
                {tab === "Output"
                  ? batch
                    ? "Export " + n + " images"
                    : "Export…"
                  : "Export settings"}
              </button>
            </>
          )}
        </div>
        {invalid && (
          <div className="ed-notice">
            Target exceeded on sample. Reduce dimensions or raise the limit.
          </div>
        )}
        {summary && !working && (
          <div className="ed-summary">
            <button
              aria-label="Dismiss results"
              onClick={() => finish(undefined)}
            >
              ×
            </button>
            <b>
              {summary.cancelled
                ? "Cancelled"
                : summary.limited
                  ? "Stopped at 1,000 errors"
                  : summary.child
                    ? "Saved as asset #" + summary.child
                    : "Export summary"}
            </b>
            <p>
              {summary.written} written · {summary.skipped} skipped ·{" "}
              {summary.failed.length} failed · {size(summary.bytes)}
              {summary.written === 1 && n === 1 ? pct(summary.bytes) : ""}
            </p>
            {summary.failed.map(([key, label, reason]) => (
              <p key={key}>
                {label} — {reason}
              </p>
            ))}
            {!!summary.failed.length && (
              <button
                onClick={() =>
                  run(
                    !!summary.derived,
                    summary.failed.map((x) => x[0]),
                  )
                }
              >
                Retry failed items
              </button>
            )}
          </div>
        )}
      </dialog>
    </>,
    document.body,
  );
}

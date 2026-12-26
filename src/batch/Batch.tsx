import { editImage } from "../edit/open";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, FolderOutput, Tags, TextCursorInput } from "lucide-react";
import { labels, type Properties } from "../assets/properties";
import { count } from "../library/types";
import {
  selection,
  useOrg,
  useRead,
  useRows,
  type Kind,
  type Request,
} from "../organization/store";
import { Modal } from "../shell/Settings";
import { task, cancel } from "./api";
import "./tools.css";

const defaults = {
  template: "{name}",
  prefix: "",
  suffix: "",
  find: "",
  replace: "",
  case: "",
  regex: false,
  pad: 3,
  first: 1,
  folders: false,
  conflict: "number",
  manifest: "none",
};
type Plan = {
  rows: [string, string, string | null][];
  conflicts: number;
  invalid: number;
  count: number;
  changed: number;
  revision: number;
};
type Report = {
  written: number;
  failed: number[];
  error: string;
  skipped: number;
  cancelled: boolean;
  file?: string;
};
const kinds: Record<string, string> = {
  tag: "Tags",
  folder: "Folder",
  collection: "Collection",
  rating: "Rating",
  label: "Color label",
  favorite: "Favorite",
};
const modes: Record<string, string> = {
  append: "Append",
  replace: "Replace",
  remove: "Remove",
  clear: "Clear",
  add: "Add",
  unchanged: "Unchanged",
};
function Organize({
  snapshot,
  n,
  close,
  lock,
}: {
  snapshot: Request;
  n: number;
  close: () => void;
  lock: (v: boolean) => void;
}) {
  const { lib, edit } = useOrg();
  const properties = useRead<Properties>({ action: "properties", ids: [] });
  const [key, field] = useState("tag"),
    [mode, setMode] = useState("unchanged"),
    [value, enter] = useState(""),
    [filter, search] = useState(""),
    [sure, confirm] = useState(false);
  const dest = key === "collection" || key === "folder";
  const rows = useRows(key as Kind, filter, 0, "", "", dest);
  const custom = properties?.fields.find((f) => "c" + f.id === key);
  const fields: Record<string, string> = {
    ...labels,
    notes: "Notes and annotations",
  };
  const title = kinds[key] || custom?.name || fields[key];
  const options =
    key === "tag"
      ? ["add", "remove", "replace"]
      : key === "collection"
        ? ["add", "remove"]
        : kinds[key]
          ? ["replace", "clear"]
          : custom || key === "source" || key === "licenseUrl"
            ? ["replace", "clear"]
            : ["append", "replace", "clear"];
  const choices = dest
    ? rows?.items.map((x) => [String(x.id), x.name])
    : key === "rating"
      ? ["1", "2", "3", "4", "5"].map((v) => [v, v + " stars"])
      : key === "label"
        ? lib.labels?.map(([id, name]) => [String(id), name])
        : key === "favorite"
          ? [["1", "Favorite"]]
          : custom?.kind === "checkbox"
            ? [
                ["true", "Yes"],
                ["false", "No"],
              ]
            : custom?.options.length
              ? custom.options.map((x) => [x, x])
              : undefined;
  const clearing = mode === "clear";
  const ready = mode !== "unchanged" && (clearing || value.trim().length > 0);
  const destructive = clearing || mode === "replace" || mode === "remove";
  async function submit() {
    const request = kinds[key]
      ? {
          action: "assign",
          kind: key,
          name: key === "tag" ? value : "",
          remove: mode === "remove",
          value: key === "tag" ? 0 : Number(value),
          id: dest ? Number(value) : 0,
        }
      : { action: "property", name: key, description: value };
    lock(true);
    try {
      if (await edit({ ...snapshot, ...request, mode })) close();
    } finally {
      lock(false);
    }
  }
  return (
    <div className="bt-split">
      <div className="bt-form">
        <label>
          Field
          <select
            value={key}
            onChange={(e) => {
              field(e.target.value);
              enter("");
              setMode("unchanged");
              search("");
              confirm(false);
            }}
          >
            <optgroup label="Organization">
              {Object.entries(kinds).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </optgroup>
            <optgroup label="Metadata">
              {Object.entries(fields)
                .filter(([k]) => k !== "name")
                .map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Custom fields">
              {properties?.fields.map((f) => (
                <option key={f.id} value={"c" + f.id}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label>
          Change
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value);
              confirm(false);
              enter("");
            }}
          >
            {["unchanged", ...options].map((m) => (
              <option key={m} value={m}>
                {modes[m]}
              </option>
            ))}
          </select>
        </label>
        {!clearing && mode !== "unchanged" && (
          <>
            {dest && (
              <input
                placeholder={"Find " + title.toLowerCase()}
                value={filter}
                onChange={(e) => {
                  search(e.target.value);
                  enter("");
                  confirm(false);
                }}
              />
            )}
            <label>
              {key === "tag" ? "Tag names, separated by commas" : title}
              {choices ? (
                <select
                  multiple={custom?.kind === "multi"}
                  value={custom?.kind === "multi" ? value.split("\n") : value}
                  onChange={(e) => {
                    enter(
                      Array.from(e.target.selectedOptions, (x) => x.value).join(
                        "\n",
                      ),
                    );
                    confirm(false);
                  }}
                >
                  {custom?.kind !== "multi" && (
                    <option value="">Choose…</option>
                  )}
                  {choices.map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              ) : (
                <textarea
                  value={value}
                  onChange={(e) => {
                    enter(e.target.value);
                    confirm(false);
                  }}
                />
              )}
            </label>
          </>
        )}
      </div>
      <div className="bt-summary">
        <b>Operation preview</b>
        <h2>
          {modes[mode]} · {title}
        </h2>
        <p>{count(n)} selected · All other fields stay unchanged.</p>
        {ready && (
          <>
            <strong>
              {clearing
                ? "Remove all values for this field"
                : choices
                    ?.filter(([v]) => value.split("\n").includes(v))
                    .map(([, t]) => t)
                    .join(", ") || value}
            </strong>
            {destructive && (
              <label>
                <input
                  type="checkbox"
                  checked={sure}
                  onChange={(e) => confirm(e.target.checked)}
                />{" "}
                Confirm {modes[mode].toLowerCase()} for the entire selection
                {key === "notes" ? " including annotations" : ""}
              </label>
            )}
          </>
        )}
        <button
          className="bt-primary"
          disabled={!ready || (destructive && !sure)}
          onClick={submit}
        >
          Apply to {count(n)} assets
        </button>
        <p>Undo or redo this change as one step.</p>
      </div>
    </div>
  );
}

export default function Batch({ close }: { close: () => void }) {
  const org = useOrg(),
    { lib, fail, edit } = org;
  const [{ snapshot, n }] = useState(() => ({
    snapshot: { ...selection(org), expected: lib.revision },
    n: org.picks.read().count,
  }));
  const [tab, show] = useState(0),
    [p, set] = useState(defaults),
    [preview, plan] = useState<Plan>(),
    [problem, error] = useState(""),
    [busy, lock] = useState(false),
    [done, report] = useState(0),
    [result, finish] = useState<Report>();
  const exporting = tab === 2;
  function change(patch: Partial<typeof defaults>) {
    set({ ...p, ...patch });
    plan(undefined);
    finish(undefined);
    error("");
  }
  useEffect(() => {
    if (tab === 1) return;
    let live = true;
    const timer = setTimeout(() => {
      void invoke<Plan>("org_read", {
        session: lib.session,
        request: {
          ...snapshot,
          action: "plan",
          kind: exporting ? "export" : "rename",
          data: p,
        },
      }).then(
        (v) => {
          if (live) plan(v);
        },
        (e) => {
          if (live) error(String(e));
        },
      );
    }, 180);
    return () => {
      clearTimeout(timer);
      live = false;
    };
  }, [tab, p, snapshot, lib.session]);
  async function submit(retry?: number[]) {
    if (!preview) return;
    lock(true);
    report(0);
    fail("");
    try {
      const req = {
        ...snapshot,
        expected: preview.revision,
        data: { ...p, retry },
      };
      if (exporting) {
        const out = await task<Report>(
          lib.session,
          "export_assets",
          req,
          report,
        );
        if (out) finish(out);
      } else if (await edit({ ...req, action: "batchRename", name: "name" }))
        close();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  const text = (
    key: "template" | "prefix" | "suffix" | "find" | "replace",
    title: string,
  ) => (
    <label>
      {title}
      <input
        value={p[key]}
        onChange={(e) => change({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <Modal
      title={"Batch operations · " + count(n) + " selected"}
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="bt">
        <fieldset disabled={busy}>
          <div className="bt-tabs">
            <button onClick={() => editImage()}>Process images</button>
            {["Rename", "Organize & describe", "Export originals"].map(
              (label, i) => {
                const I = [TextCursorInput, Tags, FolderOutput][i];
                return (
                  <button
                    key={label}
                    aria-pressed={tab === i}
                    onClick={() => {
                      if (tab !== i) {
                        show(i);
                        change({});
                      }
                    }}
                  >
                    <I />
                    {label}
                  </button>
                );
              },
            )}
          </div>
          {tab === 1 ? (
            <Organize snapshot={snapshot} n={n} close={close} lock={lock} />
          ) : (
            <>
              <div className="bt-split">
                <div className="bt-form">
                  {text(
                    "template",
                    exporting ? "Export name pattern" : "Display name pattern",
                  )}
                  <div className="bt-tokens">
                    {[
                      "name",
                      "original",
                      "n",
                      "date",
                      "width",
                      "height",
                      "format",
                    ].map((t) => (
                      <button
                        key={t}
                        onClick={() =>
                          change({ template: p.template + "{" + t + "}" })
                        }
                      >
                        {"{" + t + "}"}
                      </button>
                    ))}
                  </div>
                  <p>Date added in UTC · Extension preserved</p>
                  <div className="bt-fields">
                    {text("prefix", "Prefix")}
                    {text("suffix", "Suffix")}
                    {text("find", "Find in name")}
                    {text("replace", "Replace with")}
                  </div>
                  <label>
                    <input
                      type="checkbox"
                      checked={p.regex}
                      onChange={(e) => change({ regex: e.target.checked })}
                    />{" "}
                    Regular expression · Literal replacement
                  </label>
                  <div className="bt-fields">
                    <label>
                      Start at
                      <input
                        type="number"
                        min={0}
                        value={p.first}
                        onChange={(e) => change({ first: +e.target.value })}
                      />
                    </label>
                    <label>
                      Digits
                      <input
                        type="number"
                        min={1}
                        max={12}
                        value={p.pad}
                        onChange={(e) => change({ pad: +e.target.value })}
                      />
                    </label>
                  </div>
                  <label>
                    Letter case
                    <select
                      value={p.case}
                      onChange={(e) => change({ case: e.target.value })}
                    >
                      <option value="">Keep original case</option>
                      <option value="upper">UPPERCASE</option>
                      <option value="lower">lowercase</option>
                    </select>
                  </label>
                  {exporting && (
                    <>
                      <div className="bt-fields">
                        <label>
                          Conflicts
                          <select
                            value={p.conflict}
                            onChange={(e) =>
                              change({ conflict: e.target.value })
                            }
                          >
                            <option value="number">Add number</option>
                            <option value="skip">Skip existing</option>
                          </select>
                        </label>
                        <label>
                          Manifest
                          <select
                            value={p.manifest}
                            onChange={(e) =>
                              change({ manifest: e.target.value })
                            }
                          >
                            <option value="none">None</option>
                            <option value="json">JSON</option>
                            <option value="csv">CSV</option>
                          </select>
                        </label>
                      </div>
                      <label>
                        <input
                          type="checkbox"
                          checked={p.folders}
                          onChange={(e) =>
                            change({ folders: e.target.checked })
                          }
                        />{" "}
                        Preserve logical folders
                      </label>
                    </>
                  )}
                </div>
                <div className="bt-names">
                  <div className="bt-row">
                    <b>Preview</b>
                    <span>
                      {preview
                        ? count(exporting ? n : preview.changed) +
                          (exporting ? " originals" : " changes") +
                          " · " +
                          count(preview.conflicts) +
                          " conflicts"
                        : problem || "Validating…"}
                    </span>
                  </div>
                  <div className="bt-scroll">
                    <div>
                      <b>Current name</b>
                      <span />
                      <b>{exporting ? "Export name" : "New display name"}</b>
                    </div>
                    {preview?.rows.map(([a, b, e], i) => (
                      <div key={i}>
                        <span title={a}>{a}</span>
                        <ArrowRight size={14} />
                        <span title={b}>
                          {b}
                          {e && <small>{e}</small>}
                        </span>
                      </div>
                    ))}
                  </div>
                  {n > 60 && <p>First 60 results · Conflicts shown first</p>}
                  {result && (
                    <div role="status">
                      {result.cancelled ? "Stopped · " : ""}
                      {result.written} verified · {result.skipped} skipped ·{" "}
                      {result.failed.length} remaining {result.file}{" "}
                      {result.error}
                      {!!result.failed.length && (
                        <button onClick={() => submit(result.failed)}>
                          Retry remaining
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="bt-bottom">
                <p>
                  {exporting
                    ? "Original files can retain embedded GPS and other metadata. Manifests exclude embedded fields. Existing files are never overwritten."
                    : "Only display names change. Original files stay intact. Undo the entire rename in one step."}
                </p>
                <button
                  className="bt-primary"
                  disabled={
                    !preview ||
                    !!preview.invalid ||
                    (!exporting && (!!preview.conflicts || !preview.changed))
                  }
                  onClick={() => submit()}
                >
                  {exporting
                    ? "Choose destination & export"
                    : "Rename " + count(preview?.changed) + " assets"}
                </button>
              </div>
            </>
          )}
        </fieldset>
        {busy && (
          <div className="bt-row bt-progress" role="status">
            {exporting
              ? "Exported or checked " + count(done) + " / " + count(n)
              : "Applying changes…"}
            <button
              onClick={() =>
                exporting
                  ? cancel(lib.session)
                  : invoke("cancel_edit", { session: lib.session })
              }
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

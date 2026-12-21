import { useRead } from "../organization/store";
import type { Properties } from "../assets/properties";
import { useEffect, useId, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  FolderPlus,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Modal } from "../shell/Settings";
import { Icon } from "../shell/controls";
import { Button } from "@/components/ui/button";
import { count } from "../library/types";
import { useFinder } from "./store";
import { icons } from "./Saved";
import {
  choices,
  fields,
  group,
  isDate,
  leaf,
  operators,
  ops,
  type Field,
  type Op,
  type Rule,
  type Suggestions,
} from "./model";

type Props = { rule: Rule; change: (rule: Rule) => void };
function Values({ rule: r, change }: Props) {
  const f = r.field as Field,
    op = r.op || "eq";
  const { lib, call } = useFinder();
  const id = useId();
  const custom = useRead<Properties>(
    f === "custom" ? { action: "properties" } : null,
  );
  const [matches, set] = useState<Suggestions["options"]>([]);
  useEffect(() => {
    if (!["tag", "group", "folder", "collection", "nested"].includes(f)) return;
    let live = true;
    const timer = setTimeout(
      () =>
        call<Suggestions>("suggest", { kind: f, text: r.value })
          .then((v) => {
            if (live) set(v.options);
          })
          .catch(() => {}),
      60,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [f, r.value, call]);
  const hints: Partial<Record<Field, string[]>> = {
    color: ["#2563EB"],
    dominant: ["#2563EB"],
    palette: ["#2563EB,#FF5733"],
    ext: lib?.formats,
    rating: ["5", "4", "3", "2", "1", "0"],
    size: ["1MB", "5MB", "10MB", "1GB"],
    width: ["1920", "3840"],
    height: ["1080", "2160"],
    resolution: ["2MP", "8MP", "12MP"],
    ratio: ["16:9", "4:3", "1:1"],
    label: lib?.labels?.map((l) => l[1]),
  };
  const values = isDate(f)
    ? op === "within"
      ? ["7d", "30d", "90d"]
      : ["today", "yesterday", "7d", "30d"]
    : (hints[f] ?? matches.map((m) => m[2]));
  const input = (key: "value" | "end") => (
    <input
      aria-label={key === "value" ? "Condition value" : "Upper bound"}
      className={r.id === 0 ? "missing" : ""}
      list={id}
      value={r[key] ?? ""}
      title={
        r.id === 0 ? "Deleted reference · choose a replacement" : undefined
      }
      placeholder={isDate(f) ? "YYYY-MM-DD" : values[0] || "Value"}
      onChange={(e) =>
        change({
          ...r,
          [key]: e.target.value,
          id: f === "custom" ? r.id : undefined,
        })
      }
    />
  );
  return (
    <>
      <select
        aria-label="Condition field"
        value={f}
        onChange={(e) =>
          change({ ...leaf(e.target.value as Field), exclude: r.exclude })
        }
      >
        {Object.entries(fields).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {f === "custom" && (
        <select
          aria-label="Custom field"
          value={r.id || ""}
          onChange={(e) => change({ ...r, id: +e.target.value })}
        >
          <option value="">Choose field</option>
          {custom?.fields.map((field) => (
            <option key={field.id} value={field.id}>
              {field.name}
            </option>
          ))}
        </select>
      )}
      <select
        aria-label="Condition operator"
        value={op}
        onChange={(e) => {
          const next = e.target.value as Op;
          change({
            ...r,
            op: next,
            id: f === "custom" ? r.id : undefined,
            value:
              next === "empty"
                ? ""
                : next === "within"
                  ? "7d"
                  : op === "within"
                    ? "today"
                    : r.value,
            end: "",
          });
        }}
      >
        {operators(f).map((o) => (
          <option key={o} value={o}>
            {isDate(f) && o === "gt"
              ? "after"
              : isDate(f) && o === "lt"
                ? "before"
                : ops[o]}
          </option>
        ))}
      </select>
      {op !== "empty" &&
        (choices[f] ? (
          <select
            aria-label="Condition value"
            value={r.value}
            onChange={(e) => change({ ...r, value: e.target.value })}
          >
            {choices[f]!.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        ) : (
          <>
            {input("value")}
            {["color", "dominant", "palette"].includes(f) &&
              ["Tolerance", "Minimum coverage"].map((label, i) => {
                const pair = (r.end || "6,0").split(",");
                return (
                  <label key={label} title={label}>
                    {i ? "≥" : "±"}
                    <input
                      style={{ width: 52 }}
                      type="number"
                      min={0}
                      max={i ? 100 : 25}
                      aria-label={label}
                      value={pair[i]}
                      onChange={(e) => {
                        pair[i] = e.target.value;
                        change({ ...r, end: pair.join(",") });
                      }}
                    />
                    {i ? "%" : ""}
                  </label>
                );
              })}
            {op === "between" && input("end")}
            <datalist id={id}>
              {values.map((v, i) => (
                <option key={i} value={v} />
              ))}
            </datalist>
          </>
        ))}
    </>
  );
}
function Branch({ rule, change, depth = 0 }: Props & { depth?: number }) {
  const rows = rule.children ?? [];
  function update(children: Rule[]) {
    change({ ...rule, children });
  }
  function move(i: number, d: number) {
    const next = [...rows];
    next.splice(i + d, 0, ...next.splice(i, 1));
    update(next);
  }
  return (
    <div className="branch">
      <div className="branch-header">
        Match
        <select
          aria-label="Match conditions"
          value={rule.field}
          onChange={(e) =>
            change({ ...rule, field: e.target.value as "all" | "any" })
          }
        >
          <option value="all">ALL</option>
          <option value="any">ANY</option>
        </select>
        conditions
        <div className="spacer" />
        <Icon
          label="Add condition"
          icon={Plus}
          onClick={() => update([...rows, leaf()])}
        >
          Condition
        </Icon>
        {depth < 5 && (
          <Icon
            label="Add group"
            icon={FolderPlus}
            onClick={() => update([...rows, { ...group(), field: "any" }])}
          >
            Group
          </Icon>
        )}
      </div>
      {rows.map((r, i) => {
        const patch = (next: Rule) =>
          update(rows.map((c, j) => (j === i ? next : c)));
        return (
          <div className={"condition" + (r.children ? " sub" : "")} key={i}>
            <button
              className="negate"
              aria-label="Exclude condition"
              aria-pressed={!!r.exclude}
              onClick={() => patch({ ...r, exclude: !r.exclude })}
            >
              {r.exclude ? "Exclude" : "Include"}
            </button>
            {r.children ? (
              <div className="spacer" />
            ) : (
              <Values key={r.field} rule={r} change={patch} />
            )}
            <Icon
              icon={ArrowUp}
              label="Move condition up"
              disabled={!i}
              onClick={() => move(i, -1)}
            />
            <Icon
              icon={ArrowDown}
              label="Move condition down"
              disabled={i === rows.length - 1}
              onClick={() => move(i, 1)}
            />
            <Icon
              icon={X}
              label="Remove condition"
              onClick={() => update(rows.filter((_, j) => i !== j))}
            />
            {r.children && <Branch depth={depth + 1} rule={r} change={patch} />}
          </div>
        );
      })}
    </div>
  );
}
function Preferences() {
  const { prefs, configure, call, write, mapped, mapReads } = useFinder();
  const [message, set] = useState("");
  async function maintain(action: string) {
    set("Working…");
    try {
      await call(action);
      set(action === "check" ? "Index verified" : "Index rebuilt and verified");
    } catch (e) {
      set(String(e));
    }
  }
  return (
    <div className="finder-settings">
      <label>
        Search delay
        <select
          value={prefs.delay}
          onChange={(e) => configure({ delay: +e.target.value })}
        >
          {[20, 35, 55, 100, 150, 250].map((n) => (
            <option key={n} value={n}>
              {n} ms
            </option>
          ))}
        </select>
      </label>
      <label>
        Allow small typos
        <input
          type="checkbox"
          checked={prefs.fuzzy}
          onChange={(e) => configure({ fuzzy: e.target.checked })}
        />
      </label>
      <label>
        Map index reads for this session
        <input
          type="checkbox"
          checked={mapped}
          onChange={(e) => mapReads(e.target.checked)}
        />
      </label>
      <p>
        For fixed local drives only. Speeds up scattered reads at the cost of
        temporary memory. Disconnecting a mapped drive can crash the app.
      </p>
      <label>
        Local history
        <select
          value={prefs.limit}
          onChange={(e) => configure({ limit: +e.target.value })}
        >
          {[0, 10, 20, 50, 100].map((n) => (
            <option key={n} value={n}>
              {n ? n + " searches" : "Off"}
            </option>
          ))}
        </select>
      </label>
      <p>
        Enter records a search in this library. Turning history off clears this
        library’s entries.
      </p>
      <button
        onClick={async () => {
          if (await write("forget", { text: "" }))
            set("Search history cleared");
        }}
      >
        Clear search history
      </button>
      <hr />
      <b>Search index</b>
      <p>
        Rebuilding can take several minutes in a large library. Keep the library
        open until it finishes.
      </p>
      <div>
        <button
          disabled={message === "Working…"}
          onClick={() => maintain("check")}
        >
          Check index
        </button>
        <button
          disabled={message === "Working…"}
          onClick={() => maintain("rebuild")}
        >
          Rebuild index
        </button>
      </div>
      <p role="status">{message}</p>
    </div>
  );
}
export function Editor() {
  const { screen, open, options, filter, call, write, lib, prefs } =
    useFinder();
  const close = () => open(null);
  const [item, set] = useState(typeof screen === "object" ? screen : null);
  const [rule, change] = useState<Rule>(item?.rule ?? options.rules ?? group());
  const [preview, show] = useState<{ count: number; names: string[] }>();
  const [error, fail] = useState("");
  const [confirm, ask] = useState(false);
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (screen === "preferences") return;
    let live = true;
    show(undefined);
    fail("");
    const timer = setTimeout(
      () =>
        call<{ count: number; names: string[] }>("preview", {
          rule,
          query: item ? undefined : { ...options, fuzzy: prefs.fuzzy },
        })
          .then((p) => {
            if (live) show(p);
          })
          .catch((e) => {
            if (live) fail(String(e));
          }),
      120,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rule, call, lib?.revision]);
  if (screen === "preferences")
    return (
      <Modal title="Search preferences" close={close}>
        <Preferences />
      </Modal>
    );
  const smart = item?.kind === "smart",
    title = !item
      ? "Advanced filters"
      : (item.id ? "Edit " : "New ") +
        (smart ? "smart folder" : "saved search");
  const save = async () => {
    if (busy) return;
    wait(true);
    if (!item) filter({ rules: rule });
    else if (!(await write("save", { ...item, rule }))) {
      wait(false);
      return;
    }
    close();
  };
  return (
    <Modal title={title} close={close}>
      <div className="rule-editor">
        {item && (
          <div className="definition">
            <input
              aria-label="Name"
              placeholder="Name"
              maxLength={80}
              value={item.name}
              onChange={(e) => set({ ...item, name: e.target.value })}
            />
            <input
              aria-label="Group name"
              placeholder="Group (optional)"
              value={item.category}
              onChange={(e) => set({ ...item, category: e.target.value })}
            />
            {Object.entries(icons).map(([k, I]) => (
              <Icon
                key={k}
                icon={I}
                label={"Use " + k + " icon"}
                style={{ color: item.color }}
                aria-pressed={item.icon === k}
                onClick={() => set({ ...item, icon: k })}
              />
            ))}
            <input
              type="color"
              aria-label="Icon color"
              value={item.color}
              onChange={(e) => set({ ...item, color: e.target.value })}
            />
          </div>
        )}
        <Branch rule={rule} change={change} />
        <div className="results-preview" aria-live="polite">
          {error ? (
            <span className="missing">{error}</span>
          ) : preview ? (
            <>
              <strong>
                {count(preview.count)} {item ? "in library" : "matches"}
              </strong>
              <span>
                {preview.names.join("  ·  ") ||
                  "Try fewer conditions or match ANY."}
              </span>
            </>
          ) : (
            "Previewing…"
          )}
        </div>
        <div className="editor-foot">
          {item?.id ? (
            <>
              <Icon
                icon={Trash2}
                label="Delete"
                onClick={async () => {
                  if (!confirm) ask(true);
                  else if (await write("remove", { id: item.id })) close();
                }}
              >
                {confirm ? "Confirm deletion" : "Delete"}
              </Icon>
              <Icon
                icon={Copy}
                label="Duplicate"
                onClick={() => {
                  set({ ...item, id: 0, name: item.name + " copy" });
                  ask(false);
                }}
              >
                Duplicate
              </Icon>
              {[-1, 1].map((d) => (
                <Icon
                  key={d}
                  icon={d < 0 ? ArrowUp : ArrowDown}
                  label={d < 0 ? "Move up in group" : "Move down in group"}
                  onClick={async () => {
                    if (await write("move", { id: item.id, direction: d }))
                      close();
                  }}
                />
              ))}
            </>
          ) : (
            !item && (
              <button
                onClick={() => {
                  filter({ rules: undefined });
                  close();
                }}
              >
                Reset filters
              </button>
            )
          )}
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <Button
            disabled={
              busy || !!error || (!!item && !item.name.trim()) || !preview
            }
            onClick={save}
          >
            {item ? "Save" : "Apply filters"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

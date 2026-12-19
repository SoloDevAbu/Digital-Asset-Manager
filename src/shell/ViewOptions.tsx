import { Check, ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import {
  columns,
  groups,
  sorts,
  type Column,
  type Order,
  type Group,
} from "../library/types";
import {
  viewDefaults,
  type Preferences,
  type Change,
} from "../library/preferences";

export interface Options {
  prefs: Preferences;
  change: Change;
}
export const sortBy = (prefs: Preferences, order: Order) => ({
  order,
  direction: (order === prefs.order
    ? prefs.direction === "asc"
      ? "desc"
      : "asc"
    : ["added", "modified", "bytes", "favorite", "stars"].includes(order)
      ? "desc"
      : "asc") as Preferences["direction"],
});
export function SortOptions({
  prefs: p,
  change,
  close,
}: Options & { close: () => void }) {
  return (
    <>
      <strong>Sort by</strong>
      {(Object.keys(sorts) as Order[]).map((k) => (
        <button
          key={k}
          onClick={() => {
            change({ order: k });
            close();
          }}
        >
          {sorts[k]}
          {p.order === k && <Check />}
        </button>
      ))}
      <hr />
      {(["asc", "desc"] as const).map((d) => (
        <button
          key={d}
          onClick={() => {
            change({ direction: d });
            close();
          }}
        >
          {d === "asc" ? <ArrowUp /> : <ArrowDown />}
          {d === "asc" ? "Ascending" : "Descending"}
          {p.direction === d && <Check />}
        </button>
      ))}
    </>
  );
}
export function GroupOptions({
  prefs,
  change,
  close,
}: Options & { close: () => void }) {
  return (
    <>
      <strong>Group by</strong>
      {(Object.keys(groups) as Group[]).map((k) => (
        <button
          key={k}
          onClick={() => {
            change({ group: k });
            close();
          }}
        >
          {groups[k]}
          {prefs.group === k && <Check />}
        </button>
      ))}
    </>
  );
}
export function ViewOptions({ prefs: p, change }: Options) {
  return (
    <div className="view-options">
      <strong>View preferences</strong>
      <div className="choices">
        {(["Fit", "Fill", "Original"] as const).map((f) => (
          <button
            key={f}
            onClick={() => change({ fit: f })}
            aria-pressed={p.fit === f}
          >
            {f}
          </button>
        ))}
      </div>
      <label>
        Spacing{" "}
        <input
          type="range"
          min="6"
          max="28"
          step="2"
          value={p.gap}
          onChange={(e) => change({ gap: +e.target.value })}
        />
        {p.gap}
      </label>
      <div className="choices">
        {["Comfortable", "Compact"].map((s, i) => (
          <button
            key={s}
            aria-pressed={p.compact === !!i}
            onClick={() => change({ compact: !!i })}
          >
            {s}
          </button>
        ))}
      </div>
      {(
        [
          ["names", "Filenames"],
          ["meta", "Metadata"],
          ["badges", "Format badges"],
          ["ratings", "Show ratings"],
        ] as const
      ).map(([k, s]) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={p[k]}
            onChange={() => change({ [k]: !p[k] })}
          />
          {s}
        </label>
      ))}
      {p.mode === "List" && (
        <>
          <hr />
          <strong>List columns</strong>
          {(Object.keys(columns) as Column[]).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={p.fields.includes(k)}
                disabled={k === "name"}
                onChange={() =>
                  change({
                    fields: p.fields.includes(k)
                      ? p.fields.filter((f) => f !== k)
                      : [...p.fields, k],
                  })
                }
              />
              {columns[k]}
            </label>
          ))}
        </>
      )}
      <hr />
      <button onClick={() => change(viewDefaults)}>
        <RotateCcw />
        Reset view preferences
      </button>
    </div>
  );
}

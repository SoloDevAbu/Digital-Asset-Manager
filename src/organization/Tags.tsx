import { useState } from "react";
import { Check, Plus, Tags } from "lucide-react";
import { Modal } from "../shell/Settings";
import { Picker, Swatches, Pager } from "./Tree";
import { labelRows, useOrg, useRows, type Entry } from "./store";
import { count } from "../library/types";

export function TagManager({ close }: { close: () => void }) {
  const { edit, scope, go } = useOrg();
  const [search, find] = useState(""),
    [filter, sort] = useState(""),
    [category, group] = useState("");
  const [start, page] = useState(0);
  const data = useRows("tag", search, start, filter, category);
  const [selection, select] = useState<Entry[]>([]);
  const [mode, open] = useState("edit");
  const [name, title] = useState(""),
    [color, tint] = useState("#8473dc"),
    [bucket, assign] = useState("");
  function pick(next: Entry[]) {
    const row = next[0];
    select(next);
    title(row?.name || "");
    tint(row?.color || "#8473dc");
    assign(row?.category || category);
    open("edit");
  }
  const targets = selection.map((x) => x.id);
  async function save(action: string, value = 0) {
    if (
      await edit({
        action,
        kind: "tag",
        targets,
        name,
        color,
        category: bucket,
        value,
      })
    ) {
      if (
        ["merge", "delete"].includes(action) &&
        targets.some((id) => scope === "tag:" + id)
      )
        go("all");
      pick([]);
      page(0);
    }
  }
  const bulk = selection.length > 1;
  return (
    <Modal title="Tag manager" close={close}>
      <div className="tag-manager">
        <div>
          <div className="org-line">
            <input
              aria-label="Search tags in manager"
              placeholder="Find a tag"
              value={search}
              onChange={(e) => {
                page(0);
                find(e.target.value);
              }}
            />
            <button title="New tag" onClick={() => pick([])}>
              <Plus size={16} />
            </button>
          </div>
          <div className="org-line">
            <select
              value={filter}
              aria-label="Order tags"
              onChange={(e) => {
                sort(e.target.value);
                page(0);
              }}
            >
              <option value="">Name</option>
              <option value="frequent">Frequent</option>
              <option value="recent">Recent</option>
              <option value="unused">Unused</option>
            </select>
            <input
              placeholder="Filter by group"
              value={category}
              onChange={(e) => {
                group(e.target.value);
                page(0);
              }}
            />
          </div>
          <div className="tag-list">
            {data?.items.map((t) => (
              <div
                key={t.id}
                className="org-line"
                data-active={targets.includes(t.id)}
              >
                <input
                  type="checkbox"
                  checked={targets.includes(t.id)}
                  aria-label={"Select " + t.name}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...selection, t]
                        : selection.filter((x) => x.id !== t.id),
                    )
                  }
                />
                <button onClick={() => pick([t])}>
                  <i style={{ background: t.color }} />
                  {t.name}
                  <small>
                    {t.category} · {count(t.uses)}
                  </small>
                </button>
              </div>
            ))}
            {data && !data.total && <p>No matching tags</p>}
          </div>
          <Pager start={start} total={data?.total || 0} change={page} />
        </div>
        <div className="tag-edit">
          <h3>
            <Tags size={16} />
            {bulk
              ? selection.length + " selected"
              : selection.length
                ? "Edit tag"
                : "New tag"}
          </h3>
          {mode === "delete" ? (
            <>
              <p>
                Remove these tags from all assets, including Trash? This clears
                organization undo history. Files stay in your library.
              </p>
              <button className="danger" onClick={() => save("delete")}>
                Delete tags
              </button>
              <button onClick={() => open("edit")}>Cancel</button>
            </>
          ) : mode === "merge" ? (
            <>
              <p>
                Choose the tag to keep. Memberships will be combined and
                organization undo history cleared.
              </p>
              <Picker
                kind="tag"
                omit={targets}
                select={(t) => save("merge", t.id)}
              />
              <button onClick={() => open("edit")}>Cancel</button>
            </>
          ) : (
            <>
              {!bulk && (
                <label>
                  Tag name
                  <input
                    value={name}
                    maxLength={100}
                    onChange={(e) => title(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && name.trim())
                        void save(selection.length ? "style" : "create");
                    }}
                  />
                </label>
              )}
              <label>
                Tag group
                <input
                  placeholder="e.g. Projects"
                  value={bucket}
                  onChange={(e) => assign(e.target.value)}
                />
              </label>
              <Swatches value={color} set={tint} />
              <button
                className="org-primary"
                disabled={!bulk && !name.trim()}
                onClick={() => save(selection.length ? "style" : "create")}
              >
                {bulk
                  ? "Set group and color"
                  : selection.length
                    ? "Save changes"
                    : "Create tag"}
              </button>
              {bulk && (
                <button onClick={() => save("group")}>Set group only</button>
              )}
              {selection.length > 0 && (
                <div className="org-line">
                  <button onClick={() => open("merge")}>Merge into…</button>
                  <button className="danger" onClick={() => open("delete")}>
                    Delete…
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
function LabelRow({ row }: { row: Entry }) {
  const { edit } = useOrg();
  const [name, set] = useState(row.name),
    [color, tint] = useState(row.color);
  return (
    <div className="org-line">
      <input
        aria-label={"Color for " + row.name}
        type="color"
        value={color}
        onChange={(e) => tint(e.target.value)}
      />
      <input
        aria-label={"Name of " + row.name}
        maxLength={40}
        value={name}
        onChange={(e) => set(e.target.value)}
      />
      <button
        aria-label={"Save " + row.name}
        disabled={!name.trim() || (name === row.name && color === row.color)}
        onClick={() =>
          edit({ action: "style", kind: "label", id: row.id, name, color })
        }
      >
        <Check size={16} />
      </button>
    </div>
  );
}
export function LabelSettings() {
  const { lib } = useOrg();
  return (
    <div className="label-settings">
      <p>
        Choose names and colors for this library. Existing assignments follow
        the label.
      </p>
      {labelRows(lib).map((row) => (
        <LabelRow key={row.id} row={row} />
      ))}
    </div>
  );
}

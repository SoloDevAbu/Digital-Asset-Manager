import { useState } from "react";
import { Folder, Layers, Plus, Heart, Star, X } from "lucide-react";
import { usePick } from "../library/selection";
import { count, size } from "../library/types";
import {
  useOrg,
  selection,
  useRead,
  labelRows,
  useRows,
  assignment,
  type Entry,
} from "./store";
import { Picker } from "./Tree";
type Membership = Entry & { n: number };
type Summary = {
  count: number;
  bytes: number;
  folder: number;
  location: string | null;
  stars: number;
  favorites: number;
  label: number;
  tag: Membership[];
  collection: Membership[];
};

function TagInput() {
  const { edit } = useOrg();
  const [text, type] = useState(""),
    [open, show] = useState(false),
    [index, highlight] = useState(-1),
    [filter, sort] = useState("recent");
  const rows = useRows("tag", text, 0, text ? "suggest" : filter, "", open);
  const list = rows?.items.slice(0, 8) || [];
  async function add(t?: Entry) {
    if (!text.trim() && !t) return;
    const ok = await edit(
      t
        ? assignment("tag", t.id)
        : { action: "assign", kind: "tag", name: text },
    );
    if (ok) {
      type("");
      highlight(-1);
      show(false);
    }
  }
  return (
    <div
      className="tag-entry"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) show(false);
      }}
    >
      <div className="org-line">
        <input
          aria-label="Add tags"
          placeholder="Add tags, separated by commas"
          value={text}
          onFocus={() => show(true)}
          onChange={(e) => {
            type(e.target.value);
            show(true);
            highlight(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              show(false);
              type("");
              e.stopPropagation();
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              highlight(
                Math.max(
                  -1,
                  Math.min(
                    index + (e.key === "ArrowDown" ? 1 : -1),
                    list.length - 1,
                  ),
                ),
              );
            }
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              void add(list[index]);
            }
          }}
        />
        <button aria-label="Apply tags" onClick={() => add()}>
          <Plus size={15} />
        </button>
      </div>
      {open && (
        <div className="tag-suggestions">
          {!text && (
            <div className="org-line">
              {["recent", "frequent"].map((s) => (
                <button
                  key={s}
                  aria-pressed={filter === s}
                  onClick={() => sort(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          {list.map((x, i) => (
            <button
              key={x.id}
              aria-pressed={i === index}
              onClick={() => add(x)}
            >
              <i style={{ background: x.color }} />
              {x.name}
              <small>{count(x.uses)}</small>
            </button>
          ))}
          {text.trim() && <button onClick={() => add()}>Apply “{text}”</button>}
        </div>
      )}
    </div>
  );
}

export function Fields() {
  const org = useOrg(),
    { lib, picks, go, edit } = org;
  const pick = usePick(picks);
  const multi = pick.count > 1;
  const [picker, set] = useState<"folder" | "collection">();
  const s = useRead<Summary>(
    pick.count ? { action: "summary", ...selection(org) } : null,
    multi ? 110 : 0,
  );
  function chips(kind: "tag" | "collection") {
    const entries = s?.[kind] || [];
    return (
      <div className="org-chips">
        {entries.slice(0, 100).map((x) => (
          <span key={x.id} className="org-chip">
            <button
              title={"Browse " + x.name}
              onClick={() => go(kind + ":" + x.id)}
            >
              {x.color && <i style={{ background: x.color }} />}
              {x.name}
              {s && x.n < s.count && (
                <small>
                  {x.n}/{s.count}
                </small>
              )}
            </button>
            {s && x.n < s.count && (
              <button
                title="Add to all selected"
                onClick={() => edit(assignment(kind, x.id))}
              >
                <Plus size={12} />
              </button>
            )}
            <button
              aria-label={"Remove " + x.name}
              onClick={() => edit(assignment(kind, x.id, true))}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        {entries.length > 100 && <small>Showing the first 100</small>}
      </div>
    );
  }
  return (
    <div className="org-fields">
      {multi && (
        <>
          <h2>{count(pick.count)} assets selected</h2>
          <p>{s ? size(s.bytes) + " combined" : "Calculating…"}</p>
          <div className="org-line">
            <button
              aria-label="Favorite selection"
              aria-pressed={
                s?.favorites === pick.count
                  ? true
                  : s?.favorites
                    ? "mixed"
                    : false
              }
              onClick={() =>
                edit({
                  action: "assign",
                  kind: "favorite",
                  value: s?.favorites === pick.count ? 0 : 1,
                })
              }
            >
              <Heart size={16} fill={s?.favorites ? "currentColor" : "none"} />
              {!!s?.favorites && s.favorites !== pick.count ? "Mixed" : ""}
            </button>
            <div className="stars">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  aria-label={n + " stars"}
                  aria-pressed={s?.stars === n}
                  onClick={() =>
                    edit({
                      action: "assign",
                      kind: "rating",
                      value: s?.stars === n ? 0 : n,
                    })
                  }
                >
                  <Star
                    size={16}
                    className={n <= (s?.stars || 0) ? "gold" : ""}
                    fill="currentColor"
                  />
                </button>
              ))}
            </div>
            {s?.stars === -1 && <small>Mixed</small>}
          </div>
        </>
      )}
      <section>
        <h3>Organization</h3>
        <div className="org-line">
          <button
            className="org-link"
            title="Move to folder"
            onClick={() => set(picker === "folder" ? undefined : "folder")}
          >
            <Folder size={15} />
            {s?.folder === -1
              ? "Mixed folders"
              : s?.location || "Move to folder"}
          </button>
          {!!s?.folder && (
            <button
              aria-label="Clear folder"
              onClick={() => edit(assignment("folder", 0))}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          className="org-link"
          onClick={() =>
            set(picker === "collection" ? undefined : "collection")
          }
        >
          <Layers size={15} />
          Add to collection
          <Plus size={13} />
        </button>
        {picker && (
          <Picker
            key={picker}
            kind={picker}
            select={async (x) => {
              if (await edit(assignment(picker, x.id))) set(undefined);
            }}
          />
        )}
        {chips("collection")}
        <div className="asset-labels">
          {labelRows(lib).map((l) => (
            <button
              key={l.id}
              title={l.name}
              aria-label={"Label " + l.name}
              aria-pressed={s?.label === l.id}
              onClick={() => edit(assignment("label", l.id, s?.label === l.id))}
            >
              <i style={{ background: l.color }} />
            </button>
          ))}
          <button
            aria-label="Remove color label"
            onClick={() => edit(assignment("label", 0))}
          >
            <X size={13} />
          </button>
        </div>
        {s?.label === -1 && <small>Mixed labels</small>}
      </section>
      <section>
        <h3>Tags</h3>
        {chips("tag")}
        <TagInput />
      </section>
    </div>
  );
}

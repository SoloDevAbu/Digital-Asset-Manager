import { useState, useRef, useEffect } from "react";
import {
  Folder,
  Camera,
  Star,
  Image,
  Heart,
  Briefcase,
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  MoreHorizontal,
  Layers,
  Tags,
  Check,
  ChevronsUpDown,
  ChevronsDownUp,
  Undo2,
  Redo2,
  ArrowUpLeft,
  Settings2,
  CornerDownRight,
} from "lucide-react";
import { count } from "../library/types";
import { Preview } from "../assets/Preview";
import { Modal } from "../shell/Settings";
import {
  useOrg,
  useRows,
  useRead,
  assignment,
  labelRows,
  type Entry,
  type Kind,
} from "./store";

const options = {
  folder: Folder,
  camera: Camera,
  star: Star,
  image: Image,
  heart: Heart,
  briefcase: Briefcase,
};
const names = {
  folder: "Folders",
  collection: "Collections",
  tag: "Tags",
  label: "Color labels",
};
const palette = [
  "#8473dc",
  "#528beb",
  "#22a686",
  "#e4a44e",
  "#ee794d",
  "#da6096",
  "#88909f",
];
export function Swatches({
  value,
  set,
}: {
  value: string;
  set: (s: string) => void;
}) {
  return (
    <div className="swatches">
      {palette.map((c) => (
        <button
          type="button"
          key={c}
          title={c}
          style={{ background: c }}
          onClick={() => set(c)}
        >
          {value === c && <Check size={14} />}
        </button>
      ))}
      <input
        type="color"
        aria-label="Custom color"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </div>
  );
}

export function Picker({
  kind,
  select,
  omit = [],
}: {
  kind: Kind;
  select: (x: Entry) => void;
  omit?: number[];
}) {
  const [term, set] = useState("");
  const [start, page] = useState(0);
  const rows = useRows(kind, term, start, "flat");
  return (
    <div className="org-picker">
      <input
        aria-label={"Find " + kind}
        placeholder={"Find " + kind + "…"}
        value={term}
        onChange={(e) => {
          set(e.target.value);
          page(0);
        }}
      />
      <div>
        {rows?.items
          .filter((x) => !omit.includes(x.id))
          .map((x) => (
            <button key={x.id} type="button" onClick={() => select(x)}>
              <CornerDownRight size={14} />
              {x.name}
              <small>{count(x.uses)}</small>
            </button>
          ))}
        {rows && !rows.items.length && <p>No results</p>}
      </div>
      <Pager start={start} total={rows?.total || 0} change={page} />
    </div>
  );
}
export function Pager({
  start,
  total,
  change,
}: {
  start: number;
  total: number;
  change: (n: number) => void;
}) {
  return start || total > 96 ? (
    <div className="org-line">
      <button
        type="button"
        disabled={!start}
        onClick={() => change(start - 96)}
      >
        Previous
      </button>
      <small>
        {start + 1}–{Math.min(start + 96, total)} of {count(total)}
      </small>
      <button
        type="button"
        disabled={start + 96 >= total}
        onClick={() => change(start + 96)}
      >
        Next
      </button>
    </div>
  ) : null;
}
function Editor({
  row,
  close,
  child,
}: {
  row: Entry;
  close: () => void;
  child: (parent: number) => void;
}) {
  const { id, kind } = row;
  const { edit, picks, scope, go, cache } = useOrg();
  const [name, set] = useState(row.name),
    [icon, shape] = useState(row.icon || "folder");
  const [description, describe] = useState(row.description || "");
  const [color, tint] = useState(row.color || palette[0]);
  const [cover, choose] = useState(row.cover),
    [preview, show] = useState(row.preview);
  const [mode, open] = useState("edit"),
    [remove, deep] = useState(false),
    [value, destination] = useState(0);
  const focus = picks.read().focus?.asset;
  const save = async (action: string, data: object) => {
    if (await edit({ action, kind, id, ...data })) {
      if (
        action === "delete" &&
        (scope.startsWith(kind + ":") ||
          (kind === "folder" && scope.startsWith("nested:")))
      )
        go("all");
      close();
    }
  };
  const title = (id ? "Edit " : "New ") + kind;
  return (
    <Modal title={mode === "delete" ? "Delete " + kind : title} close={close}>
      {mode === "delete" ? (
        <div className="org-editor">
          <p>
            Deleting “{row.name}” keeps every asset and original file in the
            library. This clears organization undo history.
          </p>
          {kind === "folder" && (
            <label>
              Assets in deleted folders
              <select
                value={value}
                onChange={(e) => destination(+e.target.value)}
              >
                <option value={0}>Remove folder assignment</option>
                {row.parent && <option value={1}>Move to parent folder</option>}
              </select>
            </label>
          )}
          {!!row.children && (
            <label>
              Children
              <select value={+remove} onChange={(e) => deep(!!+e.target.value)}>
                <option value={0}>Keep and promote one level</option>
                <option value={1}>Delete the whole branch</option>
              </select>
            </label>
          )}
          <div className="org-line">
            <button onClick={close}>Cancel</button>
            <button
              className="danger"
              onClick={() => save("delete", { value, remove })}
            >
              Delete {kind}
            </button>
          </div>
        </div>
      ) : mode === "move" ? (
        <div className="org-editor">
          <h3>Move {name} into</h3>
          <button onClick={() => save("move", { parent: null })}>
            <ArrowUpLeft size={16} />
            Top level
          </button>
          <Picker
            kind={kind}
            omit={[id]}
            select={(x) => save("move", { parent: x.id })}
          />
        </div>
      ) : (
        <form
          className="org-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save(id ? "style" : "create", {
              name,
              color,
              icon,
              description,
              cover,
              parent: row.parent,
            });
          }}
        >
          <label>
            Name
            <input
              autoFocus
              required
              maxLength={120}
              value={name}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          {kind === "folder" ? (
            <>
              <div className="org-line">
                {Object.entries(options).map(([k, I]) => (
                  <button
                    type="button"
                    title={k}
                    key={k}
                    aria-pressed={icon === k}
                    onClick={() => shape(k)}
                  >
                    <I size={18} style={{ color }} />
                  </button>
                ))}
              </div>
              <Swatches value={color} set={tint} />
            </>
          ) : (
            <>
              <label>
                Description
                <textarea
                  maxLength={1000}
                  value={description}
                  onChange={(e) => describe(e.target.value)}
                />
              </label>
              <div className="org-line">
                {preview != null && (
                  <Preview cache={cache} source={preview} edge={160} />
                )}
                <button
                  type="button"
                  disabled={focus?.preview == null}
                  onClick={() => {
                    choose(focus?.id);
                    show(focus?.preview);
                  }}
                >
                  Use selected image as cover
                </button>
                {cover && (
                  <button
                    type="button"
                    onClick={() => {
                      choose(null);
                      show(null);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </>
          )}
          {!!id && (
            <div className="org-line">
              <button type="button" onClick={() => child(id)}>
                New child
              </button>
              <button type="button" onClick={() => open("move")}>
                Move…
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => open("delete")}
              >
                Delete…
              </button>
            </div>
          )}
          {!!id && !!picks.read().count && (
            <div className="org-line">
              <button
                type="button"
                onClick={async () => {
                  if (await edit(assignment(kind, id))) close();
                }}
              >
                {kind === "folder" ? "Move" : "Add"} selection here
              </button>
              {kind === "collection" && (
                <button
                  type="button"
                  onClick={async () => {
                    if (await edit(assignment(kind, id, true))) close();
                  }}
                >
                  Remove selection
                </button>
              )}
            </div>
          )}
          <button className="org-primary" disabled={!name.trim()}>
            {id ? "Save changes" : "Create " + kind}
          </button>
        </form>
      )}
    </Modal>
  );
}

function Tree({ kind, manage }: { kind: Kind; manage?: () => void }) {
  const { edit, go, scope, cache, lib } = useOrg();
  const [open, toggle] = useState(true),
    [search, find] = useState<string | null>(null),
    [start, setStart] = useState(0);
  const [editor, show] = useState<Entry>(),
    [rename, inline] = useState<number>();
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, position] = useState(0);
  const isTree = kind === "folder" || kind === "collection";
  const rows = useRows(
    kind,
    search || "",
    start,
    "",
    "",
    open && kind !== "label",
  );
  const labels = labelRows(lib);
  const total = kind === "label" ? labels.length : rows?.total || 0;
  const items = kind === "label" ? labels : rows?.items || [];
  const height = 32;
  const [known, remember] = useState(0);
  useEffect(() => {
    if (rows) {
      remember(rows.total);
      if (start >= rows.total && start) setStart(0);
    }
  }, [rows]);
  const first = Math.max(0, Math.floor(scroll / height) - 3);
  function create(parent?: number) {
    show({
      kind,
      id: 0,
      name: "",
      uses: 0,
      parent,
      color: kind === "folder" ? "#e4a44e" : palette[0],
    });
  }
  const expand = (x: Entry) =>
    void edit({ kind, id: x.id, action: "expand", value: x.expanded ? 0 : 1 });
  const more = (x: Entry) =>
    kind === "tag" || kind === "label" ? manage?.() : show(x);
  const title = names[kind];
  return (
    <section className="org-group">
      <div className="org-head">
        <button aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? <ChevronDown /> : <ChevronRight />}
          {title}
        </button>
        {kind !== "label" && (
          <button
            title={"Search " + title}
            onClick={() => {
              toggle(true);
              find(search === null ? "" : null);
              setStart(0);
              position(0);
              ref.current?.scrollTo(0, 0);
            }}
          >
            <Search />
          </button>
        )}
        {isTree ? (
          <>
            <button
              title={"Expand all " + title}
              onClick={() => edit({ action: "expandAll", kind, value: 1 })}
            >
              <ChevronsUpDown />
            </button>
            <button
              title={"Collapse all " + title}
              onClick={() => edit({ action: "expandAll", kind, value: 0 })}
            >
              <ChevronsDownUp />
            </button>
            <button aria-label={"New " + kind} onClick={() => create()}>
              <Plus />
            </button>
          </>
        ) : (
          <button
            aria-label={kind === "tag" ? "Manage tags" : "Manage labels"}
            onClick={manage}
          >
            {kind === "tag" ? <Tags /> : <Settings2 />}
          </button>
        )}
      </div>
      {open && (
        <>
          {search !== null && (
            <input
              className="org-search"
              aria-label={"Search " + title}
              autoFocus
              placeholder={"Find " + title.toLowerCase()}
              value={search}
              onKeyDown={(e) => {
                if (e.key === "Escape") find(null);
              }}
              onChange={(e) => {
                find(e.target.value);
                position(0);
                ref.current?.scrollTo(0, 0);
                setStart(0);
              }}
            />
          )}
          {!total && (rows || kind === "label") ? (
            <button
              className="tree-empty"
              onClick={() => (manage ? manage() : create())}
            >
              {search ? "No matches" : "+ New " + kind}
            </button>
          ) : null}
          <div
            ref={ref}
            className="tree-scroll"
            onScroll={(e) => {
              const y = e.currentTarget.scrollTop;
              position(y);
              const index = Math.floor(y / height);
              if (index < start || index + 11 >= start + 96)
                setStart(Math.max(0, Math.floor(index / 48) * 48 - 16));
            }}
            style={{
              height: Math.min(
                8 * height,
                (rows || kind === "label" ? total : known) * height,
              ),
            }}
          >
            <div
              style={{
                height: (rows || kind === "label" ? total : known) * height,
                position: "relative",
              }}
            >
              {items.map((x, i) => {
                const index = start + i;
                if (index < first || index > first + 15) return null;
                const { id, name } = x;
                const I =
                  kind === "collection"
                    ? Layers
                    : options[x.icon as keyof typeof options] || Folder;
                const key = kind + ":" + id;
                const selected =
                  scope === key ||
                  (kind === "folder" && scope === "nested:" + id);
                return (
                  <div
                    key={key}
                    className="org-row"
                    data-drop={kind}
                    data-id={id}
                    data-title={name}
                    data-parent={x.parent}
                    data-branch={isTree ? kind : undefined}
                    data-closed={!!x.children && !x.expanded}
                    style={{
                      top: index * height,
                      paddingLeft: Math.min(52, (x.depth || 0) * 13),
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      more(x);
                    }}
                  >
                    {isTree && (
                      <button
                        className="expander"
                        aria-label={
                          (x.expanded ? "Collapse " : "Expand ") + name
                        }
                        style={{
                          visibility: x.children ? "visible" : "hidden",
                        }}
                        onClick={() => expand(x)}
                      >
                        {x.expanded ? <ChevronDown /> : <ChevronRight />}
                      </button>
                    )}
                    {rename === id ? (
                      <input
                        autoFocus
                        defaultValue={name}
                        aria-label={"Rename " + kind}
                        onFocus={(e) => e.target.select()}
                        onBlur={() => inline(undefined)}
                        onKeyDown={async (e) => {
                          if (e.key === "Escape") inline(undefined);
                          if (
                            e.key === "Enter" &&
                            (await edit({
                              action: "rename",
                              kind,
                              id,
                              name: e.currentTarget.value,
                            }))
                          )
                            inline(undefined);
                        }}
                      />
                    ) : (
                      <button
                        className="tree-link"
                        aria-current={selected ? "page" : undefined}
                        title={name}
                        onDoubleClick={() => {
                          if (isTree) inline(id);
                        }}
                        onKeyDown={(e) => {
                          if (isTree && e.key === "F2") inline(id);
                          if (
                            isTree &&
                            ((e.key === "ArrowRight" && !x.expanded) ||
                              (e.key === "ArrowLeft" && x.expanded))
                          )
                            expand(x);
                        }}
                        onClick={(e) => {
                          if (e.detail <= 1)
                            go(x.nested ? "nested:" + id : key);
                        }}
                      >
                        {isTree ? (
                          x.preview != null ? (
                            <Preview
                              cache={cache}
                              source={x.preview}
                              edge={160}
                            />
                          ) : (
                            <I
                              size={15}
                              style={{ color: x.color || "var(--accent)" }}
                              fill={kind === "folder" ? "currentColor" : "none"}
                            />
                          )
                        ) : (
                          <i style={{ background: x.color }} />
                        )}
                        <span>{name}</span>
                        <small>{count(x.uses)}</small>
                      </button>
                    )}
                    {isTree && (
                      <button
                        aria-label={"Options for " + name}
                        className="node-action"
                        onClick={() => more(x)}
                      >
                        <MoreHorizontal />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
      {editor && (
        <Editor
          key={editor.id + ":" + editor.parent}
          row={editor}
          close={() => show(undefined)}
          child={create}
        />
      )}
    </section>
  );
}
export function Trees({
  tags,
  labels,
}: {
  tags: () => void;
  labels: () => void;
}) {
  return (
    <>
      <Tree kind="folder" />
      <Tree kind="collection" />
      <Tree kind="tag" manage={tags} />
      <Tree kind="label" manage={labels} />
      <Ratings />
    </>
  );
}
function Ratings() {
  const { go, scope } = useOrg();
  return (
    <section className="org-group" aria-label="Ratings">
      <div className="org-head">
        <button onClick={() => go("unrated")}>Ratings</button>
      </div>
      <div className="org-line rating-links">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            aria-label={"Browse " + n + " star assets"}
            aria-current={scope === "rating:" + n ? "page" : undefined}
            onClick={() => go("rating:" + n)}
          >
            {n}
            <Star size={12} />
          </button>
        ))}
      </div>
    </section>
  );
}
export function UndoButtons() {
  const { lib, edit } = useOrg();
  return (
    <div className="org-line">
      <button
        title="Undo organization edit"
        disabled={!lib.undo}
        onClick={() => edit({ action: "undo" })}
      >
        <Undo2 size={16} />
      </button>
      <button
        title="Redo organization edit"
        disabled={!lib.redo}
        onClick={() => edit({ action: "redo" })}
      >
        <Redo2 size={16} />
      </button>
    </div>
  );
}
export function Breadcrumbs() {
  const { scope, go, edit } = useOrg();
  const [type, key] = scope.split(":");
  const kind = type === "nested" ? "folder" : type;
  const trail = useRead<Entry[]>(
    ["folder", "collection", "tag", "label"].includes(kind)
      ? { action: "trail", kind, id: +key }
      : null,
  );
  if (!trail?.length) return null;
  const item = trail.at(-1)!;
  return (
    <div className="crumbs">
      <button onClick={() => go("all")}>Library</button>
      {trail.map((x) => (
        <button key={x.id} onClick={() => go(kind + ":" + x.id)}>
          <ChevronRight size={12} />
          {x.name}
        </button>
      ))}
      {kind === "folder" && (
        <label>
          <input
            type="checkbox"
            checked={type === "nested"}
            onChange={async (e) => {
              const checked = e.target.checked;
              if (
                await edit({
                  action: "nested",
                  kind,
                  id: item.id,
                  value: +checked,
                })
              )
                go((checked ? "nested:" : "folder:") + item.id);
            }}
          />
          Include subfolders
        </label>
      )}
      {item.description && <span>{item.description}</span>}
    </div>
  );
}

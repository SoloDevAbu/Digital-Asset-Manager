const AIPanel = lazy(() => import("../ai/Panel"));
import { Lru } from "../library/resources";
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Heart,
  MousePointer2,
  Star,
  X,
  Copy,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  Pencil,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  RefreshCw,
  Settings2,
} from "lucide-react";
import {
  date,
  size,
  type Asset,
  type Detail,
  type Update,
} from "../library/types";
import type { Thumbs } from "../library/resources";
import { Icon } from "../shell/controls";
import { Fields } from "../organization/Fields";
import { selection, useRead, useOrg } from "../organization/store";
import { Preview } from "./Preview";
import { Editor, Markers } from "./PropertyEditor";
import {
  labels,
  notes,
  annotation,
  change,
  useDraft,
  type Draft,
  type Mark,
  type Properties,
  type Definition,
} from "./properties";
import { useTechnical } from "./technical";
import "./inspector.css";

type Snapshot = [Detail, Properties];
// Cache only immutable catalog responses, never extraction or image bytes.
// Thumbs ownership ties the lifetime to the active library and cache reset.
const snapshots = new WeakMap<Thumbs, Lru<string, Snapshot>>();
function reports(cache: Thumbs) {
  let entries = snapshots.get(cache);
  if (!entries) {
    entries = new Lru<string, Snapshot>(1 << 20, (v) =>
      Math.max(65536, JSON.stringify(v).length * 2),
    );
    snapshots.set(cache, entries);
    cache.onDispose(() => entries?.clear());
  }
  return entries;
}
function preference(title: string, initial = true) {
  return (
    (localStorage.getItem("inspector." + title) ?? String(initial)) === "true"
  );
}
import { PalettePanel } from "../colors/PalettePanel";
const FontInfo = lazy(() => import("../fonts/FontInfo"));
function Section({
  title,
  initial = true,
  mounted = false,
  children,
  onToggle,
}: {
  title: string;
  initial?: boolean;
  mounted?: boolean;
  children: ReactNode;
  onToggle?: (open: boolean) => void;
}) {
  const [open, toggle] = useState(() => preference(title, initial));
  return (
    <details
      className="meta-section"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (open !== next) {
          toggle(next);
          localStorage.setItem("inspector." + title, String(next));
          onToggle?.(next);
        }
      }}
    >
      <summary>
        <ChevronDown size={14} />
        {title}
      </summary>
      {(open || mounted) && children}
    </details>
  );
}
type Props = {
  asset?: Asset;
  multiple?: boolean;
  session: number;
  cache: Thumbs;
  close: () => void;
  update: Update;
  revision: number;
  manage: (action: string) => void;
};
export function Inspector(props: Props) {
  const org = useOrg();
  const target = props.multiple
    ? JSON.stringify(selection(org))
    : String(props.asset?.id);
  return <Panel key={target} target={target} {...props} />;
}
function Panel({
  target,
  asset,
  multiple,
  session,
  cache,
  close,
  update,
  revision,
  manage,
}: Props & { target: string }) {
  const { edit, fail, picks, pages, lib } = useOrg();
  const selected = !!asset || multiple;
  const single = multiple ? undefined : asset;
  const draft = useDraft();
  const editing = draft?.target === target;
  const version = [session, lib.revision, revision, single?.id].join("/");
  const [response, set] = useState<Snapshot | undefined>(() =>
    single ? reports(cache).get(version) : undefined,
  );
  const data = response?.[0];
  const [error, problem] = useState("");
  const [status, notify] = useState("");
  const [config, configure] = useState(false);
  const [remove, confirm] = useState("");
  const [summary, request] = useState(false);
  const range = useRead<Properties>(
    multiple ? { action: "properties", ...selection({ picks, pages }) } : null,
    110,
  );
  const properties = multiple ? range : response?.[1];
  const technical = useTechnical(session, cache, single);
  const technicalTitle = "Technical metadata";
  useLayoutEffect(() => {
    if (!single) return;
    let live = true;
    const previous = reports(cache).get(version);
    if (previous) {
      set(previous);
      return;
    }
    void invoke<Snapshot>("detail", { session, id: single.id })
      .then((v) => {
        if (live) {
          reports(cache).set(version, v);
          problem("");
          set(v);
        }
      })
      .catch((e) => {
        if (live) problem(String(e));
      });
    return () => {
      live = false;
    };
  }, [version, cache]);
  useEffect(() => {
    if (data?.digest && preference(technicalTitle, false) && !technical.report)
      technical.load();
  }, [data?.digest]);
  useEffect(() => {
    if (!draft) return;
    const unlisten = listen("pending-edit", () =>
      fail("Save or cancel your inspector edit before closing."),
    ).catch(() => () => {});
    return () => {
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [!!draft]);
  const membership = properties?.membership;
  const values = properties?.values || {};
  const name = values.name || single?.name || "";
  const list = notes(values.notes);
  const marks = list.map((n) => n.mark).filter((m): m is Mark => !!m);
  const defs = properties?.fields || [];
  const editable = selected && !asset?.trashed;
  const general: Record<string, string> =
    single && data
      ? {
          Format: single.format,
          Dimensions: single.width
            ? single.width + " × " + single.height + " px"
            : "—",
          ...(single.height
            ? {
                "Aspect ratio":
                  (single.width / single.height).toFixed(2) + " ∶ 1",
              }
            : {}),
          "File size":
            single.bytes < 1024 ? single.bytes + " B" : size(single.bytes),
          Created: data.created ? date(data.created) : "Unavailable",
          Modified: data.modified ? date(data.modified) : "Unavailable",
          ...(data.added ? { Added: date(data.added) } : {}),
        }
      : {};
  const storage: Record<string, string> =
    data && single
      ? {
          "Original filename": values.original || single.name,
          "Asset ID": String(single.id),
          ...(data.mime ? { "MIME type": data.mime } : {}),
          Processing: data.status || "—",
          Thumbnail:
            single.preview === null
              ? "Icon"
              : data.cached
                ? "Cached"
                : "On demand",
        }
      : {};
  const embedded = technical.report?.values || {};
  async function copy(text: string) {
    try {
      await invoke("copy_text", { session, text });
      notify("Copied");
    } catch {
      fail("Unable to copy to clipboard.");
    }
  }
  function copyAll() {
    const lines = (obj: Record<string, string>) =>
      Object.entries(obj).map(([k, v]) => k + ": " + v);
    void copy(
      [
        name,
        ...lines(general),
        "Rating: " + data?.stars,
        "Favorite: " + (single?.favorite ? "Yes" : "No"),
        "Tags: " + data?.tags?.join(", "),
        membership?.location && "Folder: " + membership.location,
        membership?.collection.length
          ? "Collections: " +
            membership.collection.map((c) => c.name).join(", ")
          : "",
        membership?.label
          ? "Label: " +
            (lib.labels?.find((l) => l[0] === membership.label)?.[1] ||
              membership.label)
          : "",
        ...Object.entries(labels)
          .filter(([k]) => values[k])
          .map(([k, v]) => v + ": " + values[k]),
        ...list.map(
          (n) =>
            annotation(n.mark) +
            " · " +
            date(n.created) +
            " — " +
            n.text +
            (n.mark ? " " + JSON.stringify(n.mark) : ""),
        ),
        ...defs
          .filter((f) => values["c" + f.id])
          .map((f) => f.name + ": " + values["c" + f.id]),
        "Embedded",
        ...lines(embedded),
        "Storage",
        ...lines(storage),
        data?.path,
        data?.digest,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  useEffect(() => {
    if (summary && (technical.report || technical.error)) {
      request(false);
      copyAll();
    }
  }, [technical.report, technical.error, summary]);
  function rows(info: Record<string, string>) {
    return (
      <dl>
        {Object.entries(info).map(([key, v]) => (
          <Fragment key={key}>
            <dt>{key}</dt>
            <dd>
              <button
                title={"Copy " + key}
                aria-label={"Copy " + key}
                onClick={() => copy(v)}
              >
                {v}
                <Copy size={12} />
              </button>
            </dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  function begin(
    key: string,
    label: string,
    text: string,
    extras: Partial<Draft> = {},
  ) {
    if (draft) {
      fail("Finish the pending edit first.");
      return;
    }
    notify("");
    fail("");
    change({
      session,
      target,
      title: single ? name : picks.read().count + " selected assets",
      selection: selection({ pages, picks }),
      asset: single,
      key,
      label,
      text,
      ...extras,
    });
  }
  const editor = draft && (
    <Editor d={draft} saved={() => notify("Saved locally")} />
  );
  function line(key: string, field?: Definition) {
    const label = field?.name || labels[key],
      value = values[key];
    if (editing && draft.key === key)
      return <Fragment key={key}>{editor}</Fragment>;
    return (
      <div key={key} className="meta-line">
        <button
          aria-label={"Edit " + label}
          disabled={!editable}
          onClick={() => begin(key, label, value || "", { field })}
        >
          <span>{label}</span>
          <strong className={!value ? "meta-blank" : ""}>
            {value === null
              ? "Mixed values"
              : value?.replaceAll(
                  "\n",
                  field?.kind === "multi" ? ", " : "\n",
                ) || (editable ? "Add " + label.toLowerCase() + "…" : "—")}
          </strong>
        </button>
        {value && (
          <Icon
            label={"Copy " + label}
            icon={Copy}
            onClick={() => copy(value)}
          />
        )}
      </div>
    );
  }
  function setup(
    f: Definition = {
      id: 0,
      name: "",
      kind: "text",
      options: [],
      hidden: false,
    },
  ) {
    begin("field", "Field name", f.name, {
      field: f,
      options: f.options.join("\n"),
    });
  }
  const busy = technical.busy;
  return (
    <>
      <div className="inspector-title">
        Inspector
        <span role="status">{status}</span>
        {single && properties && data && (
          <Icon
            icon={Copy}
            label="Copy metadata summary"
            onClick={() => {
              if (data.digest && !technical.report) {
                request(true);
                if (!busy) technical.load();
              } else copyAll();
            }}
          />
        )}
        <Icon icon={X} label="Close inspector" onClick={close} />
      </div>
      <div className="details" data-loaded={properties ? target : undefined}>
        {draft && !editing && (
          <div className="meta-pending">
            <strong>Pending edit · {draft.title}</strong>
            {editor}
          </div>
        )}
        {!selected ? (
          <div className="empty">
            <MousePointer2 />
            <p>Select an asset to see its details.</p>
          </div>
        ) : (
          <>
            {single && (
              <>
                {/^(TTF|OTF|WOFF2?)$/.test(single.format) && (
                  <Section title="Typography">
                    <Suspense fallback={null}>
                      <FontInfo
                        key={single.id}
                        id={single.id}
                        format={single.format}
                        trashed={single.trashed}
                      />
                    </Suspense>
                  </Section>
                )}
                <Section title="Asset preview">
                  <div
                    className="photo"
                    style={
                      single.width && marks.length
                        ? { aspectRatio: single.width + "/" + single.height }
                        : undefined
                    }
                  >
                    <Preview
                      cache={cache}
                      source={single.preview}
                      format={single.format}
                      edge={single.preview && single.preview < 0 ? 512 : 320}
                      priority={3}
                    />
                    <Markers marks={marks} />
                  </div>
                  <div className="filename">
                    <h2>{name}</h2>
                    {editable && properties && (
                      <Icon
                        icon={Pencil}
                        label="Edit display name"
                        onClick={() => begin("name", "Display name", name)}
                      />
                    )}
                    <Icon
                      icon={Heart}
                      label="Favorite"
                      aria-pressed={single.favorite}
                      onClick={() =>
                        update(single.id, { favorite: !single.favorite })
                      }
                    />
                  </div>
                  {editing && draft.key === "name" && editor}
                  {data && (
                    <div className="stars">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          aria-label={n + " stars"}
                          title={
                            data.stars === n ? "Clear rating" : "Rate " + n
                          }
                          aria-pressed={n === data.stars}
                          onClick={() =>
                            update(single.id, {
                              stars: data.stars === n ? 0 : n,
                            })
                          }
                        >
                          <Star
                            size={16}
                            fill="currentColor"
                            className={n <= data.stars ? "gold" : ""}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </Section>
                {error && <p role="alert">{error}</p>}
                {data && (
                  <>
                    {single &&
                      !single.trashed &&
                      (data.mime?.startsWith("image/") ||
                        single.format === "PDF") && (
                        <Section initial={false} title="Local AI">
                          <Suspense>
                            <AIPanel
                              key={session + "/" + single.id}
                              id={single.id}
                              image={single.format !== "PDF"}
                            />
                          </Suspense>
                        </Section>
                      )}
                    <Section title="General information">
                      {rows(general)}
                    </Section>
                    {single &&
                      (data.mime?.startsWith("image/") || single.width > 0) && (
                        <Section title="Color palette" initial={false}>
                          <PalettePanel
                            key={session + "/" + single.id}
                            session={session}
                            id={single.id}
                          />
                        </Section>
                      )}
                  </>
                )}
              </>
            )}
            {editable && (
              <Section title="Organization">
                <Fields summary={membership} />
              </Section>
            )}
            {properties && (
              <>
                <Section title="Description and notes">
                  {line("description")}
                  {single && (
                    <>
                      {list.map((n, i) => (
                        <article className="asset-note" key={i}>
                          <b>{annotation(n.mark)}</b>
                          <p>{n.text}</p>
                          <small>
                            Created{" "}
                            {new Date(n.created * 1000).toLocaleString()} ·
                            Edited{" "}
                            {new Date(n.modified * 1000).toLocaleString()}
                          </small>
                          <div className="meta-actions">
                            <Icon
                              icon={Copy}
                              label="Copy note"
                              onClick={() => copy(n.text)}
                            />
                            {editable && (
                              <>
                                <button
                                  onClick={() =>
                                    begin("notes", "Note text", n.text, {
                                      mark: n.mark,
                                      index: i + 1,
                                      before: n,
                                    })
                                  }
                                >
                                  Edit note
                                </button>
                                <button
                                  onClick={() =>
                                    void edit({
                                      action: "property",
                                      name: "notes",
                                      id: i + 1,
                                      data: { before: n },
                                      remove: true,
                                      ids: [single.id],
                                    })
                                  }
                                >
                                  Delete note
                                </button>
                              </>
                            )}
                          </div>
                        </article>
                      ))}
                      {editing && draft.key === "notes"
                        ? editor
                        : editable && (
                            <button
                              className="meta-add"
                              onClick={() => begin("notes", "Note text", "")}
                            >
                              <Plus size={14} />
                              Add note
                            </button>
                          )}
                    </>
                  )}
                </Section>
                <Section title="Source and licensing" initial={false}>
                  {[
                    "source",
                    "author",
                    "copyright",
                    "license",
                    "licenseUrl",
                    "attribution",
                    "restrictions",
                    "project",
                  ].map((k) => line(k))}
                </Section>
                {single && (
                  <Section
                    title={technicalTitle}
                    initial={false}
                    onToggle={(open) => {
                      if (open && !technical.report && !busy) technical.load();
                      if (!open && busy && !summary) technical.cancel();
                    }}
                  >
                    <p>Embedded · Read only</p>
                    {busy ? (
                      <p role="status">Reading metadata…</p>
                    ) : Object.keys(embedded).length ? (
                      rows(embedded)
                    ) : (
                      <p>{technical.error || "No supported metadata found."}</p>
                    )}
                    <div className="meta-actions">
                      {busy ? (
                        <button
                          onClick={() => {
                            technical.cancel();
                            request(false);
                          }}
                        >
                          Cancel request
                        </button>
                      ) : (
                        <button onClick={() => technical.load(true)}>
                          <RefreshCw size={12} />
                          Refresh
                        </button>
                      )}
                      {technical.report?.location && (
                        <button
                          onClick={() =>
                            technical.load(false, !technical.location)
                          }
                        >
                          {technical.location
                            ? "Hide location"
                            : "Show location"}
                        </button>
                      )}
                    </div>
                  </Section>
                )}
                <Section title="Custom fields">
                  {defs
                    .filter((f) => !f.hidden)
                    .map((f) => line("c" + f.id, f))}
                  {editable && (
                    <>
                      <div className="meta-actions">
                        <button onClick={() => setup()}>
                          <Plus size={13} />
                          New field
                        </button>
                        {!!defs.length && (
                          <button onClick={() => configure(!config)}>
                            <Settings2 size={13} />
                            {config ? "Done" : "Manage fields"}
                          </button>
                        )}
                      </div>
                      {editing && draft.key === "field" && editor}
                      {config &&
                        defs.map((f, i) => (
                          <div className="meta-config" key={f.id}>
                            <b>
                              {f.name}
                              {f.hidden ? " · Hidden" : ""}
                            </b>
                            <div className="meta-actions">
                              <Icon
                                icon={Pencil}
                                label={"Configure " + f.name}
                                onClick={() => setup(f)}
                              />
                              {[ArrowUp, ArrowDown].map(
                                (icon, j) =>
                                  ((j === 0 && i > 0) ||
                                    (j === 1 && i < defs.length - 1)) && (
                                    <Icon
                                      key={j}
                                      icon={icon}
                                      label={
                                        "Move " + f.name + (j ? " down" : " up")
                                      }
                                      onClick={() =>
                                        edit({
                                          action: "field",
                                          id: f.id,
                                          value: j ? 1 : -1,
                                        })
                                      }
                                    />
                                  ),
                              )}
                              <Icon
                                icon={Trash2}
                                label={"Delete " + f.name}
                                onClick={() => confirm(String(f.id))}
                              />
                            </div>
                            {remove === String(f.id) && (
                              <>
                                <p>
                                  Delete “{f.name}”, all its values and their
                                  undo history across this library? This cannot
                                  be undone.
                                </p>
                                <div className="meta-actions">
                                  <button onClick={() => confirm("")}>
                                    Cancel
                                  </button>
                                  <button
                                    onClick={() =>
                                      edit({
                                        action: "field",
                                        id: f.id,
                                        remove: true,
                                        data: "delete",
                                      })
                                    }
                                  >
                                    Delete permanently
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        ))}
                    </>
                  )}
                </Section>
              </>
            )}
            {single && data && (
              <Section
                title="Storage and file identity"
                initial={false}
                mounted={!!data.digest}
              >
                {rows(storage)}
                {data.digest && (
                  <div className="identity">
                    <p>{data.path}</p>
                    <code>{data.digest}</code>
                    <div className="meta-actions">
                      <button onClick={() => copy(data.digest!)}>
                        Copy SHA-256
                      </button>
                      <button onClick={() => manage("path")}>
                        Copy file path
                      </button>
                      <button onClick={() => manage("reveal")}>
                        <FolderOpen size={13} />
                        Reveal file
                      </button>
                      <button onClick={() => manage("open")}>
                        <ExternalLink size={13} />
                        Open externally
                      </button>
                    </div>
                  </div>
                )}
              </Section>
            )}
          </>
        )}
      </div>
    </>
  );
}

import { Lru, tracePage } from "../library/resources";
import { presets } from "../colors/palette";
import {
  useSyncExternalStore,
  useLayoutEffect,
  useEffect,
  useState,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import {
  Bookmark,
  Clock3,
  CornerDownLeft,
  Globe,
  Search,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { Icon } from "../shell/controls";
import { modifier } from "../shell/shortcuts";
import { count } from "../library/types";
import { useFinder } from "./store";
import {
  choices,
  describe,
  fields,
  quote,
  token,
  type Field,
  type Suggestions,
  type Summary,
} from "./model";

type Entry = {
  label: string;
  hint: string;
  value?: string;
  item?: Summary;
  history?: boolean;
  complete?: boolean;
};
export function SearchBox({
  input,
}: {
  input: RefObject<HTMLInputElement | null>;
}) {
  const {
    options,
    execute,
    lib,
    call,
    run,
    write,
    version,
    recent,
    open,
    prefs,
  } = useFinder();
  const [text, type] = useState(options.text);
  const [composing, compose] = useState(false);
  // A debounced navigation may commit after a newer keystroke. Consume its
  // acknowledgement once. History and external filter changes still sync.
  const submitted = useRef(new WeakSet<typeof options>());
  useLayoutEffect(() => {
    if (submitted.current.delete(options)) return;
    type((old) => (old.trim() === options.text ? old : options.text));
  }, [options, lib?.session]);
  useLayoutEffect(() => {
    if (composing || text.trim() === options.text) return;
    const timer = setTimeout(
      () => {
        tracePage("debounced");
        const query = execute(text);
        if (query) submitted.current.add(query);
      },
      text ? prefs.delay : 0,
    );
    return () => clearTimeout(timer);
  }, [text, composing, execute, options, prefs.delay]);
  const [show, toggle] = useState(false);
  const [index, point] = useState(-1);
  // Repeat/backspace results are valid only for this catalog and history
  // generation. Charge for the response as well as limiting prefix count.
  const suggestions = useMemo(
    () =>
      new Lru<string, Suggestions>(128 * 1024, (v) =>
        Math.max(16 * 1024, JSON.stringify(v).length * 2),
      ),
    [lib?.session, lib?.revision, version, recent, prefs.limit],
  );
  const [answer, set] = useState<{
    owner: typeof suggestions;
    text: string;
    value: Suggestions;
  }>();
  const data = show
    ? (suggestions.peek(text) ??
      (answer?.owner === suggestions && answer.text === text
        ? answer.value
        : undefined))
    : undefined;
  const root = useRef<HTMLDivElement>(null);
  const { partial, kind, before } = token(text);
  useLayoutEffect(() => {
    if (!lib || !show || suggestions.get(text)) return;
    let live = true;
    const delay = setTimeout(
      () =>
        call<Suggestions>("suggest", {
          text: partial,
          kind,
          name: text,
          limit: prefs.limit,
        })
          .then((v) => {
            if (!live) return;
            suggestions.set(text, v);
            set({ owner: suggestions, text, value: v });
          })
          .catch(() => {}),
      3,
    );
    return () => {
      live = false;
      clearTimeout(delay);
    };
  }, [text, show, suggestions]);
  useEffect(() => {
    if (!show) return;
    function close(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) toggle(false);
    }
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [show]);
  useEffect(() => {
    if (index >= 0)
      document
        .getElementById("suggest-" + index)
        ?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const entries: Entry[] = [];
  const prefix = partial.toLowerCase();
  const add = (label: string, field: string) =>
    entries.push({
      label,
      hint: fields[field as Field],
      value: before + field + ":" + quote(label) + " ",
      complete: true,
    });
  if (show) {
    for (const item of data?.saved ?? [])
      entries.push({ label: item.name, hint: "Saved", item });
    for (const [label] of data?.frequent ?? [])
      if (label.startsWith(text))
        entries.push({ label, hint: "Frequent", history: true, value: label });
    for (const [label] of data?.history ?? [])
      if (!entries.some((e) => e.value === label))
        entries.push({ label, hint: "Recent", history: true, value: label });
    const values: Partial<Record<Field, string[]>> = {
      ...choices,
      color: presets,
      dominant: presets,
      ext: lib?.formats,
      label: lib?.labels?.map((l) => l[1]),
      rating: ["5", "4", "3", "2", "1", "0"],
      added: ["today", "yesterday", "7d", "30d"],
      created: ["today", "yesterday", "7d", "30d"],
      modified: ["today", "yesterday", "7d", "30d"],
    };
    for (const v of (Object.hasOwn(values, kind)
      ? values[kind as Field]!
      : []) ?? [])
      if (v.toLowerCase().startsWith(prefix)) add(v, kind);
    if (!kind && prefix)
      for (const field of Object.keys(fields))
        if (field.startsWith(prefix))
          entries.push({
            label: field + ":",
            hint: fields[field as Field],
            value: before + field + ":",
          });
    for (const [f, , label] of data?.options ?? []) add(label, kind || f);
    if (!kind && !prefix)
      for (const f of [
        "tag",
        "type",
        "ext",
        "rating",
        "added",
        "folder",
        "collection",
        "label",
        "favorite",
      ] as Field[])
        entries.push({
          label: f + ":",
          hint: fields[f],
          value: before + f + ":",
        });
  }
  function accept(e?: Entry) {
    point(-1);
    set(undefined);
    if (e?.item) void run(e.item);
    else if (e && !e.history && !e.complete) {
      type(e.value!);
      input.current?.focus();
      return;
    } else {
      type(e?.value ?? text);
      execute(e?.value ?? text, true);
    }
    toggle(false);
  }
  return (
    <div
      className="search"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) toggle(false);
      }}
    >
      <Search size={16} />
      <input
        ref={input}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={show}
        aria-controls="suggestions"
        aria-activedescendant={
          show && index >= 0 ? "suggest-" + index : undefined
        }
        aria-label="Search assets"
        placeholder="Search assets…"
        disabled={!lib}
        maxLength={512}
        value={text}
        onCompositionStart={() => compose(true)}
        onCompositionEnd={() => compose(false)}
        onFocus={() => {
          toggle(true);
          point(-1);
          set(undefined);
        }}
        onClick={() => toggle(true)}
        onChange={(e) => {
          type(e.target.value);
          point(-1);
          toggle(document.activeElement === input.current);
          set(undefined);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (!show || index < 0) {
              type("");
              execute("");
              input.current?.blur();
            }
            toggle(false);
            point(-1);
          }
          if (e.key === "Enter") {
            e.preventDefault();
            accept(show ? entries[index] : undefined);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            toggle(true);
            if (entries.length)
              point(
                index < 0
                  ? e.key === "ArrowDown"
                    ? 0
                    : entries.length - 1
                  : (index +
                      (e.key === "ArrowDown" ? 1 : -1) +
                      entries.length) %
                      entries.length,
              );
          }
        }}
      />
      {text ? (
        <Icon
          icon={X}
          label="Clear search"
          onClick={() => {
            type("");
            execute("");
            toggle(false);
          }}
        />
      ) : (
        <kbd>{modifier} F</kbd>
      )}
      {show && lib && (
        <div className="suggestions">
          <div className="finder-head">
            <span>Search this library</span>
            <Icon
              icon={Settings2}
              label="Search preferences"
              onClick={() => {
                toggle(false);
                open("preferences");
              }}
            />
          </div>
          <div role="listbox" id="suggestions" aria-label="Search suggestions">
            {entries.map((e, i) => (
              <div className="suggest" key={i}>
                <button
                  type="button"
                  role="option"
                  id={"suggest-" + i}
                  aria-selected={index === i}
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => accept(e)}
                >
                  {e.history ? <Clock3 /> : e.item ? <Bookmark /> : <Search />}
                  <span>{e.label}</span>
                  <small>{e.hint}</small>
                </button>
                {e.history && (
                  <Icon
                    icon={X}
                    label={"Forget " + e.label}
                    onClick={() => {
                      point(-1);
                      void write("forget", { text: e.label });
                    }}
                  />
                )}
              </div>
            ))}
            {!entries.length && (
              <div className="finder-head">
                <CornerDownLeft /> Enter to search · Use quotes for a phrase
              </div>
            )}
          </div>
          <div className="finder-foot">
            <button
              onClick={() => {
                toggle(false);
                open("filters");
              }}
            >
              Advanced filters
            </button>
            <span>{modifier} Shift F</span>
          </div>
        </div>
      )}
    </div>
  );
}
export function Chips({
  pages,
}: {
  pages: import("../library/resources").Pages;
}) {
  const total = useSyncExternalStore(pages.subscribeCount, pages.readCount);
  const {
    options: q,
    go,
    open,
    filter,
    create,
    navigate,
    active,
  } = useFinder();
  if (!q.rules && !q.text && !q.format) return null;
  const flatten = q.rules?.field === "all" && !q.rules.exclude;
  const parts = flatten ? q.rules?.children : q.rules ? [q.rules] : [];
  return (
    <div className="discovery-bar">
      <strong>
        {total === undefined
          ? "Searching…"
          : count(total) + (total === 1 ? " result" : " results")}
      </strong>
      <div className="chips">
        {q.scope !== "all" && (
          <button onClick={() => navigate({ options: { ...q, scope: "all" } })}>
            <Globe />
            Entire library
          </button>
        )}
        {q.format && (
          <button onClick={() => filter({ format: "" })}>
            {q.format}
            <X />
          </button>
        )}
        {parts?.map((r, i) => (
          <button
            title={"Remove · " + describe(r)}
            key={i}
            onClick={() =>
              filter({
                rules:
                  parts.length > 1
                    ? { ...q.rules!, children: parts.filter((_, j) => j !== i) }
                    : undefined,
              })
            }
          >
            {r.value?.match(/^#[0-9A-F]{6}/i) && (
              <i
                className="pig-dot"
                style={{ background: r.value.slice(0, 7) }}
              />
            )}
            <span>{describe(r)}</span>
            <X />
          </button>
        ))}
        {q.text && (
          <button onClick={() => open("filters")} title="Refine search">
            <span>{q.text}</span>
          </button>
        )}
      </div>
      {q.text && (
        <button
          aria-pressed={!!q.relevance}
          title="Rank best matches first when ungrouped"
          onClick={() => filter({ relevance: !q.relevance })}
        >
          Best match
        </button>
      )}
      <Icon
        icon={Bookmark}
        label="Save search"
        onClick={() => create("saved", true)}
      />
      <Icon
        icon={Sparkles}
        label="Create smart folder from search"
        onClick={() => create("smart", true)}
      />
      <button onClick={() => go(active ? "all" : q.scope)}>Clear all</button>
    </div>
  );
}

import { invoke } from "@tauri-apps/api/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { defaultQuery, type Library, type Query } from "../library/types";
import {
  group,
  timed,
  type Definition,
  type Rule,
  type Summary,
} from "./model";

type Screen = Definition | "preferences" | "filters" | null;
type Location = { options: Query; active?: Summary };
const initial: Location = { options: defaultQuery };
const defaults = { limit: 20, delay: 20, fuzzy: false };
export function useSearch(
  lib: Library | null,
  clearSelection: () => void,
  fail: (e: string) => void,
) {
  const session = lib?.session;
  const [history, move] = useState({ list: [initial], index: 0 });
  const { options, active } = history.list[history.index];

  const [screen, open] = useState<Screen>(null);
  const [version, refresh] = useState(0);
  const [recent, remembered] = useState(0);
  const [mapped, mapReads] = useState(false);
  const [prefs, set] = useState(() => {
    try {
      return {
        ...defaults,
        ...JSON.parse(localStorage.getItem("discovery") || "{}"),
      } as typeof defaults;
    } catch {
      return defaults;
    }
  });
  const key = useRef(0);
  const savedScroll = useRef(new Map<Query, number>());
  const call = useCallback(
    <T>(action: string, data: object = {}) =>
      invoke<T>("discover", { session, request: { ...data, action } }),
    [session],
  );
  const reset = () => {
    mapReads(false);
    move({ list: [initial], index: 0 });
    open(null);
    key.current++;
    savedScroll.current.clear();
  };
  const navigate = useCallback(
    (target: Location, index?: number, replace = false) => {
      key.current++;
      const scroll = document.querySelector(".grid-scroll")?.scrollTop;
      if (scroll !== undefined) {
        const cache = savedScroll.current;
        cache.set(options, scroll);
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
      }
      clearSelection();
      move((h) => {
        if (index !== undefined) return { ...h, index };
        if (replace)
          return {
            ...h,
            list: h.list.map((l, i) => (i === h.index ? target : l)),
          };
        const list = [...h.list.slice(0, h.index + 1), target].slice(-80);
        return { list, index: list.length - 1 };
      });
    },
    [options, clearSelection],
  );
  function go(scope: string, index?: number) {
    navigate(
      index === undefined
        ? { options: { ...defaultQuery, scope } }
        : history.list[index],
      index,
    );
  }
  function filter(patch: Partial<Query>) {
    navigate({
      options: { ...options, ...patch },
      active: "rules" in patch ? undefined : active,
    });
  }
  const lastInput = useRef(0);
  const execute = useCallback(
    (value: string, explicit = false) => {
      const next = value.trim();
      let submitted: Query | undefined;
      if (options.text !== next) {
        const now = Date.now();
        const replace =
          !!next && !!options.text && now - lastInput.current < 900;
        submitted = { ...options, text: next, relevance: true };
        navigate({ options: submitted, active }, undefined, replace);

        lastInput.current = explicit ? 0 : now;
      } else if (explicit) lastInput.current = 0;
      if (explicit && next && prefs.limit)
        void call("remember", { text: next, limit: prefs.limit })
          .then(() => remembered((v) => v + 1))
          .catch(() => {});
      return submitted;
    },
    [options, active, navigate, call, prefs.limit],
  );
  const run = async (item: Summary, edit = false) => {
    const generation = ++key.current;
    try {
      const def = await call<Definition>("get", { id: item.id });
      if (generation !== key.current) return;
      if (edit) open(def);
      else
        navigate({
          options: { ...defaultQuery, rules: def.rule },
          active: item,
        });
    } catch (e) {
      fail(String(e));
    }
  };
  // Re-resolve stored references after merges and deletion. An obsolete
  // response must never navigate away from a newer query.
  useEffect(() => {
    if (!active) return;
    let live = true;
    call<Definition>("get", { id: active.id })
      .then((def) => {
        if (!live) return;
        if (
          JSON.stringify(def.rule) !== JSON.stringify(options.rules) ||
          active.name !== def.name
        )
          navigate(
            { options: { ...options, rules: def.rule }, active: def },
            undefined,
            true,
          );
      })
      .catch(() => {
        if (live) go("all");
      });
    return () => {
      live = false;
    };
  }, [active, version, lib?.revision, options]);
  async function create(kind: Summary["kind"], convert = false) {
    const generation = ++key.current;
    try {
      const rule = convert
        ? await call<Rule>("parse", { query: options })
        : group();
      if (generation === key.current)
        open({
          kind,
          rule,
          name: "",
          id: 0,
          category: "",
          icon: kind === "smart" ? "spark" : "bookmark",
          color: "#8371e6",
        });
    } catch (e) {
      fail(String(e));
    }
  }
  function configure(patch: Partial<typeof defaults>) {
    if ("fuzzy" in patch) clearSelection();
    const value = { ...prefs, ...patch };
    set(value);
    try {
      localStorage.setItem("discovery", JSON.stringify(value));
    } catch {
      fail("Unable to persist search preferences on this device.");
    }
    if ("limit" in patch) void write("trim", { limit: value.limit });
  }
  async function write(action: string, data: object) {
    try {
      await call(action, data);
      if (["forget", "trim"].includes(action)) remembered((v) => v + 1);
      else refresh((v) => v + 1);
      return true;
    } catch (e) {
      fail(String(e));
      return false;
    }
  }
  const relative =
    timed(options.rules) ||
    /(?:added|created|modified):[<>=]*(?:today|yesterday|\d+d)/i.test(
      options.text,
    );
  useEffect(() => {
    if (!relative) return;
    const timer = setTimeout(
      () =>
        navigate(
          { options: { ...options, tick: Date.now() }, active },
          undefined,
          true,
        ),
      60025 - (Date.now() % 60000),
    );
    return () => clearTimeout(timer);
  }, [options, relative, navigate, active]);
  return {
    options,
    active,
    history,
    go,
    navigate,
    filter,
    execute,
    screen,
    open,
    version,
    recent,
    mapped,
    mapReads,
    prefs,
    configure,
    call,
    write,
    run,
    create,
    reset,
    scroll: savedScroll.current.get(options) ?? 0,
    lib,
  };
}
export const Discovery = createContext<ReturnType<typeof useSearch> | null>(
  null,
);
export function useFinder() {
  return useContext(Discovery)!;
}

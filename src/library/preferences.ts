import { useCallback, useEffect, useState, useRef } from "react";
import {
  columns,
  type Column,
  type Mode,
  type Order,
  type Group,
} from "./types";
export const viewDefaults = {
  mode: "Grid" as Mode,
  zoom: 180,
  strip: 84,
  row: 52,
  gap: 16,
  compact: false,
  names: true,
  meta: true,
  badges: true,
  ratings: false,
  fit: "Fill" as "Fill" | "Fit" | "Original",
  fields: Object.keys(columns) as Column[],
  widths: {
    name: 224,
    format: 88,
    width: 126,
    bytes: 92,
    added: 126,
    modified: 132,
    favorite: 86,
    stars: 94,
  },
  order: "added" as Order,
  direction: "desc" as "desc" | "asc",
  group: "" as Group,
};
export const defaults = {
  ...viewDefaults,
  theme: "System",
  sidebar: true,
  inspector: true,
  left: 226,
  right: 282,

  memory: 16,
  disk: 256,
  workers: 2,
  reduced: false,
  reopen: true,
};
export type Preferences = typeof defaults;
export type Change = (patch: Partial<Preferences>) => void;
const storage = "dam.preferences.1";
export function usePreferences() {
  const [prefs, set] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storage) || "{}");
      return {
        ...defaults,
        ...saved,
        widths: { ...defaults.widths, ...saved.widths },
      } as Preferences;
    } catch {
      return defaults;
    }
  });
  const latest = useRef(prefs);
  latest.current = prefs;
  useEffect(() => {
    const save = () =>
      localStorage.setItem(storage, JSON.stringify(latest.current));
    window.addEventListener("pagehide", save);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
    };
  }, []);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      localStorage.setItem(storage, JSON.stringify(prefs)),
    );
    return () => cancelAnimationFrame(frame);
  }, [prefs]);
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    document.documentElement.classList.toggle("reduced", prefs.reduced);
  }, [prefs.theme, prefs.reduced]);
  const change: Change = useCallback(
    (patch) => set((prev) => ({ ...prev, ...patch })),
    [],
  );
  return { prefs, change };
}

export function sizing(p: Preferences) {
  return p.mode === "Gallery"
    ? { key: "strip" as const, min: 48, max: 144, step: 4 }
    : p.mode === "List"
      ? { key: "row" as const, min: 40, max: 88, step: 4 }
      : { key: "zoom" as const, min: 112, max: 320, step: 4 };
}

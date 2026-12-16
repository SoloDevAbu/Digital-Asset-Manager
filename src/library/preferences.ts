import { useEffect, useState } from "react";
export const defaults = {
  theme: "System",
  sidebar: true,
  inspector: true,
  left: 226,
  right: 282,
  zoom: 180,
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
      return {
        ...defaults,
        ...JSON.parse(localStorage.getItem(storage) || "{}"),
      } as Preferences;
    } catch {
      return defaults;
    }
  });
  useEffect(() => {
    localStorage.setItem(storage, JSON.stringify(prefs));
    document.documentElement.dataset.theme = prefs.theme;
    document.documentElement.classList.toggle("reduced", prefs.reduced);
  }, [prefs]);
  const change: Change = (patch) => set((prev) => ({ ...prev, ...patch }));
  return { prefs, change };
}

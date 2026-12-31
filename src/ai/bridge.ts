import { invoke } from "@tauri-apps/api/core";
import type { Library } from "../library/types";
export function request<T = void>(
  session: number,
  action: string,
  data: object = {},
) {
  return invoke<T>("local_ai", { session, action, data });
}
export function openAI(id = 0, tab = "Search") {
  window.dispatchEvent(new CustomEvent("dam-ai", { detail: { id, tab } }));
}
export function key(lib: Library) {
  if (lib.device_key) return "dam.local-ai.2/" + lib.device_key;
  return "dam.local-ai.1/" + lib.path + "/" + lib.created;
}
export function enabled(lib: Library) {
  try {
    return JSON.parse(localStorage.getItem(key(lib)) || "{}").enabled === true;
  } catch {
    return false;
  }
}
export type Hit = {
  id: number;
  name: string;
  preview: number | null;
  score: number;
};
export type Suggestion = Hit & { label: string; decision: string | null };
export type Details = {
  items: Suggestion[];
  text: null | { body: string; confidence: number | null };
};
export type Counts = {
  images: number;
  total: number;
  vision: number;
  ocr: number;
  bytes: number;
  errors: [number, number];
};
export type Config = {
  enabled: boolean;
  paused: boolean;
  vision: boolean;
  ocr: boolean;
  balanced: boolean;
  auto: number;
  labels: string[];
};
export function settings(lib: Library): Config {
  const defaults = {
    enabled: false,
    paused: false,
    vision: false,
    ocr: false,
    balanced: false,
    auto: 0,
    labels:
      "UI design, Photography, Architecture, Illustration, Typography, Branding, Nature, Animals, Products, Screenshots, Icons, Textures, Backgrounds".split(
        ", ",
      ),
  };
  try {
    return {
      ...defaults,
      ...JSON.parse(localStorage.getItem(key(lib)) || "{}"),
    };
  } catch {
    return defaults;
  }
}

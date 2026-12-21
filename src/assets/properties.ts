import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { Asset } from "../library/types";
import type { Request } from "../organization/store";

export const types = {
  text: "Short text",
  multiline: "Multiline text",
  number: "Number",
  date: "Date",
  checkbox: "Checkbox",
  single: "Single selection",
  multi: "Multiple selection",
  url: "URL",
};
export type Definition = {
  id: number;
  kind: keyof typeof types;
  name: string;
  options: string[];
  hidden: boolean;
};
export type Properties = {
  membership?: import("../organization/Fields").Summary;
  fields: Definition[];
  values: Record<string, string | null>;
};
export type Mark =
  | {
      type: "point" | "rectangle";
      x: number;
      y: number;
      w?: number;
      h?: number;
    }
  | { type: "time"; seconds: number }
  | { type: "page"; page: number };
export type Note = {
  text: string;
  created: number;
  modified: number;
  mark: Mark | null;
};
export function notes(raw?: string | null): Note[] {
  if (!raw) return [];
  try {
    const rows = JSON.parse(raw);
    return Array.isArray(rows)
      ? rows.filter((n) => typeof n?.text === "string")
      : [];
  } catch {
    return [];
  }
}
export const labels: Record<string, string> = {
  name: "Display name",
  description: "Description",
  author: "Author or creator",
  source: "Source URL",
  copyright: "Copyright holder",
  license: "License type",
  licenseUrl: "License URL",
  attribution: "Attribution",
  restrictions: "Usage restrictions",
  project: "Project or client",
};
export type Draft = {
  target: string;
  title: string;
  session: number;
  selection: Request;
  asset?: Asset;
  key: string;
  label: string;
  text: string;
  dirty?: boolean;
  busy?: boolean;
  failed?: boolean;
  field?: Definition;
  mark?: Mark | null;
  before?: Note;
  index?: number;
  options?: string;
};
let draft: Draft | undefined;
const listeners = new Set<() => void>();
export const pending = () => draft;
export function change(next?: Draft) {
  if (Boolean(draft) !== Boolean(next))
    void invoke("metadata_pending", {
      session: (next || draft)!.session,
      dirty: Boolean(next),
    }).catch(() => {});
  draft = next;
  listeners.forEach((f) => f());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useDraft = () => useSyncExternalStore(subscribe, pending);
export function annotation(mark: Mark | null) {
  if (!mark) return "Note";
  if (mark.type === "page") return "Page " + mark.page;
  if (mark.type === "time") return mark.seconds + " s";
  return mark.type === "point" ? "Point" : "Rectangle";
}

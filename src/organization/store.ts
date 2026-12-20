import { createContext, useContext, useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Library } from "../library/types";
import type { Pages, Thumbs } from "../library/resources";
import type { Picks } from "../library/selection";

export type Kind = "folder" | "collection" | "tag" | "label";
export interface Entry {
  id: number;
  kind: Kind;
  name: string;
  uses: number;
  color?: string;
  category?: string;
  icon?: string;
  expanded?: number;
  nested?: number;
  depth?: number;
  children?: number;
  parent?: number | null;
  description?: string;
  cover?: number | null;
  preview?: number | null;
}
export type Request = Record<string, unknown>;
export type Edit = (request: Request) => Promise<boolean>;
export interface Organization {
  lib: Library;
  scope: string;
  go: (s: string) => void;
  pages: Pages;
  cache: Thumbs;
  picks: Picks;
  edit: Edit;
  version: Record<string, number>;
  error: string;
  fail: (s: string) => void;
}
export const OrganizationContext = createContext<Organization | null>(null);
export const useOrg = () => useContext(OrganizationContext)!;
export function selection({
  pages,
  picks,
}: Pick<Organization, "pages" | "picks">) {
  const { count, focus, spans, revision } = picks.read();
  if (count === 1 && focus) return { ids: [focus.asset.id] };
  return {
    selection: {
      query: pages.query,
      revision,
      total: pages.total,
      ranges: spans,
    },
  };
}
export function useRead<T>(request: Request | null, delay = 0) {
  const { lib, version, fail } = useOrg();
  const section =
    request?.action === "summary" || request?.action === "properties"
      ? "summary"
      : String(request?.kind);
  const revision = version[section] ?? version.all;
  const key = request ? JSON.stringify(request) : "";
  const [state, set] = useState<{ key: string; data: T }>();
  useEffect(() => {
    if (!key) return;
    let valid = true;
    const timer = setTimeout(() => {
      void invoke<T>("org_read", {
        session: lib.session,
        request: JSON.parse(key),
      })
        .then((data) => {
          if (valid) set({ key, data });
        })
        .catch((e) => {
          if (valid) fail(String(e));
        });
    }, delay);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [key, lib.session, revision, delay]);
  return key && key === state?.key ? state.data : undefined;
}
export const useRows = (
  kind: Kind,
  search = "",
  start = 0,
  filter = "",
  category = "",
  enabled = true,
) =>
  useRead<{ total: number; items: Entry[] }>(
    enabled
      ? { action: "browse", kind, search, start, filter, category }
      : null,
    search ? 18 : 0,
  );
export function assignment(kind: Kind, id: number, remove = false) {
  return { action: "assign", kind, id, value: remove ? 0 : id, remove };
}
export const labelRows = (lib: Library): Entry[] =>
  (lib.labels || []).map(([id, name, color, uses]) => ({
    kind: "label",
    id,
    name,
    color,
    uses,
  }));

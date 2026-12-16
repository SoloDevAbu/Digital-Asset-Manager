export interface Library {
  session: number;
  cache_bytes?: number;
  original_bytes?: number;
  name: string;
  path: string;
  created: number;
  counts: Record<string, number>;
  folders: [number, string][];
  tags: [number, string][];
  formats: string[];
}
export interface Asset {
  id: number;
  name: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  preview: number | null;
  favorite: boolean;
  trashed?: boolean;
}
export interface Detail {
  added: number;
  path: string;
  digest?: string;
  mime?: string;
  status?: string;
  cached: boolean;
  created: number;
  modified: number;
  description: string;
  source: string;
  stars: number;
  tags: string[];
}
export interface Page {
  total: number;
  items: Asset[];
}
export interface Query {
  scope: string;
  order: "added" | "name";
  text: string;
  format: string;
}
export interface Selection {
  asset: Asset;
  index: number;
}
export type Update = (
  id: number,
  changes: { favorite?: boolean; stars?: number },
) => void;
export const count = (n = 0) => n.toLocaleString("en-US");
export const date = (n: number) =>
  new Date(n * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export const size = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + " MB"
    : Math.round(n / 1024) + " KB";
export const sections: Record<string, string> = {
  all: "All Assets",
  recent: "Recently Added",
  favorites: "Favorites",
  untagged: "Untagged",
  trash: "Trash",
};
export const defaultQuery: Query = {
  scope: "all",
  order: "added",
  text: "",
  format: "",
};

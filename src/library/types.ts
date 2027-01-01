export interface Library {
  library_id?: string;
  device_key?: string;
  icon?: string;
  color?: string;
  session: number;
  cache_bytes?: number;
  original_bytes?: number;
  name: string;
  path: string;
  created: number;
  counts: Record<string, number>;
  labels?: [number, string, string, number][];
  undo?: boolean;
  redo?: boolean;
  revision?: number;
  formats: string[];
}
export interface Asset {
  id: number;
  name: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  added: number;
  modified: number;
  preview: number | null;
  favorite: boolean;
  stars?: number;
  label?: number | null;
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
  revision: number;
  groups?: [string, number][];
}
export interface Query {
  rules?: import("../discovery/model").Rule;
  relevance?: boolean;
  fuzzy?: boolean;
  mapped?: boolean;
  tick?: number;
  scope: string;
  order: Order;
  direction: "asc" | "desc";
  group: Group | "family";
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
const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
export const date = (n: number) => shortDate.format(n * 1000);
export function bytes(n: number) {
  const level = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10));
  return (
    (n / 1024 ** level).toLocaleString("en-US", { maximumFractionDigits: 1 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][level]
  );
}

export const size = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + " MB"
    : Math.round(n / 1024) + " KB";
export const sections: Record<string, string> = {
  all: "All Assets",
  fonts: "Fonts",
  recent: "Recently Added",
  viewed: "Recently Viewed",
  favorites: "Favorites",
  unorganized: "Unorganized",
  untagged: "Untagged",
  unrated: "Unrated",
  trash: "Trash",
};
export const defaultQuery: Query = {
  scope: "all",
  order: "added",
  direction: "desc",
  group: "",
  text: "",
  format: "",
};

export const sorts = {
  added: "Date added",
  name: "Name",
  modified: "Date modified",
  bytes: "File size",
  format: "File type",
  width: "Width",
  height: "Height",
  ratio: "Aspect ratio",
  stars: "Rating",
  favorite: "Favorite",
};
export const groups = {
  "": "None",
  format: "File type",
  added: "Date added",
  modified: "Date modified",
  bytes: "File size",
};
export type Order = keyof typeof sorts;
export type Group = keyof typeof groups;
export const modes = ["Grid", "Masonry", "List", "Gallery"] as const;
export type Mode = (typeof modes)[number];
export const columns = {
  name: "Name",
  format: "File type",
  width: "Dimensions",
  bytes: "File size",
  added: "Date added",
  modified: "Date modified",
  stars: "Rating",
  favorite: "Favorite",
};
export type Column = keyof typeof columns;

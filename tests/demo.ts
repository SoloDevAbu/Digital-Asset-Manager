// Development / Playwright bridge. Kept outside the production entry graph.
import type { Query } from "../src/library/types";
export function preview({
  total,
  photos,
}: {
  total: number;
  photos?: string[];
}) {
  const titles = [
    "Solstice Arches",
    "Pacific Tide",
    "Forma Chair",
    "Alpine Glow",
    "Amber Study",
    "The Spiral",
    "Mist Valley",
    "Liquid Chrome",
    "Dune Road",
    "Raw Linen",
    "Tiger Lily",
    "Hill House",
    "Editions",
    "Last Light",
    "Vermilion",
    "Palm Shadow",
  ];
  const tags = [
    "Architecture",
    "Nature",
    "Product",
    "Landscape",
    "Texture",
    "Editorial",
  ];
  const folders = ["Inspiration", "Photography", "Studio", "Materials"];
  const formats = ["JPG", "PNG", "WEBP", "JPG", "TIFF"];
  const label = [0, 1, 2, 3, 2, 0, 1, 4, 3, 4, 1, 0, 5, 3, 0, 4];
  const counts: Record<string, number> = {
    all: total,
    recent: Math.min(total, 4320),
    favorites: Math.ceil(total / 5),
    untagged: Math.floor(total / 7),
    trash: 0,
  };
  folders.forEach((_, i) => (counts["folder:" + i] = Math.floor(total / 4)));
  tags.forEach(
    (_, i) =>
      (counts["tag:" + i] = Math.floor(
        (total * label.filter((t) => t === i).length) / 16,
      )),
  );
  const demo = {
    session: 1,
    name: "Studio Library",
    path: "~/Pictures/Studio Library",
    created: 1709881200,
    counts,
    formats: [...new Set(formats)],
    folders: folders.map((n, i) => [i, n]),
    tags: tags.map((n, i) => [i, n]),
  };
  const changed = new Map<number, boolean>();
  const ratings = new Map<number, number>();
  const favorite = (id: number) => changed.get(id) ?? id % 5 === 0;
  let current = demo;
  type Args = {
    action: string;
    name: string;
    query: Query;
    key: number;
    id: number;
    start: number;
    limit: number;
    stars?: number;
    favorite?: boolean;
  };
  async function invoke(cmd: string, args: Args) {
    const { action, id, key, query, start, limit } = args;
    if (cmd === "library_action") {
      if (action === "close") return null;
      if (action === "open") current = demo;
      if (action === "create")
        current = {
          ...demo,
          session: 2,
          name: args.name,
          path: "~/Pictures/" + args.name,
          counts: { all: 0 },
          folders: [],
          tags: [],
        };
      return { ...current };
    }
    if (cmd === "page") {
      const matches = (index: number) =>
        titles[index % 16].toLowerCase().includes(query.text.toLowerCase()) &&
        (!query.format || formats[index % 5] === query.format) &&
        (!query.scope.startsWith("tag:") ||
          query.scope === "tag:" + label[index % 16]) &&
        (!query.scope.startsWith("folder:") ||
          query.scope === "folder:" + (index % 4));
      const cycle = Array.from({ length: 80 }, (_, i) => i).filter(matches);
      if (query.order === "name")
        cycle.sort((a, b) => titles[a % 16].localeCompare(titles[b % 16]));
      const available = ["favorites", "untagged", "recent", "trash"].includes(
        query.scope,
      )
        ? current.counts[query.scope] || 0
        : current.counts.all;
      const length =
        Math.floor(available / 80) * cycle.length +
        cycle.filter((i) => i < available % 80).length;
      if (
        (query.direction === "desc" && query.order !== "added") ||
        (query.direction === "asc" && query.order === "added")
      )
        cycle.reverse();
      const groups: [string, number][] = [];
      if (query.group && length) {
        const names =
          query.group === "format"
            ? demo.formats
            : query.group === "bytes"
              ? ["1 Under 1 MB", "2 1–10 MB"]
              : ["2025-05", "2025-04"];
        for (const [i, s] of names.entries())
          groups.push([
            s,
            Math.floor(((i + 1) * length) / names.length) -
              Math.floor((i * length) / names.length),
          ]);
      }
      const items = [];
      for (let i = start; i < Math.min(start + limit, length); i++) {
        let k = Math.floor(i / cycle.length) * 80 + cycle[i % cycle.length];
        if (query.scope === "favorites") k *= 5;
        if (query.scope === "untagged") k = k * 7 + 6;
        const edge = [2400, 3840, 1920, 2048, 4096, 3200, 1440][k % 7];
        items.push({
          id: k,
          name: titles[k % 16] + "." + formats[k % 5].toLowerCase(),
          format: formats[k % 5],
          width: edge,
          height:
            query.scope === "all"
              ? Math.round(edge * [1, 1.32, 0.75, 1.18, 0.84][k % 5])
              : edge,
          added: 1747403200 - k * 60,
          modified: 1747303200 - k * 120,
          bytes: 3265000 + k,
          preview: k % 16,
          favorite: favorite(k),
        });
      }
      return { total: length, items, groups, revision: 1 };
    }
    if (cmd === "thumbnail") {
      if (!photos)
        return (await fetch("/tests/fixtures/" + key + ".jpg")).arrayBuffer();
      return Uint8Array.from(atob(photos[key]), (c) => c.charCodeAt(0)).buffer;
    }
    if (cmd === "detail")
      return {
        created: 1747303200,
        modified: 1747403200,
        stars: ratings.get(id) ?? 4,
        tags: [tags[label[id % 16]], "Reference"],
        description: titles[id % 16] + " · Reference series",
        source: "",
      };
    if (cmd === "update") {
      if (args.stars !== undefined) ratings.set(id, args.stars);
      if (args.favorite !== undefined) {
        changed.set(id, args.favorite);
        counts.favorites += args.favorite ? 1 : -1;
      }
      return { ...current };
    }
  }
  Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke } });
}

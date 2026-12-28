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
  const colors = [
    "#e35959",
    "#f38835",
    "#e6b82c",
    "#39ac7c",
    "#528beb",
    "#9863de",
    "#88909f",
  ];
  const demo = {
    labels: ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Gray"].map(
      (name, i) => [i + 1, name, colors[i], 0],
    ),
    revision: 1,
    undo: false,
    redo: false,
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
  const authored = new Map<number, Record<string, string>>();
  const custom: any[] = [];
  let fieldId = 0;
  type Args = {
    request: any;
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
  const entries: any[] = [];
  for (const [kind, names] of Object.entries({
    folder: folders,
    tag: tags,
    collection: ["Campaign selects", "Inspiration board"],
  })) {
    names.forEach((name, i) =>
      entries.push({
        kind,
        id: i + 1,
        name,
        uses: counts[kind + ":" + i] || 0,
        parent: null,
        expanded: 0,
        color: colors[(i + 2) % 7],
      }),
    );
  }
  const meta = new Map<number, any>();
  const past: (() => void)[] = [],
    future: (() => void)[] = [];
  const edited = (id: number) =>
    meta.get(id) || {
      label: 0,
      folder: (id % 4) + 1,
      tag: [label[id % 16] + 1],
      collection: [],
    };
  const selected = (r: any) =>
    r.ids ||
    r.selection?.ranges.flatMap(([a, b]: number[]) =>
      Array.from({ length: Math.min(b - a, 1024) }, (_, i) => a + i),
    ) ||
    [];
  // The preview repeats a bounded 80-row pattern. Native SQLite owns the
  // parser, ranking, persistent history and full rule semantics.
  let definitions: any[] = [],
    history: string[] = [];
  let nextId = 1;
  function match(r: any, i: number): boolean {
    if (!r) return true;
    const v = r.value?.toLowerCase() ?? "";
    const b = r.children
      ? r.field === "all"
        ? r.children.every((x: any) => match(x, i))
        : r.children.some((x: any) => match(x, i))
      : ["color", "dominant"].includes(r.field)
        ? i % 2 === 1
        : r.field === "type"
          ? v === "image"
          : r.field === "ext"
            ? formats[i % 5].toLowerCase() === v
            : r.field === "tag"
              ? tags[label[i % 16]].toLowerCase() === v
              : r.field === "favorite"
                ? favorite(i) === (v === "true")
                : ["text", "name"].includes(r.field)
                  ? titles[i % 16].toLowerCase().includes(v)
                  : true;
    return r.exclude ? !b : b;
  }
  function matches(r: any) {
    const ids = Array.from({ length: 80 }, (_, i) => i).filter((i) =>
      match(r, i),
    );
    return {
      count:
        Math.floor(total / 80) * ids.length +
        ids.filter((i) => i < total % 80).length,
      names: ids.slice(0, 4).map((i) => titles[i % 16]),
    };
  }
  const integration = {
    places: { folders: [[1, "Studio"]], collections: [[1, "Campaign"]] },
    connected: false,
    log: [] as string[],
    rules: [] as { dir: string; enabled: boolean; options: object }[],
  };
  async function invoke(cmd: string, args: Args): Promise<any> {
    if (cmd === "integrations") {
      const { action, options, index } = args as Args & {
        options: object;
        index: number;
      };
      const { rules } = integration;
      if (action === "connect") integration.connected = true;
      if (action === "disconnect") integration.connected = false;
      if (action === "add")
        rules.push({ dir: "~/Pictures/Inbox", enabled: true, options });
      if (action === "toggle") rules[index].enabled = !rules[index].enabled;
      if (action === "update") rules[index].options = options;
      if (action === "remove") rules.splice(index, 1);
      return structuredClone(integration);
    }
    if (cmd === "board_import" && "clipboard" in args && args.clipboard)
      return { info: current, items: [], duplicates: 1, failed: 0 };
    if (cmd === "review_assets") {
      const { action, start = 0 } = args.request;
      const photo = (i: number, alt = false) => ({
        id: i + (alt ? 16 : 0),
        name: titles[i] + (alt ? " – web.jpg" : ".jpg"),
        original: titles[i] + ".jpg",
        preview: i,
        width: alt ? 1440 : 3840,
        height: alt ? 960 : 2560,
        bytes: alt ? 702192 : 4125890,
        format: "JPG",
        path: "originals/a" + i + "/studio" + i + ".jpg",
        added: 1723315200,
        modified: alt ? 1727134200 : 1723315200,
        stars: alt ? 0 : 5,
      });
      if (action === "recent")
        return {
          total: 1,
          rows: [
            {
              left: photo(0),
              source: "Solstice Arches copy.jpg",
              status: "Prevented on import",
            },
          ],
        };
      if (action === "compare" || action === "page")
        return {
          indexed: total,
          total: 125000,
          start,
          rows: Array.from({ length: 40 }, (_, k) => {
            const i = (k + start) % 16;
            return {
              left: photo(i),
              right: photo(i, true),
              group: 2,
              distance: (i % 6) + 2,
            };
          }),
        };
      if (action === "confirm") return { bytes: 702192 };
      return null;
    }
    if (cmd === "export_assets")
      return { written: selected(args.request).length, failed: [], skipped: 0 };
    if (cmd === "discover") {
      const r = args.request;
      const item = definitions.find((d) => d.id === r.id);
      switch (r.action) {
        case "list":
          return {
            items: definitions.filter((d) => d.kind === r.kind),
            more: false,
          };
        case "suggest":
          return {
            options: entries
              .filter(
                (e) =>
                  (!r.kind || e.kind === r.kind) &&
                  e.name.toLowerCase().startsWith(r.text.toLowerCase()),
              )
              .map((e) => [e.kind, e.id, e.name]),
            saved: definitions.filter((d) => d.kind === "saved"),
            history: history.map((t) => [t, 1]),
            frequent: [],
          };
        case "parse":
          if (!r.query.text && r.query.rules) return r.query.rules;
          return {
            field: "all",
            children: [
              ...(r.query.rules ? [r.query.rules] : []),
              ...(r.query.text
                ? [{ field: "text", op: "prefix", value: r.query.text }]
                : []),
            ],
          };
        case "preview":
          return matches(r.rule);
        case "counts":
          return r.ids.map((id: number) => [
            id,
            matches(definitions.find((d) => d.id === id)?.rule).count,
          ]);
        case "get":
          return item;
        case "save":
          if (item) Object.assign(item, r);
          else definitions.push({ ...r, id: nextId++ });
          return;
        case "remove":
          definitions = definitions.filter((d) => d !== item);
          return;
        case "move": {
          const i = definitions.indexOf(item);
          if (definitions[i + r.direction])
            definitions.splice(i + r.direction, 0, ...definitions.splice(i, 1));
          return;
        }
        case "remember":
          history = [r.text, ...history.filter((t) => t !== r.text)].slice(
            0,
            r.limit,
          );
          return;
        case "forget":
          history = history.filter((t) => r.text && t !== r.text);
          return;
        case "trim":
          history = history.slice(0, r.limit);
          return;
      }
    }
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
    if (cmd === "org_read" || cmd === "organize") {
      const r = args.request,
        k = r.kind,
        s = selected(r);
      const row = entries.find((t) => t.kind === k && t.id === r.id);
      if (r.action === "plan") {
        const p = r.data;
        return {
          count: s.length,
          invalid: 0,
          changed: p.prefix || p.template !== "{name}" ? s.length : 0,
          conflicts: 0,
          revision: 1,
          rows: s.slice(0, 60).map((id: number, i: number) => {
            const name = titles[id % 16];
            return [
              name + ".jpg",
              p.prefix +
                p.template
                  .replace("{name}", name)
                  .replace("{n}", String(i + p.first).padStart(p.pad, "0")) +
                p.suffix +
                ".jpg",
              null,
            ];
          }),
        };
      }
      if (r.action === "markers") return authored.get(r.id)?.notes;
      if (r.action === "properties") {
        const values: any = {
          description: titles[s[0] % 16] + " · Reference series",
          ...authored.get(s[0]),
        };
        if (s.length > 1)
          for (const k of Object.keys(values))
            if (s.some((i: number) => authored.get(i)?.[k] !== values[k]))
              values[k] = null;
        return {
          values,
          fields: custom,
          membership: await invoke("org_read", {
            ...args,
            request: { ...r, action: "summary" },
          }),
        };
      }
      if (r.action === "property") {
        for (const i of s) {
          const values = authored.get(i) || {};
          if (r.name === "notes") {
            const list = JSON.parse(values.notes || "[]");
            const note = {
              text: r.description,
              created: 1747403200,
              modified: 1747403200,
              mark: r.data.mark,
            };
            if (r.remove) list.splice(r.id - 1, 1);
            else if (r.id) list[r.id - 1] = note;
            else list.push(note);
            values.notes = JSON.stringify(list);
          } else values[r.name] = r.description;
          authored.set(i, values);
        }
        return { ...current };
      }
      if (r.action === "field") {
        if (!r.id) custom.push({ ...r.data, name: r.name, id: ++fieldId });
        else if (r.remove)
          custom.splice(
            custom.findIndex((f) => f.id === r.id),
            1,
          );
        else
          Object.assign(
            custom.find((f) => f.id === r.id),
            r.data,
            { name: r.name },
          );
        return { ...current };
      }
      if (r.action === "viewed") return 1;
      if (r.action === "browse") {
        const all = entries.filter(
          (t) =>
            t.kind === k &&
            (!r.category || r.category === t.category) &&
            (!r.search ||
              t.name.toLowerCase().includes(r.search.toLowerCase())) &&
            (r.filter !== "unused" || !t.uses),
        );
        const items: any[] = [];
        function walk(parent: number | null, depth: number) {
          for (const x of all.filter((a) => a.parent === parent)) {
            items.push({
              ...x,
              depth,
              children: +all.some((a) => a.parent === x.id),
            });
            if (x.expanded && depth < 32) walk(x.id, depth + 1);
          }
        }
        if (r.search || r.filter) items.push(...all);
        else walk(null, 0);
        return {
          items: items.slice(r.start, r.start + 96),
          total: items.length,
        };
      }
      if (r.action === "trail") return row ? [row] : [];
      if (r.action === "summary") {
        const first = edited(s[0] || 0);
        const group = (kind: string) =>
          entries
            .filter((x) => x.kind === kind && first[kind].includes(x.id))
            .map((x) => ({ ...x, n: s.length }));
        return {
          ...first,
          location: entries.find(
            (t) => t.kind === "folder" && t.id === first.folder,
          )?.name,
          count: s.length,
          bytes: s.length * 3265000,
          tag: group("tag"),
          collection: group("collection"),
          stars: ratings.get(s[0]) ?? 4,
        };
      }
      if (r.action === "expandAll")
        entries
          .filter((t) => t.kind === k)
          .forEach((x) => (x.expanded = r.value));
      if (r.action === "expand") row.expanded = r.value;
      if (r.action === "nested") row.nested = r.value;
      if (r.action === "create") {
        entries.push({
          ...r,
          id: entries.length + 100,
          parent: r.parent ?? null,
          uses: 0,
        });
        const parent = entries.find((x) => x.kind === k && x.id === r.parent);
        if (parent) parent.expanded = 1;
      }
      if (r.action === "style" && k === "label") {
        demo.labels[r.id - 1] = [r.id, r.name, r.color, 0];
      } else if (["style", "rename", "move"].includes(r.action) && row)
        Object.assign(row, r);
      if (r.action === "delete" && row) entries.splice(entries.indexOf(row), 1);
      if (r.action === "assign") {
        let keys = [r.id];
        if (k === "tag" && r.name)
          keys = r.name
            .split(",")
            .filter((t: string) => t.trim())
            .map((t: string) => {
              const name = t.trim();
              const existing = entries.find(
                (x) =>
                  x.kind === "tag" &&
                  x.name.toLowerCase() === name.toLowerCase(),
              );
              if (existing) return existing.id;
              const id = entries.length + 100;
              entries.push({
                kind: k,
                id,
                name,
                uses: 0,
                parent: null,
                color: colors[5],
              });
              return id;
            });
        const snapshot = s.map((i: number) => [
          i,
          edited(i),
          favorite(i),
          ratings.get(i) ?? 4,
        ]);
        const redo = () => {
          for (const i of s) {
            if (k === "favorite") {
              const on = r.value === 2 ? !favorite(i) : !!r.value;
              counts.favorites += Number(on) - Number(favorite(i));
              changed.set(i, on);
            } else if (k === "rating") ratings.set(i, r.value);
            else {
              const entry = { ...edited(i) };
              if (k === "collection" || k === "tag") {
                entry[k] = r.remove
                  ? entry[k].filter((x: number) => !keys.includes(x))
                  : [...new Set([...entry[k], ...keys])];
              } else entry[k] = r.value;
              meta.set(i, entry);
            }
          }
        };
        const undo = () => {
          for (const [i, m, f, v] of snapshot) {
            meta.set(i, m);
            changed.set(i, f);
            ratings.set(i, v);
          }
          future.push(() => {
            redo();
            past.push(undo);
          });
        };
        redo();
        past.push(undo);
        if (past.length > 40) past.shift();
        future.length = 0;
      }
      if (r.action === "undo") past.pop()?.();
      if (r.action === "redo") future.pop()?.();
      return {
        ...current,
        undo: !!past.length,
        redo: !!future.length,
        revision: 1,
      };
    }
    if (cmd === "color_index")
      return { state: "", done: 0, total: 0, failed: 0 };
    if (cmd === "palette_info")
      return {
        brightness: 74,
        saturation: 52,
        gray: false,
        colors: [
          id % 2 ? "#245983" : "#CF8151",
          "#EAB98D",
          "#F8E2C2",
          "#514539",
          "#5D879E",
          "#A8C8CA",
        ].map((hex, i) => ({
          hex,
          share: [3450, 2300, 1700, 1150, 900, 500][i],
        })),
      };
    if (cmd === "save_palette" || cmd === "copy_text") return true;
    if (cmd === "page") {
      const matches = (index: number) =>
        match(query.rules, index) &&
        query.text.split(/\s+/).every((v) => {
          const [field, value] = v.split(":");
          return match(
            { field: value ? field : "text", value: value ?? field },
            index,
          );
        }) &&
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
          stars: ratings.get(k) ?? 4,
          label: edited(k).label,
        });
      }
      return { total: length, items, groups, revision: 1 };
    }
    if (cmd === "preview_open")
      return {
        token: "",
        stamp: "demo",
        url: "/tests/fixtures/" + (id % 16) + ".jpg",
        mime: "image/jpeg",
      };
    if (cmd === "thumbnail") {
      if (!photos)
        return (await fetch("/tests/fixtures/" + key + ".jpg")).arrayBuffer();
      return Uint8Array.from(atob(photos[key]), (c) => c.charCodeAt(0)).buffer;
    }
    if (cmd === "detail")
      return [
        {
          created: 1747303200,
          modified: 1747403200,
          stars: ratings.get(id) ?? 4,
          tags: [tags[label[id % 16]], "Reference"],
          description: titles[id % 16] + " · Reference series",
          source: "",
        },
        {
          fields: custom,
          membership: await invoke("org_read", {
            ...args,
            request: { action: "summary", ids: [id] },
          }),
          values: {
            description: titles[id % 16] + " · Reference series",
            ...authored.get(id),
          },
        },
      ];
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

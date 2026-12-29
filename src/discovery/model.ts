export const fields = {
  text: "Search text",
  name: "Filename",
  type: "Asset type",
  ext: "Extension",
  family: "Font family",
  style: "Font style",
  weight: "Font weight",
  variable: "Variable font",
  mono: "Monospaced",
  script: "Unicode script",
  character: "Supports character",
  designer: "Font designer",
  manufacturer: "Font manufacturer",
  size: "File size",
  width: "Width",
  height: "Height",
  resolution: "Resolution",
  ratio: "Aspect ratio",
  orientation: "Orientation",
  folder: "Folder",
  nested: "Folder + subfolders",
  collection: "Collection",
  tag: "Tag",
  group: "Tag group",
  favorite: "Favorite",
  rating: "Rating",
  label: "Color label",
  untagged: "Untagged",
  unorganized: "Unorganized",
  added: "Date added",
  created: "Date created",
  modified: "Date modified",
  description: "Description",
  source: "Source URL",
  notes: "Notes",
  ocr: "Recognized text",
  author: "Author",
  license: "License",
  copyright: "Copyright holder",
  custom: "Custom field",
  extra: "Other metadata",
  color: "Palette color",
  dominant: "Dominant color",
  palette: "Similar palette",
  brightness: "Brightness (%)",
  saturation: "Saturation (%)",
  grayscale: "Grayscale",
  temperature: "Temperature",
  indexed: "Color index",
};
export type Field = keyof typeof fields;
export const ops = {
  eq: "equals",
  contains: "contains",
  starts: "starts with",
  ends: "ends with",
  empty: "is empty",
  gt: "greater than",
  ge: "at least",
  lt: "less than",
  le: "at most",
  between: "between",
  within: "within last",
  prefix: "word prefix",
  phrase: "phrase",
};
export type Op = keyof typeof ops;
export interface Rule {
  field: Field | "all" | "any";
  op?: Op;
  value?: string;
  end?: string;
  exclude?: boolean;
  id?: number | null;
  children?: Rule[];
}
export type Summary = {
  id: number;
  name: string;
  category: string;
  icon: string;
  color: string;
  kind: "smart" | "saved";
};
export type Definition = Summary & { rule: Rule };
export interface Suggestions {
  options: [Field, number, string][];
  history: [string, number][];
  frequent: [string, number][];
  saved: Summary[];
}
export const isDate = (f: string) =>
  ["added", "modified", "created"].includes(f);
export function operators(f: Field): Op[] {
  if (f === "text") return ["prefix", "phrase", "contains"];
  if (isDate(f))
    return ["eq", "within", "gt", "ge", "lt", "le", "between", "empty"];
  if (["width", "height", "rating", "size", "ratio", "resolution"].includes(f))
    return ["eq", "gt", "ge", "lt", "le", "between", "empty"];
  if (["character", "color", "palette", "dominant"].includes(f)) return ["eq"];
  if (["weight", "brightness", "saturation"].includes(f))
    return ["eq", "gt", "ge", "lt", "le", "between"];
  if (choices[f]) return ["eq"];
  return ["eq", "contains", "starts", "ends", "empty"];
}
export const choices: Partial<Record<Field, string[]>> = {
  type: ["image", "video", "audio", "document", "font", "archive"],
  orientation: ["landscape", "portrait", "square"],
  mono: ["true", "false"],
  variable: ["true", "false"],
  favorite: ["true", "false"],
  grayscale: ["true", "false"],
  temperature: ["warm", "cool", "neutral"],
  indexed: ["true", "false", "failed"],
  untagged: ["true", "false"],
  unorganized: ["true", "false"],
};
export function leaf(field: Field = "type"): Rule {
  return {
    field,
    op: operators(field)[0],
    value:
      choices[field]?.[0] ??
      (isDate(field) ? "today" : field === "rating" ? "5" : ""),
  };
}
export const group = (): Rule => ({ field: "all", children: [leaf()] });
export function token(text: string) {
  const m = /(^|\s)(-?)(?:([a-z]+):)?("[^"]*|[^\s"]*)$/i.exec(text);
  return {
    before: m ? text.slice(0, m.index) + m[1] + m[2] : text + " ",
    kind: m?.[3]?.toLowerCase() ?? "",
    partial: m?.[4].replace(/^"/, "") ?? "",
  };
}
export function quote(s: string) {
  return /^[\p{L}\d_.-]+$/u.test(s)
    ? s
    : '"' + s.replace(/["\\]/g, "\\$&") + '"';
}
export function describe(rule: Rule): string {
  const { field, op = "eq", id, value, end, children } = rule;
  if (["color", "palette", "dominant"].includes(field)) {
    const [radius, coverage] = (end || "6,0").split(",");
    return (
      (rule.exclude ? "Exclude " : "") +
      fields[field as Field] +
      " " +
      value?.replace(/@\d+/g, "").replaceAll(",", " ") +
      " ±" +
      radius +
      (coverage !== "0" ? " ≥" + coverage + "%" : "")
    );
  }
  const title =
    field === "any" || field === "all"
      ? "(" +
        children?.map(describe).join(field === "any" ? " or " : " and ") +
        ")"
      : fields[field] +
        " " +
        ops[op] +
        (op === "empty"
          ? ""
          : " " +
            (id === 0 ? "[deleted] " : "") +
            value +
            (op === "between" ? " – " + end : ""));
  return (rule.exclude ? "Exclude " : "") + title;
}
export function timed(rule?: Rule): boolean {
  return (
    !!rule &&
    (rule.children?.some(timed) ||
      (isDate(rule.field) && /today|yesterday|\d+d/.test(rule.value ?? "")) ||
      rule.op === "within")
  );
}
export function highlightTerms(text: string, rule?: Rule) {
  const words: string[] = [];
  function visit(r: Rule) {
    if (r.exclude) return;
    if (r.children) r.children.forEach(visit);
    else if (["text", "ext", "name"].includes(r.field) && r.value)
      words.push(r.value);
  }
  if (rule) visit(rule);
  for (const term of text.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []) {
    if (
      term.startsWith("-") ||
      (term.includes(":") && !/^(name|ext|text):/i.test(term))
    )
      continue;
    words.push(term.replace(/^\w+:/, "").replace(/["*]/g, ""));
  }
  const parts = words
    .filter(Boolean)
    .slice(0, 32)
    .map((w) => w.replace(/[.*+?^$}{()|[\]\\]/g, "\\$&"));
  return parts.length
    ? new RegExp("(" + parts.join("|") + ")", "iu")
    : undefined;
}

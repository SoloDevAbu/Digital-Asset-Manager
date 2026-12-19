export const modifier = /Mac|iPhone|iPad/.test(navigator.platform)
  ? "⌘"
  : "Ctrl";
export const shortcuts: Record<string, string> = {
  Favorite: "F",
  "Rate / clear": "1–5 / 0",
  Undo: modifier + " Z",
  Redo: modifier + " Shift Z",
  "Advanced filters": modifier + " Shift F",
  Search: modifier + " F / K",
  "Switch views": modifier + " 1–4",
  "Select all": modifier + " A",
  "Extend selection": "Shift + arrows",
  "First / last": "Home / End",
  "Move to Trash": modifier === "⌘" ? "⌘ Delete" : "Delete",
  Settings: modifier + " ,",
  "Toggle sidebar": modifier + " B",
  "Toggle inspector": modifier + " I",
  "Thumbnail size": modifier + " + / −",
  "Navigate assets": "Arrow keys",
  "Clear selection or close": "Esc",
};
export function shortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.altKey) return;
  const input =
    e.target instanceof HTMLElement &&
    e.target.closest("input,textarea,select,[contenteditable=true]");
  if (e.key === "Escape") return "escape";
  if (input) return;
  if (!(modifier === "⌘" ? e.metaKey : e.ctrlKey)) return;
  return (
    {
      k: "search",
      f: "search",
      ",": "settings",
      b: "sidebar",
      i: "inspector",
      "=": "larger",
      "+": "larger",
      "-": "smaller",
    } as Record<string, string>
  )[e.key.toLowerCase()];
}

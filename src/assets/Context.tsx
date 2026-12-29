import { ScanSearch } from "lucide-react";
import { editable } from "../edit/open";
import { Crop } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpDown,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderPlus,
  Heart,
  HeartOff,
  Info,
  Layers3,
  PanelsTopLeft,
  SlidersHorizontal,
  Trash2,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import {
  GroupOptions,
  SortOptions,
  ViewOptions,
  type Options,
} from "../shell/ViewOptions";
import { modes, type Asset } from "../library/types";
import { modifier } from "../shell/shortcuts";

export interface Target {
  x: number;
  y: number;
  asset?: Asset;
}
export function Context({
  prefs,
  change,
  target,
  close,
  count,
  act,
  importSource,
}: Options & {
  target: Target;
  close: () => void;
  count: number;
  act: (name: string) => void;
  importSource: (mode: string) => void;
}) {
  const [sub, set] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current!;
    node.style.left =
      Math.max(6, Math.min(target.x, innerWidth - node.offsetWidth - 8)) + "px";
    node.style.top =
      Math.max(6, Math.min(target.y, innerHeight - node.offsetHeight - 8)) +
      "px";
    const actions = node.querySelectorAll<HTMLButtonElement>("button");
    actions.forEach((button) => button.setAttribute("role", "menuitem"));
    actions[0]?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!node.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [target, sub]);
  const run = (action: string) => {
    close();
    act(action);
  };
  function row(Icon: LucideIcon, label: string, action: string, child = false) {
    return (
      <button
        className={action === "delete" || action === "trash" ? "danger" : ""}
        onClick={() => (child ? set(label) : run(action))}
      >
        <Icon />
        {label}
        {child && <ChevronRight />}
      </button>
    );
  }
  const a = target.asset;
  const mac = modifier === "⌘";
  const reveal = mac
    ? "Reveal in Finder"
    : /Win/.test(navigator.platform)
      ? "Show in File Explorer"
      : "Show in file manager";
  let content: ReactNode;
  if (sub === "Sort by")
    content = <SortOptions {...{ prefs, change, close }} />;
  else if (sub === "Group by")
    content = <GroupOptions {...{ prefs, change, close }} />;
  else if (sub === "View preferences")
    content = <ViewOptions {...{ prefs, change }} />;
  else if (sub === "Change view")
    content = modes.map((mode) => (
      <button
        key={mode}
        onClick={() => {
          change({ mode });
          close();
        }}
      >
        {mode}
        {prefs.mode === mode && <Check />}
      </button>
    ));
  return (
    <div
      className="context popup"
      role="menu"
      aria-label="Workspace actions"
      ref={root}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const list = Array.from(
          root.current!.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        );
        if (e.key === "Escape" || (e.key === "ArrowLeft" && sub)) {
          e.preventDefault();
          e.stopPropagation();
          if (sub) set("");
          else close();
        }
        if (e.key === "Tab") {
          close();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          list[
            (list.indexOf(document.activeElement as HTMLButtonElement) +
              list.length +
              (e.key === "ArrowDown" ? 1 : -1)) %
              list.length
          ]?.focus();
        }
      }}
    >
      {sub ? (
        <>
          <button onClick={() => set("")}>‹ Back</button>
          <hr />
          {content}
        </>
      ) : a ? (
        <>
          {count === 2 && row(ExternalLink, "Compare images", "compare")}
          {count === 1 ? (
            <>
              {row(ExternalLink, "Open", "gallery")}
              {row(ExternalLink, "Quick preview", "preview")}
              {!a.trashed &&
                editable(a.format) &&
                row(Crop, "Edit Image", "editImage")}
              {!a.trashed &&
                editable(a.format) &&
                row(ScanSearch, "Find Visually Similar", "semantic")}
              {row(FolderOpen, "Open with default application", "open")}
              {row(FolderOpen, reveal, "reveal")}
              {row(Info, "Show asset information", "info")}
              <hr />
              {row(FileText, "Copy filename", "name")}
              {row(Copy, "Copy file path", "path")}
              <hr />
              {a.favorite
                ? row(HeartOff, "Remove from Favorites", "unfavorite")
                : row(Heart, "Add to Favorites", "favorite")}
            </>
          ) : (
            <>
              <strong>{count.toLocaleString("en-US")} selected</strong>
              {row(Heart, "Add to Favorites", "favorite")}
              {row(HeartOff, "Remove from Favorites", "unfavorite")}
              {row(Copy, "Copy file paths", "paths")}
            </>
          )}
          <hr />
          {!a.trashed && row(Layers3, "Organize selection…", "info")}
          {a.trashed ? (
            <>
              {row(Undo2, "Restore from Trash", "restore")}
              {row(Trash2, "Delete permanently…", "delete")}
            </>
          ) : (
            row(Trash2, "Move to Trash", "trash")
          )}
        </>
      ) : (
        <>
          <button
            onClick={() => {
              close();
              importSource("files");
            }}
          >
            <FilePlus2 />
            Import files…
          </button>
          <button
            onClick={() => {
              close();
              importSource("folders");
            }}
          >
            <FolderPlus />
            Import folder…
          </button>
          <hr />
          {row(PanelsTopLeft, "Change view", "", true)}
          {row(ArrowUpDown, "Sort by", "", true)}
          {row(Layers3, "Group by", "", true)}
          {row(SlidersHorizontal, "View preferences", "", true)}
        </>
      )}
    </div>
  );
}

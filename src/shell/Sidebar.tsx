import { Saved } from "../discovery/Saved";
import { useFinder } from "../discovery/store";
import {
  PanelsTopLeft,
  Type,
  ChevronDown,
  Clock3,
  LibraryBig,
  BriefcaseBusiness,
  Camera,
  Palette,
  Eye,
  Inbox,
  Star,
  Database,
  Folder,
  FolderOpen,
  FolderPlus,
  Heart,
  Layers,
  LayoutGrid,
  PanelLeftClose,
  Settings2,
  Tag,
  Trash2,
  Info,
  LogOut,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { count, sections, type Library } from "../library/types";
import { Trees, UndoButtons } from "../organization/Tree";
import { Icon, Menu } from "./controls";

export type Action =
  | "create"
  | "open"
  | "close"
  | "restore"
  | "relink"
  | "switch";
export function LibraryMenu({
  lib,
  action,
  settings,
}: {
  lib: Library | null;
  action: (a: Action) => void;
  settings: (tab: string) => void;
}) {
  const symbol: Record<string, typeof Database> = {
    library: LibraryBig,
    folder: Folder,
    camera: Camera,
    palette: Palette,
    briefcase: BriefcaseBusiness,
    heart: Heart,
  };
  const Symbol = symbol[lib?.icon || ""] || Database;
  return (
    <Menu
      label="Select library"
      disabled={!isTauri()}
      align="libraries"
      trigger={
        <>
          <Symbol size={16} color={lib?.color} />
          <span>{lib?.name || "Select library"}</span>
          <ChevronDown size={14} />
        </>
      }
    >
      {(close) => (
        <>
          <button
            onClick={() => {
              close();
              action("create");
            }}
          >
            <FolderPlus />
            New library
          </button>
          <button
            onClick={() => {
              close();
              action("open");
            }}
          >
            <FolderOpen />
            Open library
          </button>
          <button
            onClick={() => {
              close();
              settings("libraries");
            }}
          >
            <LibraryBig />
            Manage libraries
          </button>
          {lib && (
            <>
              <button
                onClick={() => {
                  close();
                  settings("Library");
                }}
              >
                <Info />
                Library info
              </button>
              <button
                onClick={() => {
                  close();
                  action("close");
                }}
              >
                <LogOut />
                Close library
              </button>
            </>
          )}
        </>
      )}
    </Menu>
  );
}
export function Sidebar({
  lib,
  scope,
  go,
  settings,
  toggle,
  action,
}: {
  lib: Library | null;
  scope: string;
  go: (scope: string) => void;
  settings: (tab: string) => void;
  toggle: () => void;
  action: (a: Action) => void;
}) {
  const { active } = useFinder();
  return (
    <>
      <div className="brand" title="Digital Asset Manager">
        <b>
          <Layers size={21} />
        </b>
        Asset Manager
        <Icon label="Collapse sidebar" icon={PanelLeftClose} onClick={toggle} />
      </div>
      <LibraryMenu lib={lib} settings={settings} action={action} />
      <nav>
        {Object.entries(sections).map(([id, title], i) => {
          const I = [
            LayoutGrid,
            Type,
            Clock3,
            LibraryBig,
            BriefcaseBusiness,
            Camera,
            Palette,
            Eye,
            Heart,
            Inbox,
            Tag,
            Star,
            Trash2,
          ][i];
          return (
            <button
              key={id}
              disabled={!lib}
              aria-current={!active && scope === id ? "page" : undefined}
              onClick={() => go(id)}
            >
              <I size={17} />
              {title}
              {id !== "fonts" && <small>{count(lib?.counts[id])}</small>}
            </button>
          );
        })}
        <button
          disabled={!lib}
          data-title="Moodboards"
          data-drop="board"
          onClick={() => settings("boards")}
        >
          <PanelsTopLeft size={17} />
          Moodboards
        </button>
        {lib && <Saved key={"smart" + lib.session} />}
        {lib && (
          <Trees
            key={lib.session}
            tags={() => settings("tagManager")}
            labels={() => settings("Color labels")}
          />
        )}
      </nav>
      <div className="bottom">
        <Icon
          icon={Settings2}
          label="Settings"
          onClick={() => settings("General")}
        >
          Settings
        </Icon>
        {lib && <UndoButtons />}
      </div>
    </>
  );
}

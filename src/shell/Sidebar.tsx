import {
  ChevronDown,
  Clock3,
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
import { Icon, Menu, Section } from "./controls";

export type Action = "create" | "open" | "close" | "restore";
export function LibraryMenu({
  lib,
  action,
  settings,
}: {
  lib: Library | null;
  action: (a: Action) => void;
  settings: (tab: string) => void;
}) {
  return (
    <Menu
      label="Select library"
      disabled={!isTauri()}
      align="libraries"
      trigger={
        <>
          <Database size={16} />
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
  const folders = lib?.folders || [];
  const tags = lib?.tags || [];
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
          const I = [LayoutGrid, Clock3, Heart, Tag, Trash2][i];
          return (
            <button
              key={id}
              disabled={!lib}
              aria-current={scope === id ? "page" : undefined}
              onClick={() => go(id)}
            >
              <I size={17} />
              {title}
              <small>{count(lib?.counts[id])}</small>
            </button>
          );
        })}
        <Section name="Folders">
          {folders.length ? (
            folders.map(([id, name], i) => (
              <button
                key={id}
                aria-current={scope === "folder:" + id ? "page" : undefined}
                onClick={() => go("folder:" + id)}
              >
                <Folder className={"color c" + (i % 6)} fill="currentColor" />
                <span>{name}</span>
                <small>{count(lib?.counts["folder:" + id])}</small>
              </button>
            ))
          ) : (
            <p>No folders</p>
          )}
        </Section>
        <Section name="Smart Folders" />
        <Section name="Tags">
          {tags.length ? (
            tags.map(([id, name], i) => (
              <button
                key={id}
                aria-current={scope === "tag:" + id ? "page" : undefined}
                onClick={() => go("tag:" + id)}
              >
                <i className={"dot c" + (i % 6)} />
                <span>{name}</span>
                <small>{count(lib?.counts["tag:" + id])}</small>
              </button>
            ))
          ) : (
            <p>No tags</p>
          )}
        </Section>
        <Section name="Moodboards" />
      </nav>
      <div className="bottom">
        <Icon
          icon={Settings2}
          label="Settings"
          onClick={() => settings("General")}
        >
          Settings
        </Icon>
      </div>
    </>
  );
}

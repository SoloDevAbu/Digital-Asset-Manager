import { type RefObject } from "react";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  GalleryHorizontal,
  LayoutGrid,
  List,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Icon, Menu } from "./controls";
import { LibraryMenu, type Action } from "./Sidebar";
import { type Library, type Query } from "../library/types";
import { type Preferences, type Change } from "../library/preferences";
import { modifier } from "./shortcuts";

interface Props {
  onImport: () => void;
  title: string;
  lib: Library | null;
  query: Query;
  filter: (patch: Partial<Query>) => void;
  search: RefObject<HTMLInputElement | null>;
  text: string;
  type: (text: string) => void;
  back?: () => void;
  forward?: () => void;
  prefs: Preferences;
  change: Change;
  action: (a: Action) => void;
  settings: (s: string) => void;
}
export function Toolbar({
  onImport,
  title,
  lib,
  query,
  filter,
  search,
  text,
  type,
  back,
  forward,
  prefs,
  change,
  action,
  settings,
}: Props) {
  return (
    <>
      <header>
        {!prefs.sidebar && (
          <Icon
            icon={PanelLeftOpen}
            label="Show sidebar"
            onClick={() => change({ sidebar: true })}
          />
        )}
        <button aria-label="Back" title="Back" disabled={!back} onClick={back}>
          <ChevronLeft />
        </button>
        <button
          aria-label="Forward"
          title="Forward"
          disabled={!forward}
          onClick={forward}
        >
          <ChevronRight />
        </button>
        <h1>{title}</h1>
        <label className="search">
          <Search size={16} />
          <input
            ref={search}
            type="text"
            aria-label="Search assets"
            placeholder="Search assets…"
            disabled={!lib}
            maxLength={120}
            value={text}
            onChange={(e) => type(e.target.value)}
          />
          {text ? (
            <Icon icon={X} label="Clear search" onClick={() => type("")} />
          ) : (
            <kbd>{modifier} K</kbd>
          )}
        </label>
        <Icon
          label="Import"
          className="import"
          disabled={!lib}
          onClick={onImport}
          icon={Plus}
        >
          Import
        </Icon>
        <i className="divider" />
        <Icon
          label="Toggle inspector"
          disabled={!lib}
          icon={PanelRight}
          aria-pressed={prefs.inspector}
          onClick={() => change({ inspector: !prefs.inspector })}
        />
      </header>
      <div className="tools">
        {!prefs.sidebar && (
          <>
            <LibraryMenu lib={lib} settings={settings} action={action} />
            <Icon
              label="Settings"
              icon={Settings2}
              onClick={() => settings("General")}
            />
          </>
        )}
        <div className="modes">
          <Icon label="Grid view" icon={LayoutGrid} aria-pressed />
          <Icon label="Masonry view" icon={Columns3} disabled />
          <Icon label="List view" icon={List} disabled />
          <Icon label="Gallery view" icon={GalleryHorizontal} disabled />
        </div>
        <i className="divider" />
        <input
          className="zoom"
          type="range"
          aria-label="Thumbnail size"
          title="Thumbnail size"
          min={112}
          max={320}
          step={4}
          value={prefs.zoom}
          onChange={(e) => change({ zoom: +e.target.value })}
        />
        <div className="spacer" />
        <Menu
          label="Filter"
          trigger={
            <>
              <SlidersHorizontal />
              {query.format || "Filter"}
            </>
          }
        >
          {(close) => (
            <>
              <strong>File format</strong>
              {["", ...(lib?.formats || [])].map((f) => (
                <button
                  key={f}
                  onClick={() => {
                    filter({ format: f });
                    close();
                  }}
                >
                  {f || "All formats"}
                  {f === query.format && <Check />}
                </button>
              ))}
            </>
          )}
        </Menu>
        <Menu
          label="Sort"
          trigger={
            <>
              <ArrowUpDown />
              {query.order === "added" ? "Date added" : "Name"}
              <ChevronDown size={13} />
            </>
          }
        >
          {(close) =>
            (["added", "name"] as const).map((k) => (
              <button
                key={k}
                onClick={() => {
                  filter({ order: k });
                  close();
                }}
              >
                {k === "name" ? "Name A–Z" : "Newest first"}
                {query.order === k && <Check />}
              </button>
            ))
          }
        </Menu>
      </div>
    </>
  );
}

import { ScanSearch } from "lucide-react";
import { openAI } from "../ai/bridge";
import { ColorSearch } from "../colors/ColorSearch";
import { SearchBox } from "../discovery/Search";
import { useFinder } from "../discovery/store";
import { type RefObject } from "react";
import {
  CopyCheck,
  Unplug,
  ArrowUp,
  ArrowDown,
  Layers3,
  Settings2 as PreferencesIcon,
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
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import { Icon, Menu } from "./controls";
import { LibraryMenu, type Action } from "./Sidebar";
import { type Library, type Query } from "../library/types";
import { type Preferences, type Change } from "../library/preferences";
import { modes, sorts, groups } from "../library/types";
import { sizing } from "../library/preferences";
import { SortOptions, GroupOptions, ViewOptions } from "./ViewOptions";
import { modifier } from "./shortcuts";

interface Props {
  onImport: () => void;
  title: string;
  lib: Library | null;
  query: Query;
  filter: (patch: Partial<Query>) => void;
  search: RefObject<HTMLInputElement | null>;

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

  back,
  forward,
  prefs,
  change,
  action,
  settings,
}: Props) {
  const finder = useFinder();
  const { key, min, max, step } = sizing(prefs);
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
        {lib && (
          <Icon
            icon={ScanSearch}
            label="Semantic search"
            onClick={() => openAI()}
          />
        )}
        <SearchBox key={lib?.session} input={search} />
        {lib && (
          <ColorSearch key={"colors-" + lib.session} session={lib.session} />
        )}
        {lib && (
          <Icon
            label="Duplicate review"
            icon={CopyCheck}
            onClick={() => settings("duplicates")}
          />
        )}
        {lib && (
          <Icon
            label="External integrations"
            icon={Unplug}
            onClick={() => settings("integrations")}
          />
        )}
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
        {query.scope === "fonts" ? (
          <strong>By family</strong>
        ) : (
          <>
            <div className="modes">
              {modes.map((mode, i) => (
                <Icon
                  key={mode}
                  label={mode + " view"}
                  icon={[LayoutGrid, Columns3, List, GalleryHorizontal][i]}
                  aria-pressed={prefs.mode === mode}
                  onClick={() => change({ mode })}
                />
              ))}
            </div>
            <i className="divider" />
            <input
              className="zoom"
              type="range"
              aria-label="Thumbnail size"
              title="Thumbnail size"
              min={min}
              max={max}
              step={step}
              value={prefs[key]}
              onChange={(e) => change({ [key]: +e.target.value })}
            />
          </>
        )}
        <div className="spacer" />
        {lib && (
          <Icon
            icon={SlidersHorizontal}
            label="Advanced filters"
            title={modifier + " Shift F · Advanced filters"}
            aria-pressed={!!query.rules}
            onClick={() => finder.open("filters")}
          />
        )}
        <Menu
          label="Filter"
          trigger={
            <>
              <span>{query.format || "Format"}</span>
              <ChevronDown />
            </>
          }
        >
          {(close) => (
            <>
              <button
                disabled={!lib}
                onClick={() => {
                  close();
                  finder.open("filters");
                }}
              >
                <SlidersHorizontal />
                Advanced filters
              </button>
              <strong>File format</strong>
              {[
                "",
                ...(lib?.formats || []).filter(
                  (f) =>
                    query.scope !== "fonts" || /^(TTF|OTF|WOFF2?)$/.test(f),
                ),
              ].map((f) => (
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
              {prefs.direction === "asc" ? <ArrowUp /> : <ArrowDown />}
              <span>{sorts[prefs.order]}</span>
              <ChevronDown size={13} />
            </>
          }
        >
          {(close) => (
            <SortOptions prefs={prefs} change={change} close={close} />
          )}
        </Menu>
        {query.scope !== "fonts" && (
          <>
            <Menu
              label="Group by"
              trigger={
                <>
                  <Layers3 />
                  {prefs.group && <span>{groups[prefs.group]}</span>}
                </>
              }
            >
              {(close) => (
                <GroupOptions prefs={prefs} change={change} close={close} />
              )}
            </Menu>
            <Menu label="View preferences" trigger={<PreferencesIcon />}>
              {() => <ViewOptions prefs={prefs} change={change} />}
            </Menu>
          </>
        )}
      </div>
    </>
  );
}

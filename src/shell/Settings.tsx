import { ScanSearch } from "lucide-react";
import { openAI } from "../ai/bridge";
import * as Dialog from "@radix-ui/react-dialog";
import { OrganizationContext } from "../organization/store";
import { useContext, useEffect, useState, type ReactNode } from "react";
import {
  Settings2,
  ShieldCheck,
  Sun,
  Palette,
  Database,
  Gauge,
  HardDrive,
  Keyboard,
  Info,
  X,
} from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { LabelSettings } from "../organization/Tags";
import { Icon } from "./controls";
import { shortcuts } from "./shortcuts";
import { size, count, date, type Library } from "../library/types";
import type { Change, Preferences } from "../library/preferences";
import { Button } from "@/components/ui/button";

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const org = useContext(OrganizationContext);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <div className="dialog-title">
            <Dialog.Title>{title}</Dialog.Title>
            <Icon icon={X} label="Dismiss" onClick={close} />
          </div>
          {org?.error && (
            <div role="alert">
              {org.error}
              <Icon
                label="Dismiss error"
                icon={X}
                onClick={() => org.fail("")}
              />
            </div>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Create({
  close,
  create,
}: {
  close: () => void;
  create: (name: string) => void;
}) {
  const [name, set] = useState("");
  return (
    <Modal title="New library" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create(name.trim());
        }}
      >
        <label>
          Library name
          <input
            autoFocus
            placeholder="Studio Library"
            required
            maxLength={100}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <p>
          Choose a parent folder. A new folder will be created for this library.
        </p>
        <Button disabled={!name.trim()}>Choose location…</Button>
      </form>
    </Modal>
  );
}
const tabs = [
  "General",
  "Appearance",
  "Library",
  "Performance",
  "Storage and Cache",
  "Keyboard Shortcuts",
  "About",
  "Color labels",
];
export function Settings({
  tab,
  setTab,
  lib,
  prefs,
  change,
  resetCache,
}: {
  tab: string;
  setTab: (s: string) => void;
  lib: Library | null;
  prefs: Preferences;
  change: Change;
  resetCache: () => void;
}) {
  const [message, setMessage] = useState("");
  const [usage, show] = useState<Library | null>(lib);
  useEffect(() => {
    if (tab === "Storage and Cache" && lib)
      void invoke<Library>("storage_info", { session: lib.session })
        .then(show)
        .catch((e) => setMessage(String(e)));
  }, [tab, lib?.session]);
  async function trim(limit: number, rebuild = false) {
    if (!lib) return;
    try {
      await invoke("trim_cache", { session: lib.session, limit });
      resetCache();
      show(await invoke<Library>("storage_info", { session: lib.session }));
      setMessage(
        rebuild
          ? "Rebuilding visible previews. Others rebuild as you browse."
          : limit
            ? "Limit applied"
            : "Thumbnail cache cleared",
      );
    } catch (e) {
      setMessage(String(e));
    }
  }
  const toggle = (key: "reopen" | "reduced", label: string) => (
    <label>
      {label}
      <input
        type="checkbox"
        checked={prefs[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
    </label>
  );
  const select = (
    key: "theme" | "disk" | "memory" | "workers",
    label: string,
    opts: (string | number)[],
  ) => (
    <label>
      {label}
      <select
        value={prefs[key]}
        onChange={(e) => {
          const value = e.target.value;
          change({ [key]: key === "theme" ? value : +value });
          if (key === "disk") void trim(+value);
        }}
      >
        {opts.map((v) => (
          <option key={v} value={v}>
            {v}
            {["disk", "memory"].includes(key) ? " MB" : ""}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Modal title="Settings" close={() => setTab("")}>
      <div className="settings">
        <aside>
          {tabs.map((t, i) => (
            <Icon
              key={t}
              label={t}
              icon={
                [
                  Settings2,
                  Sun,
                  Database,
                  Gauge,
                  HardDrive,
                  Keyboard,
                  Info,
                  Palette,
                ][i]
              }
              aria-current={t === tab ? "page" : undefined}
              onClick={() => setTab(t)}
            >
              {t}
            </Icon>
          ))}
          <Icon
            label="Backup & Recovery"
            icon={ShieldCheck}
            disabled={!isTauri()}
            onClick={() => setTab("backup")}
          >
            Backup &amp; Recovery
          </Icon>
          {lib && (
            <Icon
              label="Local AI"
              icon={ScanSearch}
              onClick={() => openAI(0, "Settings")}
            >
              Local AI
            </Icon>
          )}
        </aside>
        <section>
          <h2>{tab}</h2>
          {tab === "Color labels" &&
            (lib ? <LabelSettings /> : <p>Open a library to manage labels.</p>)}
          {tab === "General" &&
            toggle("reopen", "Open default or last library on startup")}
          {["General", "Library", "Storage and Cache"].includes(tab) && (
            <Button disabled={!isTauri()} onClick={() => setTab("libraries")}>
              Manage libraries
            </Button>
          )}
          {tab === "Appearance" && (
            <>
              {select("theme", "Theme", ["System", "Light", "Dark"])}
              {toggle("reduced", "Reduce motion")}
            </>
          )}
          {tab === "Library" &&
            (lib ? (
              <>
                <h3>{lib.name}</h3>
                <p>{lib.path}</p>
                <p>Created {date(lib.created)}</p>
                <p>
                  {count(lib.counts.all)} assets · {count(lib.counts.trash)} in
                  trash
                </p>
              </>
            ) : (
              <p>No open library</p>
            ))}
          {tab === "Performance" && (
            <>
              {select("memory", "Thumbnail memory cache", [8, 16, 32, 64, 128])}
              {select("workers", "Background workers", [1, 2, 3, 4])}
            </>
          )}
          {tab === "Storage and Cache" && (
            <>
              {select(
                "disk",
                "Disk thumbnail cache",
                [16, 64, 128, 256, 512, 1024, 2048],
              )}
              {usage && (
                <p>
                  {size(usage.original_bytes ?? 0)} in managed originals ·{" "}
                  {size(usage.cache_bytes ?? 0)} in thumbnails
                </p>
              )}
              <Button disabled={!lib} onClick={() => trim(0)}>
                Clear thumbnails
              </Button>
              <button
                className="secondary"
                disabled={!lib}
                onClick={() => trim(0, true)}
              >
                Rebuild on demand
              </button>
              <p role="status">{message}</p>
            </>
          )}
          {tab === "Keyboard Shortcuts" &&
            Object.entries(shortcuts).map(([name, key]) => (
              <div className="binding" key={name}>
                {name}
                <kbd>{key}</kbd>
              </div>
            ))}
          {tab === "About" && (
            <>
              <h3>Digital Asset Manager</h3>
              <p>Version 0.1.0</p>
              <p>
                Local libraries for your creative work. Assets and metadata stay
                on your device.
              </p>
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}

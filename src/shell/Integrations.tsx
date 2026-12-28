import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Globe, FolderSync, ClipboardPaste } from "lucide-react";
import { Modal } from "./Settings";
import "./integrations.css";

const defaults = {
  include: "",
  exclude: "",
  tags: "",
  recursive: false,
  existing: false,
  folder: null as number | null,
  collection: null as number | null,
};
type Options = typeof defaults;
type Status = {
  connected: boolean;
  places: { folders: [number, string][]; collections: [number, string][] };
  log: string[];
  rules: { dir: string; enabled: boolean; options: Options }[];
};
export default function Integrations({
  session,
  close,
  paste,
}: {
  session: number;
  close: () => void;
  paste: () => Promise<string>;
}) {
  const [state, set] = useState<Status>(),
    [form, change] = useState(defaults),
    [edit, pick] = useState<number>(),
    [pending, wait] = useState(false),
    [notice, note] = useState("");
  async function run(action: string, index?: number) {
    wait(true);
    note("");
    try {
      const next = await invoke<Status | null>("integrations", {
        session,
        action,
        index,
        options: form,
      });
      if (next) {
        set(next);
        if (["add", "update", "remove"].includes(action)) {
          change(defaults);
          pick(undefined);
        }
      }
    } catch (e) {
      note(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run("status");
    const off = listen<{ message: string; session: number }>(
      "integration-update",
      ({ payload: p }) => {
        if (p.session === session)
          set((s) => s && { ...s, log: [p.message, ...s.log].slice(0, 30) });
      },
    ).catch(() => undefined);
    return () => {
      void off.then((f) => f?.());
    };
  }, [session]);
  return (
    <Modal title="External integrations" close={close}>
      <div className="integrations">
        <section>
          <div>
            <Globe size={17} />
            <strong>Browser capture</strong>
            <button
              disabled={pending || !state}
              onClick={() => run(state?.connected ? "disconnect" : "connect")}
            >
              {state?.connected ? "Disconnect" : "Enable for this session"}
            </button>
          </div>
          <p>
            Use the local DAM connector and extension. Captures go to this
            library until you switch or close it.
          </p>
          <div>
            <ClipboardPaste size={17} />
            <strong>Paste into current view</strong>
            <button
              disabled={pending}
              onClick={async () => {
                wait(true);
                try {
                  note(await paste());
                } catch (e) {
                  note(String(e));
                } finally {
                  wait(false);
                }
              }}
            >
              Paste files or image
            </button>
          </div>
        </section>
        <div>
          <FolderSync size={17} />
          <strong>Watched folders</strong>
        </div>
        <p>
          Copy new files while this library is open. Originals stay in place.
          Changes and deletions never sync back.
        </p>
        {state?.rules.map((r, i) => (
          <section key={r.dir}>
            <b>{r.dir}</b>
            <div>
              <small>
                {r.enabled ? "Enabled" : "Paused"} ·{" "}
                {r.options.recursive ? "Include subfolders" : "Top level"}
              </small>
              <button disabled={pending} onClick={() => run("toggle", i)}>
                {r.enabled ? "Pause" : "Resume"}
              </button>
              <button
                onClick={() => {
                  pick(i);
                  change({ ...r.options, existing: false });
                }}
              >
                Edit
              </button>
              <button disabled={pending} onClick={() => run("remove", i)}>
                Remove
              </button>
            </div>
          </section>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(edit === undefined ? "add" : "update", edit);
          }}
        >
          {(["folder", "collection"] as const).map((k) => (
            <label key={k}>
              {k}
              <select
                value={form[k] ?? ""}
                onChange={(e) =>
                  change({ ...form, [k]: Number(e.target.value) || null })
                }
              >
                <option value="">None</option>
                {state?.places[k === "folder" ? "folders" : "collections"].map(
                  ([id, name]) => (
                    <option value={id} key={id}>
                      {name}
                    </option>
                  ),
                )}
              </select>
            </label>
          ))}
          {(["include", "exclude", "tags"] as const).map((k) => (
            <label key={k}>
              {k}
              <input
                placeholder={
                  {
                    include: "All formats",
                    exclude: "e.g. mp4, mov",
                    tags: "Design, project",
                  }[k]
                }
                value={form[k]}
                onChange={(e) => change({ ...form, [k]: e.target.value })}
              />
            </label>
          ))}
          <span />
          {(["recursive", "existing"] as const).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={form[k]}
                onChange={(e) => change({ ...form, [k]: e.target.checked })}
              />
              {k === "recursive"
                ? " Include subfolders"
                : " Import existing files"}
            </label>
          ))}
          <button disabled={pending || !state} type="submit">
            {edit === undefined ? "Choose folder…" : "Update watch"}
          </button>
          {edit !== undefined && (
            <button
              type="button"
              onClick={() => {
                pick(undefined);
                change(defaults);
              }}
            >
              Cancel
            </button>
          )}
        </form>
        {notice && <div role="status">{notice}</div>}
        {state?.log.length ? (
          <details open>
            <summary>Session activity</summary>
            {state.log.map((item, i) => (
              <p key={i}>{item}</p>
            ))}
          </details>
        ) : null}
      </div>
    </Modal>
  );
}

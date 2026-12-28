import { useEffect, useRef, useState } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  FilePlus2,
  FolderPlus,
  CopyCheck,
  ChevronDown,
  ChevronRight,
  Pause,
  Play,
  X,
  CheckCircle2,
  FolderInput,
} from "lucide-react";
import { Modal } from "../shell/Settings";
import { Icon } from "../shell/controls";
import { count, type Library } from "../library/types";

export interface Report {
  stage: string;
  discovered: number;
  imported: number;
  duplicates: number;
  failed: number;
  scanned: boolean;
  errors: string[];
  matches: [string, number][];
}
export const finished = (s: string) => s === "Complete" || s === "Cancelled";
type Update = [Report, Library | null];
interface Props {
  active: { current: boolean };
  session: number;
  workers: number;
  open: boolean;
  direct?: string;
  close: () => void;
  update: (l: Library, destinationKind?: string) => void;
  locate: (id: number) => void;
  fail: (msg: string) => void;
}
export function Imports({
  active,
  session,
  workers,
  direct,
  open,
  close,
  update,
  locate,
  fail,
}: Props) {
  const [report, set] = useState<Report>();
  const [mini, minimize] = useState(false);
  const [drop, hover] = useState(false);
  const [pending, wait] = useState(false);
  const [stopping, stop] = useState(false);
  const previousDestination = useRef<[string, number] | undefined>(undefined);
  const started = useRef(0);
  const current = useRef(update);
  current.current = update;
  const done = report && finished(report.stage);
  const processed = report
    ? report.imported + report.duplicates + report.failed
    : 0;
  const left = report ? Math.max(0, report.discovered - processed) : 0;
  const elapsed = (Date.now() - started.current) / 1000;
  async function start(mode: string, destination?: [string, number]) {
    if (active.current) {
      minimize(false);
      return;
    }
    if (mode === "retry") destination = previousDestination.current;
    else previousDestination.current = destination;
    active.current = true;
    close();
    wait(true);
    stop(false);
    minimize(false);
    try {
      const progress = new Channel<Update>();
      const apply = ([info, lib]: Update) => {
        if (!started.current) started.current = Date.now();
        set(info);
        wait(false);
        if (lib) current.current(lib, destination?.[0]);
      };
      started.current = 0;
      progress.onmessage = apply;
      const final = await invoke<Update | null>("start_import", {
        session,
        mode,
        workers,
        progress,
        destination,
      });
      if (final) {
        apply(final);
        minimize(false);
      }
    } catch (e) {
      set(undefined);
      fail(String(e));
      try {
        current.current(await invoke<Library>("storage_info", { session }));
      } catch {
        /* library switched */
      }
    } finally {
      active.current = false;
      wait(false);
    }
  }
  const run = useRef(start);
  run.current = start;
  useEffect(() => {
    if (direct) void run.current(direct);
  }, [direct]);
  useEffect(() => {
    if (
      !("__TAURI_INTERNALS__" in window) ||
      !(
        window as unknown as {
          __TAURI_INTERNALS__: { transformCallback?: unknown };
        }
      ).__TAURI_INTERNALS__.transformCallback
    )
      return;
    let target: HTMLElement | null = null;
    let frame = 0;
    function mark(next: HTMLElement | null) {
      if (target !== next) {
        target?.removeAttribute("data-over");
        target = next;
        target?.setAttribute("data-over", "yes");
      }
    }
    const subscription = listen<[string, { x: number; y: number } | null]>(
      "library-drop",
      ({ payload: [kind, pos] }) => {
        cancelAnimationFrame(frame);
        if (document.querySelector(".mb-surface")) {
          if (kind === "drop" && pos)
            window.dispatchEvent(
              new CustomEvent("dam-board-files", {
                detail: {
                  x: pos.x / devicePixelRatio,
                  y: pos.y / devicePixelRatio,
                },
              }),
            );
          return;
        }
        const updateTarget = () => {
          const el =
            pos &&
            document
              .elementFromPoint(
                pos.x / window.devicePixelRatio,
                pos.y / window.devicePixelRatio,
              )
              ?.closest<HTMLElement>(
                '[data-drop="folder"],[data-drop="collection"]',
              );
          mark(el ?? null);
          hover(kind === "enter" && !el);
          if (kind === "drop") {
            void run.current(
              "drop",
              el ? [el.dataset.drop!, Number(el.dataset.id)] : undefined,
            );
            mark(null);
          }
        };
        if (kind === "enter") frame = requestAnimationFrame(updateTarget);
        else updateTarget();
      },
    );
    return () => {
      cancelAnimationFrame(frame);
      mark(null);
      void subscription.then((unlisten) => unlisten());
    };
  }, [session]);
  async function control(action: string) {
    if (action === "cancel") stop(true);
    try {
      await invoke("control_import", { action, session });
    } catch (e) {
      fail(String(e));
    }
  }
  return (
    <>
      {drop && (
        <div className="drop-mask">
          <FolderInput />
          Drop to copy into this library
        </div>
      )}
      {open && (
        <Modal title="Import assets" close={close}>
          <div className="import-options">
            {active.current ? (
              <button
                onClick={() => {
                  minimize(false);
                  close();
                }}
              >
                View current import
              </button>
            ) : (
              <>
                <p>
                  Drop files and folders anywhere in this window or choose a
                  source.
                </p>
                <button onClick={() => start("files")}>
                  <FilePlus2 />
                  <span>
                    <b>Choose files</b>
                    <small>Images, video, audio, documents and fonts</small>
                  </span>
                  <ChevronRight />
                </button>
                <button onClick={() => start("folders")}>
                  <FolderPlus />
                  <span>
                    <b>Choose folders</b>
                    <small>Include files in all subfolders</small>
                  </span>
                  <ChevronRight />
                </button>
                <p>
                  <CopyCheck /> Originals stay in place. Exact copies are
                  skipped.
                </p>
              </>
            )}
          </div>
        </Modal>
      )}
      {pending && !report && (
        <div role="status" className="transfer mini">
          Preparing import…
        </div>
      )}
      {report && !pending && (
        <aside
          className={"transfer" + (mini ? " mini" : "")}
          aria-label="Import activity"
          data-stage={report.stage}
        >
          <div className="transfer-head">
            <span className="transfer-symbol">
              {done ? <CheckCircle2 /> : <FolderInput />}
            </span>
            <div role="status">
              <b>
                {done
                  ? "Import " + report.stage.toLowerCase()
                  : stopping
                    ? "Cancelling…"
                    : report.stage}
              </b>
              <small>
                {count(report.discovered)} discovered
                {mini ? " · " + count(report.imported) + " imported" : ""}
              </small>
            </div>
            <div className="spacer" />
            {!done &&
              !stopping &&
              (report.stage === "Paused" ? (
                <Icon
                  label="Resume import"
                  icon={Play}
                  onClick={() => control("resume")}
                />
              ) : (
                <Icon
                  label="Pause import"
                  icon={Pause}
                  onClick={() => control("pause")}
                />
              ))}
            <Icon
              label={mini ? "Expand import" : "Minimize import"}
              icon={mini ? ChevronRight : ChevronDown}
              onClick={() => minimize(!mini)}
            />
            <Icon
              label={done ? "Dismiss import" : "Cancel import"}
              icon={X}
              onClick={() => (done ? set(undefined) : control("cancel"))}
            />
          </div>
          {!mini && (
            <>
              <progress
                aria-label="Import progress"
                max={Math.max(1, report.discovered)}
                value={processed}
              />
              <div className="transfer-numbers">
                {[
                  [report.imported, "Imported"],
                  [report.duplicates, "Duplicates"],
                  [report.failed, "Failed"],
                  [left, done ? "Not copied" : "Remaining"],
                ].map(([n, label]) => (
                  <div key={label}>
                    <b>{count(+n)}</b>
                    <small>{label}</small>
                  </div>
                ))}
              </div>
              {!done &&
                report.scanned &&
                elapsed > 3 &&
                processed >= 20 &&
                left > 0 &&
                report.stage !== "Paused" && (
                  <small>
                    About {Math.ceil((left * elapsed) / processed)} seconds left
                  </small>
                )}
              {report.matches.length > 0 && (
                <details>
                  <summary>
                    Find existing assets · {report.matches.length}
                  </summary>
                  {report.matches.map(([name, id], i) => (
                    <button
                      key={i}
                      onClick={() => {
                        locate(id);
                        minimize(true);
                      }}
                    >
                      {name}
                      <ChevronRight />
                    </button>
                  ))}
                </details>
              )}
              {report.failed > 0 && (
                <details>
                  <summary>Review errors · {report.errors.length}</summary>
                  {report.errors.map((e, i) => (
                    <p key={i}>{e}</p>
                  ))}
                </details>
              )}
              {done && report.failed > 0 && (
                <button className="secondary" onClick={() => start("retry")}>
                  Retry failed imports
                </button>
              )}
            </>
          )}
        </aside>
      )}
    </>
  );
}

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  Activity,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  DatabaseBackup,
  FolderOpen,
  HardDrive,
  History as Clock,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "../../shell/Settings";
import { bytes, type Library } from "../types";
import { Health, type Repair } from "./Health";
import { History, Restore, when, type PointAction } from "./History";
import { Plan } from "./Plan";
import {
  BackupSession,
  nextBackup,
  tasks,
  type Action,
  type Health as Report,
  type Mode,
  type Point,
} from "./session";
import "./backup.css";

type Props = {
  lib: Library | null;
  service: BackupSession;
  close: () => void;
  libraries: () => void;
  repaired: (kind: Repair) => void;
};
const passive = new Set<Action>(["list", "choose", "browse", "save", "pin"]);

export default function BackupManager({
  lib,
  service,
  close,
  libraries,
  repaired,
}: Props) {
  const [tab, show] = useState<"history" | "plan" | "health">("history");
  const [mode, chooseMode] = useState<Mode>();
  const [restore, select] = useState<Point>();
  const [report, review] = useState<Report>();
  const [restored, done] = useState(false);
  const [retry, setRetry] = useState<() => void>();
  const { action, prefs, view, progress, error, stopping, message } =
    useSyncExternalStore(service.subscribe, service.read);
  useEffect(() => service.open(), [service]);
  const working = !!action && !passive.has(action);
  const external = !!view?.external;
  const creating =
    action === "scheduled" || action === "full" || action === "incremental";
  const location = view?.location;
  const due = nextBackup(prefs);
  const ready = lib && !external && prefs?.destination;
  const selectedMode = mode ?? prefs?.mode ?? "incremental";
  const [doneBytes, total] = progress || [0, 0];
  const size = bytes(doneBytes) + (total ? " of " + bytes(total) : "");
  function back() {
    if (action && !creating) return;
    if (restore) select(undefined);
    else close();
  }
  async function run(
    kind: Action,
    options?: Parameters<BackupSession["run"]>[1],
  ) {
    done(false);
    setRetry(
      ["list", "choose", "browse", "full", "incremental", "health"].includes(
        kind,
      )
        ? () => () => void run(kind, options)
        : undefined,
    );
    const result = await service.run(kind, options);
    if (!result) return;
    if (kind === "health") review(result.health ?? undefined);
    else if (kind === "thumbnails" || kind === "search") {
      review(result.health ?? undefined);
      repaired(kind);
    } else if (kind === "restore") {
      select(undefined);
      done(true);
    } else if (["list", "save", "browse", "choose"].includes(kind)) {
      chooseMode(undefined);
      show("history");
    }
  }
  function inspect(kind: PointAction, point: Point) {
    if (kind === "restore") select(point);
    else void run(kind, { id: point.id });
  }
  const errorMessage =
    error || (!external && !restore && tab === "history" && prefs?.lastError);
  return (
    <Modal title="Backup & Recovery" close={back}>
      <div className="backup">
        {working && (
          <div className="bu-job">
            <div className="bu-symbol">
              <DatabaseBackup />
            </div>
            <h3>{tasks[action]}</h3>
            <progress
              max={total || 1}
              value={total ? doneBytes : undefined}
              aria-label={tasks[action]}
            />
            <p role="status">
              {progress && (doneBytes || total) ? size : "Checking files…"}
            </p>
            <p>Keep storage connected until this operation finishes.</p>
            <div className="bu-actions">
              <button
                disabled={stopping}
                className="secondary"
                onClick={() => service.cancel()}
              >
                {stopping ? "Cancelling…" : "Cancel operation"}
              </button>
              {creating && <Button onClick={close}>Run in background</Button>}
            </div>
            {error && <div role="alert">{error}</div>}
          </div>
        )}
        <fieldset hidden={working} disabled={!!action} className="bu-body">
          {!restore && (
            <div className="bu-tabs">
              <button
                aria-pressed={tab === "history"}
                onClick={() => show("history")}
              >
                <Clock />
                History
              </button>
              {lib && (
                <>
                  <button
                    aria-pressed={tab === "plan"}
                    disabled={external || !prefs}
                    onClick={() => show("plan")}
                  >
                    <CalendarClock />
                    Backup plan
                  </button>
                  <button
                    aria-pressed={tab === "health"}
                    onClick={() => show("health")}
                  >
                    <Activity />
                    Library health
                  </button>
                </>
              )}
              <div className="spacer" />
              {external && lib ? (
                <button onClick={() => run("list")}>
                  <ArrowLeft />
                  My backups
                </button>
              ) : (
                <button onClick={() => run("browse")}>
                  <FolderOpen />
                  Open backups…
                </button>
              )}
            </div>
          )}
          {action && !working && (
            <div role="status" className="bu-note">
              {tasks[action]}…
            </div>
          )}
          {!action && errorMessage && (
            <div role="alert" className="bu-note">
              <TriangleAlert />
              <div>
                {errorMessage}
                <small>
                  Check access and free space, reconnect the drive or choose
                  another location.
                </small>
              </div>
              {error && retry && <button onClick={retry}>Retry</button>}
            </div>
          )}
          {!action && !error && !restore && (message || restored) && (
            <div role="status" className="bu-note">
              <CheckCircle2 />
              {message || "Restored a separate library."}
              {restored && (
                <button className="secondary" onClick={libraries}>
                  Manage libraries
                </button>
              )}
            </div>
          )}
          {restore ? (
            <Restore
              point={restore}
              run={(name) => run("restore", { id: restore.id, name })}
              cancel={() => select(undefined)}
            />
          ) : tab === "health" ? (
            <>
              <div className="bu-caption">Active library · {lib?.name}</div>
              <Health report={report} run={run} />
            </>
          ) : (
            <>
              <div className="bu-summary">
                <div className="bu-row">
                  <div className="bu-symbol">
                    <ShieldCheck />
                  </div>
                  <div className="bu-title">
                    <h2>
                      {external
                        ? "Recovery archive"
                        : lib?.name || "Restore a library"}
                    </h2>
                    <p>
                      {external
                        ? "Inspect and restore backups from another location."
                        : !lib
                          ? "You can recover a library without opening the original."
                          : prefs?.last
                            ? "Last successful backup · " + when(prefs.last)
                            : "No successful backup recorded on this device"}
                    </p>
                  </div>
                  {ready && tab === "history" && (
                    <div className="bu-actions">
                      <select
                        aria-label="Backup mode"
                        value={selectedMode}
                        onChange={(e) => chooseMode(e.target.value as Mode)}
                      >
                        <option value="full">Full</option>
                        <option value="incremental">Incremental</option>
                      </select>
                      <Button
                        className="backup-create"
                        onClick={() => run(selectedMode)}
                      >
                        <DatabaseBackup />
                        Back up now
                      </Button>
                    </div>
                  )}
                </div>
                <div className="bu-destination">
                  <HardDrive />
                  <span>
                    {location ||
                      (!external && prefs?.destination) ||
                      (lib
                        ? "Choose a destination outside the library"
                        : "Choose a backup folder on a local or connected drive")}
                  </span>
                  {view?.available != null && (
                    <strong>{bytes(view.available)} free</strong>
                  )}
                  {lib && !external ? (
                    <button className="secondary" onClick={() => run("choose")}>
                      {prefs?.destination ? "Change…" : "Choose destination…"}
                    </button>
                  ) : (
                    <button className="secondary" onClick={() => run("browse")}>
                      {external ? "Change…" : "Browse…"}
                    </button>
                  )}
                  {location && !external && (
                    <button
                      aria-label="Refresh history"
                      title="Refresh history"
                      onClick={() => run("list")}
                    >
                      <RefreshCw />
                    </button>
                  )}
                </div>
                {!external && view?.sameVolume && (
                  <p className="bu-warning">
                    <TriangleAlert />
                    Same volume as the library. Choose a different device to
                    protect against drive failure.
                  </p>
                )}
              </div>
              {tab === "plan" && prefs ? (
                <Plan
                  prefs={prefs}
                  save={(prefs) => run("save", { prefs })}
                  cancel={() => show("history")}
                />
              ) : view?.points.length ? (
                <History
                  key={view.location}
                  points={view.points}
                  inspect={inspect}
                  external={external}
                />
              ) : (
                !action && (
                  <div className="bu-empty">
                    <Clock />
                    <h3>
                      {external
                        ? "No recovery points found"
                        : "No recovery points here yet"}
                    </h3>
                    <p>
                      {!lib || external
                        ? "Select the folder containing the backups you want to recover."
                        : ready
                          ? "Create a backup to protect your files, edits, metadata and Trash."
                          : "Store backups on a different physical drive. You can also open existing backups for recovery."}
                    </p>
                  </div>
                )
              )}
              {tab === "history" && ready && (
                <div className="bu-foot">
                  <CalendarClock />
                  {due === undefined
                    ? "Scheduling off"
                    : (prefs.remind ? "Reminder" : "Next backup") +
                      (due > Date.now() ? " · " + when(due / 1000) : " due")}
                  <span>·</span>
                  {prefs.keep
                    ? "Keep " + prefs.keep + " plus protected points"
                    : "Keep all points"}
                  <button onClick={() => show("plan")}>Edit plan</button>
                </div>
              )}
            </>
          )}
        </fieldset>
      </div>
    </Modal>
  );
}

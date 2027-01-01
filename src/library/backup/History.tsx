import { useState } from "react";
import {
  Archive,
  CircleCheck,
  CircleDashed,
  FileClock,
  FileSearch,
  Pin,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { bytes, count } from "../types";
import type { Point } from "./session";

const states = {
  verified: [CircleCheck, "Verified"],
  partial: [FileSearch, "Partially verified"],
  incomplete: [TriangleAlert, "Incomplete"],
  damaged: [TriangleAlert, "Damaged"],
  unchecked: [CircleDashed, "Unchecked"],
} as const;
const stamp = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});
export const when = (time: number) => {
  const date = new Date(time * 1000);
  return Number.isFinite(date.getTime()) ? stamp.format(date) : "Unavailable date";
};
function Badge({ status }: { status: Point["status"] }) {
  const [Icon, text] = states[status];
  return (
    <span data-status={status} className="bu-badge">
      <Icon />
      {text}
    </span>
  );
}
const title = (item: Point) =>
  item.created ? when(item.created) : "Unavailable date";

export type PointAction = "verify" | "quick" | "pin" | "restore";
export function History({
  points,
  external,
  inspect,
}: {
  points: Point[];
  external: boolean;
  inspect: (action: PointAction, point: Point) => void;
}) {
  const [selected, select] = useState<string>();
  const [page, go] = useState(0);
  const pageSize = 24;
  const offset = Math.min(
    page * pageSize,
    Math.floor((points.length - 1) / pageSize) * pageSize,
  );
  const shown = points.slice(offset, offset + pageSize);
  const item = shown.find((p) => p.id === selected) || shown[0];
  const problem = item.status === "damaged" || item.status === "incomplete";
  return (
    <div className="bu-history">
      <div className="bu-timeline">
        <h3>
          <FileClock />
          Recovery points <small>{count(points.length)}</small>
        </h3>
        <div className="backup-list">
          {shown.map((point) => (
            <button
              key={point.id}
              aria-pressed={point.id === item.id}
              onClick={() => select(point.id)}
            >
              <span>
                <strong>{title(point)}</strong>
                <small>
                  {point.mode === "full" ? "Full" : "Incremental"} ·{" "}
                  {bytes(point.bytes)}
                </small>
              </span>
              {point.pinned && <Pin aria-label="Pinned" />}
              <span title={states[point.status][1]}>
                <Badge status={point.status} />
              </span>
            </button>
          ))}
        </div>
        {points.length > pageSize && (
          <div className="bu-pages">
            <button
              disabled={offset === 0}
              onClick={() => go(offset / pageSize - 1)}
            >
              Newer
            </button>
            <small>
              {offset + 1}–{offset + shown.length}
            </small>
            <button
              disabled={offset + pageSize >= points.length}
              onClick={() => go(offset / pageSize + 1)}
            >
              Older
            </button>
          </div>
        )}
      </div>
      <div className="bu-point">
        <div className="bu-row">
          <h3 title={item.id}>
            <Archive />
            {item.library || "Unknown library"}
          </h3>
          {!external && item.status !== "incomplete" && (
            <button
              aria-pressed={item.pinned}
              onClick={() => inspect("pin", item)}
            >
              <Pin />
              {item.pinned ? "Unpin" : "Pin"}
            </button>
          )}
        </div>
        <p>
          {title(item)} ·{" "}
          {item.mode === "full" ? "Full backup" : "Incremental backup"}
        </p>
        <div className="bu-facts">
          <div>
            Assets<strong>{count(item.count)}</strong>
          </div>
          <div>
            Restore size<strong>{bytes(item.bytes)}</strong>
          </div>
          <div>
            New data<strong>{bytes(item.added)}</strong>
          </div>
        </div>
        <div className="bu-row">
          <span>Last check</span>
          <Badge status={item.status} />
        </div>
        {problem ? (
          <p>
            This point cannot be restored in its current state. Reconnect the
            backup drive and verify it again, or select another point.
          </p>
        ) : (
          <p>
            Quick checks cover structure and sizes. Complete verification reads
            every file and checks its digest. Restore always verifies the
            contents.
          </p>
        )}
        <div className="bu-actions">
          <button
            className="secondary"
            disabled={item.status === "incomplete"}
            onClick={() => inspect("quick", item)}
          >
            Quick check
          </button>
          <button
            className="secondary"
            disabled={item.status === "incomplete"}
            onClick={() => inspect("verify", item)}
          >
            <ShieldCheck />
            Verify all
          </button>
          <Button disabled={problem} onClick={() => inspect("restore", item)}>
            <RotateCcw />
            Restore…
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Restore({
  point,
  run,
  cancel,
}: {
  point: Point;
  run: (name: string) => void;
  cancel: () => void;
}) {
  const [name, set] = useState(point.library.slice(0, 80) + " restored");
  return (
    <form
      className="backup-restore"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) run(name.trim());
      }}
    >
      <h3>
        <RotateCcw />
        Restore as a new library
      </h3>
      <p>
        {point.library} · {title(point)}
      </p>
      <div className="bu-row">
        <Badge status={point.status} />
        <span>
          {count(point.count)} assets · {bytes(point.bytes)} plus working space
        </span>
      </div>
      <label>
        New folder name
        <input
          value={name}
          required
          maxLength={120}
          autoFocus
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <p>
        Choose a parent folder. The app verifies the backup and creates a
        separate library with a new identity. Existing files and the current
        library stay intact.
      </p>
      <p>
        Reconnect browser capture, set up watched folders and enable Local AI
        separately after restoring.
      </p>
      <div className="bu-actions">
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
        <Button type="submit" disabled={!name.trim()}>
          Choose restore location…
        </Button>
      </div>
    </form>
  );
}

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  Columns2,
  ShieldCheck,
  Search,
  Images,
  Trash2,
} from "lucide-react";
import { type Asset, type Library, size, date, count } from "../library/types";
import { useOrg, type Request } from "../organization/store";
import { Modal } from "../shell/Settings";
import { Preview } from "../assets/Preview";
import Quick from "../preview/Quick";
import { task, cancel } from "./api";
import "./tools.css";
type Copy = Asset & { path: string; original: string; digest: string };
type Row = {
  left: Copy;
  right?: Copy;
  distance: number;
  group: number;
  source?: string;
  status?: string;
  checked?: number;
};
type Results = {
  total: number;
  rows: Row[];
  start?: number;
  indexed?: number;
  checked?: number;
  errors?: number;
};
type Status = {
  session: number;
  state: string;
  done: number;
  total: number;
  failed: number;
};
function Index({ session }: { session: number }) {
  const [p, set] = useState<Status>();
  const { fail } = useOrg();
  function control(action: string) {
    return invoke<Status>("color_index", { session, action }).then(set, (e) =>
      fail(String(e)),
    );
  }
  useEffect(() => {
    void control("status");
    const stop = listen<Status>("color-progress", ({ payload }) => {
      if (payload.session === session) set(payload);
    }).catch(() => undefined);
    return () => {
      void stop.then((f) => f?.());
    };
  }, [session]);
  const active = p?.state === "running",
    paused = p?.state === "paused";
  return (
    <div className="bt-row">
      <Images size={15} />
      <strong>Shared image index</strong>
      <span role="status">
        {p?.state
          ? p.state +
            " · " +
            count(p.done) +
            " / " +
            count(p.total) +
            (p.failed ? " · " + p.failed + " unsupported" : "")
          : "Colors and fingerprints"}
      </span>
      <button
        onClick={() => control(active ? "pause" : paused ? "resume" : "start")}
      >
        {active ? "Pause" : paused ? "Resume" : "Index library"}
      </button>
      {(active || paused) && (
        <button onClick={() => control("cancel")}>Cancel indexing</button>
      )}
    </div>
  );
}
export default function Review({
  close,
  update,
}: {
  close: () => void;
  update: (v: Library) => void;
}) {
  const { lib, cache, go, fail } = useOrg();
  const { session } = lib;
  const [visual, tab] = useState(false),
    [limit, tolerance] = useState(12);
  const [data, set] = useState<Results>(),
    [offset, scroll] = useState(0);
  const [busy, run] = useState(""),
    [done, report] = useState(0);
  const [pair, compare] = useState<Copy[]>(),
    [confirm, summary] = useState<{
      keeper: Copy;
      other: Copy;
      request: Request;
      bytes: number;
    }>(),
    [merge, combine] = useState(false);
  const [chosen, choose] = useState<{ key: string; id: number }>();
  const list = useRef<HTMLDivElement>(null);
  const ticket = useRef(0);
  const call = <T,>(request: Request) =>
    task<T>(session, "review_assets", request, report);
  async function perform(action: string, request: Request = {}) {
    const id = ++ticket.current;
    run(action);
    report(0);
    fail("");
    try {
      let result = await call<Results & Library & { bytes: number }>({
        action,
        limit,
        ...request,
      });
      if (ticket.current !== id) return;
      if (action === "confirm") {
        const row = data?.rows.find((x) => x.right?.id === request.member)!;
        const keeper = row.left.id === request.keep ? row.left : row.right!;
        summary({
          keeper,
          other: keeper === row.left ? row.right! : row.left,
          request,
          bytes: result.bytes,
        });
        return;
      }
      if (action === "trash") {
        update(result);
        summary(undefined);
        combine(false);
      }
      if (["dismiss", "ignore", "reset", "trash"].includes(action)) {
        choose(undefined);
        set(undefined);
        result = await call({ action: "compare", limit });
      }
      if (result && ticket.current === id) {
        set(result);
        actual.current = 0;
        scroll(0);
        if (list.current) list.current.scrollTop = 0;
      }
    } catch (e) {
      fail(String(e));
    } finally {
      if (ticket.current === id) run("");
    }
  }
  useEffect(() => {
    void perform("recent");
    return () => {
      ticket.current++;
      void call({ action: "close" }).catch(() => {});
    };
  }, [session]);
  const height = visual ? 226 : 122;
  const n = visual ? (data?.total ?? 0) : (data?.rows.length ?? 0);
  const step = Math.min(height, 12000000 / Math.max(1, n));
  const actual = useRef(0);
  const top = Math.max(0, Math.min(Math.floor(offset / step) - 2, n - 6));
  useEffect(() => {
    if (!visual || busy || !data || !n || pair || confirm) return;
    const start = data.start ?? 0;
    if (top >= start && Math.min(n, top + 9) <= start + data.rows.length)
      return;
    let live = true;
    void call<Results>({ action: "page", start: Math.max(0, top - 14) }).then(
      (v) => {
        if (live) set(v);
      },
      (e) => {
        if (live) fail(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [visual, busy, top, data, pair, confirm]);
  useEffect(() => {
    if (!pair && list.current) list.current.scrollTop = actual.current;
  }, [pair]);
  if (pair)
    return (
      <Quick initial={[0, 1]} fixed={pair} close={() => compare(undefined)} />
    );
  const locate = (a: Copy) => {
    close();
    go(a.trashed ? "trash" : "asset:" + a.id);
  };
  const identity = (a: Copy) => (
    <div className="bt-copy">
      <div className="bt-thumb">
        <Preview cache={cache} source={a.preview} format={a.format} />
      </div>
      <div>
        <strong title={a.original}>{a.name}</strong>
        <span>
          {a.format} · {a.width ? a.width + " × " + a.height + " · " : ""}
          {size(a.bytes)}
        </span>
        <span>
          {date(a.modified || a.added)} {a.stars ? " · ★ " + a.stars : ""}
        </span>
        <small title={lib.path + "/" + a.path}>{a.path}</small>
        <button onClick={() => locate(a)}>
          {a.trashed ? "View Trash" : "Locate asset"}
        </button>
      </div>
    </div>
  );
  return (
    <Modal
      title="Duplicate review"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="bt bt-review">
        {confirm ? (
          <div className="bt-confirm">
            <h2>Review before moving to Trash</h2>
            <div className="bt-pair">
              <div>
                <b>Keep</b>
                {identity(confirm.keeper)}
              </div>
              <div>
                <b>Move to Trash</b>
                {identity(confirm.other)}
              </div>
            </div>
            <p>
              Both files passed SHA-256 verification. Up to{" "}
              {size(confirm.bytes)} can be recovered after permanently emptying
              Trash. This clears edit history. External files stay in place.
            </p>
            <label>
              <input
                type="checkbox"
                checked={merge}
                onChange={(e) => combine(e.target.checked)}
              />{" "}
              Combine tags and collections, fill missing rating and editable
              fields
            </label>
            <p>
              Existing keeper values win. Conflicting values and annotations
              stay with the other copy in Trash. Restore it before emptying
              Trash to resolve differences.
            </p>
            <div className="bt-row">
              <button disabled={!!busy} onClick={() => summary(undefined)}>
                Go back
              </button>
              <button
                className="bt-danger"
                disabled={!!busy}
                onClick={() => perform("trash", { ...confirm.request, merge })}
              >
                <Trash2 /> Move one asset to Trash
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="bt-tabs">
              {["Exact matches", "Visually similar"].map((text, i) => (
                <button
                  key={text}
                  disabled={!!busy}
                  aria-pressed={visual === !!i}
                  onClick={() => {
                    tab(!!i);
                    choose(undefined);
                    set(undefined);
                    actual.current = 0;
                    scroll(0);
                    void perform(i ? "compare" : "recent");
                  }}
                >
                  {i ? <Columns2 /> : <ShieldCheck />}
                  {text}
                </button>
              ))}
            </div>
            <fieldset disabled={!!busy} className="bt-controls">
              {visual ? (
                <>
                  <Index session={session} />
                  <div className="bt-row">
                    <label>
                      Distance ≤ {limit} bits
                      <input
                        type="range"
                        min={0}
                        max={15}
                        value={limit}
                        onChange={(e) => {
                          tolerance(+e.target.value);
                          set(undefined);
                          choose(undefined);
                        }}
                      />
                    </label>
                    <span>Fewer differing bits means a closer match.</span>
                    <button onClick={() => perform("reset")}>
                      Reset ignored
                    </button>
                    <button
                      className="bt-primary"
                      onClick={() => perform("compare")}
                    >
                      <Search />
                      Compare indexed
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="bt-row">
                    <button onClick={() => perform("recent")}>
                      Import history
                    </button>
                    <button onClick={() => perform("verify")}>
                      Verify changes
                    </button>
                    <button onClick={() => perform("deep")}>
                      Recheck all bytes
                    </button>
                    <div className="spacer" />
                    <button onClick={() => perform("files")}>
                      Check files
                    </button>
                    <button
                      className="bt-primary"
                      onClick={() => perform("folders")}
                    >
                      Check folder
                    </button>
                  </div>
                  <p>
                    Matching digests are blocked at import. External checks are
                    read only. Prevented matches reclaim 0 bytes.
                  </p>
                </>
              )}
            </fieldset>
            {data && (
              <div className="bt-metrics">
                <b>
                  {count(data.total)} {visual ? "pairs" : "matches"}
                </b>
                {visual
                  ? count(data.indexed) +
                    " indexed · Largest resolution suggested first"
                  : data.checked !== undefined
                    ? count(data.checked) +
                      " checked · " +
                      count(data.errors) +
                      " issues · first 1,000 results"
                    : "Recent import matches · up to 30 per import"}
              </div>
            )}
            <div
              className="bt-list"
              ref={list}
              onScroll={(e) => {
                const y = (actual.current = e.currentTarget.scrollTop);
                if (Math.floor(y / step) !== Math.floor(offset / step))
                  scroll(y);
              }}
            >
              {!n && !busy ? (
                <div className="bt-empty">
                  <ShieldCheck />
                  <h2>
                    {visual ? "No pairs to review" : "No matches to review"}
                  </h2>
                  <p>
                    {visual
                      ? "Index existing images, then compare indexed assets."
                      : "Check files or folders against the library without importing."}
                  </p>
                </div>
              ) : (
                <div
                  style={{
                    position: "relative",
                    height: n * step + (n ? 6 * (height - step) : 0),
                  }}
                >
                  {Array.from(
                    { length: Math.min(10, Math.max(n - top, 0)) },
                    (_, i) => {
                      const row = data?.rows[top + i - (data.start ?? 0)];
                      if (!row) return null;
                      const { left: a, right: b } = row;
                      const key = a.id + "-" + b?.id;
                      const keeper =
                        chosen?.key === key ? chosen.id : undefined;
                      const req = {
                        anchor: a.id,
                        member: b?.id,
                        first: a.digest,
                        second: b?.digest,
                        keep: keeper,
                      };
                      return (
                        <fieldset
                          disabled={!!busy}
                          className="bt-result"
                          key={top + i}
                          style={{
                            top: top * step + i * height,
                            height: height - 10,
                          }}
                        >
                          {b ? (
                            <>
                              <div className="bt-row">
                                <b className="bt-badge">
                                  {((100 * (128 - row.distance)) / 128).toFixed(
                                    1,
                                  )}
                                  % bits alike
                                </b>
                                <span>
                                  Group #{a.id} · {row.group} images
                                </span>
                                <button onClick={() => compare([a, b])}>
                                  <Columns2 /> Compare
                                </button>
                                <button onClick={() => perform("dismiss", req)}>
                                  Dismiss pair
                                </button>
                                <button onClick={() => perform("ignore", req)}>
                                  Ignore group
                                </button>
                              </div>
                              <div className="bt-pair">
                                {[a, b].map((x) => (
                                  <div key={x.id}>
                                    {identity(x)}
                                    <button
                                      aria-pressed={x.id === keeper}
                                      onClick={() => choose({ key, id: x.id })}
                                    >
                                      {keeper === x.id && <Check />}Keep{" "}
                                      {x === a ? "left · suggested" : "right"}
                                    </button>
                                  </div>
                                ))}
                              </div>
                              <button
                                className="bt-next bt-primary"
                                disabled={keeper === undefined}
                                onClick={() => perform("confirm", req)}
                              >
                                Review cleanup
                              </button>
                            </>
                          ) : (
                            <div className="bt-pair">
                              {identity(a)}
                              <div>
                                <b>{row.status}</b>
                                <span title={row.source}>{row.source}</span>
                                <small>
                                  {row.checked ? date(row.checked) : ""}
                                </small>
                              </div>
                            </div>
                          )}
                        </fieldset>
                      );
                    },
                  )}
                </div>
              )}
            </div>
          </>
        )}
        {busy && (
          <div className="bt-row bt-progress" role="status">
            Working · {count(done)} checked{" "}
            {busy !== "recent" && (
              <button onClick={() => cancel(session)}>Cancel</button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  Copy,
  Star,
  Trash2,
  PanelsTopLeft,
  ClipboardPaste,
  Pencil,
  Plus,
  X,
  PanelRight,
  Images,
  Play,
  Expand,
  Download,
  MousePointer2,
  Hand,
  Type,
  StickyNote,
  Square,
  Circle,
  MoveUpRight,
  Minus,
  Palette,
  Frame,
  Undo2,
  Redo2,
  Map,
  Grid2X2,
  Magnet,
  Scan,
  Focus,
} from "lucide-react";
import { useOrg, selection } from "../organization/store";
import { date, type Asset, type Library } from "../library/types";
import { Preview } from "../assets/Preview";
import { command, type Card, type Status } from "./store";
import { Controller } from "./controller";
import { type Board, type Point, type Kind, specimen, world } from "./model";
import { Drawer, Export, Properties, Icon } from "./Panels";
import "./boards.css";

const Quick = lazy(() => import("../preview/Quick"));
interface Props {
  drop?: object;
  close: () => void;
  saved: (info: Library) => void;
}
export default function Workspace(props: Props) {
  const org = useOrg(),
    session = org.lib.session;
  const modal = useRef<HTMLDialogElement>(null);
  const [board, open] = useState<Board>(),
    [items, list] = useState<Card[]>([]),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [search, find] = useState(""),
    [mode, sort] = useState("modified"),
    [fav, star] = useState(false),
    [start, page] = useState(0);
  const [rev, refresh] = useReducer((n) => n + 1, 0);
  const [edit, form] = useState<{
    action: string;
    id?: number;
    name: string;
  }>();
  const [drop, consume] = useState(props.drop);
  useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (board) return;
    let active = true;
    const timer = setTimeout(
      () =>
        command<Card[]>(session, {
          action: "list",
          search,
          mode,
          value: Number(fav),
          start,
        })
          .then((v) => {
            if (active) list(v);
          })
          .catch((e) => {
            if (active) fail(String(e));
          }),
      search ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [board, session, search, mode, fav, start, rev]);
  async function act(action: string, id?: number, name?: string) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const result = await command<Board | number>(session, {
        action,
        id,
        name,
      });
      if (action === "open") open(result as Board);
      else if (action === "create" || action === "duplicate")
        open(await command<Board>(session, { action: "open", id: result }));
      else {
        refresh();
        if (action === "remove") page(0);
      }
      form(undefined);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <dialog
      ref={modal}
      role="dialog"
      aria-label="Moodboards"
      className="mb-root"
      data-session={session}
      onCancel={(e) => {
        e.preventDefault();
        if (!board && !busy) {
          if (edit) form(undefined);
          else props.close();
        }
      }}
    >
      {board ? (
        <Studio
          {...props}
          drop={drop}
          board={board}
          back={() => {
            consume(undefined);
            open(undefined);
          }}
        />
      ) : (
        <>
          <header>
            <PanelsTopLeft color="var(--accent)" />
            <h2>Moodboards</h2>
            <span className="spacer" />
            <Icon
              icon={X}
              label="Close moodboards"
              click={props.close}
              disabled={busy}
            />
          </header>
          <section className="mb-library">
            <div className="mb-row">
              <h1>{drop ? "Add selection to a board" : "Your boards"}</h1>
              <span className="spacer" />
              <input
                type="search"
                placeholder="Search boards"
                value={search}
                onChange={(e) => {
                  find(e.target.value);
                  page(0);
                }}
              />
              <select
                aria-label="Sort boards"
                value={mode}
                onChange={(e) => {
                  sort(e.target.value);
                  page(0);
                }}
              >
                <option value="modified">Last modified</option>
                <option value="recent">Recently opened</option>
                <option value="name">Name</option>
              </select>
              <Icon
                icon={Star}
                label="Favorite boards"
                active={fav}
                click={() => {
                  star(!fav);
                  page(0);
                }}
              />
              <button
                className="mb-primary"
                onClick={() => form({ action: "create", name: "" })}
              >
                <Plus size={16} />
                New board
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
            {edit && (
              <form
                className="mb-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(edit.action, edit.id, edit.name);
                }}
              >
                {edit.action === "remove" ? (
                  <b>Delete “{edit.name}”? Library assets will be kept.</b>
                ) : (
                  <input
                    autoFocus
                    placeholder="Board name"
                    maxLength={128}
                    value={edit.name}
                    onChange={(e) => form({ ...edit, name: e.target.value })}
                    required
                  />
                )}
                <button className="mb-primary" disabled={busy}>
                  {
                    (
                      {
                        create: "Create",
                        rename: "Rename",
                        duplicate: "Duplicate",
                        remove: "Delete board",
                      } as Record<string, string>
                    )[edit.action]
                  }
                </button>
                <button type="button" onClick={() => form(undefined)}>
                  Cancel
                </button>
              </form>
            )}
            <div className="mb-cards">
              {items.map((a) => (
                <article key={a.id}>
                  <button
                    className="mb-card"
                    disabled={busy}
                    onClick={() => act("open", a.id)}
                  >
                    <span style={{ background: a.background }}>
                      {a.preview != null ? (
                        <Preview cache={org.cache} source={a.preview} />
                      ) : a.thumbnail?.length > 32 ? (
                        <img src={a.thumbnail} alt="" />
                      ) : (
                        <PanelsTopLeft size={36} color="#92889a" />
                      )}
                    </span>
                    <b>{a.name}</b>
                    <small>
                      {a.count} items · {date(a.modified)}
                    </small>
                  </button>
                  <div className="mb-row">
                    <Icon
                      icon={Star}
                      label="Favorite"
                      active={a.favorite}
                      click={() => act("favorite", a.id)}
                    />
                    {(
                      [
                        ["rename", Pencil],
                        ["duplicate", Copy],
                        ["remove", Trash2],
                      ] as const
                    ).map(([action, icon]) => (
                      <Icon
                        key={action}
                        icon={icon}
                        label={action + " board"}
                        click={() =>
                          form({
                            action,
                            name:
                              a.name + (action === "duplicate" ? " copy" : ""),
                            id: a.id,
                          })
                        }
                      />
                    ))}
                  </div>
                </article>
              ))}
            </div>
            {!items.length && !busy && !edit && (
              <p>
                {start || search || fav
                  ? "No boards found."
                  : "Make a board for images, type, notes and colors. Your work saves in this library."}
              </p>
            )}
            {(start > 0 || items.length === 48) && (
              <div className="mb-row">
                <button disabled={!start} onClick={() => page(start - 48)}>
                  Previous
                </button>
                <button
                  disabled={items.length < 48}
                  onClick={() => page(start + 48)}
                >
                  Next
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </dialog>
  );
}

const tools = [
  ["select", MousePointer2, "Select (V)"],
  ["hand", Hand, "Pan (H)"],
  ["text", Type, "Text"],
  ["note", StickyNote, "Sticky note"],
  ["rect", Square, "Rectangle"],
  ["ellipse", Circle, "Ellipse"],
  ["line", Minus, "Line"],
  ["arrow", MoveUpRight, "Arrow"],
  ["palette", Palette, "Palette"],
  ["frame", Frame, "Frame"],
] as const;

function Studio({
  board,
  drop,
  back,
  close,
  saved,
}: Props & { board: Board; back: () => void }) {
  const org = useOrg(),
    session = org.lib.session;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [, ui] = useReducer((n) => n + 1, 0),
    [status, set] = useState<Status>("Saved"),
    [message, note] = useState("");
  const [drawer, show] = useState(!board.objects.length && !drop),
    [panel, toggle] = useState(true),
    [output, exporting] = useState(false),
    [preview, quick] = useState<Asset>();
  const [busy, wait] = useState(false),
    [discard, confirm] = useState(false);
  const [c] = useState(
    () =>
      new Controller(
        board,
        session,
        org.cache,
        ui,
        (s, msg) => {
          set(s);
          if (msg) note(msg);
        },
        note,
      ),
  );
  const s = c.scene;
  function add(items: Asset[], p: Point = c.view) {
    if (!items.length) return;
    const cols = Math.ceil(Math.sqrt(items.length));
    const rows = items.map((asset) => {
      s.refs.set(asset.id, asset);
      return specimen(asset, p);
    });
    if (!rows.length) return;
    const width = Math.max(...rows.map((a) => a.w)) + 24,
      height = Math.max(...rows.map((a) => a.h)) + 24;
    s.insert(
      rows.map((a, i) => ({
        ...a,
        x: p.x - a.w / 2 + ((i % cols) - (cols - 1) / 2) * width,
        y:
          p.y -
          a.h / 2 +
          (Math.floor(i / cols) - (Math.ceil(items.length / cols) - 1) / 2) *
            height,
      })),
    );
    if (rows.length > 1) c.fit(true);
    c.pick("select");
  }
  async function insert(request: object) {
    wait(true);
    try {
      add(await command<Asset[]>(session, { ...request, action: "selection" }));
    } catch (e) {
      note(String(e));
    } finally {
      wait(false);
    }
  }
  useLayoutEffect(() => {
    c.mount(canvas.current!);
    if (drop) void insert(drop);
    const release = () => {
      c.space = false;
      if (c.canvas) c.canvas.style.cursor = "";
    };
    const editor = (e: Event) => {
      e.stopImmediatePropagation();
      quick(undefined);
      note("Close the board to open the image editor.");
    };
    window.addEventListener("keyup", release);
    window.addEventListener("blur", release);
    window.addEventListener("dam-edit-image", editor, true);
    return () => {
      c.dispose();
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", release);
      window.removeEventListener("dam-edit-image", editor, true);
    };
  }, [c]);
  async function leave(exit = false, id?: number, abandon = false) {
    if (busy) return;
    wait(true);
    try {
      if (abandon) await c.save.discard();
      else {
        const thumbnail = c.snapshot();
        if (thumbnail !== undefined) c.save.change([], false, thumbnail);
        await c.save.flush();
      }
      if (document.fullscreenElement) await document.exitFullscreen();
      if (id) org.go("asset:" + id);
      if (exit) close();
      else back();
    } catch (e) {
      note(String(e));
      confirm(true);
      wait(false);
    }
  }
  useEffect(() => {
    const external = (e: Event) => {
      if (!busy && !preview && !output)
        void bring(undefined, (e as CustomEvent<Point>).detail);
    };
    window.addEventListener("dam-board-files", external);
    return () => window.removeEventListener("dam-board-files", external);
  });
  async function bring(file?: File, at?: Point, clipboard = false) {
    wait(true);
    try {
      const { importFiles } = await import("./import");
      const result = await importFiles(session, file, !!at, clipboard);
      if (result) {
        saved(result.info);
        add(result.items, at ? world(c.view, c.point(at)) : undefined);
        note(
          result.items.length +
            " added · " +
            result.duplicates +
            " already in library · " +
            result.failed +
            " failed",
        );
        if (!at) show(true);
      }
    } catch (e) {
      note(String(e));
    } finally {
      wait(false);
    }
  }
  const picked = org.picks.read().count;
  const props = !c.present && panel;
  return (
    <div
      className="mb-studio"
      onKeyDown={(e) => {
        if (preview || busy) return;
        if (output) {
          if (e.key === "Escape") exporting(false);
          return;
        }
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement
        )
          return;
        if (e.key === "Escape" && c.present) {
          c.present = false;
          c.draw();
          ui();
          return;
        }
        if (
          !c.present &&
          !(e.key === " " && e.target instanceof HTMLButtonElement)
        )
          try {
            c.key(e.nativeEvent);
          } catch (error) {
            note(String(error));
          }
      }}
      onPaste={(e) => {
        if (
          busy ||
          preview ||
          output ||
          c.present ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        e.preventDefault();
        const file = Array.from(e.clipboardData.files).find(
          (f) => f.type === "image/png",
        );
        if (file) void bring(file);
        else c.action("paste");
      }}
    >
      {!c.present && (
        <header>
          <Icon label="Back to boards" icon={ArrowLeft} click={() => leave()} />
          <PanelsTopLeft size={20} color="var(--accent)" />
          <h2>{board.name}</h2>
          <Icon
            icon={ClipboardPaste}
            label="Paste files or image from system clipboard"
            disabled={busy}
            click={() => bring(undefined, undefined, true)}
          />
          <button
            className="mb-status"
            onClick={() => c.save.flush().catch((e) => note(String(e)))}
          >
            {status}
          </button>
          <Icon
            icon={Undo2}
            label="Undo"
            disabled={!s.past.length}
            click={() => c.action("undo")}
          />
          <Icon
            icon={Redo2}
            label="Redo"
            disabled={!s.future.length}
            click={() => c.action("redo")}
          />
          <span className="spacer" />
          {picked > 0 && (
            <button onClick={() => insert(selection(org))}>
              Add selected ({picked})
            </button>
          )}
          <Icon
            icon={Images}
            label="Asset drawer"
            active={drawer}
            click={() => show(!drawer)}
          />
          <Icon
            icon={PanelRight}
            label="Properties"
            active={panel}
            click={() => toggle(!panel)}
          />
          <Icon
            icon={Expand}
            label="Full screen"
            click={() => {
              void (
                document.fullscreenElement
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen()
              ).catch(() => note("Use your system full-screen shortcut."));
            }}
          />
          <Icon
            icon={Play}
            label="Present"
            click={() => {
              c.present = true;
              c.draw();
              ui();
            }}
          />
          <button
            className="mb-primary"
            disabled={!s.items.size}
            onClick={() => exporting(true)}
          >
            <Download size={15} />
            Export
          </button>
          <Icon icon={X} label="Close board" click={() => leave(true)} />
        </header>
      )}
      <div className="mb-main" inert={busy || output}>
        {!c.present && drawer && (
          <Drawer
            c={c}
            add={add}
            bring={() => bring()}
            hide={() => show(false)}
          />
        )}
        <div className="mb-surface">
          <canvas
            ref={canvas}
            tabIndex={0}
            aria-label="Creative canvas"
            data-tool={c.tool}
            onPointerDown={(e) => {
              e.currentTarget.focus();
              c.down(e.nativeEvent);
            }}
            onPointerMove={(e) => c.move(e.nativeEvent)}
            onPointerUp={(e) => c.up(e.nativeEvent)}
            onPointerCancel={(e) => c.up(e.nativeEvent, true)}
            onDoubleClick={() => {
              if (c.present) return;
              const id = s.chosen[0]?.asset;
              if (id) quick(s.refs.get(id));
              else toggle(true);
            }}
          />
          {c.present ? (
            <button
              className="mb-exit"
              onClick={() => {
                c.present = false;
                ui();
                c.draw();
              }}
            >
              Exit presentation
            </button>
          ) : (
            <>
              {!s.items.size && c.tool === "select" && (
                <div className="mb-intro">
                  <h1>Start anywhere</h1>Drag in an asset, paste an image or
                  choose a tool.
                </div>
              )}
              <div className="mb-floating mb-tools">
                {tools.map(([k, I, label]) => (
                  <Icon
                    key={k}
                    icon={I}
                    label={label}
                    active={c.tool === k}
                    click={() => c.pick(k as Kind)}
                  />
                ))}
              </div>
              <div className="mb-floating mb-zoom">
                <Icon
                  icon={Minus}
                  label="Zoom out"
                  click={() => c.changeZoom(c.view.k / 1.25)}
                />
                <button
                  data-zoom
                  title="Reset viewport (0)"
                  onClick={() => c.setView({ x: 0, y: 0, k: 1 })}
                >
                  100%
                </button>
                <Icon
                  icon={Plus}
                  label="Zoom in"
                  click={() => c.changeZoom(c.view.k * 1.25)}
                />
                <Icon icon={Scan} label="Fit board (1)" click={() => c.fit()} />
                <Icon
                  icon={Focus}
                  label="Fit selection (2)"
                  disabled={!s.selected.size}
                  click={() => c.fit(true)}
                />
                {(
                  [
                    ["grid", Grid2X2, "Grid"],
                    ["snap", Magnet, "Smart snapping"],
                    ["map", Map, "Minimap"],
                  ] as const
                ).map(([k, I, label]) => (
                  <Icon
                    key={k}
                    icon={I}
                    label={label}
                    active={c.view[k]}
                    click={() => {
                      c.setView({ [k]: !c.view[k] });
                      ui();
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </div>
        {props && (
          <Properties
            c={c}
            quick={quick}
            reveal={(id) => leave(true, id)}
            drawer={() => show(true)}
            hide={() => toggle(false)}
          />
        )}
      </div>
      {output && <Export c={c} close={() => exporting(false)} />}
      {busy && <div className="mb-shade">Working…</div>}
      {message && (
        <div className="mb-message mb-row" role="alert">
          {message}
          {discard && (
            <button onClick={() => leave(false, undefined, true)}>
              Discard unsaved changes
            </button>
          )}
          <Icon
            label="Dismiss"
            icon={X}
            click={() => {
              note("");
              confirm(false);
            }}
          />
        </div>
      )}
      {preview && (
        <Suspense>
          <Quick
            fixed={[preview]}
            initial={[0]}
            close={() => quick(undefined)}
          />
        </Suspense>
      )}
    </div>
  );
}

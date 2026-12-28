import { editable, editImage } from "../edit/open";
import { Crop, Grip, CopyPlus } from "lucide-react";
import { useState, useRef } from "react";
import {
  Layers,
  Heart,
  HeartOff,
  Trash2,
  Undo2,
  FolderOpen,
  ExternalLink,
  Copy,
  FileText,
  X,
} from "lucide-react";
import { Icon } from "../shell/controls";
import { Modal } from "../shell/Settings";
import type { Selection } from "../library/types";

export function SelectionBar({
  openBatch,
  selected,
  amount = selected.size,
  trash,
  trashCount,
  clear,
  act,
}: {
  openBatch?: () => void;
  amount?: number;
  selected: Map<number, Selection>;
  trash: boolean;
  trashCount: number;
  clear: () => void;
  act: (name: string, confirmed?: boolean) => Promise<void>;
}) {
  const start = useRef<[number, number] | null>(null);
  const [confirm, set] = useState("");
  const [pending, wait] = useState(false);
  const items = [...selected.values()];
  const first = items.at(-1)?.asset;
  const allStars =
    amount === items.length && items.every((x) => x.asset.favorite);
  const trashed = trash || first?.trashed;
  if (!amount && !(trash && trashCount)) return null;
  const execute = async (name: string, confirmed = false) => {
    if (pending) return;
    wait(true);
    try {
      await act(name, confirmed);
    } finally {
      wait(false);
      set("");
    }
  };
  return (
    <div className="selection-bar" role="toolbar" aria-label="Asset actions">
      {amount > 0 && (
        <>
          <b>{amount.toLocaleString("en-US")} selected</b>
          {amount === 1 && first && (
            <>
              <Icon
                label="Open original"
                icon={ExternalLink}
                onClick={() => execute("open")}
              />
              <Icon
                label="Reveal managed file"
                icon={FolderOpen}
                onClick={() => execute("reveal")}
              />
              <Icon
                label="Copy filename"
                icon={FileText}
                onClick={() => execute("name")}
              />
              <Icon
                label="Copy file path"
                icon={Copy}
                onClick={() => execute("path")}
              />
            </>
          )}
          {!trashed ? (
            <>
              {amount > 1 && (
                <Icon
                  label="Copy managed paths"
                  icon={Copy}
                  onClick={() => execute("paths")}
                />
              )}
              {amount <= 100 && (
                <button
                  aria-label="Drag copies to another app"
                  title="Drag copies to another app"
                  onPointerDown={(e) => {
                    if (e.button === 0) {
                      start.current = [e.clientX, e.clientY];
                      e.currentTarget.setPointerCapture(e.pointerId);
                    }
                  }}
                  onLostPointerCapture={() => {
                    start.current = null;
                  }}
                  onPointerMove={(e) => {
                    if (
                      !start.current ||
                      !(e.buttons & 1) ||
                      Math.hypot(
                        e.clientX - start.current[0],
                        e.clientY - start.current[1],
                      ) < 5
                    )
                      return;
                    start.current = null;
                    e.currentTarget.releasePointerCapture(e.pointerId);
                    void execute("drag");
                  }}
                  style={{ cursor: "grab" }}
                >
                  <Grip size={16} />
                </button>
              )}
              {first && amount === 1 && editable(first.format) && (
                <Icon
                  label="Copy image"
                  icon={CopyPlus}
                  onClick={() => execute("image")}
                />
              )}
              {first && amount === 1 && editable(first.format) && (
                <Icon
                  label="Edit Image"
                  icon={Crop}
                  onClick={() => editImage(first.id)}
                >
                  Edit
                </Icon>
              )}
              {openBatch && (
                <Icon
                  icon={Layers}
                  label="Batch operations"
                  onClick={openBatch}
                >
                  Batch
                </Icon>
              )}
              <Icon
                label={allStars ? "Remove favorites" : "Add favorites"}
                icon={Heart}
                aria-pressed={allStars}
                onClick={() => execute(allStars ? "unfavorite" : "favorite")}
              />
              {amount > 1 && (
                <Icon
                  label="Remove favorites"
                  icon={HeartOff}
                  onClick={() => execute("unfavorite")}
                />
              )}
              <Icon
                label="Move to Trash"
                icon={Trash2}
                onClick={() => execute("trash")}
              />
            </>
          ) : (
            <>
              <Icon
                label="Restore assets"
                icon={Undo2}
                onClick={() => execute("restore")}
              >
                Restore
              </Icon>
              <Icon
                label="Delete permanently"
                icon={Trash2}
                onClick={() => set("delete")}
              />
            </>
          )}
          <Icon label="Clear selection" icon={X} onClick={clear} />
        </>
      )}
      {trash && trashCount > 0 && (
        <button className="danger" onClick={() => set("empty")}>
          Empty Trash
        </button>
      )}
      {confirm && (
        <Modal
          title={confirm === "empty" ? "Empty Trash?" : "Delete permanently?"}
          close={() => {
            if (!pending) set("");
          }}
        >
          <div className="purge">
            <p>
              Permanently delete {confirm === "empty" ? trashCount : amount}{" "}
              managed copies and their records? This cannot be undone. The
              original source files stay in place.
            </p>
            <div>
              <button disabled={pending} onClick={() => set("")}>
                Cancel
              </button>
              <button
                className="danger"
                disabled={pending}
                onClick={() => execute(confirm, true)}
              >
                {pending ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

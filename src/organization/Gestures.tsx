import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useOrg, assignment, selection, type Kind } from "./store";
import { includes } from "../library/selection";

export function Gestures({ viewed }: { viewed: (n: number) => void }) {
  const org = useOrg(),
    live = useRef(org);
  live.current = org;
  const { picks, lib, scope } = org;
  const badge = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scope === "viewed" || scope === "trash") return;
    const recent = new Set<number>();
    let timer = 0;
    function flush() {
      if (!recent.size) return;
      void invoke<number>("org_read", {
        session: lib.session,
        request: { action: "viewed", ids: [...recent] },
      })
        .then((n) => {
          if (typeof n === "number") viewed(n);
        })
        .catch(() => {});
      recent.clear();
    }
    const stop = picks.subscribe(() => {
      const { focus, count } = picks.read();
      if (count !== 1 || !focus || focus.asset.trashed) return;
      const id = focus.asset.id;
      recent.delete(id);
      recent.add(id);
      clearTimeout(timer);
      if (recent.size >= 32) flush();
      else timer = window.setTimeout(flush, 750);
    });
    return () => {
      stop();
      clearTimeout(timer);
      flush();
    };
  }, [lib.session, picks, scope]);
  useEffect(() => {
    let end = () => {};
    function down(e: PointerEvent) {
      if (
        e.button ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        !(e.target instanceof Element) ||
        e.target.closest(".heart,input,.node-action,.expander,.dialog")
      )
        return;
      const el = e.target.closest<HTMLElement>(
        ".tile[data-index],[data-branch]",
      );
      if (!el || el.dataset.trashed === "true") return;
      const item = el;
      const org = live.current;
      const branch = item.dataset.branch;
      const index = Number(item.dataset.index);
      const asset = org.pages.item(index);
      if (!branch && (!asset || asset.trashed)) return;
      const original = org.picks.read();
      const keep = includes(original.spans, index);
      const frozen = keep ? selection(org) : { ids: [asset?.id] };
      let dest: HTMLElement | null = null,
        active = false,
        timer = 0,
        frame = 0,
        x = 0,
        y = 0,
        before = false;
      const preview = badge.current!;
      function clear() {
        dest?.removeAttribute("data-over");
        clearTimeout(timer);
        dest = null;
      }
      function track() {
        frame = 0;
        const target =
          document
            .elementFromPoint(x, y)
            ?.closest<HTMLElement>("[data-drop]") ?? null;
        const kind = target?.dataset.drop as Kind;
        const allowed =
          !!kind &&
          (!branch ||
            (branch === kind && item.dataset.id !== target?.dataset.id));
        if (dest !== target) {
          clear();
          dest = target;
          if (allowed && target?.dataset.closed === "true")
            timer = window.setTimeout(() => {
              void live.current.edit({
                kind,
                id: Number(target.dataset.id),
                action: "expand",
                value: 1,
              });
            }, 620);
        }
        before = !!(
          branch &&
          target &&
          y - target.getBoundingClientRect().top < 9
        );
        if (dest)
          dest.dataset.over = allowed ? (before ? "before" : "yes") : "invalid";
        const mode = branch
          ? before
            ? "Insert before"
            : "Nest in"
          : kind === "folder"
            ? "Move to"
            : kind === "tag"
              ? "Tag with"
              : kind === "label"
                ? "Label"
                : "Add to";
        preview.textContent =
          (branch
            ? item.dataset.title
            : (keep ? original.count : 1).toLocaleString() + " selected") +
          " · " +
          (allowed
            ? mode + " " + target?.dataset.title
            : target
              ? "Cannot drop here"
              : "Esc to cancel");
        preview.style.transform =
          "translate(" +
          Math.min(x + 12, innerWidth - 248) +
          "px," +
          Math.min(y + 14, innerHeight - 48) +
          "px)";
        const el = document.elementFromPoint(x, y);
        for (const zone of [
          el?.closest<HTMLElement>(".tree-scroll"),
          el?.closest<HTMLElement>("nav"),
        ]) {
          if (!zone) continue;
          const rect = zone.getBoundingClientRect();
          const dy = y < rect.top + 24 ? -9 : y > rect.bottom - 24 ? 9 : 0;
          if (dy) {
            const old = zone.scrollTop;
            zone.scrollTop += dy;
            if (old !== zone.scrollTop) {
              frame = requestAnimationFrame(track);
              break;
            }
          }
        }
      }
      function move(next: PointerEvent) {
        x = next.clientX;
        y = next.clientY;
        if (!active && Math.hypot(x - e.clientX, y - e.clientY) < 6) return;
        active = true;
        preview.hidden = false;
        if (!frame) frame = requestAnimationFrame(track);
      }
      function stop() {
        clear();
        cancelAnimationFrame(frame);
        preview.hidden = true;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("blur", stop);
        window.removeEventListener("keydown", escape, true);
        if (active) {
          const suppress = (event: Event) => {
            event.stopImmediatePropagation();
            event.preventDefault();
          };
          window.addEventListener("click", suppress, true);
          setTimeout(
            () => window.removeEventListener("click", suppress, true),
            0,
          );
        }
        end = () => {};
      }
      function escape(ev: KeyboardEvent) {
        if (ev.key === "Escape") {
          ev.stopImmediatePropagation();
          ev.preventDefault();
          stop();
        }
      }
      function up(ev: PointerEvent) {
        if (active) {
          x = ev.clientX;
          y = ev.clientY;
          cancelAnimationFrame(frame);
          track();
          if (
            dest &&
            dest.dataset.over !== "invalid" &&
            live.current.pages === org.pages
          ) {
            const kind = dest.dataset.drop as Kind,
              id = Number(dest.dataset.id);
            if (dest.dataset.drop === "board")
              window.dispatchEvent(
                new CustomEvent("dam-board-drop", { detail: frozen }),
              );
            else
              void live.current.edit(
                branch
                  ? {
                      kind: branch,
                      action: "move",
                      id: Number(item.dataset.id),
                      parent: before ? Number(dest.dataset.parent) || null : id,
                      before: before ? id : null,
                    }
                  : { ...assignment(kind, id), ...frozen },
              );
          }
        }
        stop();
      }
      end = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("blur", stop);
      window.addEventListener("keydown", escape, true);
    }
    document.addEventListener("pointerdown", down);
    return () => {
      end();
      document.removeEventListener("pointerdown", down);
    };
  }, [lib.session]);
  return <div ref={badge} hidden className="drag-badge" />;
}

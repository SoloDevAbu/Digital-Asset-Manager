import { Eyedropper } from "../colors/Eyedropper";
import { notes, type Mark } from "../assets/properties";
import { Markers } from "../assets/PropertyEditor";
import { useRead } from "../organization/store";
import { useRef, useLayoutEffect, useState, type CSSProperties } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Preview } from "../assets/Preview";
import { useOrg } from "../organization/store";
import type { Asset } from "../library/types";
import {
  Frames,
  frameURLs,
  tier,
  zoom,
  useSource,
  type Source,
  type Pose,
  type unpack,
} from "./resources";
import { Icon } from "../shell/controls";
type Props = {
  a: Asset;
  p: Pose;
  set: (p: Pose) => void;
  manager: Frames;
  mb: number;
  pair: boolean;
  active: boolean;
  select: () => void;
};
function Raster({
  a,
  source,
  edge,
  manager,
  active,
  dimensions,
}: {
  a: Asset;
  source: Source;
  edge: number;
  manager: Frames;
  active: boolean;
  dimensions: (d: [number, number]) => void;
}) {
  const frameKey = [a.id, source.stamp, edge].join(":");
  const [frames, put] = useState<ReturnType<typeof unpack>>(
    () => manager.cache.peek(frameKey) ?? [],
  );
  const [error, fail] = useState(false);
  const [current, step] = useState(0);
  const [play, toggle] = useState(
    !matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !document.documentElement.classList.contains("reduced"),
  );
  const [rate, speed] = useState(1);
  const img = useRef<HTMLImageElement>(null);
  const opened = useRef(false);
  useLayoutEffect(() => {
    let alive = true;
    let cancel: (() => void) | undefined;
    const load = () => {
      const task = manager.fetch(
        [a.id, source.stamp, edge].join(":"),
        source.url + (source.token ? "." + edge : ""),
      );
      cancel = task.release;
      task.request
        .then((data) => {
          if (alive) {
            put(data);
            step(0);
            fail(false);
            opened.current = true;
          }
        })
        .catch(() => {
          if (alive) fail(true);
        });
    };
    const hit = manager.cache.get(frameKey);
    let t: ReturnType<typeof setTimeout> | undefined;
    if (hit) {
      put(hit);
      opened.current = true;
      fail(false);
    } else if (opened.current) t = setTimeout(load, 140);
    else load();
    return () => {
      alive = false;
      clearTimeout(t);
      cancel?.();
    };
  }, [edge, source, manager]);
  const sequence = useRef<ReturnType<typeof frameURLs> | undefined>(undefined);
  useLayoutEffect(() => {
    const el = img.current;
    const urls = frameURLs(frames);
    sequence.current = urls;
    return () => {
      el?.removeAttribute("src");
      urls.dispose();
    };
  }, [frames]);
  useLayoutEffect(() => {
    const el = img.current;
    if (!el || !frames.length) return;
    const urls = sequence.current!;
    let timer: number,
      idx = 0;
    const advance = () => {
      const next = urls.at(idx);
      if (el.getAttribute("src") !== next) el.src = next;
      step(idx);
      if (play && active && frames.length > 1)
        timer = window.setTimeout(() => {
          idx = (idx + 1) % frames.length;
          advance();
        }, frames[idx].ms / rate);
    };
    el.dataset.sequence = String(frames.length);
    el.dataset.encoded = String(
      frames.reduce((total, f) => total + f.blob.size, 0),
    );
    const playFrom = (i: number) => {
      clearTimeout(timer);
      idx = i;
      advance();
    };
    const restart = () => playFrom(0);
    el.addEventListener("restart", restart);
    playFrom(Math.min(Number(el.dataset.frame || 0), frames.length - 1));
    return () => {
      clearTimeout(timer);
      el.dataset.frame = String(idx);
      el.removeEventListener("restart", restart);
    };
  }, [frames, play, rate, active]);
  return (
    <>
      <img
        ref={img}
        className="rendered"
        alt={a.name}
        draggable={false}
        onLoad={(e) => {
          const im = e.currentTarget;
          im.dataset.ready = "true";
          if (!a.width) dimensions([im.naturalWidth, im.naturalHeight]);
        }}
        onError={() => fail(true)}
      />
      {error && (
        <span className="pv-note">
          {frames.length
            ? "Higher detail unavailable"
            : "Image damaged or exceeds preview limits"}
        </span>
      )}
      {active && frames.length > 1 && (
        <div className="anim row" onPointerDown={(e) => e.stopPropagation()}>
          <Icon
            icon={play ? Pause : Play}
            data-player={active ? "active" : undefined}
            label={play ? "Pause animation" : "Play animation"}
            onClick={() => toggle(!play)}
          />
          <Icon
            icon={RotateCcw}
            label="Restart animation"
            onClick={() => img.current?.dispatchEvent(new Event("restart"))}
          />
          <span>
            {current + 1} / {frames.length}
          </span>
          <select
            aria-label="Animation speed"
            value={rate}
            onChange={(e) => speed(+e.target.value)}
          >
            {[0.25, 0.5, 1, 1.5, 2].map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}
export function Picture({
  a,
  p,
  set,
  manager,
  mb,
  pair,
  active,
  select,
}: Props) {
  const { lib, cache } = useOrg();
  const source = useSource(lib.session, a);
  const raw = useRead<string>({ action: "markers", id: a.id });
  const marks = notes(raw)
    .map((n) => n.mark)
    .filter((m): m is Mark => !!m);
  const ref = useRef<HTMLDivElement>(null);
  const [[w, h], measure] = useState([1, 1]);
  const [[iw, ih], dimensions] = useState([a.width || 800, a.height || 600]);
  const drag = useRef<number[] | null>(null);
  const rotate = p.angle % 180 !== 0;
  const rw = rotate ? ih : iw,
    rh = rotate ? iw : ih;
  const fit =
    p.fit === "actual"
      ? 1
      : p.fit === "width"
        ? w / rw
        : Math.min(w / rw, h / rh);
  const ratio = fit * p.scale;
  const edge = tier(ratio * Math.max(iw, ih) * devicePixelRatio, mb, pair);
  const transform =
    "translate(" +
    p.x * w +
    "px," +
    p.y * h +
    "px) rotate(" +
    p.angle +
    "deg) scale(" +
    ratio * p.fx +
    "," +
    ratio * p.fy +
    ")";
  const latest = useRef({ p, set, select });
  latest.current = { p, set, select };
  useLayoutEffect(() => {
    const el = ref.current!;
    measure([el.clientWidth, el.clientHeight]);
    const ro = new ResizeObserver(() =>
      measure((old) =>
        old[0] === el.clientWidth && old[1] === el.clientHeight
          ? old
          : [el.clientWidth, el.clientHeight],
      ),
    );
    ro.observe(el);
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const { p, set, select } = latest.current;
      select();
      if (e.shiftKey) {
        set({ ...p, x: p.x - (e.deltaX || e.deltaY) / rect.width });
        return;
      }
      set(
        zoom(
          p,
          Math.exp(
            -Math.max(-300, Math.min(300, e.deltaY)) *
              (e.ctrlKey ? 0.01 : 0.002),
          ),
          (e.clientX - rect.left) / rect.width - 0.5,
          (e.clientY - rect.top) / rect.height - 0.5,
        ),
      );
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  return (
    <div
      ref={ref}
      className="picture"
      data-active={active}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest(".anim")) return;
        set({
          ...p,
          fit: p.fit === "actual" && p.scale === 1 ? "window" : "actual",
          scale: 1,
          x: 0,
          y: 0,
        });
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        select();
        drag.current = [e.clientX, e.clientY, p.x, p.y];
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onLostPointerCapture={() => (drag.current = null)}
      onPointerMove={(e) => {
        if (drag.current) {
          const [x, y, x0, y0] = drag.current;
          set({
            ...p,
            x: x0 + (e.clientX - x) / w,
            y: y0 + (e.clientY - y) / h,
          });
        }
      }}
    >
      <div
        className="artwork"
        style={{
          width: iw,
          height: ih,
          transform,
        }}
      >
        <Preview
          source={a.preview}
          cache={cache}
          format={a.format}
          edge={a.preview !== null && a.preview >= 0 ? 320 : 256}
          priority={7}
        />
      </div>
      {source && w > 1 && (
        <div
          className="pv-layer"
          style={
            {
              "--art-w": iw + "px",
              "--art-h": ih + "px",
              "--art-transform": transform,
            } as CSSProperties
          }
        >
          <Raster {...{ a, source, edge, manager, active, dimensions }} />
        </div>
      )}
      {marks.length > 0 && (
        <div
          className="artwork annotation-layer"
          style={{ width: iw, height: ih, transform }}
        >
          <Markers marks={marks} scale={ratio} />
        </div>
      )}
      {source === null && (
        <span className="pv-note">
          Original unavailable · Showing library preview
        </span>
      )}
      {active && source && (
        <Eyedropper
          key={a.id}
          width={iw}
          height={ih}
          angle={p.angle}
          sx={ratio * p.fx}
          sy={ratio * p.fy}
        />
      )}
      <output>{+(100 * ratio).toFixed(1)}%</output>
    </div>
  );
}

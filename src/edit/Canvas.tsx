import { useRef, useState, type PointerEvent } from "react";
import { cropRect, type Rect, type Frame } from "./model";
export function Canvas({
  frame,
  crop,
  setCrop,
  ratio,
}: {
  frame?: Frame;
  crop?: Rect;
  setCrop: (c: Rect, key: string) => void;
  ratio: number;
}) {
  const [zoom, scale] = useState(1),
    [pan, move] = useState([0, 0]);
  const ref = useRef<HTMLImageElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    pan: number[];
    crop?: Rect;
    handle?: string;
    key: string;
  }>(undefined);
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      pan,
      crop,
      handle: (e.target as HTMLElement).dataset.handle,
      key: "drag" + performance.now(),
    };
  }
  function update(e: PointerEvent) {
    const d = drag.current;
    if (!d || !frame || !ref.current) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.handle || !d.crop) {
      move([d.pan[0] + dx, d.pan[1] + dy]);
      return;
    }
    const size = ref.current.getBoundingClientRect();
    setCrop(
      cropRect(
        d.crop,
        d.handle,
        (dx * frame.w) / size.width,
        (dy * frame.h) / size.height,
        frame.w,
        frame.h,
        ratio,
      ),
      d.key,
    );
  }
  function zoomBy(n: number) {
    scale((v) => Math.max(0.2, Math.min(12, v * n)));
  }
  return (
    <div className="ed-stage">
      <div
        className="ed-view"
        onWheel={(e) => zoomBy(e.deltaY > 0 ? 0.9 : 1.1)}
        onPointerDown={start}
        onPointerMove={update}
        onLostPointerCapture={() => (drag.current = undefined)}
      >
        {frame && (
          <div
            className="ed-frame"
            style={{
              transform:
                "translate(" +
                pan[0] +
                "px," +
                pan[1] +
                "px) scale(" +
                zoom +
                ")",
            }}
          >
            <img
              ref={ref}
              draggable={false}
              src={frame.url}
              alt="Image editing preview"
            />
            {crop && (
              <div
                data-handle="move"
                className="ed-box"
                style={{
                  left: (100 * crop[0]) / frame.w + "%",
                  top: (100 * crop[1]) / frame.h + "%",
                  width: (100 * crop[2]) / frame.w + "%",
                  height: (100 * crop[3]) / frame.h + "%",
                }}
              >
                {["nw", "ne", "sw", "se"].map((k) => (
                  <i
                    key={k}
                    data-handle={k}
                    style={{
                      left: k.includes("w") ? 0 : "100%",
                      top: k.includes("n") ? 0 : "100%",
                      cursor: k + "-resize",
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="ed-zoom">
        <button aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
          −
        </button>
        <button
          onClick={() => {
            scale(1);
            move([0, 0]);
          }}
        >
          Fit · {Math.round(zoom * 100)}%
        </button>
        <button aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          +
        </button>
      </div>
    </div>
  );
}

import { useRef, useState, type PointerEvent } from "react";
import { Pipette } from "lucide-react";
import { colord } from "colord";
import { Icon } from "../shell/controls";
import { ColorActions, Export } from "./PalettePanel";
import { pixel } from "./palette";

export function Eyedropper({
  angle,
  sx,
  sy,
  width,
  height,
}: {
  angle: number;
  sx: number;
  sy: number;
  width: number;
  height: number;
}) {
  const [active, open] = useState(false),
    [colors, add] = useState<string[]>([]);
  const [info, show] = useState("Move over the image · Click to sample");
  const canvas = useRef<HTMLCanvasElement>(null);
  function sample(e: PointerEvent, save: boolean) {
    const img = e.currentTarget.parentElement?.querySelector<HTMLImageElement>(
      "img.rendered[data-ready]",
    );
    const ctx = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.clearRect(0, 0, 9, 9);
    if (!img?.complete || !img.naturalWidth) {
      show("Waiting for preview…");
      return;
    }
    const rect = img.getBoundingClientRect();
    const w = img.naturalWidth,
      h = img.naturalHeight;
    const fit = Math.min(width / w, height / h);
    const point = pixel(
      e.clientX - rect.left - rect.width / 2,
      e.clientY - rect.top - rect.height / 2,
      angle,
      sx * fit,
      sy * fit,
      w,
      h,
    );
    if (!point) {
      show("Outside image");
      return;
    }
    try {
      ctx.drawImage(img, point.x - 4, point.y - 4, 9, 9, 0, 0, 9, 9);
      const [r, g, b, a] = ctx.getImageData(4, 4, 1, 1).data;
      const hex = colord({ r, g, b }).toHex().toUpperCase();
      show(
        (w < width || h < height ? "Reduced preview" : "Decoded preview") +
          " · " +
          w +
          " × " +
          h +
          " · " +
          (a
            ? hex +
              " · RGB " +
              [r, g, b].join(" ") +
              (a === 255 ? "" : " · " + Math.round(a / 2.55) + "% opaque")
            : "Transparent"),
      );
      if (save && a)
        add((old) => [hex, ...old.filter((v) => v !== hex)].slice(0, 32));
    } catch {
      show("Pixels unavailable");
    }
  }
  return (
    <>
      {active && (
        <div
          className="pig-sampler"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (!e.button) sample(e, true);
          }}
          onPointerMove={(e) => sample(e, false)}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      )}
      <div
        className="pig-drop"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Icon
          label="Eyedropper"
          icon={Pipette}
          aria-pressed={active}
          onClick={() => open(!active)}
        />
        {active && (
          <div className="pig-panel">
            <div className="pig-loupe">
              <canvas width={9} height={9} ref={canvas} />
            </div>
            <span>{info}</span>
            {colors.length > 0 && (
              <>
                <ColorActions key={colors[0]} hex={colors[0]} />
                <div className="pig-chips">
                  {colors.map((c) => (
                    <button
                      key={c}
                      aria-label={"Remove " + c}
                      title={"Remove " + c}
                      style={{ background: c }}
                      onClick={() => add(colors.filter((v) => v !== c))}
                    />
                  ))}
                  <button onClick={() => add([])}>Clear</button>
                </div>
                <Export colors={colors} />
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

import {
  useRef,
  useEffect,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import type { Change, Preferences } from "../library/preferences";

export function Icon({
  icon: I,
  label,
  children,
  ...props
}: ComponentProps<"button"> & { icon: LucideIcon; label: string }) {
  const title = props.disabled ? label + " · Coming later" : label;
  return (
    <button title={title} aria-label={label} {...props}>
      <I size={17} />
      {children}
    </button>
  );
}
export function Menu({
  label,
  trigger,
  children,
  align = "",
  disabled = false,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, set] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) set(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className={"menu " + align}
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          set(false);
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) set(false);
      }}
    >
      <button
        aria-label={label}
        title={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => set(!open)}
      >
        {trigger}
      </button>
      {open && <div className="popup">{children(() => set(false))}</div>}
    </div>
  );
}

export function Section({
  name,
  children,
}: {
  name: string;
  children?: ReactNode;
}) {
  const [open, set] = useState(true);
  const I = open ? ChevronDown : ChevronRight;
  return (
    <section>
      <button
        className="section"
        disabled={!children}
        aria-expanded={!!children && open}
        onClick={() => set(!open)}
        title={children ? name : name + " · Coming later"}
      >
        <I size={13} />
        {name}
      </button>
      {open && children}
    </section>
  );
}

export function Handle({
  side,
  prefs,
  change,
}: {
  side: "left" | "right";
  prefs: Preferences;
  change: Change;
}) {
  const origin = useRef(0);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const min = side === "left" ? 184 : 232,
    max = side === "left" ? 320 : 400;
  const adjust = (v: number) =>
    change({ [side]: Math.max(min, Math.min(max, v)) });
  const sign = side === "left" ? 1 : -1;
  return (
    <div
      role="separator"
      aria-label={side === "left" ? "Sidebar width" : "Inspector width"}
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={prefs[side]}
      className={"handle " + side}
      onPointerDown={(e) => {
        origin.current = prefs[side] - sign * e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          cancelAnimationFrame(frame.current);
          const next = origin.current + sign * e.clientX;
          frame.current = requestAnimationFrame(() => adjust(next));
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          adjust(prefs[side] + (e.key === "ArrowRight" ? 10 : -10) * sign);
          e.stopPropagation();
        }
      }}
    />
  );
}

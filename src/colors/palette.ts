import { colord } from "colord";
import type { Rule } from "../discovery/model";

export type Palette = {
  colors: { hex: string; share: number }[];
  brightness: number;
  saturation: number;
  gray: boolean;
};
export const presets = [
  "#EF4444",
  "#F97316",
  "#FACC15",
  "#22C55E",
  "#14B8A6",
  "#06B6D4",
  "#2563EB",
  "#7C3AED",
  "#DB2777",
  "#FFFFFF",
  "#808080",
  "#000000",
];
export function parseColor(input: string) {
  if (input.length > 80) return null;
  const c = colord(input);
  return c.isValid() && c.alpha() === 1 ? c.toHex().toUpperCase() : null;
}
export const colorFields = [
  "color",
  "dominant",
  "palette",
  "brightness",
  "saturation",
  "grayscale",
  "temperature",
  "indexed",
];
export function containsColor(rule?: Rule): boolean {
  return (
    !!rule &&
    (colorFields.includes(rule.field) || !!rule.children?.some(containsColor))
  );
}
export function withRule(original: Rule | undefined, next: Rule): Rule {
  if (!original) return next;
  return {
    field: "all",
    children: [
      ...(original.field === "all" && !original.exclude
        ? (original.children ?? [])
        : [original]),
      next,
    ],
  };
}
export function pixel(
  dx: number,
  dy: number,
  angle: number,
  sx: number,
  sy: number,
  width: number,
  height: number,
) {
  const rad = (angle * Math.PI) / 180,
    c = Math.round(Math.cos(rad)),
    s = Math.round(Math.sin(rad));
  const x = Math.floor(width / 2 + (dx * c + dy * s) / sx),
    y = Math.floor(height / 2 + (dy * c - dx * s) / sy);
  return x >= 0 && y >= 0 && x < width && y < height ? { x, y } : null;
}

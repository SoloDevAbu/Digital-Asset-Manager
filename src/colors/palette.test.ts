import { expect, it } from "vitest";
import { containsColor, parseColor, pixel, withRule } from "./palette";
it("inverts device-scaled contain, quarter turns, translation and flips", () => {
  for (const a of [0, 90, 180, 270, -90])
    for (const flip of [-1, 1]) {
      const c = Math.round(Math.cos((a * Math.PI) / 180)),
        s = Math.round(Math.sin((a * Math.PI) / 180));
      const x = 18.5 * flip * 1.25,
        y = -12.5 * 2;
      expect(
        pixel(
          x * c - y * s + 120 - 120,
          x * s + y * c - 27 + 27,
          a,
          flip * 1.25,
          2,
          100,
          64,
        ),
      ).toEqual({ x: 68, y: 19 });
    }
  expect(pixel(50, 0, 0, 1, 1, 100, 80)).toBeNull();
});
it("validates opaque sRGB and preserves nested existing rules", () => {
  for (const s of ["#f00", "rgb(255,0,0)", "hsl(0,100%,50%)"])
    expect(parseColor(s)).toBe("#FF0000");
  for (const s of [
    " ".repeat(200) + "#fff",
    "rgba(0,0,0,.5)",
    "<img>",
    "url()",
  ])
    expect(parseColor(s)).toBeNull();
  const previous = {
    field: "any",
    children: [{ field: "label", value: "red" }],
  } as const;
  const rule = withRule(
    { field: previous.field, children: [...previous.children] },
    { field: "grayscale", value: "true" },
  );
  expect(containsColor(rule)).toBe(true);
  expect(rule.children?.[0]).toEqual(previous);
});

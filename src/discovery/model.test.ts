import { expect, it } from "vitest";
import {
  describe,
  group,
  highlightTerms,
  leaf,
  operators,
  quote,
  timed,
  token,
} from "./model";

it("completes only the last value and preserves exclusions and quotes", () => {
  expect(token('red -folder:"Studio sh')).toEqual({
    kind: "folder",
    before: "red -",
    partial: "Studio sh",
  });
  expect(quote('Studio "A"')).toBe('"Studio \\"A\\""');
  expect(token("ext:png tag:")).toEqual({
    kind: "tag",
    before: "ext:png ",
    partial: "",
  });
});
it("highlights literal text without interpreting regexes or filter values", () => {
  const re = highlightTerms('a+b -ignored rating:5 "Sun Day"');
  expect("A+B ignored 5 sun day".split(re!)).toEqual([
    "",
    "A+B",
    " ignored 5 ",
    "sun day",
    "",
  ]);
  expect(
    "foo".split(highlightTerms("", { field: "name", value: "oo" })!),
  ).toEqual(["f", "oo", ""]);
});
it("selects type-appropriate inputs and schedules only relative rules", () => {
  expect(operators("size")).toContain("between");
  expect(operators("type")).toEqual(["eq"]);
  expect(timed(group())).toBe(false);
  expect(timed({ field: "any", children: [leaf("added")] })).toBe(true);
  expect(timed({ field: "added", value: "2024-10-05" })).toBe(false);
  expect(
    describe({ field: "tag", value: "Logo", id: 0, exclude: true }),
  ).toContain("[deleted]");
});

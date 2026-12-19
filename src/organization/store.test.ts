import { expect, test } from "vitest";
import { Pages } from "../library/resources";
import { Picks } from "../library/selection";
import type { Asset } from "../library/types";
import { selection } from "./store";

const pagesForLibrary = () =>
  new Pages(1, {
    scope: "all",
    order: "added",
    direction: "desc",
    format: "",
    text: "",
    group: "",
  });
test("a half-million-item drag keeps the starting range and query after selection changes", () => {
  const pages = pagesForLibrary();
  pages.total = 500000;
  const picks = new Picks();
  picks.set([[0, 500000]], 42);
  const frozen = selection({ pages, picks });
  picks.set([[1, 2]], 43);
  expect(frozen).toEqual({
    selection: {
      query: pages.query,
      total: 500000,
      ranges: [[0, 500000]],
      revision: 42,
    },
  });
  expect(JSON.stringify(frozen).length).toBeLessThan(256);
});
test("patching one card preserves identity elsewhere and advances the page revision", () => {
  const pages = pagesForLibrary();
  const first = { id: 42, stars: 1 } as Asset;
  const other = { id: 77 } as Asset;
  pages.cache.set(0, { total: 2, items: [first, other], revision: 1 });
  pages.patch(42, { stars: 4 }, 2);
  expect(pages.item(0)?.stars).toBe(4);
  expect(first.stars).toBe(1);
  expect(pages.item(1)).toBe(other);
  expect(pages.revision).toBe(2);
  expect(pages.cache.get(0)?.revision).toBe(2);
});

import { afterEach, expect, it, vi } from "vitest";
import { Pages } from "./resources";

afterEach(() => vi.unstubAllGlobals());

it("keeps the selected snapshot when a live import read finishes after pinning", async () => {
  const read = vi.fn(async (_cmd: string, args: { snapshot?: number }) => ({
    total: args.snapshot ?? 10032,
    items: [{ id: args.snapshot ? 7 : 39 }],
    revision: 2,
  }));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: read } });
  const pages = new Pages(1, {
    scope: "all",
    order: "added",
    direction: "desc",
    group: "",
    text: "",
    format: "",
  });
  const results: number[] = [];
  pages.subscribeCount(() => results.push(pages.readCount()!));
  const live = pages.read(0);
  pages.pinned = 10000;
  expect((await live).total).toBe(10000);
  expect(pages.item(0)?.id).toBe(7);
  expect(results).toEqual([10000]);
  expect(read).toHaveBeenCalledTimes(2);
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FontPool, installed, missing, type Metadata } from "./resources";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const meta = {
  ranges: [
    [65, 90],
    [937, 937],
  ],
  postscript: "Fixture",
  full: "Test Font",
} as Metadata;
describe("private font lifetimes", () => {
  const registered = new Set();
  class Face {
    constructor(
      public family: string,
      public src: ArrayBuffer | string,
    ) {}
    async load() {
      return this;
    }
  }
  beforeEach(() => {
    vi.stubGlobal("FontFace", Face);
    Object.defineProperty(document, "fonts", {
      value: registered,
      configurable: true,
    });
    vi.mocked(invoke).mockImplementation(async (cmd) =>
      cmd === "font_info" ? meta : new ArrayBuffer(32),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    registered.clear();
    Reflect.deleteProperty(document, "fonts");
    vi.clearAllMocks();
  });
  it("shares a face and releases it on the last unmount or a library switch", async () => {
    const pool = new FontPool(1);
    const a = pool.subscribe(1, 2, () => {});
    const b = pool.subscribe(1, 3, () => {});
    await vi.waitFor(() => expect(registered.size).toBe(1));
    expect(invoke).toHaveBeenCalledTimes(2);
    a();
    expect(registered.size).toBe(1);
    pool.activate(1);
    b();
    expect(registered.size).toBe(1);
    pool.releaseAll();
    expect(registered.size).toBe(0);
    pool.subscribe(2, 2, () => {});
    await vi.waitFor(() => expect(registered.size).toBe(1));
    pool.dispose();
    expect(registered.size).toBe(0);
  });
  it("cancels obsolete reads and discards delayed results", async () => {
    let finish!: (m: Metadata) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pool = new FontPool(1);
    pool.subscribe(1, 3, () => {})();
    expect(invoke).toHaveBeenCalledWith(
      "cancel_font",
      expect.objectContaining({ session: 1 }),
    );
    finish(meta);
    await Promise.resolve();
    expect(registered.size).toBe(0);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("detects visible local conflicts without registering the probe", async () => {
    expect(await installed(meta)).toBe(true);
    expect(
      await installed({ ...meta, full: "", postscript: 'injected")' }),
    ).toBe(false);
    expect(registered.size).toBe(0);
  });
  it("marks fallback code points including supplementary characters", () => {
    expect(missing(meta, "AΩ🌳漢🌳\nZ")).toEqual(["🌳", "漢"]);
  });
});

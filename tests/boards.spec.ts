import { createHash } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";
import { make, type Item, type Kind } from "../src/boards/model";

test.use({ viewport: { width: 1480, height: 900 } });
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
function study() {
  const objects: Item[] = [];
  function add(
    kind: Kind,
    x: number,
    y: number,
    w: number,
    h: number,
    props: Partial<Item> = {},
  ) {
    objects.push(
      make(
        kind,
        { x: x - 464, y: y - 308 },
        { layer: objects.length, w, h, ...props },
      ),
    );
  }
  function type(
    text: string,
    x: number,
    y: number,
    size: number,
    width: number,
    props: Partial<Item> = {},
  ) {
    add("text", x, y, width, size * 1.5 + 18, {
      size,
      text,
      weight: 500,
      ink: "#412f26",
      ...props,
    });
  }
  add("frame", 0, 0, 928, 616, {
    text: "01   /   Material direction",
    fill: "#fffaf0",
  });
  type("FORMA    /    STUDIO", 25, 19, 12, 320, { tracking: 2.2, weight: 700 });
  type("CONCEPT   01     —     SUMMER", 590, 19, 12, 312, {
    align: "right",
    tracking: 1.6,
  });
  add("rect", 30, 53, 868, 1, { fill: "#97694b" });
  add("asset", 30, 74, 450, 450, { asset: 1, text: "Solstice Arches" });
  add("asset", 500, 74, 188, 188, { asset: 9, text: "Dune Road" });
  add("asset", 710, 74, 188, 188, { asset: 16, text: "Palm Shadow" });
  type("Still heat", 493, 281, 80, 420, {
    family: "serif",
    italic: true,
    tracking: -2,
  });
  type(
    "Sun-baked clay, deep shade and a flash\nof blue. Keep the forms generous.",
    497,
    393,
    18,
    404,
    { leading: 1.45, h: 96 },
  );
  add("palette", 500, 472, 398, 52, {
    colors: ["#4c3026", "#a14828", "#d68c54", "#e6cbb0", "#698cb4"],
  });
  type("A study in light and texture", 25, 550, 23, 420, { family: "serif" });
  type("01    /    05", 713, 558, 12, 191, { align: "right", tracking: 2 });
  return objects;
}
test.beforeEach(async ({ page, baseURL }) => {
  const photos = Array.from({ length: 16 }, (_, i) =>
    readFileSync("tests/fixtures/" + i + ".jpg", "base64"),
  );
  await page.addInitScript(preview, { total: 100000, photos });
  await openOffline(page, baseURL!, process.env.DAM_BOARD_DIST);
  await page.locator(".tile").first().waitFor();
  mkdirSync("reports", { recursive: true });
  await page.exposeFunction("captureBoard", (format: string, image: string) => {
    const data = Buffer.from(image, "base64");
    expect(data.length).toBeGreaterThan(1000);
    writeFileSync(
      "reports/board-" + format + (format === "png" ? ".png" : ".jpg"),
      data,
    );
  });
  await page.evaluate((objects) => {
    const api = (window as any).__TAURI_INTERNALS__,
      invoke = api.invoke;
    let board: any = {
      name: "Forma  /  Summer studies",
      id: 1,
      revision: 0,
      view: "{}",
      background: "#edeae3",
      objects,
      assets: [0, 8, 15].map((i) => ({
        id: i + 1,
        preview: i,
        name: "Photo",
        format: "JPG",
        width: 306,
        height: 306,
      })),
    };
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "board_pending") return;
      if (cmd === "board_export") {
        await (window as any).captureBoard(args.format, args.image);
        return true;
      }
      if (cmd !== "board_command") return invoke(cmd, args);
      const r = args.request;
      switch (r.action) {
        case "list":
          return [
            { ...board, modified: 1737200000, count: board.objects.length },
          ];
        case "open":
          return structuredClone(board);
        case "create":
          board = { ...board, name: r.name, objects: [] };
          return 1;
        case "save": {
          if (board.revision !== r.expected) throw Error("Stale");
          for (const item of r.data.changes) {
            board.objects = board.objects.filter(
              (x: Item) => x.uid !== (item.uid || item),
            );
            if (item.uid) board.objects.push(item);
          }
          if (r.data.positions?.length) {
            const byId = new Map<string, Item>(
              board.objects.map((a: Item) => [a.uid, a]),
            );
            for (const [uid, x, y] of r.data.positions)
              Object.assign(byId.get(uid)!, { x, y });
          }
          board.view = JSON.stringify(r.data.view);
          board.background = r.color;
          if (r.data.thumbnail) board.thumbnail = r.data.thumbnail;
          return ++board.revision;
        }
        case "selection":
          return board.assets;
        default:
          throw Error(r.action);
      }
    };
  }, study());
});
test("Offline board typography, palette, PNG, JPEG and PDF raster", async ({
  page,
}) => {
  test.setTimeout(90000);
  await button(page, "Moodboards").click();
  await page.locator(".mb-card").click();
  const canvas = page.locator(".mb-surface canvas");
  await expect(canvas).toHaveAttribute("data-visible", String(study().length));
  await expect
    .poll(() =>
      canvas.evaluate(
        (el) =>
          Array.from(
            (el as HTMLCanvasElement)
              .getContext("2d")!
              .getImageData(280, 260, 50, 50).data,
          ).filter((n) => n < 140).length,
      ),
    )
    .toBeGreaterThan(100);
  for (const theme of ["Light", "Dark"]) {
    await page.evaluate(
      (t) => (document.documentElement.dataset.theme = t),
      theme,
    );
    await page.mouse.move(1, 1);
    await page.screenshot({ path: "reports/moodboard-" + theme + ".png" });
  }
  for (const format of ["PNG", "JPG", "PDF"]) {
    await button(page, "Export").click();
    await button(page, format).click();
    await button(page, "4×").click();
    await expect(page.locator(".mb-output b")).toContainText("3712 × 2464");
    const start = performance.now();
    await button(page, "Save " + format).click();
    await expect(page.locator(".mb-output")).toHaveCount(0, { timeout: 15000 });
    console.log(
      "3712 × 2464",
      format,
      "raster and IPC",
      Math.round(performance.now() - start),
      "ms",
    );
  }
  await button(page, "Close board").click();
  await expect(canvas).toHaveCount(0);
});
test("Create, drag, group, undo and restore camera", async ({ page }) => {
  await button(page, "Moodboards").click();
  await button(page, "New board").click();
  await page.getByPlaceholder("Board name").fill("Explorations");
  await button(page, "Create").click();
  const canvas = page.locator(".mb-surface canvas");
  await expect(canvas).toHaveAttribute("data-visible", "0");
  const r = (await canvas.boundingBox())!;
  const first = page.locator(".mb-assets button").first();
  const start = (await first.boundingBox())!;
  await page.mouse.move(start.x + 30, start.y + 32);
  await page.mouse.down();
  await page.mouse.move(r.x + 300, r.y + 330, { steps: 10 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-visible", "1");
  await button(page, "Sticky note").click();
  await canvas.click({ position: { x: 610, y: 360 } });
  await page.getByLabel("Content", { exact: true }).fill("Clay\nLight\nShadow");
  await canvas.focus();
  await page.keyboard.press("Control+a");
  await button(page, "Group").click();
  await expect(button(page, "Ungroup")).toBeEnabled();
  await page.mouse.move(r.x + 300, r.y + 330);
  await page.mouse.down();
  await page.mouse.move(r.x + 340, r.y + 383, { steps: 8 });
  await page.mouse.up();
  await button(page, "Undo").click();
  await expect(button(page, "Ungroup")).toBeEnabled();
  await button(page, "Redo").click();
  await button(page, "Zoom in").click();
  await button(page, "Minimap").click();
  await expect(page.locator("[data-zoom]")).toHaveText("125%");
  await page.screenshot({ path: "reports/moodboard-group.png" });
  await button(page, "Back to boards").click();
  await page.locator(".mb-card").click();
  await expect(page.locator("[data-zoom]")).toHaveText("125%");
  await expect(page.locator(".mb-properties h4")).toHaveText("2 objects");
  await button(page, "Close board").click();
});
test("Drop library selection on the sidebar and retain references", async ({
  page,
}) => {
  const a = (await page.locator(".tile").first().boundingBox())!;
  const b = (await button(page, "Moodboards").boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + 55);
  await page.mouse.down();
  await page.mouse.move(b.x + 25, b.y + 12, { steps: 16 });
  await page.mouse.up();
  await expect(page.locator(".mb-library h1")).toHaveText(
    "Add selection to a board",
  );
  await page.locator(".mb-card").click();
  await expect(page.locator(".mb-properties h3")).toHaveText("3 objects");
  await button(page, "Undo").click();
  await expect(page.locator(".mb-properties h4")).toHaveText(
    study().length + " objects",
  );
});

if (process.env.DAM_BOARD_BENCH)
  test("Large board, selection and frame export equality", async ({ page }) => {
    test.setTimeout(180000);
    await page.evaluate(() => {
      const api = (window as any).__TAURI_INTERNALS__,
        invoke = api.invoke;
      api.invoke = async (cmd: string, args: any) => {
        const result = await invoke(cmd, args);
        if (cmd === "board_command" && args.request.action === "open") {
          const base = result.objects.find((a: Item) => a.kind === "rect");
          for (let i = 0; i < 10000; i++)
            result.objects.push({
              ...base,
              uid: "mark" + i,
              x: (i % 125) * 7 - 445,
              y: Math.floor(i / 125) * 7 - 280,
              w: 4,
              h: 4,
              angle: i % 45,
              opacity: 0.28,
              layer: 20 + i,
              fill: i % 2 ? "#8e532e" : "#f5eecc",
            });
        }
        return result;
      };
    });
    await button(page, "Moodboards").click();
    await page.locator(".mb-card").click();
    const canvas = page.locator(".mb-surface canvas");
    await expect(canvas).toHaveAttribute(
      "data-visible",
      String(study().length + 10000),
    );
    await canvas.focus();
    await page.keyboard.press("Control+a");
    const expected = new Map<string, string>();
    for (const scope of ["all", "selection", "frame"]) {
      for (const format of ["PNG", "JPG", "PDF"]) {
        await button(page, "Export").click();
        await page.getByLabel("Export content").selectOption(scope);
        await button(page, format).click();
        await button(page, "4×").click();
        await expect(page.locator(".mb-output b")).toContainText("3712 × 2464");
        const start = performance.now();
        await button(page, "Save " + format).click();
        await expect(page.locator(".mb-output")).toHaveCount(0, {
          timeout: 30000,
        });
        const ms = Math.round(performance.now() - start);
        const data = readFileSync(
          "reports/board-" +
            format.toLowerCase() +
            (format === "PNG" ? ".png" : ".jpg"),
        );
        const key = format === "PNG" ? "png" : "jpeg";
        const digest = createHash("sha256").update(data).digest("hex");
        console.log("export", scope, format, ms, digest);
        if (!expected.has(key)) expected.set(key, digest);
        expect(digest).toBe(expected.get(key));
      }
    }
    await button(page, "Close board").click();
  });

// Separate from the release process-tree sampler. Forced GC here detects
// reachable JS and detached DOM retention, not normal native memory usage.
if (process.env.DAM_BOARD_CYCLES)
  test("Repeated board teardown releases scenes and decoded media", async ({
    page,
  }) => {
    const cycles = Number(process.env.DAM_BOARD_CYCLES);
    expect(Number.isInteger(cycles) && cycles >= 10).toBe(true);
    test.setTimeout(cycles * 30000);
    const client = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const api = (window as any).__TAURI_INTERNALS__,
        invoke = api.invoke;
      api.invoke = async (cmd: string, args: any) => {
        const value = await invoke(cmd, args);
        if (cmd === "board_command" && args.request.action === "open") {
          const template = value.objects;
          value.objects = Array.from({ length: 5000 }, (_, i) => {
            const basic = template[i % template.length];
            return {
              ...basic,
              uid: "panel" + i,
              layer: i,
              x: basic.x + ((Math.floor(i / template.length) % 20) - 10) * 960,
              y: basic.y + (Math.floor(i / (template.length * 20)) - 10) * 650,
            };
          });
        }
        return value;
      };
    });
    await button(page, "Moodboards").click();
    const canvas = page.locator(".mb-surface canvas");
    for (let n = 1; n <= cycles; n++) {
      await page.locator(".mb-card").click();
      await expect(canvas).toHaveAttribute("data-frames", /\d+/);
      await canvas.evaluate(async (el) => {
        for (let i = 0; i < 30; i++) {
          el.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: i < 15 ? 9 : -9,
              deltaY: i < 15 ? 3 : -3,
              ctrlKey: i % 3 === 0,
              clientX: 550,
              clientY: 380,
              cancelable: true,
            }),
          );
          await new Promise(requestAnimationFrame);
        }
      });
      await canvas.focus();
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Escape");
      await button(page, "Back to boards").click();
      await expect(canvas).toHaveCount(0);
      if (n % 5 === 0) {
        await client.send("HeapProfiler.collectGarbage");
        const heap = await client.send("Runtime.getHeapUsage");
        const dom = await client.send("Memory.getDOMCounters");
        console.log(
          "teardown",
          n,
          heap.usedSize,
          dom.nodes,
          dom.jsEventListeners,
        );
      }
    }
    await client.send("DOM.enable");
    await client.send("HeapProfiler.collectGarbage");
    const { detachedNodes } = await client.send("DOM.getDetachedDomNodes");
    expect(
      detachedNodes.filter(
        ({ treeNode }) =>
          treeNode.nodeName === "IMG" && !treeNode.attributes?.length,
      ),
    ).toHaveLength(0);
    await client.detach();
  });

// Collect JavaScript work independently of compositor and display cadence.
// Reuse the production wheel sequence, with a denser mixed-media variant.
if (process.env.DAM_BOARD_TIMING)
  for (const dense of [false, true])
    test(
      "Camera callback timing " + (dense ? "dense" : "standard"),
      async ({ page }) => {
        test.setTimeout(90000);
        await page.evaluate((dense) => {
          const api = (window as any).__TAURI_INTERNALS__,
            invoke = api.invoke;
          api.invoke = async (cmd: string, args: any) => {
            const value = await invoke(cmd, args);
            if (cmd === "board_command" && args.request.action === "open") {
              const base = value.objects.find((a: Item) => a.kind === "rect");
              value.view = JSON.stringify({ grid: false });
              value.objects = Array.from({ length: 10000 }, (_, i) => {
                const template = dense
                  ? value.objects[i % value.objects.length]
                  : base;
                return {
                  ...template,
                  uid: "sample" + i,
                  layer: i,
                  x: ((i % 100) - 50) * (dense ? 50 : 132),
                  y: (Math.floor(i / 100) - 50) * (dense ? 37 : 104),
                  w: 120,
                  h: 94,
                  angle: i % 5,
                  kind: dense
                    ? template.kind
                    : ["note", "rect", "ellipse", "text"][i % 4],
                  text: "Plate " + i,
                  size: 15,
                };
              });
            }
            return value;
          };
        }, dense);
        await button(page, "Moodboards").click();
        await page.locator(".mb-card").click();
        const canvas = page.locator(".mb-surface canvas");
        await expect(canvas).toHaveAttribute("data-frames", /\d+/);
        const timing = await canvas.evaluate(async (element) => {
          const canvas = element as HTMLCanvasElement;
          const raf = window.requestAnimationFrame.bind(window);
          const costs: number[] = [],
            gaps: number[] = [];
          const next = () => new Promise<number>((resolve) => raf(resolve));
          await new Promise((r) => setTimeout(r, 500));
          const prior = window.requestAnimationFrame;
          let full = 0;
          window.requestAnimationFrame = (fn) =>
            raf((t) => {
              const frame = canvas.dataset.frames;
              const start = performance.now();
              fn(t);
              const elapsed = performance.now() - start;
              if (canvas.dataset.frames !== frame) {
                costs.push(elapsed);
                if (!canvas.style.transform) full++;
              }
            });
          try {
            let previous = await next();
            for (let i = 0; i < 180; i++) {
              canvas.dispatchEvent(
                new WheelEvent("wheel", {
                  deltaX: i < 90 ? 5 : -5,
                  deltaY: i < 90 ? 2 : -2,
                  ctrlKey: i % 3 === 0,
                  clientX: 500,
                  clientY: 350,
                  bubbles: true,
                  cancelable: true,
                }),
              );
              const now = await next();
              gaps.push(now - previous);
              previous = now;
            }
          } finally {
            window.requestAnimationFrame = prior;
          }
          const stats = (a: number[]) => {
            a.sort((x, y) => x - y);
            return [
              a[Math.floor(a.length / 2)],
              a[Math.floor(a.length * 0.95)],
              a.at(-1),
            ].map((v) => Number(v!.toFixed(2)));
          };
          return {
            frames: gaps.length,
            updates: costs.length,
            full,
            callback: stats(costs),
            interval: stats(gaps),
          };
        });
        console.log(
          "camera",
          dense ? "dense" : "standard",
          JSON.stringify(timing),
        );
        expect(timing.updates).toBe(180);
        await button(page, "Close board").click();
      },
    );

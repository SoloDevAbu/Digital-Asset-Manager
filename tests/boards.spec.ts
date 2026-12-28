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
  await openOffline(page, baseURL!);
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

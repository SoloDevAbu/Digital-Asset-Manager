import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { preview } from "./demo";
import { openOffline } from "./offline";

const model = process.env.DAM_AI_FIXTURE;

// Exercise the production chunk directly so scheduler pacing, IPC and UI
// timing do not contribute to the worker measurements.
test.beforeEach(async ({ page, baseURL }) => {
  await page.addInitScript(preview, { total: 1 });
  await openOffline(page, baseURL!);
  await page.route(
    /\/(ocr|pdf)\/[\w./-]+$|\/assets\/pdf\.worker[\w.-]+\.mjs$/,
    (route) =>
      route.fulfill({ path: "dist" + new URL(route.request().url()).pathname }),
  );
  const chunk = readdirSync("dist/assets").find((file) =>
    /^ocr-[\w-]+\.js$/.test(file),
  );
  await page.evaluate(async (url) => {
    (window as any).Reader = (await import(url)).Reader;
  }, "/assets/" + chunk);
  if (model)
    await page.evaluate(async () => {
      const font = new FontFace(
        "Fixture",
        "url(/pdf/standard_fonts/LiberationSans-Regular.ttf)",
      );
      document.fonts.add(await font.load());
    });
});

// Character error rate counts substitutions, deletions and insertions.
// Fold whitespace only. Case, digits and punctuation count.
function errors(expected: string, actual: string) {
  const row = Array.from({ length: expected.length + 1 }, (_, i) => i);
  for (const char of actual.trim().replace(/\s+/g, " ")) {
    let prior = row[0]++;
    for (let i = 1; i <= expected.length; i++) {
      const replace = prior + Number(char !== expected[i - 1]);
      prior = row[i];
      row[i] = Math.min(prior + 1, row[i - 1] + 1, replace);
    }
  }
  return row[expected.length];
}

test("English screens and documents with a single offline worker", async ({
  page,
}) => {
  test.skip(!model, "Requires the verified English model");
  // Take real Chromium screenshots of a compact export dialog with
  // borders, form controls, mixed sizes, dividers and a primary button.
  const screenshots = [];
  for (const dark of [false, true]) {
    await page.evaluate(async (dark) => {
      const box = document.createElement("article");
      box.id = "export-dialog";
      box.style.cssText = `position:fixed;inset:12px auto auto 12px;z-index:10000;
        font:13px/1.6 Fixture;padding:22px;width:440px;background:${dark ? "#20232b" : "#fafbfd"};
        color:${dark ? "#e6ebf5" : "#252b36"};`;
      box.innerHTML = `<div style="font-size:20px">Export photos</div>
        <div style="opacity:.72;margin-bottom:14px">Save copies of the selected images</div>
        <div>Destination folder</div>
        <div style="padding:6px 10px;border:1px solid #8888;border-radius:5px">Studio archive</div>
        <div style="padding:12px 0;border-bottom:1px solid #8886">Keep original file names</div>
        <div style="margin-top:14px;background:#4d56bc;color:white;border-radius:5px;padding:6px 12px;width:max-content">Export 18 files</div>`;
      document.body.append(box);
    }, dark);
    const box = page.locator("#export-dialog");
    screenshots.push({
      kind: dark ? "Dark dialog" : "Light dialog",
      expected: (await box.innerText()).replace(/\s+/g, " "),
      png: (await box.screenshot()).toString("base64"),
    });
    await box.evaluate((e) => e.remove());
  }
  const results = await page.evaluate(
    async ({ base64, screenshots }) => {
      let loads = 0;
      const reader = new (window as any).Reader(async () => {
        loads++;
        return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
      }, new AbortController().signal);
      const images: { kind: string; expected: string; data: ArrayBuffer }[] =
        [];
      const draw = async (
        kind: string,
        size: number,
        bg: string,
        fg: string,
        lines: string[],
        jpeg = false,
      ) => {
        const canvas = document.createElement("canvas");
        canvas.width = kind === "Document" ? 920 : 720;
        canvas.height = kind === "Document" ? 1100 : 360;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (kind !== "Document") {
          ctx.fillStyle = "#437add";
          ctx.fillRect(0, 0, 6, canvas.height);
          ctx.fillStyle = "#90909050";
          ctx.fillRect(30, 66, canvas.width - 60, 1);
        }
        ctx.fillStyle = fg;
        lines.forEach((line, i) => {
          ctx.font = (i === 0 ? size * 1.5 : size) + "px Fixture";
          ctx.fillText(line, 32, i === 0 ? 46 : 74 + i * size * 2);
        });
        const blob = await new Promise<Blob>((resolve) =>
          canvas.toBlob(
            (b) => resolve(b!),
            jpeg ? "image/jpeg" : "image/png",
            0.85,
          ),
        );
        images.push({
          kind,
          expected: lines.join(" "),
          data: await blob.arrayBuffer(),
        });
      };
      await draw("Screen", 15, "#fafafa", "#233040", [
        "Project overview",
        "Search by name or keyword",
        "Recent files",
        "Open the latest presentation",
        "Autumn collection",
        "Manage sharing permissions",
        "Export selected items",
      ]);
      await draw("Small", 10, "white", "#303030", [
        "Storage preferences",
        "Keep a local copy of all imported files",
        "Available space 28 GB",
        "Maximum cache size 256 MB",
        "Clear unused previews",
        "Save settings",
      ]);
      await draw(
        "Dark",
        13,
        "#16181e",
        "#eceef4",
        [
          "Edit workspace",
          "Recent changes",
          "Restore previous version",
          "Monday 09:45",
          "Imported 24 photos",
          "Create a new folder",
          "Show keyboard shortcuts",
        ],
        true,
      );
      await draw(
        "Low contrast",
        12,
        "#e2e1e0",
        "#bbbab9",
        [
          "Account details",
          "Enter your email address",
          "Use a different account",
          "Forgot password?",
          "Read the privacy policy",
          "Request access",
        ],
        true,
      );
      await draw("Compact screen", 9, "#fafafa", "#202420", [
        "Payment history",
        "Transaction details",
        "Invoice number 16382",
        "Download a PDF copy",
        "September 30, 2025",
        "Outstanding balance 75.00",
        "Contact billing support",
      ]);
      await draw("Dark timeline", 10, "#212229", "#f4f4fc", [
        "Timeline controls",
        "Starting frame 0",
        "Frame rate 24 fps",
        "Enable motion blur",
        "Duration 12 seconds",
        "Export video",
        "Preview before rendering",
      ]);
      await draw(
        "Faded scan",
        11,
        "#fdfcfb",
        "#e0deda",
        [
          "Purchase receipt",
          "Order number 4256",
          "Payment received",
          "Travel expenses",
          "Studio equipment",
          "Shipping confirmation",
          "Thank you for your order",
        ],
        true,
      );
      await draw(
        "Document",
        22,
        "white",
        "#111",
        [
          "Delivery report",
          "Reference number 84721",
          "Prepared by River Studio",
          "January 15, 2026",
          "We received the final artwork and checked the print quality.",
          "All eight illustrations are ready for review.",
          "Please confirm the delivery date before placing the order.",
          "Quantity requested 120",
          "Terms of payment within 30 days",
        ],
        true,
      );
      for (const { kind, expected, png } of screenshots)
        images.push({
          kind,
          expected,
          data: Uint8Array.from(atob(png), (c) => c.charCodeAt(0)).buffer,
        });
      const rows = [];
      try {
        for (const { kind, expected, data } of images) {
          const start = performance.now();
          const { text, confidence } = await reader.read(data);
          rows.push({
            kind,
            expected,
            text,
            confidence,
            ms: Math.round(performance.now() - start),
          });
        }
        return { loads, rows };
      } finally {
        reader.dispose();
      }
    },
    { base64: readFileSync(model + "/eng.traineddata", "base64"), screenshots },
  );
  expect(results.loads).toBe(1);
  await expect.poll(() => page.workers().length).toBe(0);
  for (const { kind, expected, text, confidence, ms } of results.rows) {
    const count = errors(expected, text);
    console.log(
      kind,
      count,
      "/",
      expected.length,
      "ms",
      ms,
      "confidence",
      confidence,
      count ? text : "",
    );
    expect.soft(count / expected.length).toBeLessThan(0.1);
  }
});

test("an image timeout cannot start a late worker", async ({ page }) => {
  await page.clock.install();
  const started: string[] = [];
  page.on("worker", (worker) => started.push(worker.url()));
  await page.evaluate(async () => {
    const state = window as any;
    const image = await (
      await fetch(document.createElement("canvas").toDataURL())
    ).arrayBuffer();
    await new Promise<void>((loading) => {
      const reader = new state.Reader(
        () =>
          new Promise((resolve) => {
            state.resume = resolve;
            loading();
          }),
        new AbortController().signal,
      );
      state.result = reader.read(image).catch(String);
    });
  });
  await page.clock.fastForward(30001);
  const result = await page.evaluate(async () => {
    const state = window as any;
    state.resume(new ArrayBuffer(0));
    return state.result;
  });
  expect(result).toContain("OCR stopped");
  expect(started).toEqual([]);
});

test("pause between pages stops a searchable PDF without loading the model", async ({
  page,
}) => {
  const result = await page.evaluate(
    async (base64) => {
      const aborter = new AbortController();
      let loads = 0;
      let yields = 0;
      const reader = new (window as any).Reader(
        () => {
          loads++;
          throw Error("Unexpected OCR");
        },
        aborter.signal,
        async () => {
          yields++;
          aborter.abort();
        },
      );
      const pdf = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
      const error = await reader.read(pdf, true).catch(String);
      return { error, loads, yields };
    },
    readFileSync("tests/samples/Notes.pdf", "base64"),
  );
  expect(result).toEqual({ error: "Error: OCR stopped", loads: 0, yields: 1 });
  await expect.poll(() => page.workers().length).toBe(0);
});

test("mixed document prefers searchable text and reuses one English worker for scans", async ({
  page,
}) => {
  test.skip(!model, "Requires the verified English model");
  await page.clock.install();
  const result = await page.evaluate(
    async (base64) => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 1000;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = "32px Fixture";
      ctx.fillStyle = "#111";
      ctx.fillText("Signed receipt", 60, 80);
      ctx.fillText("June 16, 2026", 60, 160);
      const jpg = atob(canvas.toDataURL("image/jpeg", 0.85).split(",")[1]);
      // All pages contain a real JPEG. Alternate pages also have an embedded
      // text layer, which must win even when different from the raster.
      const stream = (body: string, dict = "") =>
        `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
      const pages = 6;
      const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => 7 + i + " 0 R").join(" ")}] >>`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        stream(
          jpg,
          "/Type /XObject /Subtype /Image /Width 800 /Height 1000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
        ),
        stream("q 400 0 0 500 0 0 cm /Scan Do Q"),
        stream(
          "q 400 0 0 500 0 0 cm /Scan Do Q BT /F 14 Tf 40 400 Td (Embedded copy) Tj ET",
        ),
      ];
      for (let i = 0; i < pages; i++)
        objects.push(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Contents ${i % 2 ? 5 : 6} 0 R /Resources << /Font << /F 3 0 R >> /XObject << /Scan 4 0 R >> >> >>`,
        );
      let pdf = "%PDF-1.4\n";
      let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
      objects.forEach((obj, i) => {
        xref += pdf.length.toString().padStart(10, "0") + " 00000 n \n";
        pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
      });
      pdf +=
        xref +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
      const bytes = Uint8Array.from(pdf, (c) => c.charCodeAt(0)).buffer;
      let loads = 0;
      const reader = new (window as any).Reader(async () => {
        loads++;
        return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
      }, new AbortController().signal);
      const start = performance.now();
      const { text, confidence } = await reader.read(bytes, true);
      return {
        text,
        confidence,
        loads,
        ms: Math.round(performance.now() - start),
      };
    },
    readFileSync(model + "/eng.traineddata", "base64"),
  );
  console.log("Mixed PDF including initialization (ms)", result.ms);
  expect(result.loads).toBe(1);
  expect(result.text).toBe(
    "Embedded copy\nSigned receipt\nJune 16, 2026\n".repeat(3).trim(),
  );
  expect(result.confidence).toBeGreaterThan(80);
  await expect.poll(() => page.workers().length).toBe(1);
  await page.clock.fastForward(30001);
  await expect.poll(() => page.workers().length).toBe(0);
});

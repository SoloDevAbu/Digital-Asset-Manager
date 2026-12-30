import { OCRClient } from "tesseract-wasm";
import type {
  PDFPageProxy,
  TextContent,
} from "pdfjs-dist/types/src/display/api";

const maxText = 1 << 20;

// Small UI glyphs lose strokes during binarization. Sample a narrow strip
// of the whole image first so photos and blank backgrounds stay at 1x.
function screenFilter(ctx: CanvasRenderingContext2D, img: ImageBitmap) {
  if (Math.max(img.width, img.height) > 1024 || img.width * img.height > 524288)
    return;
  const width = 128;
  const height = img.height;
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const brightness = (i: number) => data[i] + 2 * data[i + 1] + data[i + 2];
  const histogram = new Uint32Array(32);
  for (let i = 0; i < data.length; i += 4) histogram[brightness(i) >> 5]++;
  const flat = Math.max(...histogram);
  if (flat < width * height * 0.7 || flat === width * height) return;
  // Suppress colored button backgrounds only when the sampled range
  // includes both dark and light content. Clipping a faded scan can
  // otherwise erase the very text we want to read.
  const filter =
    histogram.slice(0, 8).some(Boolean) && histogram.slice(24).some(Boolean)
      ? "contrast(2) grayscale(1)"
      : "none";
  // Look for narrow horizontal bands of ink, ignoring persistent sidebars.
  // Large headings and illustrations rarely benefit from enlargement.
  let run = 0;
  for (let y = 0; y < height; y++) {
    let ink = false;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (Math.abs(brightness(i) - brightness(x * 4)) >= 32) {
        ink = true;
        break;
      }
    }
    if (ink) run++;
    else {
      if (run >= 3 && run <= 20) return filter;
      run = 0;
    }
  }
}

// Read bounded chunks instead of retaining a page's font styles and all
// text items. As in getTextContent, preserve a space between items.
async function embeddedText(page: PDFPageProxy, signal: AbortSignal) {
  const stream: ReadableStream<TextContent> = page.streamTextContent();
  const reader = stream.getReader();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return text.trim();
      for (const item of value.items) {
        if ("str" in item) text += item.str + " ";
        if (text.length > maxText + 1) throw Error("Text too long");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function readDocument(
  data: ArrayBuffer,
  job: AbortController,
  beforePage: (() => Promise<void>) | undefined,
  consume: (content: string | ImageData) => Promise<void>,
) {
  const { signal } = job;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const { getDocument, PDFWorker } = await import(
    "pdfjs-dist/legacy/build/pdf.mjs"
  );
  const url = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"))
    .default;
  const source = await (await fetch(url, { signal })).blob();
  signal.throwIfAborted();
  const address = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  let worker: Worker | undefined;
  let bridge: InstanceType<typeof PDFWorker> | undefined;
  let task: ReturnType<typeof getDocument> | undefined;
  const stop = () => {
    if (task && !task.destroyed) void task.destroy().catch(() => {});
    bridge?.destroy();
    worker?.terminate();
    URL.revokeObjectURL(address);
    canvas.width = canvas.height = 0;
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    worker = new Worker(address, { type: "module" });
    worker.onerror = () => job.abort();
    bridge = PDFWorker.create({ port: worker });
    const root = new URL("/pdf/", location.href).href;
    task = getDocument({
      data,
      worker: bridge,
      enableXfa: false,
      useWorkerFetch: false,
      maxImageSize: 16000000,
      canvasMaxAreaInBytes: 32 << 20,
      cMapUrl: root + "cmaps/",
      standardFontDataUrl: root + "standard_fonts/",
      wasmUrl: root + "wasm/",
      iccUrl: root + "iccs/",
    });
    const doc = await task.promise;
    if (doc.numPages > 100) throw Error("Document exceeds 100 pages");
    for (let n = 1; n <= doc.numPages; n++) {
      if (n > 1) await beforePage?.();
      signal.throwIfAborted();
      const page = await doc.getPage(n);
      signal.throwIfAborted();
      try {
        const embedded = await embeddedText(page, signal);
        if (/[\p{L}\p{N}]/u.test(embedded)) {
          await consume(embedded);
          continue;
        }
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: Math.min(3, 2048 / Math.max(base.width, base.height)),
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        signal.throwIfAborted();
      } finally {
        page.cleanup();
      }
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = canvas.height = 0;
      await consume(pixels);
    }
  } finally {
    // Allow PDF.js to release resources while the port is still alive.
    // Cancellation must also work when the worker never responds.
    if (!signal.aborted) await task?.destroy().catch(() => {});
    signal.removeEventListener("abort", stop);
    if (!signal.aborted) stop();
  }
}

async function imagePixels(data: ArrayBuffer, signal: AbortSignal) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const img = await createImageBitmap(new Blob([data]));
  try {
    signal.throwIfAborted();
    const filter = screenFilter(ctx, img);
    const scale = filter ? 2 : 1;
    canvas.width = img.width * scale;
    canvas.height = img.height * scale;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (filter) ctx.filter = filter;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    img.close();
    canvas.width = canvas.height = 0;
  }
}

// A single consumer owns a Reader for one queue run. Each read also has a
// private cancellation signal so timed-out work cannot restart a worker.
export class Reader {
  private client?: OCRClient;
  private active?: AbortController;
  private idle?: number;
  constructor(
    private model: () => Promise<ArrayBuffer>,
    private signal: AbortSignal,
    private beforePage?: () => Promise<void>,
  ) {
    signal.addEventListener("abort", this.dispose, { once: true });
  }
  private release() {
    clearTimeout(this.idle);
    // OCRClient.destroy terminates its worker and closes the progress port.
    void this.client?.destroy();
    this.client = undefined;
  }
  dispose = () => {
    this.signal.removeEventListener("abort", this.dispose);
    this.active?.abort();
    this.release();
  };
  private async recognize(pixels: ImageData, signal: AbortSignal) {
    signal.throwIfAborted();
    clearTimeout(this.idle);
    if (!this.client) {
      const model = await this.model();
      signal.throwIfAborted();
      const client = new OCRClient({
        workerURL: "/ocr/tesseract-worker.js",
        createWorker: (url) => {
          const worker = new Worker(url);
          worker.onerror = () => {
            if (client === this.client) this.active?.abort();
          };
          return worker;
        },
      });
      this.client = client;
      await client.loadModel(model);
      signal.throwIfAborted();
    }
    const client = this.client;
    await client.loadImage(pixels);
    signal.throwIfAborted();
    try {
      return await client.getTextBoxes("line");
    } finally {
      if (!signal.aborted) {
        await client.clearImage();
        // clearImage cannot shrink the WASM heap. Release it across long
        // runs of searchable PDFs and pauses for foreground work.
        if (!signal.aborted)
          this.idle = window.setTimeout(() => this.release(), 30000);
      }
    }
  }
  async read(data: ArrayBuffer, pdf = false) {
    this.signal.throwIfAborted();
    const job = (this.active = new AbortController());
    const { signal } = job;
    let text = "";
    let sum = 0;
    let count = 0;
    const append = (value: string) => {
      text += value + "\n";
      if (text.length > maxText + 1) throw Error("Text too long");
    };
    const consume = async (content: string | ImageData) => {
      if (typeof content === "string") return append(content);
      for (const line of await this.recognize(content, signal)) {
        const str = line.text.trim();
        if (!str) continue;
        append(str);
        sum += 100 * line.confidence;
        count++;
      }
    };
    const timeout = window.setTimeout(() => job.abort(), pdf ? 300000 : 30000);
    try {
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(Error("OCR stopped")), {
          once: true,
        });
      });
      const run = pdf
        ? readDocument(data, job, this.beforePage, consume)
        : imagePixels(data, signal).then(consume);
      await Promise.race([run, stopped]);
      text = text.trim().replaceAll("\0", "");
      if (new TextEncoder().encode(text).length > maxText)
        throw Error("Text too long");
      return { text, confidence: count ? sum / count : null };
    } catch (e) {
      this.release();
      throw e;
    } finally {
      clearTimeout(timeout);
      this.active = undefined;
    }
  }
}

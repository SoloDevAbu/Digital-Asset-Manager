import { OCRClient } from "tesseract-wasm";

export class Reader {
  private client?: OCRClient;
  private worker?: Worker;
  constructor(
    private model: () => Promise<ArrayBuffer>,
    private signal: AbortSignal,
  ) {
    signal.addEventListener("abort", () => this.dispose(), { once: true });
  }
  dispose() {
    this.worker?.terminate();
    this.client = undefined;
    this.worker = undefined;
  }
  private async recognize(pixels: ImageData) {
    const signal = this.signal;
    signal.throwIfAborted();
    if (!this.client) {
      const model = await this.model();
      signal.throwIfAborted();
      this.client = new OCRClient({
        workerURL: "/ocr/tesseract-worker.js",
        createWorker: (url) => (this.worker = new Worker(url)),
      });
      await this.client.loadModel(model);
    }
    const client = this.client;
    await client.loadImage(pixels);
    try {
      const lines = (await client.getTextBoxes("line")).filter((line) =>
        line.text.trim(),
      );
      return {
        text: lines.map((l) => l.text.trim()).join("\n"),
        confidence: lines.map((l) => 100 * l.confidence),
      };
    } finally {
      await client.clearImage();
    }
  }
  async read(data: ArrayBuffer, pdf = false) {
    // Abort the document worker on timeout as well as library changes.
    const pageJob = new AbortController();
    const signal = pageJob.signal;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const pixels = () =>
      this.recognize(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const run = async () => {
      if (!pdf) {
        const img = await createImageBitmap(new Blob([data]));
        try {
          canvas.width = img.width;
          canvas.height = img.height;
          ctx.fillStyle = "white";
          ctx.fillRect(0, 0, img.width, img.height);
          ctx.drawImage(img, 0, 0);
        } finally {
          img.close();
        }
        return pixels();
      }
      const { getDocument, PDFWorker } = await import(
        "pdfjs-dist/legacy/build/pdf.mjs"
      );
      const url = (
        await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")
      ).default;
      const source = await (await fetch(url, { signal })).blob();
      signal.throwIfAborted();
      const address = URL.createObjectURL(
        new Blob([source], { type: "text/javascript" }),
      );
      const worker = new Worker(address, { type: "module" });
      const bridge = PDFWorker.create({ port: worker });
      const root = new URL("/pdf/", location.href).href;
      const task = getDocument({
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
      const stop = () => {
        void task.destroy().catch(() => {});
        bridge.destroy();
        worker.terminate();
        URL.revokeObjectURL(address);
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        const doc = await task.promise;
        if (doc.numPages > 100) throw Error("Document exceeds 100 pages");
        let text = "";
        const confidence: number[] = [];
        for (let n = 1; n <= doc.numPages; n++) {
          signal.throwIfAborted();
          const page = await doc.getPage(n);
          try {
            const embedded = (await page.getTextContent()).items
              .map((item) => ("str" in item ? item.str : ""))
              .join(" ")
              .trim();
            if (/[\p{L}\p{N}]/u.test(embedded)) {
              text += embedded + "\n";
            } else {
              const base = page.getViewport({ scale: 1 });
              const viewport = page.getViewport({
                scale: Math.min(3, 2048 / Math.max(base.width, base.height)),
              });
              canvas.width = Math.ceil(viewport.width);
              canvas.height = Math.ceil(viewport.height);
              await page.render({ canvas, canvasContext: ctx, viewport })
                .promise;
              const result = await pixels();
              text += result.text + "\n";
              confidence.push(...result.confidence);
            }
            if (text.length > 1048576) throw Error("Text too long");
          } finally {
            page.cleanup();
          }
        }
        return { text, confidence };
      } finally {
        signal.removeEventListener("abort", stop);
        stop();
      }
    };
    let timeout: number | undefined;
    let cancel: () => void = () => {};
    try {
      this.signal.throwIfAborted();
      const result = await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          cancel = () => reject(Error("OCR stopped"));
          this.signal.addEventListener("abort", cancel, { once: true });
          timeout = window.setTimeout(cancel, pdf ? 300000 : 30000);
        }),
      ]);
      const scores = result.confidence;
      const text = result.text.trim().replaceAll("\0", "");
      if (new TextEncoder().encode(text).length > 1048576)
        throw Error("Text too long");
      return {
        text,
        confidence: scores.length
          ? scores.reduce((a, b) => a + b, 0) / scores.length
          : null,
      };
    } catch (e) {
      this.dispose();
      throw e;
    } finally {
      clearTimeout(timeout);
      this.signal.removeEventListener("abort", cancel);
      pageJob.abort();
      canvas.width = canvas.height = 0;
    }
  }
}

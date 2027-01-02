import {
  useRef,
  useLayoutEffect,
  useEffect,
  useState,
  type CSSProperties,
} from "react";
import {
  getDocument,
  PDFDataRangeTransport,
  PDFDateString,
  PDFWorker,
  TextLayer,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import worker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  PanelLeft,
  RotateCw,
  Hand,
  Search,
} from "lucide-react";
import { Icon } from "../shell/controls";
import type { Asset } from "../library/types";
import { useOrg } from "../organization/store";
import { useSource, type Source } from "./resources";

class LocalPDF extends PDFDataRangeTransport {
  aborter = new AbortController();
  constructor(
    private src: Source,
    private fail: () => void,
    private budget = Infinity,
  ) {
    super(src.bytes, null, true);
  }
  requestDataRange(begin: number, end: number) {
    const signal = this.aborter.signal;
    this.budget -= end - begin;
    if (begin < 0 || end > this.src.bytes || end <= begin || this.budget < 0) {
      this.fail();
      return;
    }
    const read = async () => {
      const data = new Uint8Array(end - begin);
      for (let i = begin; i < end; i += 1048576) {
        const last = Math.min(i + 1048576, end);
        const res = await fetch(this.src.url + "." + i + "." + last, {
          signal,
        });
        if (!res.ok) throw Error();
        const bytes = await res.arrayBuffer();
        if (bytes.byteLength !== last - i) throw Error();
        data.set(new Uint8Array(bytes), i - begin);
      }
      if (!signal.aborted) this.onDataRange(begin, data);
    };
    void read().catch(() => {
      if (!signal.aborted) this.fail();
    });
  }
  abort() {
    this.aborter.abort();
  }
}
export default function Document({ a }: { a: Asset }) {
  const { lib } = useOrg();
  const source = useSource(lib.session, a);
  const [doc, set] = useState<PDFDocumentProxy>();
  const [error, fail] = useState("");
  const [password, ask] = useState<{
    send: (s: string) => void;
    reason: number;
  }>();
  useEffect(() => {
    if (!source) return;
    if (source.bytes > 128 * 1024 * 1024) {
      fail(
        "PDF exceeds the 128 MiB document budget. Open externally to view it.",
      );
      return;
    }
    let live = true;
    const aborter = new AbortController();
    const range = new LocalPDF(source, () => fail("Unable to read this PDF."));
    let task: ReturnType<typeof getDocument> | undefined,
      port: Worker | undefined,
      pdfWorker: PDFWorker | undefined,
      url = "";
    async function load() {
      const data = await (
        await fetch(worker, { signal: aborter.signal })
      ).blob();
      if (!live) return;
      url = URL.createObjectURL(new Blob([data], { type: "text/javascript" }));
      port = new Worker(url, { type: "module" });
      port.onerror = () => {
        if (live) fail("Document worker unavailable.");
      };
      pdfWorker = PDFWorker.create({ port });
      const root = new URL("/pdf/", location.href).href;
      task = getDocument({
        range,
        worker: pdfWorker,
        disableAutoFetch: true,
        disableStream: true,
        rangeChunkSize: 262144,
        maxImageSize: 16000000,
        canvasMaxAreaInBytes: 32 << 20,
        enableXfa: false,
        useWorkerFetch: false,
        cMapUrl: root + "cmaps/",
        standardFontDataUrl: root + "standard_fonts/",
        wasmUrl: root + "wasm/",
        iccUrl: root + "iccs/",
      });
      task.onPassword = (send: (s: string) => void, reason: number) => {
        if (live) ask({ send, reason });
      };
      const result = await task.promise;
      if (live) set(result);
    }
    void load().catch((e) => {
      if (live) fail("PDF unavailable · " + String(e).slice(0, 150));
    });
    return () => {
      live = false;
      range.abort();
      aborter.abort();
      void task
        ?.destroy()
        .catch(() => {})
        .finally(() => {
          pdfWorker?.destroy();
          port?.terminate();
        });
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);
  if (error || source === null)
    return <div className="pv-fallback">{error || "Original unavailable"}</div>;
  if (password)
    return (
      <form
        className="pv-fallback"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.querySelector("input")!;
          password.send(input.value);
          input.value = "";
          ask(undefined);
        }}
      >
        {password.reason === 2 ? "Try another password" : "Password required"}
        <input
          autoFocus
          type="password"
          autoComplete="off"
          aria-label="PDF password"
        />
        <button>Unlock</button>
      </form>
    );
  if (!doc) return <div className="pv-fallback">Opening document…</div>;
  return <Reader doc={doc} />;
}
function Page({
  doc,
  n,
  w,
  h,
  angle,
  thumb = false,
  match = "",
}: {
  doc: PDFDocumentProxy;
  n: number;
  w: number;
  h: number;
  angle: number;
  thumb?: boolean;
  match?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, fail] = useState(false);
  useEffect(() => {
    const parent = ref.current!;
    let live = true,
      task: RenderTask | undefined,
      layer: TextLayer | undefined;
    const canvas = document.createElement("canvas"),
      text = document.createElement("div");
    const pending = doc.getPage(n);
    async function render() {
      const page = await pending;
      if (!live) return;
      const rotation = (page.rotate + angle) % 360;
      const shape = page.getViewport({ scale: 1, rotation });
      const scale = Math.min(w / shape.width, h / shape.height);
      const viewport = page.getViewport({ scale, rotation });
      const ratio = Math.min(
        devicePixelRatio,
        2,
        4096 / Math.max(w, h),
        Math.sqrt(4500000 / (w * h)),
      );
      canvas.width = Math.max(1, viewport.width * ratio);
      canvas.height = Math.max(1, viewport.height * ratio);
      parent.style.width = viewport.width + "px";
      parent.style.height = viewport.height + "px";
      parent.append(canvas);
      task = page.render({
        canvas,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        annotationMode: 0,
      });
      await task.promise;
      if (!live) return;
      canvas.dataset.page = String(n);
      if (!thumb) {
        text.className = "textLayer";
        text.style.setProperty(
          "--total-scale-factor",
          String(scale * viewport.userUnit),
        );
        parent.append(text);
        layer = new TextLayer({
          container: text,
          textContentSource: page.streamTextContent(),
          viewport,
        });
        await layer.render();
        if (match && live)
          text.querySelectorAll("span").forEach((span) => {
            if (span.textContent?.toLowerCase().includes(match))
              span.classList.add("hit");
          });
      }
    }
    void render().catch(() => {
      if (live) fail(true);
    });
    return () => {
      live = false;
      task?.cancel();
      layer?.cancel();
      canvas.width = canvas.height = 0;
      parent.replaceChildren();
      void pending.then((page) => page.cleanup()).catch(() => {});
    };
  }, [doc, n, w, h, angle, thumb, match]);
  return error ? (
    <small>Page unavailable</small>
  ) : (
    <div className="paper" ref={ref} />
  );
}
function Reader({ doc }: { doc: PDFDocumentProxy }) {
  const [page, set] = useState(1),
    [angle, rotate] = useState(0),
    [zoom, scale] = useState(1);
  const [side, show] = useState(true),
    [continuous, mode] = useState(false),
    [width, fit] = useState(false);
  const [pan, hand] = useState(false);
  const [bounds, measure] = useState([700, 500]),
    [ratio, aspect] = useState(0.77);
  const area = useRef<HTMLDivElement>(null),
    sidebar = useRef<HTMLDivElement>(null);
  const [top, scroll] = useState(0);
  const [text, type] = useState(""),
    [match, highlight] = useState(""),
    [status, note] = useState("");
  const serial = useRef(0);
  const count = doc.numPages;
  const r = angle % 180 ? 1 / ratio : ratio;
  const w = Math.max(
    32,
    Math.min(
      8192,
      zoom *
        (width
          ? bounds[0] - 40
          : Math.min(bounds[0] - 40, (bounds[1] - 32) * r)),
    ),
  );
  const h = Math.max(32, Math.min(8192, w / r)),
    stride = h + 16;
  const go = (n: number) => {
    n = Math.min(count, Math.max(1, Math.round(n) || 1));
    set(n);
    area.current!.scrollTop = continuous ? (n - 1) * stride : 0;
  };
  useLayoutEffect(() => {
    const el = area.current!;
    const observer = new ResizeObserver(() =>
      measure([el.clientWidth, el.clientHeight]),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let alive = true;
    void doc
      .getPage(continuous ? 1 : page)
      .then((p) => {
        const v = p.getViewport({ scale: 1 });
        if (alive) aspect(v.width / v.height);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [doc, continuous, continuous ? 0 : page]);
  useEffect(
    () => () => {
      serial.current++;
    },
    [doc],
  );
  useLayoutEffect(() => {
    go(page);
  }, [stride, continuous]);
  useEffect(() => {
    if (sidebar.current) sidebar.current.scrollTop = (page - 1) * 130 - 80;
  }, [page, side]);
  function magnify(d: number) {
    scale((z) => Math.max(0.5, Math.min(6, z * d)));
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || (!e.ctrlKey && !e.metaKey))
        return;
      if (["+", "=", "-"].includes(e.key)) magnify(e.key === "-" ? 0.8 : 1.25);
      else if (e.key === "0") {
        scale(1);
        fit(false);
      } else if (e.key === "f")
        document.querySelector<HTMLInputElement>(".pdf-find")?.focus();
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  async function find() {
    const q = text.trim().toLowerCase();
    if (!q) return;
    const ticket = ++serial.current;
    note("Searching…");
    try {
      for (let i = 0; i < count; i++) {
        const n = ((page - 1 + i + Number(q === match)) % count) + 1;
        const p = await doc.getPage(n);
        let line: string;
        try {
          if (serial.current !== ticket) return;
          const content = await p.getTextContent();
          if (serial.current !== ticket) return;
          line = content.items
            .map((x) => ("str" in x ? x.str : ""))
            .join(" ")
            .toLowerCase();
        } finally {
          p.cleanup();
        }
        if (line.includes(q)) {
          highlight(q);
          go(n);
          note("Page " + n);
          return;
        }
      }
      highlight("");
      note("No matches");
    } catch {
      if (ticket === serial.current) note("Search unavailable");
    }
  }
  const first = Math.max(1, Math.floor(top / 130));
  const pages = continuous
    ? Array.from(
        { length: Math.ceil(bounds[1] / stride) + 3 },
        (_, i) => page - 1 + i,
      ).filter((n) => n >= 1 && n <= count)
    : [page];
  return (
    <div className="reader">
      <div className="pdf-tools row">
        <Icon
          label="Page thumbnails"
          icon={PanelLeft}
          aria-pressed={side}
          onClick={() => show(!side)}
        />
        <Icon
          label="Previous page"
          icon={ChevronLeft}
          onClick={() => go(page - 1)}
        />
        <input
          type="number"
          min={1}
          max={count}
          key={page}
          defaultValue={page}
          aria-label="Page number"
          onKeyDown={(e) => {
            if (e.key === "Enter") go(+e.currentTarget.value);
          }}
          onBlur={(e) => go(+e.target.value)}
        />{" "}
        / {count}
        <Icon
          label="Next page"
          icon={ChevronRight}
          onClick={() => go(page + 1)}
        />
        <button aria-pressed={continuous} onClick={() => mode(!continuous)}>
          Continuous
        </button>
        <Icon label="Reduce page" icon={ZoomOut} onClick={() => magnify(0.8)} />
        <Icon
          label="Enlarge page"
          icon={ZoomIn}
          onClick={() => magnify(1.25)}
        />
        <button
          onClick={() => {
            fit(false);
            scale(1);
          }}
        >
          Fit page
        </button>
        <button
          onClick={() => {
            fit(true);
            scale(1);
          }}
        >
          Width
        </button>
        <Icon
          label="Rotate pages"
          icon={RotateCw}
          onClick={() => rotate((angle + 90) % 360)}
        />
        <Icon
          label="Pan document"
          icon={Hand}
          aria-pressed={pan}
          onClick={() => hand(!pan)}
        />
        <input
          className="pdf-find"
          value={text}
          placeholder="Find in PDF"
          aria-label="Find in PDF"
          onChange={(e) => {
            type(e.target.value);
            serial.current++;
            highlight("");
            note("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void find();
          }}
        />
        <Icon label="Find next" icon={Search} onClick={find} />
        <small>{status}</small>
      </div>
      <div className="pdf-space">
        {side && (
          <div
            className="pdf-rail"
            ref={sidebar}
            onScroll={(e) => scroll(e.currentTarget.scrollTop)}
          >
            <div style={{ height: count * 130, position: "relative" }}>
              {Array.from(
                {
                  length: Math.min(
                    count - first + 1,
                    Math.ceil(bounds[1] / 130) + 3,
                  ),
                },
                (_, i) => first + i,
              ).map((n) => (
                <button
                  style={{ top: (n - 1) * 130 }}
                  key={n}
                  aria-pressed={page === n}
                  onClick={() => go(n)}
                >
                  <Page {...{ doc, n, angle }} w={84} h={98} thumb />
                  {n}
                </button>
              ))}
            </div>
          </div>
        )}
        <div
          ref={area}
          className="pdf-scroll"
          style={{ cursor: pan ? "grab" : "auto" }}
          onPointerDown={(e) => {
            if (pan) e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (pan && e.buttons)
              e.currentTarget.scrollBy(-e.movementX, -e.movementY);
          }}
          onScroll={(e) => {
            if (continuous)
              set(
                Math.min(
                  count,
                  Math.floor((e.currentTarget.scrollTop + 8) / stride) + 1,
                ),
              );
          }}
        >
          <div
            style={
              {
                position: "relative",
                height: stride * (continuous ? count : 1) + 16,
                width: w + 24,
                margin: "auto",
                pointerEvents: pan ? "none" : "auto",
              } as CSSProperties
            }
          >
            {pages.map((n) => (
              <div
                className="page-slot"
                key={n}
                style={{
                  top: 16 + (continuous ? (n - 1) * stride : 0),
                  height: h,
                }}
              >
                <Page {...{ doc, n, w, h, angle, match }} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// Document information uses the same private range lease as the viewer. No
// pages, fonts, images, annotations or JavaScript need to be rendered.
export async function pdfInfo(src: Source, signal: AbortSignal) {
  if (src.bytes > 128 << 20) throw Error();
  const bytes = await (await fetch(worker, { signal })).blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "text/javascript" }),
  );
  let port: Worker | undefined,
    pdfWorker: PDFWorker | undefined,
    task: ReturnType<typeof getDocument> | undefined;
  const range = new LocalPDF(src, () => stop(), 8 << 20);
  const stop = () => {
    range.abort();
    void task?.destroy().catch(() => {});
    port?.terminate();
  };
  try {
    port = new Worker(url, { type: "module" });
    pdfWorker = PDFWorker.create({ port });
    task = getDocument({
      range,
      worker: pdfWorker,
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: 65536,
      enableXfa: false,
      useWorkerFetch: false,
    });
    signal.addEventListener("abort", stop, { once: true });
    const doc = await task.promise;
    const { info } = (await doc.getMetadata()) as unknown as {
      info: Record<string, unknown>;
    };
    const values: Record<string, string> = { Pages: String(doc.numPages) };
    if ("EncryptFilterName" in info)
      values.Encryption = info.EncryptFilterName
        ? String(info.EncryptFilterName)
        : "None";
    for (const [key, label] of Object.entries({
      PDFFormatVersion: "PDF version",
      Title: "Title",
      Author: "Author",
      Subject: "Subject",
      Keywords: "Keywords",
      CreationDate: "Created",
      ModDate: "Modified",
    })) {
      const v = info[key];
      if (typeof v === "string" && v) {
        const date = key.endsWith("Date")
          ? PDFDateString.toDateObject(v)
          : null;
        values[label] = date?.toLocaleString() || v.slice(0, 512);
      }
    }
    return values;
  } catch (e) {
    if ((e as Error).name === "PasswordException")
      return { Encryption: "Password required" } as Record<string, string>;
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    pdfWorker?.destroy();
    URL.revokeObjectURL(url);
  }
}

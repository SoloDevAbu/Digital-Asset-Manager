const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const shot = el("shot") as HTMLImageElement;
const form = document.querySelector("form")!;
const note = (message: string) => {
  el("notice").textContent = message;
};
const describeError = (e: unknown) =>
  note(e instanceof Error ? e.message : "Unable to collect this item.");
const limit = 24 << 20;
let tab: TabInfo,
  mode = "",
  screenData = "",
  connected: Ack | undefined,
  busy = false,
  revision = 0;
let images: Candidate[] = [];
const chosen = new Set<Candidate>();
let visible: Candidate[] = [];
let cancel: AbortController | undefined;
let crop: number[] | undefined;
type Prefs = {
  session: string;
  recent: [string, string][];
  tags: string;
  quick: boolean;
  anonymous: boolean;
};
let prefs: Prefs;

function channel() {
  const port = api.runtime.connectNative("com.solodevabu.dam");
  let pending: ((response?: Ack) => void) | undefined,
    dead = false;
  port.onMessage.addListener((m) => pending?.(m));
  port.onDisconnect.addListener(() => {
    void api.runtime.lastError;
    dead = true;
    pending?.();
  });
  function close() {
    dead = true;
    pending?.();
    port.disconnect();
  }
  function send(op: string, fields: object = {}) {
    return new Promise<Ack>((resolve, reject) => {
      if (dead || pending) {
        reject(Error("Connection closed. Reconnect the desktop."));
        return;
      }
      const timeout = setTimeout(
        () => {
          close();
        },
        op === "finish" ? 40000 : 6000,
      );
      pending = (m) => {
        pending = undefined;
        clearTimeout(timeout);
        if (m?.v === 1 && m.ok) resolve(m);
        else
          reject(
            Error(
              m?.error ||
                "Check the native connector and enable Browser capture.",
            ),
          );
      };
      try {
        port.postMessage({ op, v: 1, ...fields });
      } catch {
        pending();
      }
    });
  }
  return { send, close };
}
async function connect() {
  if (busy) return;
  const ch = channel();
  try {
    connected = await ch.send("hello");
    const last = (await api.storage.local.get("prefs")).prefs as Prefs;
    prefs =
      last?.session === connected.session
        ? last
        : {
            session: connected.session,
            recent: [],
            tags: "",
            quick: false,
            anonymous: false,
          };
    for (const key of ["folder", "collection"] as const) {
      const sel = el(key) as HTMLSelectElement;
      sel.replaceChildren(
        new Option(key === "folder" ? "Library root" : "None", ""),
      );
      for (const [id, name] of connected.places[
        key === "folder" ? "folders" : "collections"
      ])
        sel.add(new Option(name, String(id)));
    }
    const restore = ([folder, collection]: string[]) => {
      input("folder").value = folder;
      input("collection").value = collection;
    };
    el("recent").replaceChildren();
    for (const dest of prefs.recent.slice().reverse()) {
      restore(dest);
      const btn = document.createElement("button");
      btn.textContent = [
        ...(document.querySelectorAll(
          "#folder option:checked,#collection option:checked",
        ) as NodeListOf<HTMLOptionElement>),
      ]
        .filter((o) => o.value)
        .map((o) => o.text)
        .join(" / ");
      if (!btn.textContent) continue;
      btn.type = "button";
      btn.onclick = () => restore(dest);
      el("recent").prepend(btn);
    }
    input("tags").value = prefs.tags;
    input("quick").checked = prefs.quick;
    if (prefs.anonymous) input("source").value = "";
    el("status").textContent = "Connected";
    el("status").className = "ready";
    note("");
  } catch (e) {
    connected = undefined;
    el("status").textContent = "Reconnect";
    el("status").className = "";
    describeError(e);
  } finally {
    ch.close();
    enabled();
  }
}
function enabled() {
  const count =
    mode === "images" ? visible.filter((x) => chosen.has(x)).length : 0;
  el("all").textContent =
    count > 0 && count === visible.length ? "Clear all" : "Select all";
  el("total").textContent =
    count + " selected · " + visible.length + " unique images";
  el("save").textContent = busy
    ? "Saving…"
    : mode === "images"
      ? "Save " + count + " selected"
      : "Save to library";
  input("save").disabled =
    busy ||
    !connected ||
    (mode === "images" ? !count : !screenData || (mode === "region" && !crop));
}
function format(src: string) {
  const ext = safeURL(src)?.pathname.split(".").pop()?.toUpperCase();
  return ext === "JPG" ? "JPEG" : ext;
}
// Only request visible third-party previews. Never hand an untrusted remote
// URL to an image element (implicit credentials, redirects and referrers).
const waiting = new Map<HTMLImageElement, string>();
const fetching = new Map<HTMLImageElement, AbortController>();
function pump() {
  for (const [img, url] of waiting) {
    if (fetching.size >= 2) break;
    waiting.delete(img);
    const ctrl = new AbortController();
    fetching.set(img, ctrl);
    void download(url, ctrl.signal)
      .then((blob) => {
        if (ctrl.signal.aborted || !img.isConnected) return;
        const src = URL.createObjectURL(blob);
        img.onload = img.onerror = () => URL.revokeObjectURL(src);
        img.src = src;
      })
      .catch(() => {
        img.alt = "Preview unavailable";
      })
      .finally(() => {
        fetching.delete(img);
        pump();
      });
  }
}
const previews = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const img = e.target as HTMLImageElement;
    if (!e.isIntersecting || !img.isConnected) {
      waiting.delete(img);
      fetching.get(img)?.abort();
    } else if (!img.src && img.dataset.url && !fetching.has(img))
      waiting.set(img, img.dataset.url);
  }
  pump();
});
function release() {
  previews.disconnect();
  waiting.clear();
  for (const c of fetching.values()) c.abort();
  el("grid").replaceChildren();
}
function filterImages() {
  release();
  const w = +input("width").value,
    h = +input("height").value,
    f = input("format").value;
  visible = images.filter(
    (x) => x.w >= w && x.h >= h && (!f || format(x.src) === f),
  );
  const fragment = document.createDocumentFragment();
  for (const x of visible) {
    const b = document.createElement("button"),
      img = new Image();
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.crossOrigin = "anonymous";
    if (x.thumb) img.src = x.thumb;
    else {
      img.dataset.url = x.src;
      previews.observe(img);
    }
    img.alt = "Preview unavailable";
    b.title = stripped(x.src);
    b.setAttribute("aria-pressed", String(chosen.has(x)));
    b.append(
      img,
      (x.w ? x.w + " × " + x.h : "Unknown dimensions") +
        " · " +
        (format(x.src)?.slice(0, 5) || "Image"),
    );
    b.onclick = () => {
      if (chosen.has(x)) chosen.delete(x);
      else chosen.add(x);
      b.setAttribute("aria-pressed", String(chosen.has(x)));
      enabled();
    };
    fragment.append(b);
  }
  el("grid").replaceChildren(fragment);
  enabled();
}
async function inspect() {
  // Runs once in the isolated world, reading only already loaded image elements.
  const [result] = await api.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const list: Candidate[] = [];
      const seen = new Set<string>();
      const c = document.createElement("canvas");
      c.width = 96;
      c.height = 60;
      const ctx = c.getContext("2d");
      let budget = 2 << 20;
      for (const img of document.images) {
        const src = img.currentSrc || img.src;
        if (
          !/^https?:\/\//i.test(src) ||
          src.length > 4096 ||
          seen.has(src) ||
          !img.complete ||
          !img.naturalWidth
        )
          continue;
        seen.add(src);
        const w = img.naturalWidth,
          h = img.naturalHeight;
        let thumb = "";
        if (ctx && budget > 0 && new URL(src).origin === location.origin) {
          try {
            ctx.clearRect(0, 0, 96, 60);
            const scale = Math.min(96 / w, 60 / h);
            ctx.drawImage(
              img,
              (96 - w * scale) / 2,
              (60 - h * scale) / 2,
              w * scale,
              h * scale,
            );
            thumb = c.toDataURL("image/jpeg", 0.64);
            budget -= thumb.length;
          } catch {
            c.width = 96;
          }
        }
        list.push({ src, w, h, thumb });
        if (list.length >= 1000) break;
      }
      return { list, url: location.href };
    },
  });
  if (result.result.url !== tab.url)
    throw Error("Tab changed. Reopen Collect.");
  return result.result.list.filter((x) => safeURL(x.src));
}
async function switchMode(next: string, image?: string) {
  if (busy) return;
  const rev = ++revision;
  mode = next === "image" ? "images" : next;
  crop = undefined;
  release();
  const bulk = mode === "images";
  for (const b of document.querySelectorAll("nav button"))
    b.classList.toggle("active", b.id === mode);
  el("box").hidden = true;
  el("visual").hidden = bulk;
  el("bulk").hidden = !bulk;
  el("credit").hidden = mode === "viewport";
  el("frame").style.cursor = mode === "region" ? "crosshair" : "default";
  input("name").value = (
    bulk
      ? "Image"
      : mode === "viewport"
        ? "Screenshot"
        : mode === "region"
          ? "Detail"
          : tab.title || "Reference"
  ).slice(0, 48);
  if (connected) note("");
  if (bulk) {
    for (const id of ["width", "height", "format"]) input(id).value = "";
    images = [];
    chosen.clear();
    filterImages();
    const list =
      image && safeURL(image)
        ? [{ src: image, w: 0, h: 0, thumb: "" }]
        : image
          ? []
          : await inspect();
    if (rev !== revision) return;
    images = list;
    if (image && images[0]) chosen.add(images[0]);
    filterImages();
    if (!images.length) note("No accessible HTTP images. Try Region.");
  } else {
    enabled();
    screenData ||= await snapshot(tab);
    if (rev !== revision) return;
    shot.src = screenData;
    await shot.decode();
    el("hint").textContent =
      mode === "region"
        ? "Drag to select an area"
        : shot.naturalWidth +
          " × " +
          shot.naturalHeight +
          (mode === "reference"
            ? " · With page attribution"
            : " · Pixels only");
  }
  enabled();
}
let from: number[] = [];
function position(e: PointerEvent) {
  const r = shot.getBoundingClientRect();
  return [
    Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
    Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
  ];
}
el("frame").onpointerdown = (e) => {
  if (mode !== "region" || busy) return;
  from = position(e);
  el("frame").setPointerCapture(e.pointerId);
};
el("frame").onpointermove = (e) => {
  if (!el("frame").hasPointerCapture(e.pointerId)) return;
  const [x, y] = position(e),
    left = Math.min(from[0], x),
    top = Math.min(from[1], y),
    w = Math.abs(from[0] - x),
    h = Math.abs(from[1] - y);
  Object.assign(el("box").style, {
    left: left * 100 + "%",
    top: top * 100 + "%",
    width: w * 100 + "%",
    height: h * 100 + "%",
  });
  el("box").hidden = false;
  const a = shot.naturalWidth,
    b = shot.naturalHeight;
  crop =
    w * a >= 1 && h * b >= 1
      ? [
          Math.floor(left * a),
          Math.floor(top * b),
          Math.floor(w * a),
          Math.floor(h * b),
        ]
      : undefined;
  enabled();
};
async function screenshot() {
  if (mode !== "region") return (await fetch(screenData)).blob();
  const [x, y, w, h] = crop!;
  if (w * h > 32e6) throw Error("Choose a smaller region.");
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(shot, x, y, w, h, 0, 0, w, h);
  try {
    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(Error("Unable to crop")))),
    );
  } finally {
    c.width = c.height = 0;
  }
}
async function download(src: string, signal: AbortSignal) {
  const res = await fetch(src, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  const type =
    res.headers.get("content-type")?.split(";")[0].toLowerCase() || "";
  if (
    !res.ok ||
    !res.body ||
    !/^image\/(png|jpeg|gif|webp)$/.test(type) ||
    Number(res.headers.get("content-length")) > limit
  ) {
    await res.body?.cancel();
    throw Error("Use PNG, JPEG, WebP or GIF up to 24 MiB.");
  }
  const reader = res.body.getReader(),
    chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw Error("Image exceeds 24 MiB.");
    }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks, { type });
}
async function transfer(
  ch: ReturnType<typeof channel>,
  blob: Blob,
  src: string,
  suffix: string,
  signal: AbortSignal,
) {
  if (!connected || blob.size > limit || !blob.size)
    throw Error("Choose an image up to 24 MiB.");
  signal.throwIfAborted();
  const source = mode === "viewport" ? "" : stripped(input("source").value);
  signal.addEventListener("abort", ch.close, { once: true });
  try {
    await ch.send("begin", {
      session: connected.session,
      capture: {
        size: blob.size,
        mime: blob.type,
        name: input("name").value + suffix,
        description: input("description").value,
        source,
        direct: source ? stripped(src) : "",
        title: source ? tab.title?.slice(0, 120) || "" : "",
        folder: +input("folder").value || null,
        collection: +input("collection").value || null,
        tags: input("tags").value,
      },
    });
    const chunk = 192 << 10;
    for (let i = 0; i < blob.size; i += chunk) {
      const bytes = new Uint8Array(
        await blob.slice(i, i + chunk).arrayBuffer(),
      );
      let binary = "";
      for (let j = 0; j < bytes.length; j += 8192)
        binary += String.fromCharCode(...bytes.subarray(j, j + 8192));
      await ch.send("chunk", { data: btoa(binary) });
    }
    return (await ch.send("finish")).duplicate;
  } finally {
    signal.removeEventListener("abort", ch.close);
  }
}
async function save(auto = false) {
  if (!connected || busy || input("save").disabled) return;
  const items =
    mode === "images"
      ? visible.filter((x) => chosen.has(x)).map((x) => x.src)
      : [""];
  busy = true;
  for (const control of document.querySelectorAll<HTMLInputElement>(
    "input,select,textarea,button:not(#cancel)",
  ))
    control.disabled = true;
  enabled();
  cancel = new AbortController();
  el("cancel").hidden = false;
  const signal = cancel.signal;
  let saved = 0,
    duplicates = 0,
    failed = 0;
  let ch: ReturnType<typeof channel> | undefined;
  const current = [input("folder").value, input("collection").value];
  try {
    if (!auto) {
      const origins = [
        ...new Set(
          items
            .filter(
              (url) => url && new URL(url).origin !== new URL(tab.url!).origin,
            )
            .map((url) => {
              const u = new URL(url);
              return u.protocol + "//" + u.hostname + "/*";
            }),
        ),
      ];
      if (origins.length > 32)
        throw Error("Select at most 32 sites per batch.");
      if (origins.length && !(await api.permissions.request({ origins })))
        throw Error("Site access declined. Try a viewport capture.");
    }
    const recent: [string, string][] = [
      [current[0], current[1]],
      ...prefs.recent.filter((r) => r.join() !== current.join()),
    ];
    prefs = {
      ...prefs,
      recent: recent.slice(0, 3),
      tags: input("tags").value,
      quick: input("quick").checked,
      anonymous: !input("source").value,
    };
    await api.storage.local.set({ prefs });
    for (const [i, src] of items.entries()) {
      if (signal.aborted) break;
      note(
        "Saving " + (i + 1) + " of " + items.length + " · Keep Collect open",
      );
      try {
        const data = src ? await download(src, signal) : await screenshot();
        const duplicate = await transfer(
          (ch ??= channel()),
          data,
          src,
          items.length > 1 ? " " + String(i + 1).padStart(3, "0") : "",
          signal,
        );
        if (duplicate) duplicates++;
        else saved++;
      } catch (e) {
        ch?.close();
        ch = undefined;
        if (signal.aborted) break;
        if (items.length === 1) throw e;
        failed++;
      }
    }
    note(
      (signal.aborted ? "Cancelled · " : "") +
        saved +
        " saved · " +
        duplicates +
        " duplicates" +
        (failed ? " · " + failed + " failed" : ""),
    );
    if (auto && !failed && !signal.aborted) window.close();
  } catch (e) {
    describeError(e);
  } finally {
    ch?.close();
    el("cancel").hidden = true;
    busy = false;
    for (const control of document.querySelectorAll<HTMLInputElement>(
      "input,select,textarea,button:not(#cancel)",
    ))
      control.disabled = false;
    enabled();
  }
}
async function init() {
  const intent = (await api.storage.session.get("intent")).intent as
    | Intent
    | undefined;
  await api.storage.session.remove("intent");
  const event =
    intent && Date.now() - intent.created < 5000 ? intent : undefined;
  tab = event?.tab || (await activeTab());
  assertPublic(tab);
  if (
    tab.title &&
    (/https?:\/\//i.test(tab.title) || /[?&][^\s=]+=/.test(tab.title))
  )
    tab.title = new URL(tab.url!).hostname;
  input("source").value = stripped(tab.url);
  await Promise.all([
    connect(),
    switchMode(event?.mode || "reference", event?.image),
  ]);
  if (
    event &&
    connected &&
    prefs.quick &&
    ["reference", "image"].includes(event.mode) &&
    !prefs.recent[0]?.some(
      (x, i) => x !== input(i ? "collection" : "folder").value,
    )
  )
    await save(true);
}
el("cancel").onclick = () => cancel?.abort();
el("status").onclick = () => connect().catch(describeError);
for (const b of document.querySelectorAll<HTMLButtonElement>("nav button"))
  b.onclick = () => switchMode(b.id).catch(describeError);
for (const k of ["width", "height", "format"]) input(k).oninput = filterImages;
el("all").onclick = () => {
  const clear = visible.every((i) => chosen.has(i));
  for (const i of visible) {
    if (clear) chosen.delete(i);
    else chosen.add(i);
  }
  for (const b of el("grid").children)
    b.setAttribute("aria-pressed", String(!clear));
  enabled();
};
form.onsubmit = (e) => {
  e.preventDefault();
  void save();
};
void init().catch(describeError);

// Only the API subset used by the two MV3 background adapters.
interface TabInfo {
  id: number;
  windowId: number;
  url?: string;
  title?: string;
  incognito: boolean;
}
interface Port {
  postMessage(data: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (m: Ack) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}
type Places = Record<"folders" | "collections", [number, string][]>;
interface Ack {
  v: number;
  ok: boolean;
  error?: string;
  session: string;
  places: Places;
  duplicate?: boolean;
}
type StorageArea = {
  get(k: string): Promise<Record<string, unknown>>;
  set(m: Record<string, unknown>): Promise<void>;
  remove(k: string): Promise<void>;
};
interface API {
  runtime: {
    connectNative(host: string): Port;
    lastError?: unknown;
    onInstalled: { addListener(cb: () => void): void };
    getURL(s: string): string;
  };
  storage: { local: StorageArea; session: StorageArea };
  contextMenus: {
    create(o: object): void;
    onClicked: {
      addListener(
        cb: (
          info: { menuItemId: string; srcUrl?: string },
          tab: TabInfo,
        ) => void,
      ): void;
    };
  };
  commands: {
    onCommand: { addListener(cb: (id: string, tab?: TabInfo) => void): void };
  };
  action: { openPopup(): Promise<void> };
  windows: { create(opts: object): Promise<unknown> };
  tabs: {
    query(q: object): Promise<TabInfo[]>;
    captureVisibleTab(id: number, opts: object): Promise<string>;
  };
  scripting: {
    executeScript<T>(opts: {
      target: { tabId: number };
      func: () => T;
    }): Promise<{ result: T }[]>;
  };
  permissions: { request(opts: { origins: string[] }): Promise<boolean> };
}
declare const browser: API, chrome: API;
const api = typeof browser === "undefined" ? chrome : browser;
type Intent = {
  mode: string;
  tab: TabInfo;
  image?: string;
  created: number;
  screen?: string;
};
interface Candidate {
  src: string;
  w: number;
  h: number;
  thumb: string;
}
function safeURL(raw = "") {
  try {
    const u = new URL(raw);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u
      : null;
  } catch {
    return null;
  }
}
function stripped(raw?: string) {
  const u = safeURL(raw);
  if (!u) return "";
  u.search = "";
  u.hash = "";
  return u.href.slice(0, 1900);
}
function assertPublic(tab: TabInfo) {
  if (!tab || tab.incognito || !safeURL(tab.url))
    throw Error("Choose a regular HTTP or HTTPS page.");
}
async function activeTab() {
  return (await api.tabs.query({ active: true, currentWindow: true }))[0];
}
async function snapshot(tab: TabInfo) {
  assertPublic(tab);
  const same = async () => {
    const [actual] = await api.tabs.query({
      windowId: tab.windowId,
      active: true,
    });
    if (actual?.id !== tab.id || actual.url !== tab.url || actual.incognito)
      throw Error("Page changed. Reopen Collect.");
  };
  await same();
  const [res] = await api.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => location.href,
  });
  if (res?.result !== tab.url) throw Error("This page cannot be captured.");
  const png = await api.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  await same();
  return png;
}

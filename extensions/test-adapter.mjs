// Deterministic fallback for runners whose browser policy forbids unpacked
// extensions. Only the WebExtension APIs are emulated. The packaged scripts,
// native host process, filesystem notifications and import engine are real.
import { spawn } from "node:child_process";
import { join } from "node:path";

export async function adapter(
  ctx,
  source,
  tab,
  { host, env, origin, wire, app },
) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 420, height: 720 });
  const sockets = new Map();
  const local = {};
  const open = (id) => {
    const child = spawn(host, [origin], {
      env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const channel = { child, buffer: Buffer.alloc(0) };
    sockets.set(id, channel);
    child.stdout.on("data", (data) => {
      channel.buffer = Buffer.concat([channel.buffer, data]);
      if (
        channel.buffer.length < 4 ||
        channel.buffer.length < 4 + channel.buffer.readUInt32LE()
      )
        return;
      channel.resolve(JSON.parse(channel.buffer.subarray(4)));
      channel.buffer = Buffer.alloc(0);
    });
    child.on("exit", () => sockets.delete(id));
    return channel;
  };
  await p.exposeFunction("post", (id, msg) => {
    const channel = sockets.get(id) || open(id);
    if (!msg) {
      channel.child.stdin.end();
      return;
    }
    return new Promise((resolve) => {
      channel.resolve = resolve;
      channel.child.stdin.write(wire(msg));
    });
  });
  await p.exposeFunction(
    "screenShot",
    async () =>
      "data:image/png;base64," + (await source.screenshot()).toString("base64"),
  );
  await p.exposeFunction("execute", (fn) => source.evaluate("(" + fn + ")()"));
  await p.addInitScript(
    ({ tab, local }) => {
      window.handlers = {};
      window.browser = {
        runtime: {
          onInstalled: { addListener: (f) => f() },
          connectNative() {
            const id = crypto.randomUUID();
            let callback;
            return {
              postMessage(msg) {
                window.post(id, msg).then((m) => callback(m));
              },
              onMessage: { addListener: (f) => (callback = f) },
              onDisconnect: { addListener() {} },
              disconnect() {
                window.post(id, null);
              },
            };
          },
        },
        tabs: {
          query: async () => [tab],
          captureVisibleTab: () => window.screenShot(),
        },
        scripting: {
          executeScript: async ({ func }) => [
            { result: await window.execute(String(func)) },
          ],
        },
        storage: {
          local: {
            get: async () => local,
            set: async (m) => Object.assign(local, m),
          },
          session: {
            get: async () => ({}),
            remove: async () => {},
            set: async (o) => {
              window.intent = o.intent;
            },
          },
        },
        contextMenus: {
          create: () => {},
          onClicked: { addListener: (f) => (window.handlers.menu = f) },
        },
        commands: {
          onCommand: { addListener: (f) => (window.handlers.command = f) },
        },
        permissions: { request: async () => true },
        action: { openPopup: async () => {} },
      };
    },
    { tab, local },
  );
  p.on("close", () => {
    for (const { child } of sockets.values()) child.stdin.end();
  });
  await p.goto(new URL("/popup.html", tab.url).href);
  return p;
}

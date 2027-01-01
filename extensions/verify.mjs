// Run in a private Xvfb display with an already built Rust test executable.
// Nothing is registered in the invoking user's browser profile.
import { adapter } from "./test-adapter.mjs";
let simulated = process.argv.includes("--adapter");
import { chromium } from "@playwright/test";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { once } from "node:events";
const soak = process.argv.includes("--soak");
const fixture = process.env.DAM_TEST_BIN;
assert(
  fixture && process.env.DISPLAY && process.env.DAM_ISOLATED_X === "1",
  "Use an isolated Xvfb display",
);
const root = mkdtempSync(join(tmpdir(), "dam-collect-"));
const env = {
  ...process.env,
  HOME: root,
  XDG_CONFIG_HOME: join(root, ".config"),
  XDG_CACHE_HOME: join(root, ".cache"),
  XDG_DATA_HOME: join(root, ".local/share"),
  DAM_EXTENSION_FIXTURE: root,
};
const host = resolve("connector/target/release/dam-connector");
const app = resolve("extensions/dist/chrome");
const output = resolve(process.env.DAM_EXTENSION_REPORT || "reports/collect");
mkdirSync(output, { recursive: true });
const origin = "chrome-extension://ddooojiaemlilfgofbafijnkdbglcmaa/";
const py = (code, ...args) =>
  execFileSync(process.env.PYTHON || "python", ["-c", code, ...args], {
    env,
    cwd: root,
    encoding: "utf8",
  }).trim();
const count = () =>
  Number(
    py(
      "import sqlite3;print(sqlite3.connect('file:Catalog/database/catalog.sqlite?mode=ro',uri=True).execute('select count(*) from assets').fetchone()[0])",
    ),
  );
function keys(...codes) {
  py(
    'import ctypes as c,sys,time\nx=c.CDLL("libX11.so.6");xt=c.CDLL("libXtst.so.6");x.XOpenDisplay.restype=c.c_void_p;d=c.c_void_p(x.XOpenDisplay(None))\nfor n in sys.argv[1:]: xt.XTestFakeKeyEvent(d,abs(int(n)),int(int(n)>0),0);x.XFlush(d);time.sleep(.06)',
    ...codes.map(String),
  );
}
let instance, ctx, worker;
const web = createServer((req, res) => {
  if (
    [
      "/popup.html",
      "/popup.css",
      "/common.js",
      "/popup.js",
      "/icon.png",
    ].includes(req.url)
  ) {
    res.setHeader(
      "Content-Type",
      {
        html: "text/html",
        css: "text/css",
        js: "application/javascript",
        png: "image/png",
      }[req.url.split(".").at(-1)],
    );
    res.end(readFileSync(join(app, req.url.slice(1))));
  } else if (req.url.startsWith("/img")) {
    const n = Number(req.url.match(/\d+/)?.[0] || 0);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(readFileSync(join(root, "images", n + ".png")));
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end(
      "<!doctype html><title>Atlas Studio</title><style>body{margin:4%;background:#fff9f0;color:#193839;font:26px Georgia}main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}img{width:100%;border-radius:8px}</style><h1>Forms in motion.</h1><main>" +
        Array.from(
          { length: 100 },
          (_, i) => '<img src="/img/' + i + '.png">',
        ).join("") +
        '<img src="/img/0.png"></main>',
    );
  }
});
async function waitFor(fn, ms = 10000) {
  const start = performance.now();
  while (!(await fn())) {
    assert(performance.now() - start < ms, "Timeout");
    await sleep(125);
  }
}
try {
  writeFileSync(join(root, ".isolated"), "");
  py(
    'from PIL import Image,ImageDraw\nimport os\nos.mkdir("images")\ncolors=["#eb633e","#203d3c","#b5cdbc","#f4cc76","#b29fd4","#418aa1"]\nfor i in range(1000):\n im=Image.new("RGB",(240+i%3,160),colors[i%6]);d=ImageDraw.Draw(im);a=i%100;d.ellipse((a-30,6,a+138,174),fill=colors[(i+1)%6]);d.polygon([(i%215,175),(165,12+i%49),(248,160)],fill=colors[(i+3)%6]);d.text((12,12),str(i),fill="white");im.save(f"images/{i}.png")',
  );
  const install = (op, browser) => execFileSync(host, [op, browser], { env });
  for (const b of ["firefox", "edge", "chrome", "chromium"]) {
    install("install", b);
    install("repair", b);
    install("remove", b);
  }
  install("install", "chromium");
  install("install", "chrome");
  const testing = join(
    root,
    ".config/google-chrome-for-testing/NativeMessagingHosts",
  );
  mkdirSync(testing, { recursive: true });
  const manifest = "com.solodevabu.dam.json";
  writeFileSync(
    join(testing, manifest),
    readFileSync(join(root, ".config/chromium/NativeMessagingHosts", manifest)),
  );
  const fake = spawnSync(host, ["chrome-extension://bad/"], { env });
  assert.notEqual(fake.status, 0);
  const wire = (request) => {
    const json = Buffer.from(JSON.stringify(request));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(json.length);
    return Buffer.concat([header, json]);
  };
  const send = (...commands) =>
    spawnSync(host, [origin], {
      env,
      input: Buffer.concat(commands.map(wire)),
      timeout: 10000,
    }).stdout;
  const hello = () => JSON.parse(send({ op: "hello", v: 1 }).subarray(4));
  assert.equal(hello().ok, false);
  instance = spawn(
    fixture,
    ["--exact", "integrations::tests::browser_fixture", "--nocapture"],
    { env, stdio: "inherit" },
  );
  await waitFor(() => existsSync(join(root, "ready")));
  const begin = performance.now();
  const info = hello();
  assert.equal(info.ok, true);
  console.log(
    "host hello including process startup ms",
    performance.now() - begin,
  );
  const session = info.session;
  const msg = {
    op: "begin",
    v: 1,
    session,
    capture: {
      name: "test",
      mime: "image/png",
      size: 42,
      description: "",
      tags: "",
      title: "",
      source: "",
      direct: "",
    },
  };
  send(msg, { op: "chunk", v: 1, data: "AAAA" });
  send(msg, { op: "cancel", v: 1 });
  assert.equal(readdirSync(join(root, ".dam-bridge-v1", session)).length, 0);
  assert.equal(count(), 0);
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const url =
    "http://127.0.0.1:" + web.address().port + "/?token=private#secret";
  const started = performance.now();
  ctx = await chromium.launchPersistentContext(join(root, ".config/chromium"), {
    env,
    headless: simulated,
    timeout: 25000,
    ignoreDefaultArgs: simulated ? [] : ["--disable-extensions"],
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: simulated
      ? ["--no-sandbox"]
      : [
          "--disable-extensions-except=" + app,
          "--load-extension=" + app,
          "--no-sandbox",
          "--no-first-run",
          "--disable-background-networking",
        ],
  });
  if (!simulated) {
    worker =
      ctx.serviceWorkers()[0] ||
      (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
    assert(worker.url().startsWith(origin));
    const live = await worker.evaluate(() =>
      chrome.runtime.sendNativeMessage("com.solodevabu.dam", {
        v: 1,
        op: "hello",
      }),
    );
    assert.equal(live.session, session);
    console.log(
      "Loaded MV3 extension reached the desktop via Native Messaging",
    );
    // CI pairs the real service worker handshake with deterministic action fixtures.
    if (process.argv.includes("--fixture-actions")) simulated = true;
  }
  console.log("browser and extension start ms", performance.now() - started);
  const page = ctx.pages()[0];
  await page.goto(url);
  await page.bringToFront();
  await sleep(500);
  let tab = {
    url,
    title: "Atlas Studio",
    windowId: 1,
    id: 1,
    incognito: false,
  };
  if (!simulated) {
    keys(64, 50, 40, -40, -50, -64);
    await sleep(750);
    const getTab = () =>
      worker.evaluate(
        async () =>
          (await chrome.tabs.query({ active: true, currentWindow: true }))[0],
      );
    tab = await getTab();
    console.log("activeTab granted", !!tab?.url);
    keys(9, -9);
    assert.equal(tab.url, url);
  }
  const open = async (mode, image) => {
    if (simulated) {
      const popup = await adapter(ctx, page, tab, {
        host,
        env,
        origin,
        wire,
        app,
      });
      popup.setDefaultTimeout(10000);
      await popup.waitForSelector("#status.ready");
      if (image) {
        await popup.addScriptTag({ path: join(app, "background.js") });
        await popup.evaluate(
          async ({ image, tab }) => {
            window.handlers.menu({ menuItemId: "image", srcUrl: image }, tab);
            await new Promise((r) => setTimeout(r, 0));
            if (window.intent.image !== image)
              throw Error("Missing context action");
            await switchMode(window.intent.mode, window.intent.image);
          },
          { image, tab },
        );
      }
      return popup;
    }
    const p = ctx.waitForEvent("page", { timeout: 6000 });
    await worker.evaluate(
      async ({ tab, mode, image }) => {
        await chrome.storage.session.set({
          intent: { tab, mode, image, created: Date.now() },
        });
        await chrome.tabs.create({
          active: false,
          url: chrome.runtime.getURL("popup.html"),
        });
      },
      { tab, mode, image },
    );
    const popup = await p;
    popup.on("pageerror", (e) => console.log("popup error", e.message));
    popup.setDefaultTimeout(7000);
    await popup.waitForSelector("#status.ready").catch(async (e) => {
      console.log(await popup.locator("body").innerText());
      throw e;
    });
    return popup;
  };
  const start = performance.now();
  const popup = await open("reference");
  await popup.waitForSelector("#save:enabled").catch(async (e) => {
    console.log(await popup.locator("body").innerText());
    throw e;
  });
  console.log("popup reference ms", performance.now() - start);
  const snap = async (p, name) => {
    await p.locator("body").screenshot({ path: join(output, name + ".png") });
  };
  await popup.locator("#name").fill("Forms in motion");
  await popup.locator("#tags").fill("Branding, design");
  await popup.locator("#folder").selectOption("1");
  await popup.locator("#collection").selectOption("1");
  await snap(popup, "reference");
  await popup.locator("#save").click();
  await popup.getByText(/1 saved/).waitFor();
  assert(
    !py(
      "import sqlite3;print(sqlite3.connect('Catalog/database/catalog.sqlite').execute('select source,description from metadata').fetchall())",
    ).includes("private"),
  );
  await popup.locator("#region").click();
  const rect = await popup.locator("#frame").boundingBox();
  await popup.mouse.move(rect.x + 20, rect.y + 20);
  await popup.mouse.down();
  await popup.mouse.move(rect.x + rect.width - 30, rect.y + rect.height - 22, {
    steps: 5,
  });
  await popup.mouse.up();
  await snap(popup, "region");
  await popup.locator("#save").click();
  await popup.getByText(/1 saved/).waitFor();
  assert.equal(count(), 2);
  for (const size of [100, 1000]) {
    if (size === 1000) {
      await page.evaluate(async () => {
        const grid = document.querySelector("main");
        const loads = [];
        for (let i = 100; i < 1000; i++) {
          const img = new Image();
          img.src = "/img/" + i + ".png";
          grid.append(img);
          loads.push(img.decode());
        }
        await Promise.all(loads);
      });
    }
    const tick = performance.now();
    await popup.locator("#images").click();
    await popup
      .getByText("0 selected · " + size + " unique images")
      .waitFor({ timeout: 30000 });
    await popup.locator("#all").click();
    assert.equal(
      await popup.locator("#grid [aria-pressed=true]").count(),
      size,
    );
    console.log(
      size,
      "picker + select all ms",
      performance.now() - tick,
      "heap",
      await popup.evaluate(() => performance.memory.usedJSHeapSize),
    );
    if (soak) {
      const before = performance.now();
      await popup.locator("#save").click();
      await popup
        .getByText(
          size === 100
            ? /100 saved · 0 duplicates/
            : /900 saved · 100 duplicates/,
        )
        .waitFor({ timeout: 240000 });
      console.log(size, "full batch save ms", performance.now() - before);
    }
    await popup.locator("#all").click();
    if (size === 100) {
      await popup.locator("#grid button").first().click();
      await snap(popup, "picker");
    }
  }
  await popup.close();
  const one = await open("image", new URL("/img/0.png", url).href);
  await one.waitForSelector("#save:enabled");
  await one.locator("#save").click();
  await one.getByText(soak ? /1 duplicates/ : /1 saved/).waitFor();
  await one.locator("#save").click();
  await one.getByText(/1 duplicates/).waitFor();
  assert.equal(count(), soak ? 1002 : 3);
  await one.close();
  const cpu = () =>
    py(
      "import sys,os;p='/proc/'+sys.argv[1];stat=open(p+'/stat').read().split();print((int(stat[13])+int(stat[14]))/os.sysconf('SC_CLK_TCK'),int(stat[23])*os.sysconf('SC_PAGE_SIZE'))",
      String(instance.pid),
    );
  console.log("idle start", cpu());
  await sleep(3000);
  console.log("idle end", cpu());
  const tick = performance.now();
  py(
    "import shutil,sys\nfor i in range(1000):\n shutil.copyfile(f'images/{i}.png',f'Inbox/{i}.png')\n if sys.argv[1]=='yes':open(f'Inbox/{i}.png','ab').write(b'watch')",
    soak ? "yes" : "no",
  );
  await waitFor(() => count() === (soak ? 2002 : 1002), 120000);
  console.log("1000 watch burst ms", performance.now() - tick, "end", cpu());
  assert.equal(readdirSync(join(root, ".dam-bridge-v1", session)).length, 0);
  console.log("Extension roundtrip passed");
} catch (error) {
  // Keep a useful failure location even when the runner's log artifact
  // cannot be downloaded. Never include page content or transfer details.
  if (process.env.GITHUB_ACTIONS) {
    const line = error.stack?.match(/verify\.mjs:(\d+):/)?.[1] || 1;
    console.error(
      `::error file=extensions/verify.mjs,line=${line}::Extension check failed (${error.name})`,
    );
  }
  throw error;
} finally {
  await ctx?.close();
  web.close();
  if (instance && instance.exitCode === null) {
    writeFileSync(join(root, "stop"), "");
    await once(instance, "exit");
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

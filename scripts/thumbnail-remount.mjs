// Manual Chromium control. Only use the generated release fixture, outside
// any user's library. Past revisions are pinned to the two merge commits.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "@playwright/test";

const fixture = process.argv[2];
assert(statSync(join(fixture, ".dam-fixture")).isFile());
const dir = join(fixture, "thumbnails");
const inputs = readdirSync(dir)
  .filter((name) => /^dam-v1-\d+-\d+\.jpg$/.test(name))
  .sort()
  .map((name) => readFileSync(join(dir, name)).toString("base64"));
assert(inputs.length > 0 && inputs.length <= 1024);
const file = "src/library/resources.ts";
const versions = ["9dba8fe", "cc64914", "working"];
const sources = versions.map((v) =>
  ts.transpile(
    v === "working"
      ? readFileSync(file, "utf8")
      : execFileSync("git", ["show", v + ":" + file], { encoding: "utf8" }),
    { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  ),
);
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
try {
  const page = await browser.newPage();
  const result = await page.evaluate(
    async ({ sources, inputs }) => {
      const bytes = inputs.map((x) => Uint8Array.fromBase64(x).buffer);
      const keys = bytes.map((_, k) => k);
      const caches = sources.map((code) => {
        const module = {};
        // Inject only the thumbnail IPC stub. Each read owns its own buffer.
        new Function("exports", "require", code)(module, () => ({
          invoke: async (_, arg) => bytes[arg.key].slice(0),
        }));
        return new module.Thumbs(1, 4, 32, 64);
      });
      for (const pool of caches)
        for (const k of keys) await new Promise((r) => pool.load(k, 128, 2, r));
      const times = caches.map(() => []),
        checks = caches.map(() => 0);
      for (let round = 0; round < 32; round++) {
        const order = round % 2 ? [2, 1, 0] : [0, 1, 2];
        for (const i of order) {
          const start = performance.now();
          for (let r = 0; r < 10; r++)
            for (const k of keys)
              caches[i].load(k, 128, 2, (image) => {
                checks[i] += image.acquire().length;
                image.release();
              });
          if (round >= 2) times[i].push(performance.now() - start);
        }
      }
      const tiny = bytes.filter((b) => b.byteLength <= 16384);
      const rows = times.map((a, i) => {
        a.sort((x, y) => x - y);
        const pool = caches[i];
        const row = {
          n: a.length,
          p50: (a[14] + a[15]) / 2,
          p95: a[28],
          max: a.at(-1),
          misses: pool.requests,
          hits: pool.hits,
        };
        pool.dispose();
        return row;
      });
      return {
        images: keys.length,
        tiny: tiny.length,
        tinyBytes: tiny.reduce((n, b) => n + b.byteLength, 0),
        rows,
        checks,
      };
    },
    { sources, inputs },
  );
  assert.equal(new Set(result.checks).size, 1);
  for (const row of result.rows) {
    assert.equal(row.misses, result.images);
    assert.equal(row.hits, result.images * 320);
  }
  console.log(browser.version(), versions, result);
} finally {
  await browser.close();
}

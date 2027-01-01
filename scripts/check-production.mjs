// Check the exact uninstrumented build before uploading installers.
// Never echo an offending bundle or the runner's environment.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
assert.equal(config.build.frontendDist, "../dist");
const { capabilities, csp } = config.app.security;
assert.match(csp, /(?:^|; )script-src 'self' 'wasm-unsafe-eval';/);
assert.match(
  csp,
  /(?:^|; )connect-src 'self' dam: http:\/\/dam.localhost ipc: http:\/\/ipc.localhost;/,
);
assert.deepEqual(capabilities, [
  {
    identifier: "local-drop",
    windows: ["main"],
    permissions: [
      "core:event:allow-listen",
      "core:event:allow-unlisten",
      "core:window:allow-set-fullscreen",
    ],
  },
]);
const resources = config.bundle.resources;
assert(resources.includes("RUNTIME-NOTICES.txt"));
for (const resource of resources) {
  assert.match(resource, /^[A-Z]+-NOTICES\.txt$/);
  assert(statSync(join("src-tauri", resource)).size > 0);
}
function inspect(data) {
  for (const marker of [
    "NATIVE_SMOKE_PASSED",
    "finish_smoke",
    "DAM_TEST_LIBRARY",
    "DAM_TEST_SOURCE",
    "DAM_BROWSE_BENCH",
    "DAM_QUERY_PLAN",
    "DAM_PREVIEW_CHECK",
    "DAM_AI_FIXTURE",
    "Solstice Arches",
  ])
    assert(!data.includes(marker), "Development marker detected: " + marker);
}
let total = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      assert(
        !/^(fixtures|samples|tests|reports|node_modules|\.git)$/i.test(
          entry.name,
        ),
      );
      walk(path);
      continue;
    }
    assert(entry.isFile(), "Unexpected link in dist");
    assert.match(
      entry.name,
      /^(?:LICENSE(?:_[A-Z0-9_]+)?|[^.].*\.(?:html|m?js|css|wasm|bcmap|ttf|pfb|icc))$/,
    );
    const data = readFileSync(path);
    total += data.length;
    if (/\.(?:html|m?js|css)$/.test(path)) {
      inspect(data);
      assert(!data.includes("sourceMappingURL="), "Unexpected source map");
    }
  }
}
walk("dist");
const executable = join(
  process.argv[2],
  "digital-asset-manager" + (process.platform === "win32" ? ".exe" : ""),
);
const binary = readFileSync(executable);
inspect(binary);
console.log("Production checks passed", {
  rendererBytes: total,
  executableBytes: binary.length,
  notices: resources.length,
});

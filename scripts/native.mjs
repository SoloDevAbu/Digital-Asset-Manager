import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const suffix = process.platform === "win32" ? ".exe" : "";
const binary = resolve("src-tauri/target/debug/digital-asset-manager" + suffix);
const wrapper = process.env.DAM_NATIVE_RUNNER;
const dir = mkdtempSync(resolve(tmpdir(), "dam-smoke-"));
process.on("exit", () =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
);
const library = resolve(dir, "Smoke");
const fixtures = resolve("src-tauri/target/debug/examples/fixtures" + suffix);
const setup = spawnSync(fixtures, [library, "1000", "photos"], {
  encoding: "utf8",
});
if (setup.status !== 0) throw new Error(setup.stderr || String(setup.error));
const source = resolve(dir, "Source");
mkdirSync(source);
for (let i = 0; i < 16; i++)
  copyFileSync(
    resolve("tests/fixtures", i + ".jpg"),
    resolve(source, "Portfolio-" + i + ".jpg"),
  );
copyFileSync(resolve("tests/fixtures/0.jpg"), resolve(source, "Copy.jpg"));
const result = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
  encoding: "utf8",
  env: { ...process.env, DAM_TEST_LIBRARY: library, DAM_TEST_SOURCE: source },
  timeout: 60000,
  killSignal: "SIGKILL",
});
if (
  !readFileSync(resolve(source, "Copy.jpg")).equals(
    readFileSync("tests/fixtures/0.jpg"),
  )
)
  throw new Error("Source modified");
const output = [result.stdout, result.stderr, result.error, result.signal]
  .filter(Boolean)
  .join("\n");
mkdirSync("reports", { recursive: true });
writeFileSync("reports/native.log", output);
console.log(output);
if (result.status !== 0 || !result.stdout?.includes("NATIVE_SMOKE_PASSED")) {
  throw new Error("Native webview did not complete the setup check");
}

// Use the same probe with another disposable library and only licensed font files.
const fontLibrary = resolve(dir, "Typography");
const fontSource = resolve(dir, "Fonts");
mkdirSync(fontSource);
for (const name of [
  "Roboto.ttf",
  "RobotoItalic.woff2",
  "RobotoMono.woff",
  "Serif.otf",
])
  copyFileSync(resolve("tests/fonts", name), resolve(fontSource, name));
const seed = spawnSync(fixtures, [fontLibrary, "1000", "photos"], {
  encoding: "utf8",
});
if (seed.status !== 0) throw Error(seed.stderr || String(seed.error));
const fonts = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
  encoding: "utf8",
  timeout: 90000,
  killSignal: "SIGKILL",
  env: {
    ...process.env,
    DAM_TEST_LIBRARY: fontLibrary,
    DAM_TEST_SOURCE: fontSource,
    DAM_PREVIEW_CHECK: "fonts",
  },
});
const typography = [fonts.stdout, fonts.stderr, fonts.error, fonts.signal]
  .filter(Boolean)
  .join("\n");
writeFileSync("reports/native-fonts.log", typography);
console.log(typography);
if (
  fonts.status !== 0 ||
  !fonts.stdout?.includes('NATIVE_SMOKE_PASSED {"imported":4')
)
  throw Error("Native typography check failed");

const editLibrary = resolve(dir, "Editing");
const editSource = resolve(dir, "EditingSource");
mkdirSync(editSource);
copyFileSync(resolve("tests/fixtures/0.jpg"), resolve(editSource, "Photo.jpg"));
const editSeed = spawnSync(fixtures, [editLibrary, "1000", "photos"], {
  encoding: "utf8",
});
if (editSeed.status !== 0)
  throw Error(editSeed.stderr || String(editSeed.error));
const editing = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
  encoding: "utf8",
  timeout: 90000,
  killSignal: "SIGKILL",
  env: {
    ...process.env,
    DAM_TEST_LIBRARY: editLibrary,
    DAM_TEST_SOURCE: editSource,
    DAM_PREVIEW_CHECK: "editing",
  },
});
const editReport = [
  editing.stdout,
  editing.stderr,
  editing.error,
  editing.signal,
]
  .filter(Boolean)
  .join("\n");
writeFileSync("reports/native-editing.log", editReport);
console.log(editReport);
if (
  editing.status !== 0 ||
  !editing.stdout?.includes('NATIVE_SMOKE_PASSED {"edited":true')
)
  throw Error("Native editor check failed");

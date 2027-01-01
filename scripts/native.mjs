import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function fail(name, result) {
  // Only expose diagnostics from the generated fixture in CI annotations.
  if (process.env.GITHUB_ACTIONS) {
    const lines = result.stdout?.split(/\r?\n/) ?? [];
    const last = lines.findLast((line) => line.startsWith("MARK "));
    let problem = {};
    if (last?.startsWith("MARK ERROR ")) {
      try {
        problem = JSON.parse(last.slice(11));
      } catch {
        // The watchdog may have interrupted the last line of stdout.
      }
    }
    const detail = [
      result.error?.code ?? result.signal ?? result.status,
      problem.alert,
      problem.message || last,
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 400);
    const safe = detail.replaceAll("%", "%25").replace(/[\n\r]/g, " ");
    console.error(`::error file=scripts/native.mjs::${name} · ${safe}`);
  }
  throw Error(name);
}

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
  fail("Native webview did not complete the setup check", result);
}

// Verify cold recovery of the same 1K library and 16 real imports. Keep
// the existing smoke watchdog independent from two durable file transfers.
const recovery = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
  encoding: "utf8",
  env: {
    ...process.env,
    DAM_TEST_LIBRARY: library,
    DAM_TEST_SOURCE: source,
    DAM_PREVIEW_CHECK: "recovery",
  },
  timeout: 60000,
  killSignal: "SIGKILL",
});
const recoveryLog = [
  recovery.stdout,
  recovery.stderr,
  recovery.error,
  recovery.signal,
]
  .filter(Boolean)
  .join("\n");
writeFileSync("reports/native-recovery.log", recoveryLog);
console.log(recoveryLog);
if (
  recovery.status !== 0 ||
  !recovery.stdout?.includes(
    "NATIVE_SMOKE_PASSED verified backup and restored registration",
  )
)
  fail("Native recovery check failed", recovery);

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
  fail("Native typography check failed", fonts);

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
  fail("Native editor check failed", editing);

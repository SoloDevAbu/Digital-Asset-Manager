import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const suffix = process.platform === "win32" ? ".exe" : "";
const binary = resolve("src-tauri/target/debug/digital-asset-manager" + suffix);
const wrapper = process.env.DAM_NATIVE_RUNNER;
const dir = mkdtempSync(resolve(tmpdir(), "dam-smoke-"));
const library = resolve(dir, "Smoke");
const fixtures = resolve("src-tauri/target/debug/examples/fixtures" + suffix);
const setup = spawnSync(fixtures, [library, "1000", "photos"], {
  encoding: "utf8",
});
if (setup.status !== 0) throw new Error(setup.stderr || String(setup.error));
process.on("exit", () =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
);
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

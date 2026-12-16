import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const suffix = process.platform === "win32" ? ".exe" : "";
const binary = resolve("src-tauri/target/debug/digital-asset-manager" + suffix);
const wrapper = process.env.DAM_NATIVE_RUNNER;
const result = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
  encoding: "utf8",
  timeout: 60000,
  killSignal: "SIGKILL",
});
const output = [result.stdout, result.stderr, result.error, result.signal].filter(Boolean).join("\n");
mkdirSync("reports", { recursive: true });
writeFileSync("reports/native.log", output);
console.log(output);
if (result.status !== 0 || !result.stdout?.includes("NATIVE_SMOKE_PASSED")) {
  throw new Error("Native webview did not complete the setup check");
}

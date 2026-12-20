// Use an isolated test build with the production frontend and native WebView.
import {
  mkdtempSync,
  mkdirSync,
  appendFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
const suffix = process.platform === "win32" ? ".exe" : "";
const folder = mkdtempSync(resolve(tmpdir(), "dam-preview-"));
const library = resolve(folder, "Local");
try {
  const fixtures = resolve("src-tauri/target/debug/examples/fixtures" + suffix);
  const setup = spawnSync(fixtures, [library, "1000", "photos"], {
    encoding: "utf8",
  });
  if (setup.status !== 0) throw Error(setup.stderr || String(setup.error));
  const source = resolve("tests/samples");
  const files = readdirSync(source).map((name) => [
    name,
    readFileSync(resolve(source, name)),
  ]);
  const binary = resolve(
    process.argv[2] || "src-tauri/target/debug/digital-asset-manager" + suffix,
  );
  const wrapper = process.env.DAM_NATIVE_RUNNER;
  const result = spawnSync(wrapper || binary, wrapper ? [binary] : [], {
    encoding: "utf8",
    timeout: 165000,
    killSignal: "SIGKILL",
    env: {
      ...process.env,
      DAM_TEST_LIBRARY: library,
      DAM_TEST_SOURCE: source,
      DAM_PREVIEW_CHECK: "matrix",
    },
  });
  const log = [result.stdout, result.stderr, result.error, result.signal]
    .filter(Boolean)
    .join("\n");
  console.log(log);
  mkdirSync("reports", { recursive: true });
  writeFileSync("reports/media.log", log);
  const match = result.stdout?.match(/NATIVE_SMOKE_PASSED (.+)/);
  if (result.status !== 0 || !match) {
    const markers = log
      .split("\n")
      .filter((line) => line.startsWith("MARK "))
      .slice(-4)
      .join(" / ");
    console.error(
      "::error title=Preview probe::" +
        (
          markers ||
          String(result.error || result.signal || "No WebView markers")
        ).slice(0, 1300),
    );
    throw Error("Native preview incomplete");
  }
  const record = JSON.parse(match[1]);
  const summary = Object.entries(record)
    .filter(([key]) => /^(Sound|Loop)/.test(key))
    .map(
      ([key, test]) =>
        key +
        "=" +
        (test.play && test.seek
          ? "play+seek"
          : test.play
            ? "play"
            : "unavailable"),
    );
  if (summary.length !== 11) throw Error("Missing codec probes");
  console.log(
    "::notice title=Native images::" +
      Object.entries(record)
        .filter(([k]) => k.startsWith("Swatch"))
        .map(([k, v]) => k + "=" + (v.image ? "rendered" : "unavailable"))
        .join(", "),
  );
  console.log("::notice title=Native playback::" + summary.join(", "));
  writeFileSync("reports/formats.json", JSON.stringify(record, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    const formats = (field) =>
      Object.entries(record)
        .filter(([, result]) => result[field])
        .map(([file]) => file.split(".").pop())
        .join("-") || "none";
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      "formats=images-" +
        formats("image") +
        "-play-" +
        formats("play") +
        "-seek-" +
        formats("seek") +
        "\n",
    );
  }
  for (const [name, data] of files)
    if (!readFileSync(resolve(source, name)).equals(data))
      throw Error("Source changed " + name);
} finally {
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}

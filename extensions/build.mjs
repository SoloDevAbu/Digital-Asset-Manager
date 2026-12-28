import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const key = readFileSync("key.txt", "utf8").trim();
const id = createHash("sha256")
  .update(Buffer.from(key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/./g, (x) => String.fromCharCode(parseInt(x, 16) + 97));
assert(
  readFileSync("../connector/src/install.rs", "utf8").includes(
    "chrome-extension://" + id + "/",
  ),
);
for (const target of ["chrome", "edge", "firefox"]) {
  const gecko = target === "firefox",
    dir = "dist/" + target;
  mkdirSync(dir, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: "Collect · Digital Asset Manager",
    description:
      "Save selected images and visual references to your local library.",
    version: "1.0.0",
    icons: { 128: "icon.png" },
    action: {
      default_popup: "popup.html",
      default_title: "Collect to library",
    },
    permissions: [
      "activeTab",
      "scripting",
      "contextMenus",
      "nativeMessaging",
      "storage",
    ],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    commands: {
      _execute_action: { suggested_key: { default: "Alt+Shift+D" } },
      reference: { description: "Save a website reference" },
      region: { description: "Select an area" },
      images: { description: "Pick images from the page" },
    },
    incognito: "not_allowed",
    ...(gecko
      ? {
          browser_specific_settings: {
            gecko: {
              id: "collect@solodevabu.local",
              strict_min_version: "140.0",
              data_collection_permissions: { required: ["none"] },
            },
          },
          background: { scripts: ["common.js", "background.js"] },
        }
      : {
          key,
          minimum_chrome_version: "127",
          background: { service_worker: "worker.js" },
        }),
  };
  writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));
  if (!gecko)
    writeFileSync(
      dir + "/worker.js",
      'importScripts("common.js","background.js")',
    );
  for (const file of ["popup.html", "popup.css"])
    copyFileSync("ui/" + file, dir + "/" + file);
  for (const file of ["common", "background", "popup"])
    copyFileSync("dist/common/" + file + ".js", dir + "/" + file + ".js");
  copyFileSync("../src-tauri/icons/128x128.png", dir + "/icon.png");
  execFileSync(
    "python",
    [
      "-m",
      "zipfile",
      "-c",
      "../dam-" + target + ".zip",
      ...[
        "manifest.json",
        "common.js",
        "background.js",
        "popup.js",
        "popup.html",
        "popup.css",
        "icon.png",
        ...(gecko ? [] : ["worker.js"]),
      ],
    ],
    { cwd: dir },
  );
}

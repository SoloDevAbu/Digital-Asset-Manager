import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkNotices } from "./notices.mjs";

const { resources } = JSON.parse(
  readFileSync("src-tauri/tauri.conf.json"),
).bundle;

test("require every notice exactly once at its installed name", () => {
  checkNotices([...resources].reverse(), "src-tauri");
  for (const name of resources) {
    const others = resources.filter((x) => x !== name);
    for (const list of [
      others,
      [...others, "nested/" + name],
      [...resources, name],
    ])
      assert.throws(() => checkNotices(list, "src-tauri"));
  }
  assert.throws(() => checkNotices({ "*": "." }, "src-tauri"));
});

test("validate actual sources and extracted package bytes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dam-notices-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of resources)
    cpSync(join("src-tauri", name), join(dir, name));
  checkNotices(resources, "src-tauri", dir);
  for (const name of resources) {
    const file = join(dir, name);
    rmSync(file);
    assert.throws(() => checkNotices(resources, dir));
    assert.throws(() => checkNotices(resources, "src-tauri", dir));
    for (const text of ["", "  \n"]) {
      writeFileSync(file, text);
      assert.throws(() => checkNotices(resources, dir), /Empty notice/);
    }
    writeFileSync(file, "truncated");
    assert.throws(() => checkNotices(resources, "src-tauri", dir), /Changed/);
    cpSync(join("src-tauri", name), file);
  }
});

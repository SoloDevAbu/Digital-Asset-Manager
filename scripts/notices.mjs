import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Keep the contract independent of the list being validated. Explicit paths
// only, since globs and destination mappings can change installed filenames.
const required = [
  "IMPORT-NOTICES.txt",
  "COLLECT-NOTICES.txt",
  "RUNTIME-NOTICES.txt",
  "AI-NOTICES.txt",
  "PREVIEW-NOTICES.txt",
].sort();

function notice(dir, name) {
  const path = join(dir, name);
  assert(lstatSync(path).isFile(), "Expected a regular file at " + path);
  const bytes = readFileSync(path);
  assert(bytes.toString("utf8").trim(), "Empty notice at " + path);
  return bytes;
}

export function checkNotices(resources, source, installed) {
  assert(Array.isArray(resources), "Expected explicit notice declarations");
  assert.deepEqual([...resources].sort(), required);
  for (const name of required) {
    const expected = notice(source, name);
    if (installed)
      assert(
        expected.equals(notice(installed, name)),
        "Changed notice " + name,
      );
  }
}

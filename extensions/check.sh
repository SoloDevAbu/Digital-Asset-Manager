#!/bin/bash
# Reuse the desktop test binary from the normal Rust tests.
set -euo pipefail
export DAM_TEST_BIN
DAM_TEST_BIN=$(cargo test --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager --no-run --message-format=json | node --input-type=module -e '
import {createInterface} from "node:readline"
for await(const line of createInterface({input:process.stdin})){
 const msg=JSON.parse(line)
 if(msg.executable && msg.target.name==="digital-asset-manager")console.log(msg.executable)
}')
test -x "$DAM_TEST_BIN"
unset WAYLAND_DISPLAY WAYLAND_SOCKET
export DAM_ISOLATED_X=1
xvfb-run -a dbus-run-session -- node extensions/verify.mjs "$@"

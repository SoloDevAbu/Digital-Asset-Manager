import { Channel, invoke } from "@tauri-apps/api/core";
import type { Request } from "../organization/store";
export function task<T>(
  session: number,
  cmd: string,
  request: Request,
  report?: (done: number) => void,
) {
  const progress =
    "transformCallback" in
    ((window as Window & { __TAURI_INTERNALS__?: object })
      .__TAURI_INTERNALS__ || {})
      ? new Channel<number>()
      : undefined;
  if (progress && report) progress.onmessage = report;
  return invoke<T>(cmd, { session, request, progress });
}
export const cancel = (session: number) =>
  invoke("control_import", { session, action: "cancel" });

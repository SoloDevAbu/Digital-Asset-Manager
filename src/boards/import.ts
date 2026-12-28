import { invoke } from "@tauri-apps/api/core";
import type { Asset, Library } from "../library/types";
export async function importFiles(
  session: number,
  file?: File,
  dropped = false,
  clipboard = false,
) {
  if (file && file.size > 24 << 20)
    throw Error("Paste PNG images up to 24 MiB.");
  const png = file
    ? await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1]);
        r.onerror = reject;
        r.readAsDataURL(file);
      })
    : null;
  return invoke<{
    info: Library;
    items: Asset[];
    duplicates: number;
    failed: number;
  } | null>("board_import", { session, png, dropped, clipboard });
}

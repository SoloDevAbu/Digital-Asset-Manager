import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useOrg } from "../organization/store";
import { code, installed, pool, useFont } from "./resources";
import { Sample, defaults } from "./Type";

export default function FontInfo({
  id,
  format,
  trashed,
}: {
  id: number;
  format: string;
  trashed?: boolean;
}) {
  const { cache, lib } = useOrg();
  const face = useFont(cache, lib.session, id);
  const [message, say] = useState("");
  const [busy, wait] = useState(false);
  const m = face.meta;
  if (!m) return <p>{face.error || "Reading typography…"}</p>;
  async function check(launch: boolean) {
    if (!m) return;
    wait(true);
    try {
      if (await installed(m)) {
        say(
          "A local face with this name is available. Check for a conflict in your system font manager.",
        );
        return;
      }
      if (!launch) {
        say(
          "No exact local match visible. System privacy settings can hide fonts. Verify in your font manager.",
        );
        return;
      }
      await invoke("font_installer", { session: lib.session, id });
      say("Sent to the system viewer. Verify installation there.");
    } catch (e) {
      say(String(e));
    } finally {
      wait(false);
    }
  }
  const fields = {
    Family: m.family,
    Style: m.style,
    Weight: m.weight,
    Spacing: m.mono === null ? "" : m.mono ? "Monospaced" : "Proportional",
    Version: m.version,
    Designer: m.designer,
    Manufacturer: m.manufacturer,
    Characters: m.characters,
    Glyphs: m.glyphs,
    Scripts: m.scripts.join(", "),
    Axes: m.axes.map((a) => a.tag + " " + a.min + "–" + a.max).join(", "),
    OpenType: m.features.join(" · "),
    Copyright: m.copyright,
    License: m.license,
    "License URL": m.license_url,
  };
  return (
    <div className="font-ui type-info">
      <Sample face={face} s={{ ...defaults, text: "Aa Bb 123", size: 32 }} />
      <b>
        {face.active ? "Active in this library session" : "In-app preview only"}
      </b>
      <button
        disabled={!face.family}
        onClick={() => {
          try {
            if (
              face.active ||
              window.confirm(
                "Keep this font available in this app until deactivated or the library closes? This does not register a system font.",
              )
            ) {
              pool(cache, lib.session).activate(id);
              say("");
            }
          } catch (e) {
            say(String(e));
          }
        }}
      >
        {face.active ? "Deactivate" : "Activate in app"}
      </button>
      <button disabled={busy} onClick={() => check(false)}>
        Check local installation
      </button>
      {!trashed && /^(OTF|TTF)$/.test(format) ? (
        <button disabled={busy} onClick={() => check(true)}>
          Open system installer…
        </button>
      ) : (
        <small>System installation requires a live TTF or OTF.</small>
      )}
      <small>
        Use only trusted fonts. Verify license terms before installation or
        commercial use. Installed copies remain when an asset is removed.
      </small>
      {message && <p role="status">{message}</p>}
      <dl>
        {Object.entries(fields).map(([label, value]) =>
          value != null && value !== "" ? (
            <div key={label}>
              <dt>{label}</dt>
              <dd dir="auto">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <details>
        <summary>Unicode ranges · {m.ranges.length}</summary>
        <p>
          {m.ranges
            .map(([a, b]) => code(a) + (a === b ? "" : "–" + code(b)))
            .join(", ")}
        </p>
      </details>
    </div>
  );
}

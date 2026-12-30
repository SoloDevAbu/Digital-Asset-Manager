import { useState, useEffect } from "react";
import { enabled, settings, openAI, request, type Details } from "./bridge";
import { useOrg } from "../organization/store";
export default function Panel({ id, image }: { id: number; image: boolean }) {
  const { lib, fail } = useOrg();
  const [data, set] = useState<Details>();
  const [active, change] = useState(() => enabled(lib));
  const prefs = settings(lib);
  const supported = prefs.ocr || (image && prefs.vision);
  const [busy, working] = useState(false);
  useEffect(() => {
    let live = true;
    let generation = 0;
    const read = (e?: Event) => {
      if (e && (e as CustomEvent).detail && (e as CustomEvent).detail !== id)
        return;
      const current = ++generation;
      change(enabled(lib));
      working(false);
      void request<Details>(lib.session, "details", { id })
        .then((d) => {
          if (live && current === generation) set(d);
        })
        .catch((e) => fail(String(e)));
    };
    read();
    window.addEventListener("ai-index", read);
    window.addEventListener("ai-settings", read);
    return () => {
      live = false;
      window.removeEventListener("ai-index", read);
      window.removeEventListener("ai-settings", read);
    };
  }, [id, lib.revision]);
  return (
    <div className="ai-panel">
      {image && (
        <button onClick={() => openAI(id)}>Find Visually Similar</button>
      )}
      {data?.items
        .filter((s) => s.decision !== "")
        .map((s) => (
          <button key={s.label} onClick={() => openAI(id, "Suggestions")}>
            {s.decision
              ? "Accepted · " + s.decision
              : s.label + " · " + s.score.toFixed(3)}
          </button>
        ))}
      {data?.text && (
        <>
          <strong>
            Recognized text{" "}
            {data.text.confidence !== null &&
              " · " + Math.round(data.text.confidence) + "%"}
          </strong>
          <textarea
            readOnly
            value={data.text.body}
            aria-label="Recognized text"
          />
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(data.text!.body)
                .catch((e) => fail(String(e)))
            }
          >
            Copy text
          </button>
        </>
      )}
      {active && !prefs.paused && supported ? (
        <button
          disabled={busy}
          onClick={() => {
            working(true);
            window.dispatchEvent(
              new CustomEvent("ai-priority", { detail: id }),
            );
          }}
        >
          {busy ? "Queued…" : "Reprocess selected asset"}
        </button>
      ) : (
        <button onClick={() => openAI(0, "Settings")}>Local AI settings</button>
      )}
    </div>
  );
}

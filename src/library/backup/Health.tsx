import { useState } from "react";
import {
  Activity,
  Search,
  Images,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { count, bytes } from "../types";
import type { Health as Report } from "./session";

export type Repair = "thumbnails" | "search";
export function Health({
  report,
  run,
}: {
  report?: Report;
  run: (kind: "health" | Repair) => void;
}) {
  const [pending, confirm] = useState<Repair>();
  const warning = !!report?.issues.length;
  const Symbol = !report ? Activity : warning ? TriangleAlert : ShieldCheck;
  return (
    <div className="bu-health">
      <div>
        <h3>
          <Symbol />
          {report
            ? warning
              ? "Issues found"
              : "No issues detected"
            : "Check this library"}
        </h3>
        {report ? (
          <>
            <p>
              {count(report.checked)} originals checked · {bytes(report.bytes)}
            </p>
            {warning && (
              <ul>
                {report.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p>
            Check the manifest, catalog, indexes, managed files, references and
            caches. Reading each original can take time.
          </p>
        )}
        <Button onClick={() => run("health")} disabled={!!pending}>
          <Activity />
          {report ? "Check again" : "Run health check"}
        </Button>
      </div>
      <div>
        <h3>Recovery options</h3>
        {pending ? (
          <>
            <h4>
              {pending === "search"
                ? "Rebuild the search index?"
                : "Refresh thumbnails?"}
            </h4>
            <p>
              {pending === "search"
                ? "Recreate search entries from existing catalog records. Wait until this finishes before switching libraries."
                : "Clear tracked thumbnails and regenerate them as you browse. Originals and existing previews are preserved."}
            </p>
            <div className="bu-actions">
              <button className="secondary" onClick={() => confirm(undefined)}>
                Cancel
              </button>
              <Button onClick={() => run(pending)}>
                {pending === "search" ? "Rebuild index" : "Refresh thumbnails"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>
              Regenerate derived data without changing original files or
              authored metadata.
            </p>
            <button className="secondary" onClick={() => confirm("thumbnails")}>
              <Images />
              Refresh thumbnails…
            </button>
            <button className="secondary" onClick={() => confirm("search")}>
              <Search />
              Rebuild search index…
            </button>
            <p>
              For missing files or a damaged catalog, keep the original folder
              intact and restore a verified backup separately.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

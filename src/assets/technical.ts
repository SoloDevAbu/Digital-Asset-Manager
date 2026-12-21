import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import type { Asset } from "../library/types";
import type { Source } from "../preview/resources";

type Report = { values: Record<string, string>; location?: boolean };
let serial = 0;
const pdfs = new Map<string, Report>();
async function readPdf(
  session: number,
  id: number,
  signal: AbortSignal,
  refresh: boolean,
) {
  const source = await invoke<Source>("preview_open", { session, id });
  try {
    signal.throwIfAborted();
    const key = [session, id, source.stamp].join("/");
    const cached = pdfs.get(key);
    if (cached && !refresh) return cached;
    const { pdfInfo } = await import("../preview/Document");
    signal.throwIfAborted();
    const values = await pdfInfo(
      { ...source, url: source.url || convertFileSrc(source.token, "dam") },
      signal,
    );
    signal.throwIfAborted();
    if (pdfs.size >= 12) pdfs.delete(pdfs.keys().next().value!);
    const result = { values };
    pdfs.set(key, result);
    return result;
  } finally {
    if (source.token) void invoke("preview_close", { token: source.token });
  }
}
export function useTechnical(session: number, asset?: Asset) {
  const [state, set] = useState<{
    report?: Report;
    busy?: boolean;
    location?: boolean;
    error?: string;
  }>({});
  const [job, run] = useState<{ refresh: boolean; location: boolean } | null>(
    null,
  );
  const id = asset?.id;
  useEffect(() => {
    if (!job || id === undefined) return;
    const ticket = ++serial;
    const controller = new AbortController();
    const { signal } = controller;
    let complete = false;
    const abort = () => {
      if (complete) return;
      controller.abort();
      if (asset?.format !== "PDF")
        void invoke("cancel_technical", { session, ticket }).catch(() => {});
    };
    const timeout = setTimeout(() => {
      abort();
      set({ error: "Metadata time limit reached." });
    }, 5000);
    set({ busy: true });
    const request =
      asset?.format === "PDF"
        ? readPdf(session, id, signal, job.refresh)
        : invoke<Report>("technical", { session, id, ticket, ...job });
    request
      .then((report) => {
        if (signal.aborted) return;
        const values = report?.values || {};
        if (values["Created (Unix seconds)"]) {
          values.Created = new Date(
            +values["Created (Unix seconds)"] * 1000,
          ).toLocaleString();
          delete values["Created (Unix seconds)"];
        }
        set({ report: { ...report, values }, location: job.location });
      })
      .catch(() => {
        if (!signal.aborted) set({ error: "No readable embedded metadata." });
      })
      .finally(() => {
        complete = true;
        clearTimeout(timeout);
      });
    return () => {
      clearTimeout(timeout);
      abort();
    };
  }, [job, id, session]);
  return {
    ...state,
    load: (refresh = false, location = false) => run({ refresh, location }),
    cancel: () => {
      run(null);
      set({});
    },
  };
}

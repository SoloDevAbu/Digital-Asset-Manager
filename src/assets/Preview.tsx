import { memo, useEffect, useLayoutEffect, useState } from "react";
import {
  ImageOff,
  FileImage,
  FileText,
  Archive,
  Film,
  Music,
  Type,
} from "lucide-react";
import type { Thumbs } from "../library/resources";
export const Preview = memo(function Preview({
  cache,
  source,
  format,
  edge = 320,
  priority = 1,
}: {
  cache: Thumbs;
  source: number | null;
  format?: string;
  edge?: number;
  priority?: number;
}) {
  const [url, set] = useState<string | null | undefined>(() =>
    source === null ? undefined : cache.inline(source, edge),
  );
  // Attach cached leases before paint. Misses still enter the bounded queue.
  useLayoutEffect(() => {
    if (source === null) return set(undefined);
    let release: (() => void) | undefined;
    const stop = cache.load(source, edge, priority, (image) => {
      if (image) {
        release = () => image.release();
        set(image.acquire());
      } else set(null);
    });
    // A hit delivered synchronously needs no intermediate skeleton commit.
    if (stop) set(undefined);
    return () => {
      stop?.();
      release?.();
    };
  }, [source, cache, edge]);
  useEffect(() => {
    if (source !== null) cache.promote(source, edge, priority);
  }, [source, cache, edge, priority]);
  if (source === null) {
    const F = /^(MP4|MOV|MKV|WEBM|AVI)$/.test(format || "")
      ? Film
      : /^(WAV|FLAC|MP3|AAC|OGG|M4A)$/.test(format || "")
        ? Music
        : /^(OTF|TTF|WOFF2?)$/.test(format || "")
          ? Type
          : format === "ZIP"
            ? Archive
            : /^(PDF|AI|EPS|DOCX|PPTX)$/.test(format || "")
              ? FileText
              : FileImage;
    return (
      <div className="type-card">
        <F />
        <span>{format}</span>
      </div>
    );
  }
  if (url === null)
    return <ImageOff size={28} aria-label="Preview unavailable" />;
  if (!url) return <span className="skeleton" />;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onError={() => set(null)}
    />
  );
});

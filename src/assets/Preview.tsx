import { memo, useEffect, useState } from "react";
import { ImageOff, FileImage } from "lucide-react";
import type { Thumbs } from "../library/resources";
export const Preview = memo(function Preview({
  cache,
  source,
  edge = 320,
  priority = 1,
}: {
  cache: Thumbs;
  source: number | null;
  edge?: number;
  priority?: number;
}) {
  const [url, set] = useState<string | null>();
  useEffect(() => {
    if (source === null) return;
    let release: (() => void) | undefined;
    set(undefined);
    const stop = cache.load(source, edge, priority, (image) => {
      if (image) {
        release = () => image.release();
        set(image.acquire());
      } else set(null);
    });
    return () => {
      stop?.();
      release?.();
    };
  }, [source, cache, edge]);
  if (source === null) return <FileImage size={32} />;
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

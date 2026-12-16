import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Heart, MousePointer2, Star, X } from "lucide-react";
import {
  date,
  size,
  type Asset,
  type Detail,
  type Update,
} from "../library/types";
import type { Thumbs } from "../library/resources";
import { Icon } from "../shell/controls";
import { Preview } from "./Preview";

export function Inspector({
  asset,
  session,
  cache,
  close,
  update,
  revision,
}: {
  asset?: Asset;
  session: number;
  cache: Thumbs;
  close: () => void;
  update: Update;
  revision: number;
}) {
  const [data, set] = useState<Detail>();
  const [error, fail] = useState("");
  useEffect(() => {
    let alive = true;
    if (asset)
      invoke<Detail>("detail", { session, id: asset.id })
        .then((result) => {
          if (alive) set(result);
        })
        .catch((err) => {
          if (alive) fail(String(err));
        });
    return () => {
      alive = false;
    };
  }, [asset?.id, session, revision]);
  return (
    <>
      <div className="inspector-title">
        Inspector
        <Icon icon={X} label="Close inspector" onClick={close} />
      </div>
      {!asset ? (
        <div className="empty">
          <MousePointer2 />
          <p>Select an asset to see its details.</p>
        </div>
      ) : (
        <div className="details">
          <div className="photo">
            <Preview
              cache={cache}
              source={asset.preview}
              format={asset.format}
              edge={asset.preview && asset.preview < 0 ? 512 : 320}
              priority={3}
            />
          </div>
          <div className="filename">
            <h2>{asset.name}</h2>
            <Icon
              icon={Heart}
              label="Favorite"
              aria-pressed={asset.favorite}
              onClick={() => update(asset.id, { favorite: !asset.favorite })}
            />
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            data && (
              <>
                <div className="stars">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      aria-label={n + " stars"}
                      title={data.stars === n ? "Clear rating" : "Rate " + n}
                      aria-pressed={n === data.stars}
                      onClick={() =>
                        update(asset.id, { stars: data.stars === n ? 0 : n })
                      }
                    >
                      <Star
                        size={16}
                        fill="currentColor"
                        className={n <= data.stars ? "gold" : ""}
                      />
                    </button>
                  ))}
                </div>
                <section>
                  <h3>File details</h3>
                  <dl>
                    <dt>Format</dt>
                    <dd>{asset.format}</dd>
                    <dt>Dimensions</dt>
                    <dd>
                      {asset.width
                        ? asset.width + " × " + asset.height + " px"
                        : "—"}
                    </dd>
                    <dt>File size</dt>
                    <dd>{size(asset.bytes)}</dd>
                    <dt>Created</dt>
                    <dd>{data.created ? date(data.created) : "Unavailable"}</dd>
                    <dt>Modified</dt>
                    <dd>
                      {data.modified ? date(data.modified) : "Unavailable"}
                    </dd>
                    {data.digest && (
                      <>
                        <dt>Added</dt>
                        <dd>{date(data.added)}</dd>
                        <dt>MIME type</dt>
                        <dd>{data.mime}</dd>
                        {asset.width > 0 && (
                          <>
                            <dt>Aspect ratio</dt>
                            <dd>
                              {(asset.width / asset.height).toFixed(2)} ∶ 1
                            </dd>
                          </>
                        )}
                        <dt>Asset ID</dt>
                        <dd>{asset.id}</dd>
                        <dt>Processing</dt>
                        <dd>{data.status}</dd>
                        <dt>Thumbnail</dt>
                        <dd>
                          {asset.preview === null
                            ? "Icon"
                            : data.cached
                              ? "Cached"
                              : "On demand"}
                        </dd>
                      </>
                    )}
                  </dl>
                  {data.digest && (
                    <details className="identity">
                      <summary>Storage and SHA-256</summary>
                      <p>{data.path}</p>
                      <code>{data.digest}</code>
                    </details>
                  )}
                </section>
                <section>
                  <h3>Tags</h3>
                  {data.tags.length ? (
                    data.tags.map((tag) => (
                      <span className="tag" key={tag}>
                        {tag}
                      </span>
                    ))
                  ) : (
                    <p>Untagged</p>
                  )}
                </section>
                <section>
                  <h3>Color palette</h3>
                  <p aria-disabled>Color extraction coming later</p>
                </section>
                <section>
                  <h3>Description</h3>
                  <p>{data.description || "—"}</p>
                </section>
                <section>
                  <h3>Source URL</h3>
                  <p>{data.source || "—"}</p>
                </section>
              </>
            )
          )}
        </div>
      )}
    </>
  );
}

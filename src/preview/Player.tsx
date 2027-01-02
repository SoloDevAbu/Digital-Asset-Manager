import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  Pause,
  Play,
  Volume2,
  VolumeX,
  Maximize,
  Repeat,
  SkipForward,
  SkipBack,
  Music2,
} from "lucide-react";
import { useOrg } from "../organization/store";
import type { Asset } from "../library/types";
import { Icon } from "../shell/controls";
import { useSource, type Source } from "./resources";
type Analysis = {
  peaks: number[];
  title: string;
  rate: number;
  channels: number;
};
// Do not reconcile 192 bars on every timeupdate for long audio.
const Wave = memo(function Wave({
  peaks,
  played,
}: {
  peaks: number[];
  played: number;
}) {
  return (
    <svg viewBox="0 0 768 90" aria-label="Audio waveform">
      {peaks.map((v, i) => (
        <rect
          key={i}
          x={4 * i}
          width="2.7"
          rx="1.35"
          y={44 - v / 6}
          height={2 + v / 3}
          fill={i < played ? "var(--accent)" : "var(--muted)"}
        />
      ))}
    </svg>
  );
});
function AudioArt({ a, src, t }: { a: Asset; src: Source; t: number }) {
  const [info, set] = useState<Analysis>();
  const [cover, art] = useState("");
  useEffect(() => {
    let live = true,
      url = "";
    if (!src.token) return;
    const progress = new Channel<Analysis>();
    progress.onmessage = (x) => {
      if (live) set(x);
    };
    void invoke<ArrayBuffer>("waveform", { token: src.token, progress })
      .then((data) => {
        if (live && data.byteLength)
          art((url = URL.createObjectURL(new Blob([data]))));
      })
      .catch(() => {});
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [src]);
  return (
    <div className="audio-art">
      {cover ? (
        <img alt="Embedded artwork" src={cover} />
      ) : (
        <div className="record">
          <Music2 size={44} />
        </div>
      )}
      <h2>{info?.title || a.name}</h2>
      <small>
        {a.format}
        {info?.rate
          ? "　" + info.rate / 1000 + " kHz　" + info.channels + " ch"
          : ""}
      </small>
      {info?.peaks.length ? (
        <Wave peaks={info.peaks} played={Math.ceil(t * 192)} />
      ) : (
        <small>Waveform unavailable or loading</small>
      )}
    </div>
  );
}
export function time(t: number) {
  if (!Number.isFinite(t)) return "–:––";
  const n = Math.floor(t);
  return (
    (n >= 3600 ? Math.floor(n / 3600) + ":" : "") +
    String(Math.floor(n / 60) % 60).padStart(2, "0") +
    ":" +
    String(n % 60).padStart(2, "0")
  );
}
export default function Player({ a, full }: { a: Asset; full: () => void }) {
  const { lib } = useOrg();
  const src = useSource(lib.session, a);
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, play] = useState(false),
    [error, fail] = useState("");
  const [t, seek] = useState(0),
    [length, duration] = useState(0),
    [dimensions, resolution] = useState("");
  const [volume, level] = useState(1),
    [muted, mute] = useState(false),
    [loop, repeat] = useState(false);
  const [idle, hide] = useState(false);
  const timer = useRef<number>(0);
  const audio = src?.mime.startsWith("audio/");
  function wake() {
    hide(false);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => hide(true), 2400);
  }
  function toggle() {
    const el = ref.current;
    if (!el) return;
    if (el.paused)
      void el.play().catch((error) => {
        // pause() and load() intentionally interrupt a pending play().
        if (ref.current === el && error?.name !== "AbortError")
          fail("Playback failed. Try opening this file externally.");
      });
    else el.pause();
  }
  function jump(n: number) {
    const el = ref.current;
    if (el && Number.isFinite(length) && length > 0)
      el.currentTime = Math.min(length, Math.max(0, n));
  }
  useLayoutEffect(() => {
    const el = ref.current;
    if (!src || !el) return () => clearTimeout(timer.current);
    el.src = src.url;
    el.volume = volume;
    return () => {
      clearTimeout(timer.current);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [src]);
  const Media = audio ? "audio" : "video";
  return (
    <div
      className={"pv-player " + (idle && playing && !audio ? "asleep" : "")}
      onPointerMove={wake}
      onPointerLeave={() => hide(true)}
      onFocus={wake}
    >
      {src && (
        <>
          <Media
            ref={ref}
            preload="metadata"
            playsInline
            loop={loop}
            muted={muted}
            onClick={toggle}
            onDoubleClick={full}
            onPlaying={() => {
              play(true);
              wake();
            }}
            onPause={() => play(false)}
            onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
            onDurationChange={(e) => duration(e.currentTarget.duration)}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget as HTMLVideoElement;
              if (v.videoWidth)
                resolution(v.videoWidth + " × " + v.videoHeight);
            }}
            onError={(e) => {
              if (e.currentTarget.hasAttribute("src"))
                fail(
                  "This WebView cannot play the codec or the file is damaged.",
                );
            }}
          />
          {audio && <AudioArt a={a} src={src} t={length ? t / length : 0} />}
          {!audio && (
            <div className="pv-media-info">
              {a.format}　{src.codec}　{dimensions}
            </div>
          )}
          {!error && (
            <div
              className="transport"
              onKeyDown={(e) => {
                if (e.target instanceof HTMLInputElement) return;
                if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                  jump(t + (e.key === "ArrowRight" ? 5 : -5));
                  e.preventDefault();
                }
              }}
            >
              <input
                aria-label="Seek"
                type="range"
                min={0}
                max={Number.isFinite(length) ? length : 0}
                step=".01"
                value={t}
                onChange={(e) => jump(+e.target.value)}
              />
              <div className="row">
                <Icon
                  data-player="active"
                  label={playing ? "Pause" : "Play"}
                  icon={playing ? Pause : Play}
                  onClick={toggle}
                />
                <Icon
                  icon={SkipBack}
                  label="Back 10 seconds"
                  onClick={() => jump(t - 10)}
                />
                <Icon
                  icon={SkipForward}
                  label="Forward 10 seconds"
                  onClick={() => jump(t + 10)}
                />
                <span>
                  {time(t)} / {time(length)}
                </span>
                {!audio && (
                  <button
                    title="Advance by about one frame at 30 fps"
                    onClick={() => {
                      ref.current?.pause();
                      jump(t + 1 / 30);
                    }}
                  >
                    +33 ms
                  </button>
                )}
                <div style={{ flex: 1 }} />
                <Icon
                  icon={muted ? VolumeX : Volume2}
                  data-mute
                  label={muted ? "Unmute" : "Mute"}
                  onClick={() => mute(!muted)}
                />
                <input
                  type="range"
                  min={0}
                  max={1}
                  step=".01"
                  aria-label="Volume"
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    mute(false);
                    level((ref.current!.volume = +e.target.value));
                  }}
                />
                <select
                  aria-label="Playback speed"
                  defaultValue="1"
                  onChange={(e) =>
                    (ref.current!.playbackRate = +e.target.value)
                  }
                >
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
                    <option key={n} value={n}>
                      {n}×
                    </option>
                  ))}
                </select>
                <Icon
                  icon={Repeat}
                  label="Loop"
                  aria-pressed={loop}
                  onClick={() => repeat(!loop)}
                />
                <Icon
                  icon={Maximize}
                  label="Full screen playback"
                  onClick={full}
                />
              </div>
            </div>
          )}
        </>
      )}
      {(src === null || error) && (
        <div className="pv-fallback">
          {error || "Original unavailable"}
          <button
            onClick={() =>
              invoke("manage_assets", {
                action: "open",
                session: lib.session,
                ids: [a.id],
              }).catch((e) => fail(String(e)))
            }
          >
            Open externally
          </button>
        </div>
      )}
    </div>
  );
}

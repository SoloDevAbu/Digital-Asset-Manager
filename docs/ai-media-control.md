# Linux 4K seek control

The [bare WebKitGTK probe](../scripts/ai-media-control.c) isolates playback of the generated large preview clips. It runs a single muted video in an ephemeral WebKitGTK window, opening the file directly. There is no Tauri process, application UI, AI worker, catalog or loopback range server. The app uses [a different transport on Linux](preview.md#data-flow-and-safety), so the control cannot establish how much overhead that transport adds.

## Cloud results

The Phase 14 release application passed the 1080p seek but missed the 4K deadline. The 4K playhead still read 8.4 s after the additional five seconds. **Bare WebKitGTK also missed the 4K deadline.** At 4,003 ms it reported `seeking: true` at 8.4 s. Playback advanced past the threshold at 4,723 ms.

One quiet Linux run per case used WebKitGTK 2.52.6 under Xvfb with a four-CPU quota and FFmpeg 7.1.5. Each WebKit time starts when the probe sets `currentTime`. The last column measures a separate FFmpeg process.

| Clip and target | WebKit `seeked` event | WebKit playback advanced | 4 s check | FFmpeg wall time |
| --- | ---: | ---: | --- | ---: |
| 1080p at 8.4 s | 1,459 ms | 1,494 ms | Pass | 1,247 ms |
| 4K at 8.4 s | 4,707 ms | 4,723 ms | Fail | 1,360 ms |
| 4K at 10.5 s, diagnostic only | 262 ms | 262 ms | Pass | 238 ms |

Both paths were faster close to the second keyframe. The [packet counts](#fixture-geometry) help explain why seek distance matters. The WebKit result reproduces a deadline miss without the application. It cannot explain the longer stall in the application or isolate time spent in decoding, buffering and presentation. The 4K gate remains open.

## Reproduce

Use a fresh [large fixture set](preview.md#verification-and-reproduction). Compile outside the checkout with GTK 3 and WebKitGTK 4.1 development packages. On Cloud source `/workspace/.dam/activate` and use `PKG_CONFIG_SYSROOT_DIR=/workspace/.dam/sys` for the pkg-config call. Use the same native runner as the application to keep the display, allocator and WebKit libraries consistent.

```bash
cc -std=c11 -O2 -Wall -Wextra -Werror scripts/ai-media-control.c \
  $(pkg-config --cflags --libs webkit2gtk-4.1) -o ../ai-media-control
"$DAM_NATIVE_RUNNER" ../ai-media-control ../Large/Cinema1080.mp4
"$DAM_NATIVE_RUNNER" ../ai-media-control ../Large/Cinema2160.mp4
"$DAM_NATIVE_RUNNER" ../ai-media-control ../Large/Cinema2160.mp4 --near-keyframe
```

The default matches the [large preview check](../scripts/preview-check.js). After playback passes 0.55 s, wait 1.25 s, set the playhead to 60% of the duration and poll every 5 ms for up to 4 s. Passing requires both a cleared `seeking` flag and at least 40 ms of playback beyond the target. A miss gets up to five additional seconds of observation. This can identify late completion and leaves the original failure in place. The optional 75% seek is a diagnostic comparison only. Keep the application gate at 60%.

Read `seek` in the JSON output for the verdict and `advancedMs` for the elapsed time to playback progress. The probe returns 0 for pass, 1 for a media failure or missed deadline and 2 for setup failure or timeout. The Cloud runner returned 0 even when the probe reported `"seek":false`.

Inspect the sync samples without decoding. For a separate comparison, time an accurate FFmpeg seek and decode two output frames. The wall time includes process startup and omits WebKit, the playback clock and display.

```bash
ffprobe -v error -select_streams v:0 -show_packets \
  -show_entries packet=pts_time,pos,size,flags -of csv=p=0 ../Large/Cinema2160.mp4 | grep K
time ffmpeg -nostdin -v error -ss 8.4 -i ../Large/Cinema1080.mp4 -frames:v 2 -f null -
time ffmpeg -nostdin -v error -ss 8.4 -i ../Large/Cinema2160.mp4 -frames:v 2 -f null -
time ffmpeg -nostdin -v error -ss 10.5 -i ../Large/Cinema2160.mp4 -frames:v 2 -f null -
```

## Fixture geometry

Both generated MP4s contain 336 frames of 24 fps H.264 Constrained Baseline video with no audio. Their duration is 14 seconds. The only sync samples are at 0 and 10.416667 seconds. The first presentation timestamp at or beyond the 8.44-second threshold is 8.458333 s. Counting from the preceding sync sample gives 204 coded frames, totaling 54,452,933 bytes for 3840 × 2160 and 12,974,531 for 1920 × 1080. The 10.5-second diagnostic reaches 10.541667 s just four frames and 1,191,574 bytes into the second 4K group. Packet counts alone cannot show which frames the decoder processed.

## Phase 15.3 decoder control

On Linux x64, WebKitGTK 2.52.6 under Xvfb, four CPUs and the unmodified 14 s H.264 fixture, the bare WebView gave the following results. Each timing starts at the seek request. The original gate still requires playback to advance by 40 ms within four seconds.

| Control | Target | seeked ms | Playback advanced ms | Result |
| --- | ---: | ---: | ---: | --- |
| 1080p default | 8.4 s | 1,902 | 1,930 | Pass |
| 2160p default | 8.4 s | 4,732 / 4,637 | 4,790 / 4,685 | Fail twice |
| 2160p near keyframe | 10.5 s | 162 | 164 | Diagnostic only |
| 2160p isolated libav plugin | 8.4 s | 2,349 / 2,207 | 2,399 / 2,272 | Pass twice |

Separate GStreamer element-factory traces identified openh264dec by default and avdec_h264 in the comparison. The latter used Debian gstreamer1.0-libav 1.26.2-1+deb13u1 verified against the package index, extracted in disposable storage with a private GST_PLUGIN_PATH and GST_REGISTRY. No system change or distribution of this plugin is required. FFmpeg took 1.164 s versus 0.199 s for two output frames at the distant and nearby targets. Different pipelines and output costs make those times diagnostic only.

This reproduces the miss without IPC, Tauri, React, media leases or AI. The distance from the preceding keyframe and the software decoder both matter. It does not establish how quickly a GPU-backed WebView, WebView2 or WKWebView will seek. Do not seek to a different frame, substitute a smaller clip, install a codec automatically or grant a deadline exception. The instrumented desktop probe now records the seeked event and elapsed time at the existing pass/fail check independently.

// Injected only in native-smoke and bench-ui binaries.
window.runPreviewCheck = async ({
  mark,
  frame,
  sleep,
  wait,
  find,
  results,
  key,
  importFiles,
  send,
  ready,
}) => {
  const mode = window.previewMode,
    log = {};
  const large = mode === "large" || mode === "media-soak",
    capture = mode === "capture" || large;
  const elapsed = (start) => Math.round((performance.now() - start) * 10) / 10;
  const until = async (fn, ms = 6000) => {
    const start = performance.now();
    while (!fn() && elapsed(start) < ms) await sleep(5);
    return !!fn();
  };
  const insist = async (fn) => {
    if (!(await until(fn, 15000)))
      throw Error(String(fn) + " " + find(".pv")?.innerText.slice(-400));
  };
  const snap = async (name) => {
    if (capture) {
      await mark("Dark-" + name);
      await sleep(1250);
    }
  };
  const finish = async () => {
    find('[aria-label="Close preview"]')?.click();
    await insist(() => !find(".pv"));
    await frame();
  };
  const open = async (name) => {
    await results("name:" + name);
    const tile = await wait(".tile");
    if (tile.title !== name) throw Error("Wrong search result " + tile.title);
    tile.click();
    await frame();
    await mark(name);
    const start = performance.now();
    key(" ");
    await insist(() => find(".pv"));
    await frame();
    log[name] = { shell: elapsed(start) };
    return start;
  };
  function stats(data) {
    data.sort((a, b) => a - b);
    return {
      n: data.length,
      p50: data[Math.floor(data.length * 0.5)],
      p95: data[Math.floor(data.length * 0.95)],
      slow: data.filter((x) => x > 25).length,
    };
  }
  document.documentElement.dataset.theme = "Dark";
  if (mode === "rapid" || mode === "import") {
    if (mode === "rapid") {
      await importFiles();
      await insist(() => find('[data-stage="Complete"]'));
      find('[aria-label="Dismiss import"]').click();
      await wait('.tile[data-managed="true"]');
    }
    await ready();
    await mark("idle");
    await sleep(4000);
    if (mode === "import") {
      await importFiles();
      await sleep(250);
    }
    await mark("rapid");
    const ring = [];
    let overlap = 0,
      painted = 0;
    const track = new Set();

    const initialName = find(".tile").title;
    find(".tile").click();
    await frame();
    key(" ");
    await wait(".pv");
    for (let i = 0; i < 999; i++) {
      const start = performance.now();
      key("ArrowRight");
      await insist(
        () =>
          find(".pv-top small")?.textContent.startsWith(i + 2 + " /") &&
          find(".picture"),
      );
      await frame();
      ring.push(elapsed(start));
      if (find(".transfer") && !find('[data-stage="Complete"]')) overlap++;
      const img = find(".artwork img");
      if (img?.naturalWidth) painted++;
      if (mode === "rapid") track.add(find(".pv-name strong").textContent);
      if ((i + 1) % 200 === 0) await mark("switch" + (i + 1));
    }
    log.rapid = {
      ...stats(ring),
      overlap,
      painted,
      distinctAfterFirst: track.size,
    };
    if (mode === "rapid" && track.size !== 999)
      throw Error("Unexpected asset sequence " + track.size);
    log.duringImport = !!find(".transfer") && !find('[data-stage="Complete"]');
    await finish();
    await insist(
      () => find(".tile[aria-selected=true]")?.title === initialName,
    );
    log.restored = initialName;
    if (mode === "import") {
      if (!(await until(() => find('[data-stage="Complete"]'), 120000)))
        throw Error("Import still running");
      if (!overlap) throw Error("Import did not overlap navigation");
    }
  } else {
    await importFiles();
    await insist(() => find('[data-stage="Complete"]'));
    find('[aria-label="Dismiss import"]').click();
    await ready();
    await mark("idle");
    await sleep(capture ? 4500 : 200);
    const names = large
      ? ["Study3840.jpg", "Study7680.jpg", "Study16384.jpg", "Glass.png"]
      : ["Orbit.jpg", "Vector.svg", "Orbit.gif", "Orbit.webp"];
    for (const name of names) {
      const start = await open(name);
      await insist(() => find(".rendered[data-ready]"));
      await frame();
      log[name].detail = elapsed(start);
      const img = find(".rendered[data-ready]");
      log[name].encoded = Number(img.dataset.encoded);
      log[name].rgba = img.naturalWidth * img.naturalHeight * 4;
      log[name].frames = Number(img.dataset.sequence);

      if (find(".anim")) {
        // Respect the host's reduced-motion setting. Start explicitly if paused.
        find('.anim [aria-label="Play animation"]')?.click();
        const before = find(".anim span").textContent;
        await insist(() => find(".anim span").textContent !== before);
        find('.anim [aria-label="Pause animation"]').click();
        await insist(() => find('.anim [aria-label="Play animation"]'));
        find('.anim [aria-label="Restart animation"]').click();
        await insist(() => find(".anim span").textContent.startsWith("1 /"));
        log[name].animation = true;
      }
      if (large || capture) {
        const times = [];
        let prior = await frame();
        for (let i = 0; i < 90; i++) {
          const el = find(".picture");
          el.dispatchEvent(
            new WheelEvent("wheel", {
              clientX: 430,
              clientY: 250,
              deltaY: i < 45 ? -8 : 8,
              cancelable: true,
            }),
          );
          const next = await frame();
          times.push(next - prior);
          prior = next;
        }
        log[name].zoom = stats(times);
        const pan = [];
        for (let i = 0; i < 60; i++) {
          find(".picture").dispatchEvent(
            new WheelEvent("wheel", {
              shiftKey: true,
              deltaY: i < 30 ? 4 : -4,
              cancelable: true,
            }),
          );
          const next = await frame();
          pan.push(next - prior);
          prior = next;
        }
        log[name].pan = stats(pan);
      }
      await snap(
        {
          jpg: name.includes("16384")
            ? "Large"
            : name.includes("7680")
              ? "EightK"
              : name.includes("3840")
                ? "FourK"
                : "Image",
          png: "Alpha",
          gif: "Animation",
          svg: "Vector",
          webp: "WebP",
        }[name.split(".")[1]],
      );
      await finish();
      if (name === "Orbit.jpg" || name === "Study3840.jpg") {
        await mark("cycles");
        const detail = [],
          thumb = [];
        for (let i = 0; i < (capture ? 35 : 2); i++) {
          const t = performance.now();
          key(" ");
          await insist(() => find(".artwork img")?.naturalWidth);
          await frame();
          thumb.push(elapsed(t));
          await insist(() => find(".rendered[data-ready]"));
          await frame();
          detail.push(elapsed(t));
          await finish();
        }
        log.cached = { detail: stats(detail), thumb: stats(thumb) };
      }
    }
    await results(large ? "ext:jpg" : "Orbit");
    await wait('[data-index="1"]');
    find('[data-index="0"]').click();
    find('[data-index="1"]').dispatchEvent(
      new MouseEvent("click", { bubbles: true, shiftKey: true }),
    );
    await frame();
    key("c");
    await insist(
      () => document.querySelectorAll(".rendered[data-ready]").length === 2,
    );
    await snap(large ? "LargeCompare" : "Compare");
    await finish();
    if (!large) {
      for (const ext of ["bmp", "png", "tiff", "ico", "avif", "heic"]) {
        const name = "Swatch." + ext;
        await open(name);
        const rendered = await until(() =>
          find(".rendered[data-ready],.picture .pv-note"),
        );
        log[name].image = rendered && !!find(".rendered[data-ready]");
        if (!log[name].image && !["avif", "heic"].includes(ext))
          throw Error("Decode failed " + name);
        await finish();
      }
    }
    const pdf = large ? "Archive.pdf" : "Notes.pdf";
    const start = await open(pdf);
    await insist(() => find(".pdf-scroll canvas[data-page]"));
    log[pdf].first = elapsed(start);
    find('[aria-label="Next page"]').click();
    await insist(() => find('.pdf-scroll canvas[data-page="2"]'));
    if (large) {
      const field = find('[aria-label="Page number"]');
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(field, "519");
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await insist(() => find('.pdf-scroll canvas[data-page="519"]'));
      log[pdf].jump = 519;
    }
    await snap(large ? "Archive" : "Document");
    await finish();
    if (!large) {
      await open("Study.psd");
      await wait(".pv-fallback");
      await snap("Fallback");
      await finish();
    }
    const clips = large
      ? ["Hour.mp3", "Cinema1080.mp4", "Cinema2160.mp4"]
      : [
          "Sound.wav",
          "Loop.webm",
          "Loop.mp4",
          "Loop.mov",
          "Loop.mkv",
          "Loop.avi",
          "Sound.mp3",
          "Sound.flac",
          "Sound.aac",
          "Sound.ogg",
          "Sound.m4a",
        ];
    const replay = mode === "media-soak" ? 3 : 1;
    for (let pass = 0; pass < replay; pass++) {
      for (const name of clips) {
        const start = await open(name);
        await insist(() =>
          find(".pv-player audio[src],.pv-player video[src],.pv-fallback"),
        );
        const m = find("audio,video");
        if (!m) {
          log[name].error = "No source";
          await finish();
          continue;
        }
        m.muted = true;
        try {
          await Promise.race([m.play(), sleep(large ? 8000 : 3000)]);
          if (!(await until(() => m.currentTime > 0.55, 3200)))
            throw Error("No playback");
          log[name].play = elapsed(start);
          log[name].duration = m.duration;
          if (large || name === "Loop.webm" || name === "Sound.wav")
            await snap(
              large
                ? name === "Hour.mp3"
                  ? "LongAudio"
                  : name === "Cinema1080.mp4"
                    ? "Cinema"
                    : "CinemaUHD"
                : m.videoWidth
                  ? "Video"
                  : "Audio",
            );
          const target = m.duration * 0.6;
          await mark("playing " + name);
          const seeking = performance.now();
          m.addEventListener(
            "seeked",
            () => {
              log[name].seekedMs = elapsed(seeking);
            },
            { once: true },
          );
          m.currentTime = target;
          log[name].seek = await until(
            () => !m.seeking && m.currentTime >= target + 0.04,
            4000,
          );
          log[name].seekCheckMs = elapsed(seeking);
          if (large) {
            m.loop = true;
            await sleep(name === "Hour.mp3" ? 12000 : 5000);
          }
          log[name].position = m.currentTime;
          if (m.videoWidth) {
            const q = m.getVideoPlaybackQuality?.();
            log[name].frames = [
              m.videoWidth,
              m.videoHeight,
              q?.totalVideoFrames,
              q?.droppedVideoFrames,
            ];
          }
          m.pause();
          await sleep(100);
        } catch (e) {
          log[name].error = String(e) + " " + m.error?.code;
        }
        await mark("codec " + name + " " + JSON.stringify(log[name]));
        await finish();
        if (m.hasAttribute("src") || !m.paused)
          throw Error("Media not released");
      }
      if (replay > 1) {
        if (
          clips.some(
            (name) => !log[name]?.play || !log[name]?.seek || log[name].error,
          )
        )
          throw Error("Playback or seek failed during repeated media switches");
        await mark("media-settled-" + pass);
        await sleep(10000);
      }
    }
  }
  await mark("recovery");
  await sleep(capture || mode !== "matrix" ? 15000 : 300);
  await send(JSON.stringify(log));
};

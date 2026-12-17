// Compiled into instrumented binaries only.
(async () => {
  const send = (report) =>
    window.__TAURI_INTERNALS__.invoke("finish_smoke", { report });
  const mark = (label) => send("MARK " + label);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const find = (s) => document.querySelector(s);
  async function wait(s) {
    const until = performance.now() + 12000;
    while (!find(s)) {
      if (performance.now() > until)
        throw new Error(s + " " + document.body.innerText.slice(0, 300));
      await sleep(15);
    }
    return find(s);
  }
  async function importFiles() {
    find('[aria-label="Import"]').click();
    (await wait(".import-options button")).click();
    await wait(".transfer");
  }
  const view = async (name) => {
    find('[aria-label="' + name + ' view"]').click();
    await wait(".mode-" + name + " .tile");
  };
  const key = (key, extra = {}) =>
    find(".grid-scroll").dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    );
  const ready = async () => {
    await frame();
    await wait("footer .ready");
    await Promise.all(
      [...document.images].map((i) => i.decode().catch(() => {})),
    );
  };
  const modes = ["Grid", "Masonry", "List", "Gallery"];
  async function capture() {
    await importFiles();
    await wait('[data-stage="Complete"]');
    find('[aria-label="Dismiss import"]').click();
    await wait('.tile[data-managed="true"]');
    const first = find('.tile[data-managed="true"]');
    first.click();
    await wait(".identity code");
    for (const theme of ["Light", "Dark"]) {
      find('[aria-label="Settings"]').click();
      (await wait('[aria-label="Appearance"]')).click();
      const select = await wait(".settings select");
      select.value = theme;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      (await wait('[aria-label="Dismiss"]')).click();
      for (const mode of modes) {
        await view(mode);
        key("Home");
        await wait('.tile[data-index="0"]');
        await sleep(250);
        await ready();
        await mark(theme + "-" + mode);
        await sleep(1400);
      }
    }
    await view("Grid");
    await send("capture");
  }
  async function profile() {
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const metrics = {};
    const counters = () => [
      +find(".grid-scroll").dataset.requests,
      +find(".grid-scroll").dataset.thumbnails,
      +find(".grid-scroll").dataset.hits,
    ];
    const switches = [];
    for (const mode of modes) {
      await view(mode);
      await mark("scroll-" + mode);
      const before = counters();
      const el = find(".grid-scroll");
      const axis = mode === "Gallery" ? "scrollLeft" : "scrollTop";
      el[axis] = 0;
      const times = [];
      let peak = 0,
        dom = 0,
        then = await frame();
      for (let i = 0; i < 320; i++) {
        el[axis] += mode === "Gallery" ? 24 : 45;
        const n = await frame();
        times.push(n - then);
        then = n;
        if (i % 12 === 0) {
          peak = Math.max(peak, document.querySelectorAll(".tile").length);
          dom = Math.max(dom, document.getElementsByTagName("*").length);
        }
      }
      times.sort((a, b) => a - b);
      const after = counters();
      const jumps = [];
      for (const fraction of [0.74, 0.12, 0.48, 0.95, 0.39, 0.2, 0]) {
        const t = performance.now();
        el[axis] =
          (mode === "Gallery"
            ? el.scrollWidth - el.clientWidth
            : el.scrollHeight - el.clientHeight) * fraction;
        await frame();
        await frame();
        await wait(".tile");
        jumps.push(performance.now() - t);
      }
      metrics[mode] = {
        fps: 1000 / avg(times),
        p95: times[304],
        slow: times.filter((t) => t > 25).length,
        peak,
        dom,
        pages: after[0] - before[0],
        requests: after[1] - before[1],
        hits: after[2] - before[2],
        jump: avg(jumps),
      };
      if (peak > 200) throw new Error("Too many tiles");
    }
    await mark("switching");
    const moves = [];
    for (let i = 0; i < 24; i++) {
      const t = performance.now();
      key("ArrowRight");
      await frame();
      await frame();
      await wait(".stage img");
      moves.push(performance.now() - t);
    }
    metrics.galleryAdvance = avg(moves);
    for (let cycle = 0; cycle < 6; cycle++) {
      for (const mode of modes) {
        const t = performance.now();
        await view(mode);
        await frame();
        switches.push(performance.now() - t);
      }
    }
    metrics.switchMean = avg(switches);
    metrics.switchMax = Math.max(...switches);
    await view("Grid");
    const sizes = [];
    for (let i = 0; i < 24; i++) {
      const t = performance.now();
      key(i < 12 ? "=" : "-", { ctrlKey: true, metaKey: true });
      await frame();
      await frame();
      sizes.push(performance.now() - t);
    }
    metrics.sizeMean = avg(sizes);
    const handle = find('[aria-label="Sidebar width"]');
    const panels = [];
    for (let i = 0; i < 20; i++) {
      const t = performance.now();
      handle.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: i < 10 ? "ArrowRight" : "ArrowLeft",
          bubbles: true,
        }),
      );
      await frame();
      await frame();
      panels.push(performance.now() - t);
    }
    metrics.panelMean = avg(panels);
    const t = performance.now();
    key("a", { ctrlKey: true, metaKey: true });
    await frame();
    await frame();
    metrics.selectAll = performance.now() - t;
    metrics.selected = find("footer span:nth-child(2)").textContent;
    key("Escape");
    await view("Grid");
    await mark("recovery");
    await sleep(7000);
    for (let pass = 1; pass <= 4; pass++) {
      await mark("soak-" + pass);
      for (const mode of modes) {
        await view(mode);
        const node = find(".grid-scroll");
        const axis = mode === "Gallery" ? "scrollLeft" : "scrollTop";
        for (let f = 0; f < 120; f++) {
          node[axis] += (f < 60 ? 1 : -1) * 42;
          await frame();
        }
      }
    }
    await mark("settled");
    await sleep(10000);
    await send(JSON.stringify(metrics));
  }
  try {
    await wait(".tile");
    if (!find(".mode-Grid .tile"))
      throw new Error("Expected fresh Grid preferences at launch");
    await mark("grid");
    let grid;
    if (window.__benchmark) {
      await wait("footer .ready");
      await Promise.all([...document.images].map((img) => img.decode()));
      await mark("initial-images");
    }
    const start = performance.now();
    find(".tile").click();
    while (!find(".tile[aria-selected=true]")) await frame();
    const selection = performance.now() - start;
    await wait(".details dl");
    if (window.__capture) {
      await capture();
      return;
    }
    if (!window.__benchmark) {
      await wait(".details img");
      await find(".details img").decode();
      const favorite = await wait('[aria-label="Favorite"]');
      const previous = favorite.getAttribute("aria-pressed");
      favorite.click();
      await wait(
        '[aria-label="Favorite"][aria-pressed="' +
          (previous === "true" ? "false" : "true") +
          '"]',
      );
      await importFiles();
      await wait('[data-stage="Complete"]');
      const stats = [...document.querySelectorAll(".transfer-numbers b")].map(
        (el) => el.textContent,
      );
      if (stats[0] !== "16" || stats[1] !== "1")
        throw new Error("Unexpected import totals " + stats);
      find('[aria-label="Dismiss import"]').click();
      const tile = await wait('.tile[data-managed="true"]');
      tile.click();
      await wait(".identity code");
      await (await wait(".details img")).decode();
      const digest = find(".identity code").textContent;
      for (const mode of ["Masonry", "List", "Gallery", "Grid"]) {
        await view(mode);
        await wait(".tile[data-managed=true][aria-selected=true]");
        if (mode === "Gallery") await wait(".stage img");
      }
      find('[aria-label="Move to Trash"]').click();
      while (find(".selection-bar")) await frame();
      const nav = (name) =>
        [...document.querySelectorAll("nav button")]
          .find((el) => el.textContent.startsWith(name))
          .click();
      nav("Trash");
      await wait('[data-scope="trash"]');
      (await wait('.tile[data-managed="true"]')).click();
      await wait(".identity code");
      if (find(".identity code").textContent !== digest)
        throw new Error("Different trashed item");
      find('[aria-label="Restore assets"]').click();
      while (find('[aria-label="Restore assets"]')) await frame();
      nav("All Assets");
      await wait('[data-scope="all"]');
      await wait(".tile img");
      find('[aria-label="Settings"]').click();
      await wait('[role="dialog"]');
      // Let WebKit finish pending blob loads before tearing down the webview.
      await wait("footer .ready");
      await Promise.all([...document.images].map((img) => img.decode()));
      await send(
        "webview, library, preview, favorite, import, duplicate, trash, restore, settings, four views",
      );
      return;
    }
    await sleep(5000);
    await mark("idle");
    await sleep(10000);
    if (window.__browseBench) {
      await profile();
      return;
    }
    if (window.__importBench) {
      await mark("import");
      const t = performance.now();
      await importFiles();
      await wait('.tile[data-managed="true"]');
      let frames = 0;
      while (!find('[data-stage="Complete"]')) {
        if (performance.now() - t > 160000) throw new Error("Import timed out");
        const view = find(".grid-scroll");
        view.scrollTop += 20;
        frames++;
        await frame();
      }
      const duration = performance.now() - t;
      const totals = [...document.querySelectorAll(".transfer-numbers b")].map(
        (el) => el.textContent,
      );
      await mark("recovery");
      grid = find(".grid-scroll");
      grid.scrollTop = 0;
      (await wait('.tile[data-index="0"][data-managed="true"]')).click();
      await wait(".identity code");
      await sleep(4500);
      find('[aria-label="Dismiss import"]').click();
      await sleep(11000);
      await send(
        JSON.stringify({
          duration,
          frames,
          fps: (frames * 1000) / duration,
          totals,
        }),
      );
      return;
    }
    await mark("browse");
    const durations = [];
    const jumps = [];
    for (let cycle = 0; cycle < 6; cycle++) {
      grid = find(".grid-scroll");
      let last = await frame();
      for (let i = 0; i < 300; i++) {
        grid.scrollTop += 45;
        const now = await frame();
        durations.push(now - last);
        last = now;
      }
      for (const fraction of [0.88, 0.21, 0.66, 0.03, 0.41, 0]) {
        const then = performance.now();
        grid.scrollTop = (grid.scrollHeight - grid.clientHeight) * fraction;
        await frame();
        await frame();
        await wait(".tile");
        jumps.push(performance.now() - then);
      }
      for (const name of [
        "Favorites",
        "All Assets",
        "Untagged",
        "All Assets",
      ]) {
        Array.from(document.querySelectorAll("nav button"))
          .find((el) => el.textContent.startsWith(name))
          .click();
        await sleep(30);
        await wait(".tile");
      }
      await mark("cycle" + cycle);
    }
    await sleep(7000);
    await mark("end-check");
    const total = Number(find("footer span").textContent.replace(/\D/g, ""));
    grid = find(".grid-scroll");
    grid.scrollTop = grid.scrollHeight;
    const last = await wait('[data-index="' + (total - 1) + '"]');
    const rect = last.getBoundingClientRect();
    const bounds = grid.getBoundingClientRect();
    if (rect.top >= bounds.bottom || rect.bottom <= bounds.top)
      throw new Error("Final asset is outside the scroll viewport");
    durations.sort((a, b) => a - b);
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    await send(
      JSON.stringify({
        selection,
        fps: 1000 / avg(durations),
        p95: durations[Math.floor(0.95 * durations.length)],
        jump: avg(jumps),
        finalIndex: last.dataset.index,
        images: document.images.length,
        rows: document.querySelectorAll(".asset-row").length,
      }),
    );
  } catch (e) {
    const grid = find(".grid-scroll");
    await mark(
      "ERROR " +
        JSON.stringify({
          message: e.message,
          scope: grid?.dataset.scope,
          scroll: grid?.scrollTop,
          height: grid?.scrollHeight,
          first: find(".tile")?.dataset.index,
          alert: find('[role="alert"]')?.textContent,
        }),
    );
  }
})();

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
  try {
    await wait(".tile");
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
        "webview, library, preview, favorite, import, duplicate, trash, restore, settings",
      );
      return;
    }
    await sleep(5000);
    await mark("idle");
    await sleep(10000);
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
    await mark("ERROR " + e.message);
  }
})();

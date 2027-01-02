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
  function enter(input, text) {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  }
  const clickText = async (selector, text) => {
    // A fieldset disables its descendants without setting button.disabled.
    const until = performance.now() + 10000;
    while (performance.now() < until) {
      const button = [...document.querySelectorAll(selector)].find(
        (el) => el.textContent.trim() === text && !el.matches(":disabled"),
      );
      if (button) {
        button.click();
        return;
      }
      await frame();
    }
    throw Error("Missing manager action " + text);
  };
  // Only the instrumented build supplies the sandboxed picker. A separate
  // launch tests reopening the managed originals left by the main smoke.
  async function recoveryCheck() {
    find('[aria-label="Settings"]').click();
    await clickText('[role="dialog"] button', "Manage libraries");
    await wait(".lm-rail .lm-open");
    await clickText(".lm-backup", "Backup & Recovery");
    await clickText(".backup button:not(:disabled)", "Choose destination…");
    await clickText(".backup-create:not(:disabled)", "Back up now");
    await mark("backup-start");
    await wait('.backup-list [data-status="verified"]');
    await clickText(".backup button:not(:disabled)", "Restore…");
    await clickText(
      ".backup-restore button:not(:disabled)",
      "Choose restore location…",
    );
    await mark("restore-start");
    await wait(".backup .bu-note button.secondary");
    await ready();
    await send("verified backup and restored registration");
  }
  async function organizationCheck() {
    const input = await wait('[aria-label="Add tags"]');
    enter(input, "Sunlit, Summer");
    await wait('[aria-label="Remove Sunlit"]');
    // A generated photo may already have four stars. Wait for an actual
    // transition before issuing the next edit.
    const stars = find('[aria-label="4 stars"][aria-pressed=true]') ? "3" : "4";
    key(stars);
    await wait('[aria-label="' + stars + ' stars"][aria-pressed=true]');
    find('[aria-label="Label Blue"]').click();
    await wait('[aria-label="Label Blue"][aria-pressed=true]');
    key("z", { ctrlKey: true });
    await wait('[aria-label="Label Blue"][aria-pressed=false]');
    key("z", { ctrlKey: true, shiftKey: true });
    await wait('[aria-label="Label Blue"][aria-pressed=true]');
  }
  const toolbar = () => find('[aria-label="Search assets"]');
  function typeSearch(value) {
    const input = toolbar();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  // Opt-in release workload. Use real managed images and native events.
  async function colorProfile() {
    const search = () => find('[aria-label="Search by color"]');
    async function press(name) {
      const t = performance.now();
      while (performance.now() - t < 5000) {
        const el = [...document.querySelectorAll(".pig-index button")].find(
          (b) => b.textContent === name,
        );
        if (el) {
          el.click();
          await frame();
          return;
        }
        await frame();
      }
      throw Error("Missing color index control " + name);
    }
    const summary = (a) => {
      a.sort((a, b) => a - b);
      return {
        n: a.length,
        p50: a[Math.floor(a.length / 2)],
        p95: a[Math.ceil(0.95 * a.length) - 1],
      };
    };
    await mark("color-import");
    await importFiles();
    await wait('.tile[data-managed="true"]');
    search().click();
    await press("Index images");
    await press("Pause");
    await press("Resume");
    await press("Cancel");
    await press("Index images");
    const picker = await wait(".pig-hue");
    const moves = [];
    for (let i = 0; i < 60; i++) {
      const before = performance.now();
      enter(picker, String(i * 5));
      await frame();
      moves.push(performance.now() - before);
    }
    find('.dialog [aria-label="Dismiss"]').click();
    const ticks = [];
    const t = performance.now();
    while (
      !find('[data-stage="Complete"]') ||
      search().dataset.colorState !== "complete"
    ) {
      if (
        performance.now() - t > 210000 ||
        search().dataset.colorState === "error"
      )
        throw Error("Color index incomplete");
      const before = performance.now();
      find(".grid-scroll").scrollTop += 20;
      await frame();
      ticks.push(performance.now() - before);
    }
    await mark("palette");
    find(".grid-scroll").scrollTop = 0;
    find('[aria-label="Dismiss import"]').click();
    (await wait('.tile[data-index="0"][data-managed="true"]')).click();
    await wait(".identity code");
    const section = () =>
      [...document.querySelectorAll(".meta-section summary")].find(
        (el) => el.textContent === "Color palette",
      );
    section().click();
    await wait(".pig-swatches");
    const cached = [];
    for (let i = 0; i < 32; i++) {
      const start = performance.now();
      find('.tile[data-index="' + ((i + 1) % 6) + '"]').click();
      await frame();
      await wait(".pig-swatches");
      cached.push(performance.now() - start);
    }
    const hex = find(".pig-panel b").textContent;
    section().click();
    const latency = await results("color:" + hex);
    await mark("duplicate-review");
    const grouping = performance.now();
    find('[aria-label="Duplicate review"]').click();
    await wait(".bt-metrics");
    find(".bt-tabs button:last-child").click();
    await wait(".bt-result .bt-next");
    const groupedMs = performance.now() - grouping;
    const reviewFrames = [];
    for (let i = 0; i < 120; i++) {
      const before = performance.now();
      find(".bt-list").scrollTop += 120;
      await frame();
      if (document.querySelectorAll(".bt-result").length > 10)
        throw Error("Unbounded pair list");
      reviewFrames.push(performance.now() - before);
    }
    await wait(".bt-result .bt-next");
    find('.dialog [aria-label="Dismiss"]').click();
    await mark("color-recovery");
    await sleep(10000);
    await send(
      JSON.stringify({
        groupedMs,
        review: summary(reviewFrames),
        picker: summary(moves),
        cached: summary(cached),
        frames: summary(ticks),
        latency,
      }),
    );
  }
  const diagnostics = {},
    firstResult = {},
    stages = {};
  function distribution(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    return {
      n: sorted.length,
      p50: sorted[Math.floor(sorted.length / 2)],
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      peak: sorted.at(-1),
    };
  }
  async function results(value) {
    const start = performance.now();
    const marks = {};
    if (window.__searchBench)
      window.__pageStage = (name) => {
        marks[name] = performance.now();
      };
    typeSearch(value);
    while (find(".grid-scroll")?.dataset.search !== value || !find(".tile")) {
      if (performance.now() - start > 12000)
        throw Error(
          "Search timed out " +
            value +
            (window.__searchBench
              ? " input=" +
                toolbar()?.value +
                " grid=" +
                find(".grid-scroll")?.dataset.search +
                " stages=" +
                Object.keys(marks).join(",")
              : "") +
            " " +
            document.body.innerText.slice(-600),
        );
      await frame();
    }
    await frame();
    const elapsed = performance.now() - start;
    if (window.__searchBench) {
      delete window.__pageStage;
      (diagnostics[value] ??= []).push(elapsed);
      firstResult[value] ??= elapsed;
      let previous = start;
      for (const key of [
        "debounced",
        "invoke",
        "response",
        "commit",
        "visible",
      ]) {
        const time = key === "visible" ? start + elapsed : marks[key];
        if (time === undefined || time < previous) break;
        (stages[key] ??= []).push(time - previous);
        previous = time;
      }
    }
    return elapsed;
  }
  async function searchCheck(capture = false) {
    await results("tag:sunlit label:blue rating:>=3");
    if (
      !find(".tile[data-managed=true]") ||
      find(".discovery-bar strong").textContent !== "1 result"
    )
      throw Error("Combined filter missed the imported asset");
    if (capture) {
      await results("type:image ext:jpg width:<=306 -tag:archived");
      await ready();
      await mark("Dark-Search");
      await sleep(1400);
    }
    find('[aria-label="Create smart folder from search"]').click();
    const name = await wait('.definition [aria-label="Name"]');
    enter(name, "Studio selects");
    enter(find('[aria-label="Group name"]'), "Reference");
    await wait(".results-preview strong");
    if (capture) {
      await mark("Dark-Rules");
      await sleep(1400);
    }
    [...document.querySelectorAll(".editor-foot button")]
      .find((b) => b.textContent === "Save")
      .click();
    const saved = await wait('.saved button[title="Studio selects"]');
    saved.click();
    await wait('.grid-scroll[data-search=""] .tile[data-managed=true]');
    await ready();
    if (capture) {
      await mark("Dark-Smart");
      await sleep(1400);
      find('[aria-label="Advanced filters"]').click();
      await wait(".results-preview strong");
      await mark("Dark-Filters");
      await sleep(1400);
      find('[aria-label="Dismiss"]').click();
    }
    find("nav button").click();
    while (find(".discovery-bar")) await frame();
    (await wait(".tile[data-managed=true]")).click();
    await wait(".identity code");
  }
  async function searchProfile() {
    if (window.__mapped) {
      toolbar().focus();
      (await wait('[aria-label="Search preferences"]')).click();
      (await wait('.finder-settings input[type="checkbox"]:last-of-type'))
        .closest(".finder-settings")
        .querySelectorAll('input[type="checkbox"]')[1]
        .click();
      find('[aria-label="Dismiss"]').click();
      await wait(".tile");
    }
    if (window.__importBench) {
      await importFiles();
      await wait(".tile[data-managed=true]");
    }
    await mark("typing");
    let last = performance.now(),
      live = true;
    const frames = [];
    function sample(t) {
      if (live) {
        if (t > last) frames.push(t - last);
        last = t;
        requestAnimationFrame(sample);
      }
    }
    requestAnimationFrame(sample);
    const times = [],
      filters = [],
      rapid = [],
      suggest = [];
    const summary = (a) => {
      a.sort((a, b) => a - b);
      return {
        n: a.length,
        p50: a[Math.floor(a.length * 0.5)],
        p95: a[Math.ceil(a.length * 0.95) - 1],
      };
    };
    // Mark equal blocks in one live WebView so the process sampler can
    // distinguish cache warmup from continued growth across hundreds of searches.
    const rounds = window.__searchSoak ? 60 : 12;
    for (let i = 0; i < rounds; i++) {
      if (i > 0 && i % 12 === 0) await mark("typing-" + (i / 12 + 1));
      toolbar().focus();
      const t = performance.now();
      typeSearch("tag:nat");
      while (!find(".suggest [role=option]")?.textContent.includes("Nature")) {
        if (performance.now() - t > 5000) throw Error("Autocomplete timed out");
        await frame();
      }
      suggest.push(performance.now() - t);
      // Keep real input focus for the full burst.
      for (const term of ["s", "so", "sol", "sols"]) {
        typeSearch(term);
        await sleep(18);
      }
      rapid.push(await results("solstice"));
      for (const term of ["arch", "amber", "*stice*"])
        times.push(await results(term));
      for (const term of [
        "solstice ext:jpg rating:>=4",
        "type:image width:>=3840 size:>5MB rating:>=4",
      ])
        filters.push(await results(term));
      await results("");
      toolbar().blur();
    }
    live = false;
    const during = !!window.__importBench && !find('[data-stage="Complete"]');
    if (window.__importBench) {
      const end = performance.now() + 160000;
      while (!find('[data-stage="Complete"]')) {
        if (performance.now() > end) throw Error("Import stalled");
        await sleep(50);
      }
    }
    await mark("recovery");
    await sleep(15000);
    await send(
      JSON.stringify({
        firstResult,
        stageDeltas: Object.fromEntries(
          Object.entries(stages).map(([key, v]) => [key, distribution(v)]),
        ),
        perTerm: Object.fromEntries(
          Object.entries(diagnostics).map(([k, v]) => [k, summary(v)]),
        ),
        times: summary(times),
        worst: {
          text: Math.max(...times),
          filters: Math.max(...filters),
          suggestions: Math.max(...suggest),
        },
        filters: summary(filters),
        rapid: summary(rapid),
        suggest: summary(suggest),
        frames: summary(frames),
        slow: frames.filter((t) => t > 25).length,
        during,
      }),
    );
  }
  async function organizationProfile() {
    const capture = async (label) => {
      await frame();
      await mark(label);
    };
    const ticks = [],
      latencies = [];
    const tree = await wait(".tree-scroll");
    let peak = 0;
    await capture("sidebar");
    for (let pass = 0; pass < 4; pass++) {
      let last = await frame();
      for (let t = 0; t < 180; t++) {
        tree.scrollTop += pass % 2 === 0 ? 100 : -100;
        const now = await frame();
        ticks.push(now - last);
        last = now;
        peak = Math.max(peak, document.querySelectorAll(".org-row").length);
      }
    }
    tree.scrollTop = 0;
    await wait('[data-drop="folder"][data-id="1"]');
    if (peak > 64) throw new Error("Unbounded sidebar");
    await capture("organization");
    for (let i = 0; i < 12; i++) {
      const start = performance.now();
      const target = await wait(
        '[data-drop="folder"][data-id="' + (1 + (i % 4)) + '"] .tree-link',
      );
      target.click();
      await wait('[data-scope="folder:' + (1 + (i % 4)) + '"] .tile');
      latencies.push(performance.now() - start);
    }
    find("nav button").click();
    await wait('[data-scope="all"] .tile');
    const selected = await wait(".tile");
    selected.click();
    await wait(".org-fields");
    await organizationCheck();
    await capture("recovery");
    await sleep(10000);
    ticks.sort((a, b) => a - b);
    await send(
      JSON.stringify({
        frames: ticks.length,
        p95: ticks[Math.floor(0.95 * ticks.length)],
        slow: ticks.filter((x) => x > 25).length,
        peak,
        folderMean: latencies.reduce((a, b) => a + b, 0) / latencies.length,
      }),
    );
  }
  async function capture() {
    await importFiles();
    await wait('[data-stage="Complete"]');
    find('[aria-label="Dismiss import"]').click();
    await wait('.tile[data-managed="true"]');
    const first = find('.tile[data-managed="true"]');
    first.click();
    await wait(".identity code");
    await organizationCheck();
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
    await searchCheck(true);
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
        intervals: distribution(times),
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
  async function typography(benchmark) {
    const nav = (name) =>
      [...document.querySelectorAll("nav button")]
        .find((el) => el.textContent.startsWith(name))
        .click();
    const until = async (fn, ms = 12000) => {
      const t = performance.now();
      while (!fn()) {
        if (performance.now() - t > ms)
          throw Error("Font workspace timeout: " + String(fn).slice(0, 120));
        await sleep(20);
      }
    };
    const count = () =>
      [...document.fonts].filter((face) => face.family.startsWith("DAMFace"))
        .length;
    if (benchmark) {
      await sleep(5000);
      await mark("idle");
      await sleep(10000);
    }
    await mark("font-import");
    const start = performance.now();
    await importFiles();
    await until(
      () => find('[data-stage="Complete"]'),
      benchmark ? 600000 : 30000,
    );
    const imported = +find(".transfer-numbers b").textContent.replace(
      /\D/g,
      "",
    );
    const duration = performance.now() - start;
    if (benchmark ? ![1000, 10000].includes(imported) : imported !== 4)
      throw Error("Unexpected fonts imported " + imported);
    find('[aria-label="Dismiss import"]').click();
    await mark("font-browse");
    const open = performance.now();
    nav("Fonts");
    const first = await wait(".font-card [data-specimen]");
    const readyMs = performance.now() - open;
    const tile = (i) => find('.font-card [data-index="' + i + '"]');
    const grid = find(".font-space .grid-scroll");
    if (!benchmark) {
      for (let i = 0; i < 4; i++) {
        await wait('.font-card [data-index="' + i + '"] [data-specimen]');
        if (
          !tile(i)
            .querySelector("[data-specimen]")
            .style.fontFamily.startsWith("DAMFace")
        )
          throw Error("Font fallback");
      }
      if (count() !== 4) throw Error("Expected four registered specimens");
    }
    const intervals = [],
      previews = [],
      comparisons = [];
    let peak = count();
    if (benchmark) {
      await mark("font-scroll");
      let prev = performance.now();
      for (let i = 0; i < 400; i++) {
        grid.scrollTop = ((grid.scrollHeight - grid.clientHeight) * i) / 399;
        await frame();
        const t = performance.now();
        intervals.push(t - prev);
        prev = t;
        peak = Math.max(peak, count());
      }
      grid.scrollTop = 0;
      await wait('.font-card [data-index="0"] [data-specimen]');
      await mark("font-text");
      const box = find(".font-space textarea");
      for (let i = 0; i < 120; i++) {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        ).set.call(box, "New type " + i);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
      }
      await until(() => tile(0)?.textContent.includes("New type 119"));
    }
    await mark("font-preview");
    for (let i = 0; i < (benchmark ? 12 : 1); i++) {
      const t = performance.now();
      const item = tile(i % 2);
      item.click();
      item.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await wait(".type-preview [data-specimen]");
      previews.push(performance.now() - t);
      const glyphs = [...document.querySelectorAll(".type-tabs button")].find(
        (b) => b.textContent.startsWith("Glyphs"),
      );
      glyphs.click();
      await wait(".type-glyph-grid button");
      key("Escape");
      await until(() => !find(".type-preview"));
      await frame();
    }
    tile(0).click();
    tile(1).dispatchEvent(
      new MouseEvent("click", { ctrlKey: true, bubbles: true }),
    );
    await mark("font-compare");
    for (let i = 0; i < (benchmark ? 12 : 1); i++) {
      const t = performance.now();
      (await wait(".font-primary:enabled")).click();
      await until(
        () =>
          document.querySelectorAll(".font-pairs [data-specimen]").length === 2,
      );
      comparisons.push(performance.now() - t);
      find('[aria-label="Close comparison"]').click();
      await until(() => !find(".font-compare"));
    }
    nav("All Assets");
    await wait('[data-scope="all"]');
    await until(() => !count());
    await mark("font-recovery");
    if (benchmark) await sleep(15000);
    await send(
      JSON.stringify({
        imported,
        duration,
        readyMs,
        peak,
        registrations: count(),
        scroll: intervals.length ? distribution(intervals) : null,
        previews: distribution(previews),
        comparisons: distribution(comparisons),
      }),
    );
  }
  async function boardCheck(soak) {
    if (soak) {
      await mark("idle");
      await sleep(10000);
    }
    (await wait('[data-drop="board"]')).click();
    const session = Number((await wait(".mb-root")).dataset.session);
    const db = (request) =>
      window.__TAURI_INTERNALS__.invoke("board_command", { session, request });
    const times = [];
    const collecting =
      window.__benchmark && window.previewMode === "collect-soak";
    let collection;
    if (collecting) {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const size = async () =>
        (await invoke("storage_info", { session })).counts.all;
      const initial = await size();
      find('.mb-root [aria-label="Close moodboards"]').click();
      await wait(".grid-scroll");
      await invoke("integrations", { session, action: "connect" });
      const start = performance.now();
      while ((await size()) === initial) {
        if (performance.now() - start > 20000)
          throw Error("No captures received");
        await sleep(100);
      }
      await mark("collect-grid");
      const frames = [];
      let last = await frame();
      for (let i = 0; i < 300; i++) {
        find(".grid-scroll").scrollTop += 72;
        const t = await frame();
        frames.push(t - last);
        last = t;
      }
      collection = {
        initial,
        grid: distribution(frames),
        afterScroll: await size(),
        size,
      };
      find('[data-drop="board"]').click();
      await wait(".mb-root");
    }
    const button = async (label) =>
      (await wait('.mb-root [aria-label="' + label + '"]')).click();
    const saved = async () => {
      const t = performance.now();
      while (find(".mb-status")?.textContent !== "Saved") {
        if (find(".mb-message") || performance.now() - t > 30000)
          throw Error(find(".mb-message")?.textContent || "Board save stalled");
        await sleep(20);
      }
    };
    // Keep board-soak intact. Run the extended mode with real local fixture files.
    const lab = window.previewMode === "board-lab";
    const counts = lab
      ? [20000, 100, 1000, 5000, 10000, 20000]
      : soak
        ? [100, 1000, 5000, 10000]
        : [4];
    let photos = [],
      fonts = [],
      large = [],
      importing;
    for (const [round, n] of counts.entries()) {
      const kind = lab
        ? ["import", "photos", "specimens", "references", "overlap", "spread"][
            round
          ]
        : "board";
      await mark(kind + "-" + n);
      const name = kind + " study " + n + " items";
      const id = await db({ action: "create", name });
      const cols = Math.ceil(Math.sqrt(n));
      const changes = Array.from({ length: n }, (_, i) => {
        const a = {
          uid: "node" + i,
          layer: i,
          x: ((i % cols) - cols / 2) * 132,
          y: (Math.floor(i / cols) - cols / 2) * 104,
          w: 120,
          h: 94,
          angle: i % 5,
          kind: ["note", "rect", "ellipse", "text"][i % 4],
          fill: ["#f7ca91", "#1c4955", "#8799df", "#e4dcca"][i % 4],
          ink: "#191919",
          text: "Plate " + i,
          opacity: 1,
          size: 15,
        };
        if (!lab || round === 0) return a;
        const asset = photos[(i * 53) % photos.length];
        a.group = "column" + (i % 5);
        if (kind === "photos") {
          a.w = 314;
          a.h = 248;
          a.x *= 2.5;
          a.y *= 2.5;
          const photo = i % 3 === 0 ? large[i % large.length] : asset;
          a.kind = "asset";
          a.asset = photo.id;
          a.text = photo.name;
        } else if (kind === "specimens") {
          a.kind = "text";
          a.font = fonts[i % fonts.length].id;
          a.text = "Palette " + i + "\nLine and form\nAV fi · Å Ω";
        } else {
          if (kind === "spread") {
            a.x *= 4;
            a.y *= 4;
          }
          if (kind === "overlap") {
            a.x *= 0.38;
            a.y *= 0.36;
            a.opacity = 0.72;
          }
          if (i % 7 < 3) {
            a.kind = "asset";
            a.asset = asset.id;
            a.text = asset.name;
          }
          if (i % 7 === 3) {
            a.kind = "palette";
            a.colors = ["#f3cd99", "#ffeedd", "#386aa8"];
          }
          if (i % 7 === 4) {
            a.kind = "note";
            a.text = "Heading\nButton " + i;
          }
        }
        return a;
      });
      await db({
        action: "save",
        id,
        expected: 0,
        color: "#ebe6e0",
        data: { view: { grid: false }, content: true, changes },
      });
      if (lab && round === 0)
        importing = window.__TAURI_INTERNALS__.invoke("board_import", {
          session,
          png: null,
          dropped: false,
        });
      const search = await wait(".mb-library input");
      enter(search, name);
      const start = performance.now();
      while (find(".mb-card b")?.textContent !== name) {
        if (performance.now() - start > 12000)
          throw Error("Board search stalled");
        await sleep(20);
      }
      const open = async () => {
        const t = performance.now();
        find(".mb-card").click();
        await wait(".mb-surface canvas[data-frames]");
        return performance.now() - t;
      };
      const first = await open();
      const el = find(".mb-surface canvas");
      const press = (key, extra = {}) =>
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, ...extra }),
        );
      const frames = [];
      let last = await frame();
      for (let i = 0; i < (soak ? 180 : 3); i++) {
        el.dispatchEvent(
          new WheelEvent("wheel", {
            deltaX: i < 90 ? 5 : -5,
            deltaY: i < 90 ? 2 : -2,
            ctrlKey: i % 3 === 0,
            clientX: 500,
            clientY: 350,
            bubbles: true,
            cancelable: true,
          }),
        );
        const t = await frame();
        frames.push(t - last);
        last = t;
      }
      const keyTime = async (key, extra) => {
        const t = performance.now();
        press(key, extra);
        await frame();
        await frame();
        return performance.now() - t;
      };
      if (lab && round === 0) {
        const report = await importing;
        if (report.failed || !report.items.length)
          throw Error("Board import failed");
        for (const item of report.items.sort((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          if (/^(TTF|OTF|WOFF2?)$/i.test(item.format)) fonts.push(item);
          else if (item.preview != null) {
            photos.push(item);
            if (item.width >= 3840) large.push(item);
          }
        }
        if (photos.length < 16 || !large.length || !fonts.length)
          throw Error("Expected photo, high-resolution and font fixtures");
      }
      const all = await keyTime("a", { ctrlKey: true });
      const move = await keyTime("ArrowRight");
      const undo = await keyTime("z", { ctrlKey: true });
      const redo = await keyTime("z", { ctrlKey: true, shiftKey: true });
      const saveStart = performance.now();
      await saved();
      const saveWait = performance.now() - saveStart;
      if (lab) {
        for (let i = 0; i < 4; i++) {
          await keyTime("z", { ctrlKey: true });
          await keyTime("z", { ctrlKey: true, shiftKey: true });
        }
        await saved();
        // Allow image/font work to drain, then retain the idle assertion.
        let stable = 0,
          prev;
        for (let i = 0; i < 200 && stable < 6; i++) {
          await sleep(100);
          stable = prev === el.dataset.frames ? stable + 1 : 0;
          prev = el.dataset.frames;
        }
        if (stable < 6) throw Error("Resources did not settle");
      }
      const persist = performance.now() - last;
      const idleFrames = el.dataset.frames;
      await sleep(soak ? 1000 : 90);
      if (el.dataset.frames !== idleFrames)
        throw Error("Canvas rendered at idle");
      await button("Back to boards");
      await wait(".mb-card");
      const reopen = await open();
      if (find(".mb-properties h4")?.textContent !== n + " objects")
        throw Error("Missing objects");
      await button("Back to boards");
      await wait(".mb-card");
      const result = await db({ action: "open", id });
      if (
        result.objects.length !== n ||
        result.objects[0].x !== changes[0].x + 1
      )
        throw Error("Board recovery failed");
      frames.sort((a, b) => a - b);
      if (lab && round === counts.length - 1) {
        for (let i = 0; i < 8; i++) {
          await open();
          await frame();
          await button("Back to boards");
          await wait(".mb-card");
        }
      }
      times.push({
        kind,
        saveWait,
        n,
        first,
        reopen,
        all,
        move,
        undo,
        redo,
        persist,
        median: frames[Math.floor(frames.length / 2)],
        p95: frames[Math.floor(frames.length * 0.95)],
        peak: frames.at(-1),
      });
    }
    await button("Close moodboards");
    if (collection) {
      collection.afterBoards = await collection.size();
      if (collection.afterBoards <= collection.afterScroll)
        throw Error("No captures committed during board interaction");
      const start = performance.now();
      await mark("collect-drain");
      while ((await collection.size()) < collection.initial + 1000) {
        if (performance.now() - start > 180000)
          throw Error("Incomplete collection");
        await sleep(250);
      }
      await sleep(500);
      await window.__TAURI_INTERNALS__.invoke("integrations", {
        session,
        action: "disconnect",
      });
    }
    if (soak) {
      await mark("board-recovery");
      await sleep(15000);
      await send(JSON.stringify({ boards: times, collection }));
    }
  }
  async function imageEditing(soak) {
    const until = async (fn, timeout = 30000) => {
      const start = performance.now();
      while (!fn()) {
        if (performance.now() - start > timeout)
          throw Error(
            "Editor timeout " +
              String(fn) +
              " " +
              find(".ed-status")?.textContent +
              " " +
              find(".ed-summary")?.textContent,
          );
        await sleep(20);
      }
    };
    const click = (label) =>
      [...document.querySelectorAll(".editor button,.bt-tabs button")]
        .find((b) => b.textContent.trim() === label)
        .click();
    const loaded = async () => {
      await until(
        () =>
          find(".ed-frame img")?.naturalWidth &&
          find(".ed-status")?.textContent.includes("Interactive"),
      );
      await find(".ed-frame img").decode();
    };
    if (soak) {
      await mark("idle");
      await sleep(10000);
    }
    await importFiles();
    await until(() => find('[data-stage="Complete"]'), soak ? 180000 : 30000);
    const imported = Number(
      find(".transfer-numbers b").textContent.replace(/\D/g, ""),
    );
    find('[aria-label="Dismiss import"]').click();
    if (soak) {
      await results("process ext:jpg");
      toolbar().blur();
    }
    const tile = await wait('.tile[data-managed="true"]');
    tile.click();
    await mark("edit-open");
    const start = performance.now();
    (await wait('[aria-label="Edit Image"]')).click();
    await loaded();
    const ready = performance.now() - start;
    await mark("edit-sliders");
    const slider = find('[aria-label="Brightness slider"]');
    const latency = [];
    for (let i = 0; i < (soak ? 12 : 1); i++) {
      const old = find(".ed-frame img").src;
      for (let j = 0; j < 10; j++) {
        enter(slider, String(j + i));
        await frame();
      }
      const t = performance.now();
      await until(() => find(".ed-frame img").src !== old);
      await loaded();
      latency.push(performance.now() - t);
    }
    click("Output");
    await frame();
    click("PNG");
    await sleep(200);
    await loaded();
    click("Compression proof");
    await until(() =>
      find(".ed-status")?.textContent.includes("Full-resolution"),
    );
    click("Save as New Asset");
    await until(() =>
      find(".ed-summary")?.textContent.includes("Saved as asset"),
    );
    find('[aria-label="Close editor"]').click();
    await until(() => !find(".editor"));
    const frames = [];
    if (soak) {
      await results("process ext:jpg");
      toolbar().blur();
      find(".tile").click();
      await frame();
      key("a", { ctrlKey: true, metaKey: true });
      await frame();
      (await wait('[aria-label="Batch operations"]')).click();
      await wait(".bt-tabs");
      click("Process images");
      await loaded();
      click("Output");
      await frame();
      await mark("edit-processing");
      find(".ed-primary").click();
      await wait(".editor progress");
      click("Browse");
      const scroller = find(".grid-scroll");
      await until(() => find(".ed-mini"));
      let last = performance.now();
      while (!find(".ed-summary")) {
        if (performance.now() - start > 360000)
          throw Error("Editor batch stalled");
        scroller.scrollTop += 40;
        const now = await frame();
        frames.push(now - last);
        last = now;
      }
      if (
        !find(".ed-summary p").textContent.startsWith(
          `${imported} written · 0 skipped · 0 failed`,
        ) ||
        !frames.length
      )
        throw Error("Batch failed");
      find(".ed-mini").click();
      await frame();
      find('[aria-label="Close editor"]').click();
    }
    if (!soak) await boardCheck(false);
    await mark("edit-recovery");
    if (soak) await sleep(15000);
    await send(
      JSON.stringify({
        edited: true,
        imported,
        ready,
        latency: distribution(latency),
        frames: frames.length ? distribution(frames) : null,
      }),
    );
  }
  // Requires isolated, pre-verified model packages and a fresh fixture library.
  async function localIntelligence() {
    const invoke = (action, data = {}) =>
      window.__TAURI_INTERNALS__.invoke("local_ai", {
        session: 1,
        action,
        data,
      });
    const press = async (text) => {
      const b = [...document.querySelectorAll(".local-ai button")].find(
        (el) => el.textContent.trim() === text && !el.disabled,
      );
      if (!b) throw Error("AI control unavailable " + text);
      b.click();
      await sleep(180);
    };
    await mark("ai-disabled");
    await sleep(3500);
    await importFiles();
    await wait('.tile[data-managed="true"]');
    await ready();
    const status = await invoke("status");
    const info = await window.__TAURI_INTERNALS__.invoke("storage_info", {
      session: 1,
    });
    if (info.formats.includes("PDF") && status.total <= status.images)
      throw Error("PDF missing from OCR worklist");
    if (!status.images || status.vision || status.ocr)
      throw Error("Expected unindexed imported images");
    find('[aria-label="Semantic search"]').click();
    await wait(".ai-packages input");
    const vision = window.previewMode !== "ai-ocr";
    const ocr = window.previewMode !== "ai-vision";
    for (const [i, box] of [
      ...document.querySelectorAll(".ai-packages input"),
    ].entries())
      if (box.checked !== (i === 0 ? vision : ocr)) {
        box.click();
        await sleep(100);
      }
    await mark("ai-index");
    const begin = performance.now();
    await press("Enable AI");
    await wait(".ai-row select");
    await press("Pause");
    const paused = await invoke("status");
    await sleep(500);
    const check = await invoke("status");
    if (check.vision !== paused.vision || check.ocr !== paused.ocr)
      throw Error("Index advanced while paused");
    await press("Resume");
    find('.dialog [aria-label="Dismiss"]').click();
    const frames = [];
    let previous = performance.now();
    while (true) {
      for (let j = 0; j < 12; j++) {
        find(".grid-scroll").scrollTop += 15;
        await frame();
        frames.push(performance.now() - previous);
        previous = performance.now();
      }
      const now = await invoke("status");
      if (now.errors.some(Boolean))
        throw Error("Inference failed " + JSON.stringify(now));
      if (
        now.vision === (vision ? status.images : 0) &&
        now.ocr === (ocr ? status.total : 0)
      )
        break;
      if (performance.now() - begin > 120000)
        throw Error("Index timed out " + JSON.stringify(now));
    }
    const duration = performance.now() - begin;
    await mark("ai-search");
    find('[aria-label="Semantic search"]').click();
    let query = null;
    const repeat = [];
    if (vision) {
      const input = await wait('[aria-label="Semantic query"]');
      enter(input, "a cup of coffee");
      const t = performance.now();
      await press("Search by meaning");
      await wait(".ai-results button");
      query = performance.now() - t;
      // Keep the Phase 14 sample above. Time fresh submits separately,
      // without the automation helper's fixed 180 ms delay.
      for (const prompt of ["a cat", "a cat", "a cup of coffee"]) {
        enter(input, prompt);
        await frame();
        const button = find(".local-ai form .ai-main");
        const begin = performance.now();
        button.click();
        await frame();
        while (button.disabled) {
          if (performance.now() - begin > 10000)
            throw Error("Semantic query did not settle");
          await frame();
        }
        if (!find(".ai-results button")) throw Error("No ranked result");
        await frame();
        repeat.push(performance.now() - begin);
      }
    }
    // OCR-only has no semantic input to wait for. The tab still mounts
    // asynchronously, just like the model-backed search form.
    await wait(".local-ai .ai-tabs button");
    if (window.previewMode === "ai-vision") {
      await mark("ai-keepalive");
      await sleep(32000);
      await mark("ai-unloaded");
      await sleep(5000);
      await mark("ai-reload");
      await press("Search by meaning");
      await wait(".local-ai form .ai-main:enabled");
      if (!find(".ai-results button") || find(".local-ai [role=alert]"))
        throw Error("Query after encoder expiry failed");
    }
    await press("Settings");
    await press("Disable AI");
    await mark("ai-recovery");
    await sleep(5000);
    frames.sort((a, b) => a - b);
    await send(
      JSON.stringify({
        images: status.images,
        duration,
        query,
        repeat,
        p50: frames[Math.floor(frames.length / 2)],
        p95: frames[Math.floor(frames.length * 0.95)],
      }),
    );
  }
  try {
    await wait(".tile");
    if (!find(".mode-Grid .tile"))
      throw new Error("Expected fresh Grid preferences at launch");
    await mark("grid");
    if (window.__resourceTrace) {
      const nav = performance.getEntriesByType("navigation")[0];
      await mark(
        "boot " +
          JSON.stringify({
            dom: nav?.domContentLoadedEventEnd,
            load: nav?.loadEventEnd,
            grid: performance.now(),
            inline: typeof Uint8Array.prototype.toBase64 === "function",
            documents: document.getElementsByTagName("*").length,
          }),
      );
    }
    let grid;
    if (window.__benchmark) {
      await wait("footer .ready");
      await Promise.all([...document.images].map((img) => img.decode()));
      await mark("initial-images");
    }
    if (
      window.__benchmark &&
      ["ai-soak", "ai-vision", "ai-ocr"].includes(window.previewMode)
    ) {
      await localIntelligence();
      return;
    }
    const start = performance.now();
    find(".tile").click();
    while (!find(".tile[aria-selected=true]")) await frame();
    const selection = performance.now() - start;
    await wait(".details dl");
    if (
      ["board-soak", "board-lab", "collect-soak"].includes(window.previewMode)
    ) {
      await boardCheck(true);
      return;
    }
    if (["editing", "edit-soak"].includes(window.previewMode)) {
      await imageEditing(window.previewMode === "edit-soak");
      return;
    }
    if (["fonts", "type-soak"].includes(window.previewMode)) {
      await typography(window.previewMode === "type-soak");
      return;
    }
    if (window.previewMode === "recovery") {
      await recoveryCheck();
      return;
    }
    if (window.runPreviewCheck) {
      await window.runPreviewCheck({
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
      });
      return;
    }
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
      const source = [
        ...document.querySelectorAll(".meta-section summary"),
      ].find((el) => el.textContent.includes("Source and licensing"));
      source.click();
      (await wait('[aria-label="Edit Author or creator"]')).click();
      enter(await wait('input[aria-label="Author or creator"]'), "Studio");
      (await wait(".property-edit .meta-primary")).click();
      await wait('[aria-label="Copy Author or creator"]');
      const tech = [...document.querySelectorAll(".meta-section summary")].find(
        (el) => el.textContent.includes("Technical metadata"),
      );
      tech.click();
      await wait('[aria-label="Copy Pixel format"]');
      tech.click();
      const palette = [
        ...document.querySelectorAll(".meta-section summary"),
      ].find((el) => el.textContent === "Color palette");
      palette.click();
      (await wait(".pig-swatches button")).click();
      await wait(".pig-values button");
      palette.click();
      find('[aria-label="Batch operations"]').click();
      const pattern = await wait(".bt-form input");
      enter(pattern, "Review-{n}");
      await wait(".bt-bottom button:enabled");
      if (!find(".bt-scroll").textContent.includes("Review-001"))
        throw Error("Rename preview did not resolve");
      find('.dialog [aria-label="Dismiss"]').click();
      await wait('body:not(:has(.dialog)) [aria-label="Duplicate review"]');
      find('[aria-label="Duplicate review"]').click();
      await wait(".bt-metrics");
      find(".bt-tabs button:last-child").click();
      await wait('.bt-tabs button:last-child[aria-pressed="true"]:enabled');
      await wait(".bt-metrics");
      find('.dialog [aria-label="Dismiss"]').click();
      await wait("body:not(:has(.dialog)) .grid-scroll");
      await organizationCheck();
      await searchCheck();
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
      // Exercise the real lazy manager, registry, progress channel and storage
      // worker on a disposable catalog on all three native platforms.
      await clickText('[role="dialog"] button', "Manage libraries");
      await clickText(".lm-tabs button", "Storage");
      await clickText(".lm-body button", "Calculate usage");
      await wait(".lm-bar");
      if (document.querySelectorAll(".lm-usage").length !== 7)
        throw Error("Incomplete storage breakdown");
      // Let WebKit finish pending blob loads before tearing down the webview.
      await wait("footer .ready");
      await Promise.all([...document.images].map((img) => img.decode()));
      await send(
        "webview, library, preview, favorite, import, duplicate, trash, restore, settings, four views, tagging, rating, label undo and redo, search and smart folders",
      );
      return;
    }
    await sleep(5000);
    await mark("idle");
    await sleep(10000);
    if (window.__switchPeer) {
      // One native open followed by 24 switches via registered identities.
      // Only the initial library may be seeded with AI preferences.
      if (window.__importBench) {
        await importFiles();
        await wait('[data-stage="Complete"]');
        find('[aria-label="Dismiss import"]').click();
        await wait('.tile[data-managed="true"]');
        const queued = await window.__TAURI_INTERNALS__.invoke("local_ai", {
          session: 1,
          action: "status",
          data: {},
        });
        if (!queued.images || queued.images === queued.vision)
          throw Error("Use fresh managed images for the live index switch");
        await mark("switch-during-index");
      }
      const times = [[], []];
      for (let i = 0; i <= 24; i++) {
        if (i % 6 === 0) await mark("peer-" + i);
        const previous = find("footer .path").textContent;
        find('[aria-label="Select library"]').click();
        const menu = await wait(".libraries .popup");
        const choose = (root, text) =>
          [...root.querySelectorAll("button")].find(
            (el) => el.textContent.trim() === text,
          );
        let button = choose(menu, "Open library");
        if (i) {
          choose(menu, "Manage libraries").click();
          (await wait('.lm-list button[aria-pressed="false"]')).click();
          await frame();
          const until = performance.now() + 8000;
          while (!(button = choose(find(".lm-body"), "Open library"))) {
            if (performance.now() > until)
              throw Error("Missing registered switch");
            await frame();
          }
        }
        const before = performance.now();
        button.click();
        while (find("footer .path")?.textContent === previous) {
          if (performance.now() - before > 12000)
            throw Error("Library did not change");
          await frame();
        }
        (await wait(".tile")).click();
        await wait(".details dl");
        await ready();
        if (i) times[i % 2].push(performance.now() - before);
      }
      await mark("switch-recovery");
      await sleep(15000);
      await send(
        JSON.stringify({
          primary: distribution(times[1]),
          peer: distribution(times[0]),
        }),
      );
      return;
    }
    if (window.__switchBench) {
      const durations = [];
      for (let i = 0; i < 24; i++) {
        if (i % 6 === 0) await mark("reopen-" + i);
        find('[aria-label="Select library"]').click();
        const menu = await wait(".libraries .popup");
        const close = [...menu.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Close library"),
        );
        if (!close) throw Error("Missing close command");
        close.click();
        await wait(".welcome");
        const before = performance.now();
        [...document.querySelectorAll(".welcome button")]
          .find((b) => b.textContent.includes("Open library"))
          .click();
        (await wait(".tile")).click();
        await wait(".details dl");
        await ready();
        durations.push(performance.now() - before);
      }
      await mark("switch-recovery");
      await sleep(15000);
      await send(JSON.stringify({ reopen: distribution(durations) }));
      return;
    }
    if (window.__colorBench) {
      await colorProfile();
      return;
    }
    if (window.__searchBench) {
      await searchProfile();
      return;
    }
    if (window.__organize && !window.__importBench) {
      await organizationProfile();
      return;
    }
    if (window.__browseBench) {
      await profile();
      return;
    }
    if (window.__importBench) {
      await mark("import");
      const t = performance.now();
      await importFiles();
      await wait('.tile[data-managed="true"]');
      if (window.__organize) {
        find(".grid-scroll").scrollTop = 125;
        await frame();
        await frame();
        find('.tile[data-managed="true"]').click();
        enter(await wait('[aria-label="Add tags"]'), "During import");
        await wait('[aria-label="Remove During import"]');
      }
      const frameTimes = [];
      let frames = 0,
        lastFrame = performance.now();
      while (!find('[data-stage="Complete"]')) {
        if (performance.now() - t > 160000) throw new Error("Import timed out");
        const view = find(".grid-scroll");
        view.scrollTop += 20;
        frames++;
        const now = await frame();
        if (now > lastFrame) frameTimes.push(now - lastFrame);
        lastFrame = now;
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
          intervals: distribution(frameTimes),
          slow: frameTimes.filter((x) => x > 25).length,
          frames,
          fps: (frames * 1000) / duration,
          totals,
        }),
      );
      return;
    }
    await mark("inspector-switches");
    const inspector = [];
    for (let i = 0; i < 64; i++) {
      const tile = find('[data-index="' + (i % 8) + '"]');
      const before = performance.now();
      tile.click();
      while (
        find(".details[data-loaded] .filename h2")?.textContent !== tile.title
      ) {
        if (performance.now() - before > 4000)
          throw Error("Inspector did not follow selection");
        await sleep(2);
      }
      inspector.push(performance.now() - before);
    }
    const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    await mark("inspector-recovery");
    await sleep(4000);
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
        firstInspectorMs: median(inspector.slice(1, 8)),
        repeatedInspectorMs: median(inspector.slice(8)),
        fps: 1000 / avg(durations),
        intervals: distribution(durations),
        slow: durations.filter((x) => x > 25).length,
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
          message: e.message || String(e),
          scope: grid?.dataset.scope,
          scroll: grid?.scrollTop,
          height: grid?.scrollHeight,
          first: find(".tile")?.dataset.index,
          alert: find('[role="alert"]')?.textContent,
        }),
    );
  }
})();

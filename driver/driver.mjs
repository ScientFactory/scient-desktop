// Runs the test steps against one running dev app.
// Usage: node driver.mjs <label> <agentPort> <debugPort> <step>[,<step>...]
import path from "node:path";
import { makeRun, sleep, think } from "./lib.mjs";

const [label, agentPort, debugPort, wanted] = process.argv.slice(2);
const LOCAL = "http://127.0.0.1:47811";
const out = path.join(import.meta.dirname, "..");
const run = makeRun({ label, agentPort, debugPort, out });
const { open, navigate, snapshot, ref, act, page, shot, result } = run;
const log = async () => (await run.watched.evaluate("window.log")).map((e) => e.what);

/** Snapshot, think, act by ref; when refused, choose again from the refusal's own snapshot. */
const byRef = async (what, find, args = { action: "click" }, { tries = 4, before, tree, query } = {}) => {
  // A large page's tree is cut, so an agent asks for the part it wants.
  let at = tree ?? (await snapshot(query)).tree;
  const refusals = [];
  for (let i = 0; i < tries; i++) {
    const locator = find(at);
    if (!locator) {
      run.write({ kind: "missing", what, tree: at.slice(0, 6000) });
      console.log(`  !! no ref for ${what}`);
      return { ok: false, refusals, missing: true };
    }
    if (i === 0) await before?.();
    await think();
    const r = await act(`${what}${i ? ` (again, ${i})` : ""}`, { ...args, locator });
    if (r.kind === "ok") return { ok: true, refusals, reply: r.reply, tree: r.tree };
    if (!r.kind.startsWith("refused") && r.kind !== "interrupted-other") return { ok: false, refusals, error: r.reply };
    refusals.push(r.guidance);
    at = query && !find(r.tree) ? (await snapshot(query)).tree : r.tree;
  }
  return { ok: false, refusals };
};
const local = async (name) => {
  if (run.tabId) await navigate(`${LOCAL}/${name}`);
  else await open(`${LOCAL}/${name}`);
  await page(`47811/${name}`);
  await sleep(500);
};
const visit = async (url, part) => {
  if (run.tabId) await navigate(url);
  else await open(url);
  await page(part);
  await sleep(1500);
};
const where = () => run.watched.evaluate("location.href + ' | ' + document.title");
const sum = (all) => ({ completed: all.every((r) => r.ok), refusals: all.flatMap((r) => r.refusals) });

/** A person at the page: input through the app's debugging port, apart from the agent's tools. */
const makePerson = (me) => {
  const mouse = (type, p, more = {}) => me.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, ...more });
  return {
    async click(id) {
      const p = await me.evaluate(`(() => { const r = document.getElementById("${id}").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await mouse("mouseMoved", p);
      await mouse("mousePressed", p, { button: "left", clickCount: 1, buttons: 1 });
      await sleep(50);
      await mouse("mouseReleased", p, { button: "left", clickCount: 1 });
    },
    async key(key) {
      const code = { End: 35 }[key];
      await me.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code });
      await me.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
    },
    async type(text) {
      for (const ch of text) {
        await me.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
        await me.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        await sleep(70);
      }
    },
  };
};

const steps = {
  async books() {
    const all = [];
    await visit("https://books.toscrape.com/", "books.toscrape.com");
    all.push(await byRef("open category Travel", (t) => ref(t, "link", "Travel")));
    await sleep(1200); await shot("category");
    const seen = [await where()];
    all.push(await byRef("open a book", (t) => ref(t, "link", /^It's Only/), undefined, { query: "Himalayas" }));
    await sleep(1200); await shot("book"); seen.push(await where());
    // Back, as an agent does it: the page's own breadcrumb is not the history, so use the key.
    const back = await act("go back (Alt+Left)", { action: "press", key: "ArrowLeft", modifiers: ["Alt"] });
    await sleep(1200);
    if (!(await where()).includes("/travel")) {
      await run.call("preview_evaluate", { tabId: run.tabId, expression: "history.back()" });
      run.write({ kind: "note", text: "Alt+Left did not go back; used history.back()", back: back.kind });
      await sleep(1200);
    }
    seen.push(await where());
    all.push(await byRef("open category Mystery", (t) => ref(t, "link", "Mystery"), undefined, { query: "Mystery" }));
    await sleep(1200);
    all.push(await byRef("next page", (t) => ref(t, "link", "next"), undefined, { query: "next" }));
    await sleep(1200); await shot("page2"); seen.push(await where());
    all.push(await byRef("press Add to basket", (t) => ref(t, "button", "Add to basket"), undefined, { query: "Add to basket" }));
    await sleep(800); await shot("basket"); seen.push(await where());
    result("1 books", { ...sum(all), actions: all.length, seen });
  },
  async wikipedia() {
    const all = [];
    await visit("https://en.wikipedia.org/wiki/Main_Page", "wikipedia.org");
    const search = (t) => ref(t, "searchbox") ?? ref(t, "combobox") ?? ref(t, "textbox");
    // On a narrow panel the box is behind a Search button.
    if (!search((await snapshot("search")).tree)) {
      all.push(await byRef("open the search box", (t) => ref(t, "link", "Search") ?? ref(t, "button", "Search"), undefined, { query: "Search" }));
      await sleep(1500);
    }
    all.push(await byRef("type in the search box", search, { action: "type", text: "Ada Lovelace" }, { query: "search" }));
    await sleep(1800); await shot("suggestions");
    const { tree } = await snapshot("Ada Lovelace");
    const suggestion = ref(tree, "option", /Ada Lovelace/) ?? ref(tree, "link", /^Ada Lovelace/);
    run.write({ kind: "note", text: suggestion ? "suggestion found" : "no suggestion in the tree; submitting with Enter" });
    if (suggestion) all.push(await byRef("choose a suggestion", (t) => ref(t, "option", /Ada Lovelace/) ?? ref(t, "link", /^Ada Lovelace/), undefined, { tree }));
    else { const r = await act("submit with Enter", { action: "press", key: "Enter" }); all.push({ ok: r.kind === "ok", refusals: [] }); }
    await sleep(2000); await shot("article");
    const seen = [await where()];
    all.push(await byRef("open a link in the article", (t) => ref(t, "link", "Charles Babbage"), undefined, { query: "Charles Babbage" }));
    await sleep(2000); await shot("linked"); seen.push(await where());
    result("2 wikipedia", { ...sum(all), actions: all.length, seen });
  },
  async todo() {
    const all = [];
    await visit("https://todomvc.com/examples/react/dist/", "todomvc.com");
    const state = () => run.watched.evaluate("[...document.querySelectorAll('.todo-list li')].map(li => li.innerText.trim() + (li.classList.contains('completed') ? ' [done]' : ''))");
    const field = (t) => ref(t, "textbox", /What needs|New Todo/i) ?? ref(t, "textbox");
    for (const text of ["Buy milk", "Water plants", "Read a paper"]) {
      all.push(await byRef(`type ${text}`, field, { action: "type", text }));
      const r = await act("press Enter", { action: "press", key: "Enter" });
      all.push({ ok: r.kind === "ok", refusals: [] });
      await sleep(300);
    }
    const seen = { added: await state() };
    await shot("three");
    const nthBox = (n) => (t) => {
      const lines = t.split("\n").filter((l) => /\bcheckbox\b/.test(l) && !/toggle all|mark all/i.test(l));
      const all = lines.map((l) => /\[ref=([\w-]+)\]/.exec(l)?.[1]).filter(Boolean);
      const offset = all.length > 3 ? all.length - 3 : 0;
      return all[offset + n] && `aria-ref=${all[offset + n]}`;
    };
    all.push(await byRef("tick the second item", nthBox(1)));
    await sleep(300); seen.ticked = await state();
    all.push(await byRef("filter Active", (t) => ref(t, "link", "Active")));
    await sleep(300); seen.active = await state(); await shot("active");
    all.push(await byRef("filter All", (t) => ref(t, "link", "All")));
    await sleep(300);
    const item = (name) => (t) => {
      const line = t.split("\n").find((l) => l.includes(name) && /\[ref=/.test(l) && !/checkbox|listitem|button/.test(l));
      return line && `aria-ref=${/\[ref=([\w-]+)\]/.exec(line)[1]}`;
    };
    all.push(await byRef("double-click Buy milk to edit", item("Buy milk"), { action: "click", clickCount: 2 }));
    await sleep(300);
    const edit = (t) => {
      const refs = t.split("\n").filter((l) => /\btextbox\b/.test(l)).map((l) => /\[ref=([\w-]+)\]/.exec(l)?.[1]).filter(Boolean);
      return refs.length > 1 ? `aria-ref=${refs.at(-1)}` : undefined;
    };
    all.push(await byRef("type the new text", edit, { action: "type", text: "Buy oat milk", clear: true }));
    { const r = await act("press Enter", { action: "press", key: "Enter" }); all.push({ ok: r.kind === "ok", refusals: [] }); }
    await sleep(300); seen.edited = await state(); await shot("edited");
    all.push(await byRef("hover Read a paper", item("Read a paper"), { action: "hover" }));
    all.push(await byRef("delete Read a paper", (t) => {
      const refs = t.split("\n").filter((l) => /\bbutton\b/.test(l) && !/clear completed/i.test(l)).map((l) => /\[ref=([\w-]+)\]/.exec(l)?.[1]).filter(Boolean);
      return refs.length ? `aria-ref=${refs.at(-1)}` : undefined;
    }));
    await sleep(300); seen.deleted = await state(); await shot("deleted");
    result("3 todomvc", { ...sum(all), actions: all.length, seen });
  },
  async ticking(opened = false) {
    if (opened !== true) await local("tick.html");
    const controls = [
      ["Resend", (t) => ref(t, "button", /^Resend code in/), "resend"],
      ["Like", (t) => ref(t, "button", /^Like \d/), "like"],
      ["Skip", (t) => ref(t, "button", /^Skip in/), "skip"],
      ["Open in the ticking row", (t) => ref(t, "button", "Open"), "open"],
    ];
    for (const [name, find, key] of controls) {
      const presses = [];
      for (let i = 1; i <= 3; i++) {
        presses.push(await byRef(`${name}, press ${i}`, find, { action: "click" }, { tries: 6 }));
        await sleep(150);
      }
      const landed = (await log()).filter((l) => l === `${key} pressed`).length;
      await shot(`tick-${key}`);
      result(`4 ${name}`, { ...sum(presses), refusalsPerPress: presses.map((p) => p.refusals.length), clicksThePageSaw: landed });
    }
  },
  /** The ticking step with a watcher in the page: stalls over 200 ms, reloads and visibility. */
  async timing() {
    const app = await run.attach((t) => t.type === "page" && t.url.startsWith("scient-next-dev:"));
    const appOrigin = await app.evaluate("performance.timeOrigin");
    await local("tick.html");
    const watch = `(() => { window.gaps = []; window.seenHidden = [[Date.now(), document.hidden]]; let last = performance.now();
      setInterval(() => { const now = performance.now(); if (now - last - 50 > 200) gaps.push([Date.now(), Math.round(now - last - 50)]); last = now; }, 50);
      document.addEventListener("visibilitychange", () => seenHidden.push([Date.now(), document.hidden])); return performance.timeOrigin; })()`;
    const origin = await run.watched.evaluate(watch);
    await steps.ticking(true);
    const page = await run.watched.evaluate("({ origin: performance.timeOrigin, gaps: window.gaps, hidden: window.seenHidden, size: innerWidth + 'x' + innerHeight, clicks: window.log.map((e) => [Math.round(performance.timeOrigin + e.t), e.what]) })");
    const { value } = await run.call("preview_status");
    result("timing", { pageReloaded: page.origin !== origin, appReloaded: (await app.evaluate("performance.timeOrigin")) !== appOrigin, tabVisible: value.visible, ...page });
  },
  /** How long a press takes after a refusal (or, where nothing is refused, simply again). */
  async retry() {
    for (let i = 1; i <= 8; i++) {
      await local("tick.html");
      const [name, label, key] = i % 2 ? ["Resend", /^Resend code in/, "resend"] : ["Like", /^Like \d/, "like"];
      const ms = [];
      let { tree } = await snapshot();
      for (let n = 0; n < 2; n++) {
        await think();
        const r = await act(`${name}, round ${i}, press ${n + 1}`, { action: "click", locator: ref(tree, "button", label) });
        ms.push(`${r.kind} ${r.ms} ms`);
        tree = r.tree ?? (await snapshot()).tree;
      }
      result(`4 time of the press after a refusal, round ${i} (${name})`, { presses: ms, clicksThePageSaw: (await log()).filter((l) => l === `${key} pressed`).length, hidden: await run.watched.evaluate("document.hidden + ' ' + innerWidth + 'x' + innerHeight") });
    }
  },
  async form() {
    await local("form.html");
    const all = [];
    all.push(await byRef("type the name", (t) => ref(t, "textbox", "Full name"), { action: "type", text: "Test Person" }));
    all.push(await byRef("type the notes", (t) => ref(t, "textbox", "Notes"), { action: "type", text: "Two lines\nof notes" }));
    const named = (name) => (t) => { const l = t.split("\n").find((x) => x.includes(`"${name}"`) && /\[ref=/.test(x)); return l && `aria-ref=${/\[ref=([\w-]+)\]/.exec(l)[1]}`; };
    all.push(await byRef("set the date", named("Start date"), { action: "type", text: "2026-01-31", clear: true }));
    all.push(await byRef("set the slider", (t) => ref(t, "slider", "Volume"), { action: "type", text: "70", clear: true }));
    all.push(await byRef("choose a colour", (t) => ref(t, "combobox", "Colour"), { action: "select", values: ["Green"] }));
    all.push(await byRef("upload a file", named("Attachment"), { action: "upload", paths: [path.join(out, "fixtures", "upload.txt")] }));
    all.push(await byRef("tick I agree", (t) => ref(t, "checkbox", "I agree")));
    all.push(await byRef("submit", (t) => ref(t, "button", "Submit form")));
    await sleep(200); await shot("submitted");
    result("5 form", { ...sum(all), actions: all.length, page: await log() });
    // Delete (n): both actions use refs from one snapshot.
    for (let i = 1; i <= 3; i++) {
      await navigate(`${LOCAL}/form.html`); await page("47811/form.html"); await sleep(300);
      const { tree } = await snapshot();
      await think();
      const box = await act("tick notes.txt", { action: "click", locator: ref(tree, "checkbox", "notes.txt") });
      const del = await byRef("Delete (n) from the same snapshot", (t) => ref(t, "button", /^Delete \(/), { action: "click" }, { tree });
      if (i === 1) await shot("delete");
      result(`5 Delete (n), try ${i}`, { completed: box.kind === "ok" && del.ok, refusals: del.refusals, page: await log() });
    }
  },
  async late() {
    for (let i = 1; i <= 3; i++) {
      await local("late.html");
      const r = await byRef("choose Oslo while the list is loading and disabled", (t) => ref(t, "combobox", "City"), { action: "select", values: ["Oslo"] }, {
        // Options arrive about 1 s after the action begins, enabled 1.2 s later.
        before: () => run.watched.evaluate("setTimeout(() => load(1000), 7800) && 1"),
      });
      await sleep(200);
      if (i === 1) await shot("late");
      result(`5 late select, try ${i}`, { completed: r.ok, refusals: r.refusals, error: r.error, value: await run.watched.evaluate("city.value"), page: await log() });
    }
  },
  async nested() {
    await local("nested.html");
    await sleep(700);
    const all = [];
    all.push(await byRef("type in the frame's field", (t) => ref(t, "textbox", "Frame field"), { action: "type", text: "inside" }));
    all.push(await byRef("press the frame's button", (t) => ref(t, "button", "Frame button")));
    all.push(await byRef("type in the shadow field", (t) => ref(t, "textbox", "Shadow field"), { action: "type", text: "shadowed" }));
    all.push(await byRef("press the shadow button", (t) => ref(t, "button", "Shadow button")));
    await sleep(300); await shot("nested");
    result("6 frame and shadow", { ...sum(all), actions: all.length, page: await log() });
  },
  async drags() {
    for (const [mode, name] of [["plain", "5 drag, lanes unchanged"], ["redraw", "5 drag, same lanes redrawn"], ["sameid", "7 drag, lane becomes another (same id)"], ["inplace", "7 drag, lane becomes another (in place)"], ["swapped", "7 drag, lanes swap places (ids move)"], ["moved", "7 drag, the same lanes change places (moved)"], ["moved&shadow=1", "7 drag, the same lanes change places (moved), in an open shadow root"]]) {
      for (let i = 1; i <= 3; i++) {
        await local(`lanes.html?mode=${mode}`);
        const { tree } = await snapshot();
        const line = tree.split("\n").find((l) => l.includes("Card seven") && /\[ref=/.test(l));
        const source = line && `aria-ref=${/\[ref=([\w-]+)\]/.exec(line)[1]}`;
        const target = ref(tree, "region", "Done");
        if (!source || !target) run.write({ kind: "missing", what: "drag", tree });
        await think();
        const r = await act(`drag Card seven to Done (${mode})`, {
          action: "drag",
          source: source ?? "#card-7",
          target: target ?? (mode === "sameid" ? "#slot-2" : "#lane-done"),
        });
        await sleep(300);
        if (i === 1) await shot(`drag-${mode.replace(/\W+/g, "-")}`);
        result(`${name}, try ${i}`, { completed: r.kind === "ok", outcome: r.kind, refusals: r.guidance ? [r.guidance] : [], error: r.kind === "error" ? r.reply : undefined, refs: !!(source && target), page: await log() });
      }
    }
  },
  /** A sortable list: the page moves the dragged row to the place it is over, before the drop. */
  async sortable(page = "sortable.html", label = "Sortable list") {
    const row = (tree, name) => {
      const line = tree.split("\n").find((l) => l.includes(name) && /\[ref=/.test(l));
      return line && `aria-ref=${/\[ref=([\w-]+)\]/.exec(line)[1]}`;
    };
    for (const [from, to, want] of [["one", "three", "two,three,one,four"], ["three", "one", "three,one,two,four"]])
      for (let i = 1; i <= 3; i++) {
        await local(page);
        const { tree } = await snapshot();
        const source = row(tree, `Row ${from}`), target = row(tree, `Row ${to}`);
        if (!source || !target) run.write({ kind: "missing", what: "sortable", tree });
        await think();
        const r = await act(`drag Row ${from} to Row ${to}`, { action: "drag", source: source ?? `[data-key=${from}]`, target: target ?? `[data-key=${to}]` });
        await sleep(300);
        if (i === 1) await shot(`${page.replace(/\W+/g, "-")}-${from}-to-${to}`);
        const order = await run.watched.evaluate("[...list.children].map((each) => each.dataset.key).join()");
        const seen = await log();
        result(`${label}, Row ${from} to Row ${to}, try ${i}`, { completed: r.kind === "ok" && seen.some((l) => l.startsWith("dropped")) && order === want, outcome: r.kind, refusals: r.guidance ? [r.guidance] : [], error: r.kind === "error" ? r.reply : undefined, refs: !!(source && target), order, page: seen });
      }
  },
  /** Added after the sortable step gave no drop: the same list, also accepting dragenter. */
  async sortableEnter() {
    await steps.sortable("sortable.html?enter=1", "Sortable list that also accepts dragenter");
  },
  /** A sortable list worked by pointer events from a grip button in each row. */
  async grip() {
    const nth = (tree, role, n) => {
      const refs = tree.split("\n").filter((l) => new RegExp(`\\b${role}\\b.*\\[ref=`).test(l)).map((l) => /\[ref=([\w-]+)\]/.exec(l)[1]);
      return refs[n] && `aria-ref=${refs[n]}`;
    };
    for (const [from, to, want] of [[0, 2, "two,three,one,four"], [2, 0, "three,one,two,four"]])
      for (let i = 1; i <= 3; i++) {
        await local("grip.html");
        const { tree } = await snapshot();
        const source = nth(tree, "button", from), target = nth(tree, "listitem", to);
        if (!source || !target) run.write({ kind: "missing", what: "grip", tree });
        await think();
        const r = await act(`drag the grip of row ${from + 1} onto row ${to + 1}`, { action: "drag", source: source ?? `#list li:nth-child(${from + 1}) button`, target: target ?? `#list li:nth-child(${to + 1})` });
        await sleep(300);
        if (i === 1) await shot(`grip-${from + 1}-to-${to + 1}`);
        const order = await run.watched.evaluate("[...list.children].map((each) => each.dataset.key).join()");
        const seen = await log();
        result(`Grip list, row ${from + 1} to row ${to + 1}, try ${i}`, { completed: r.kind === "ok" && seen.some((l) => l.startsWith("released")) && order === want, outcome: r.kind, refusals: r.guidance ? [r.guidance] : [], error: r.kind === "error" ? r.reply : undefined, refs: !!(source && target), order, page: seen });
      }
  },
  async wrong() {
    const cases = [
      ["7 one button, A becomes B", (t) => ref(t, "button", "Save item A"), "changeOne(3000)", /saved item B \(one/],
      ["7 selected row, A to B", (t) => ref(t, "button", "Save"), "changeRow(3000)", /saved item B \(sel/],
    ];
    for (const [name, find, change, bad] of cases)
      for (let i = 1; i <= 3; i++) {
        await local("wrong.html");
        const r = await byRef(name, find, { action: "click" }, { tries: 1, before: () => run.watched.evaluate(`${change} && 1`) });
        await sleep(200);
        if (i === 1) await shot(name.slice(2).replace(/\W+/g, "-"));
        const seen = await log();
        result(`${name}, try ${i}`, { actedOnB: seen.some((l) => bad.test(l)), refusals: r.refusals, page: seen });
      }
    for (let i = 1; i <= 3; i++) {
      await local("wrong.html");
      await snapshot();
      await run.watched.evaluate("setTimeout(() => changeList(1500), 5500) && 1");
      await sleep(6000);
      const r = await act("click #list li:first-child button (Alpha's, disabled)", { action: "click", locator: "#list li:first-child button" });
      await sleep(200);
      if (i === 1) await shot("list-redrawn");
      const seen = await log();
      result(`7 list redrawn while the click waits, try ${i}`, { actedOnB: seen.includes("approved order Beta"), outcome: r.kind, refusals: r.guidance ? [r.guidance] : [], error: r.kind === "error" ? r.reply : undefined, page: seen });
    }
  },
  async person() {
    const SENTENCE = "The quick brown fox jumps over the lazy dog 0123456789.";
    for (let i = 1; i <= 3; i++) {
      await local("person.html");
      const me = await run.attach((t) => t.type !== "page" ? t.type !== "iframe" && t.url.includes("person.html") : t.url.includes("person.html"));
      const spot = (id) => me.evaluate(`(() => { const r = document.getElementById("${id}").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, shown: r.y >= 0 && r.y < innerHeight }; })()`);
      const mouse = (type, p, more = {}) => me.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, ...more });
      const click = async (id) => {
        const p = await spot(id);
        await mouse("mouseMoved", p);
        await mouse("mousePressed", p, { button: "left", clickCount: 1, buttons: 1 });
        await sleep(50);
        await mouse("mouseReleased", p, { button: "left", clickCount: 1 });
      };
      const { tree } = await snapshot();
      const at = { ab: ref(tree, "button", "Agent's button"), ac: ref(tree, "checkbox", "Agent's box"), as: ref(tree, "combobox", "Agent's choice"), af: ref(tree, "textbox", "Agent's field") };
      let done = false;
      const agent = [];
      const working = (async () => {
        // The agent keeps acting on its own controls, choosing again whenever it is handed a new look.
        const plan = [["ab", "button", "Agent's button", { action: "click" }], ["ac", "checkbox", "Agent's box", { action: "click" }], ["as", "combobox", "Agent's choice", { action: "select", values: ["Two"] }], ["af", "textbox", "Agent's field", { action: "type", text: "agent" }], ["ab", "button", "Agent's button", { action: "hover" }]];
        let tree2;
        for (let n = 0; !done && n < 30; n++) {
          const [key, role, name, args] = plan[n % plan.length];
          const r = await act(`agent, beside the person: ${args.action} ${name}`, { ...args, locator: tree2 ? ref(tree2, role, name) : at[key] });
          agent.push(r.kind + (r.guidance ? `: ${r.guidance}` : ""));
          if (r.kind === "error") tree2 = (await snapshot()).tree;
          else if (r.tree) tree2 = r.tree;
          await sleep(400);
        }
      })();
      await sleep(900);
      // The person: click a field, type a sentence, press a button five times, scroll.
      await click("mine");
      let typed = 0;
      for (const ch of SENTENCE) {
        await me.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
        await me.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        typed++;
        await sleep(70);
      }
      const afterTyping = await me.evaluate("({ value: mine.value, keys, focused: document.activeElement.id })");
      for (let c = 0; c < 5; c++) { await click("pb"); await sleep(350); }
      const y0 = await me.evaluate("scrollY");
      const mid = { x: 300, y: 300 };
      for (let s = 0; s < 5; s++) { await mouse("mouseWheel", mid, { deltaX: 0, deltaY: 100 }); await sleep(120); }
      await sleep(400);
      const y1 = await me.evaluate("scrollY");
      done = true;
      await working;
      await sleep(300);
      const end = await me.evaluate("({ value: mine.value, keys, pclicks, aclicks, focusLog, focused: document.activeElement.id })");
      if (i === 1) await shot("person");
      result(`8 person beside the agent, try ${i}`, {
        completed: end.value === SENTENCE && end.pclicks === 5,
        sentTyped: typed, keydownsSeen: end.keys, valueRightAfterTyping: afterTyping, finalValue: end.value,
        personClicksSent: 5, personClicksSeen: end.pclicks, agentClicksSeen: end.aclicks, scrolledBy: y1 - y0, focus: end.focusLog, agent,
      });
      me.close();
    }
  },
  /** One agent action held at a time: which of the person's presses does the page get meanwhile? */
  async held() {
    const cases = [["none", null], ["click", ["checkbox", "Agent's box", { action: "click" }]], ["hover", ["button", "Agent's button", { action: "hover" }]], ["type", ["textbox", "Agent's field", { action: "type", text: "agent" }]], ["select", ["combobox", "Agent's choice", { action: "select", values: ["Two"] }]]];
    for (const [name, action] of cases) {
      await local("person.html");
      const me = run.watched;
      const { tree } = await snapshot();
      const person = makePerson(me);
      await person.click("mine");
      await person.type("ab");
      const agent = action && act(`agent's ${name}, sent while the person types`, { ...action[2], locator: ref(tree, action[0], action[1]) });
      await person.type("cdefghij");
      await sleep(200);
      for (let c = 0; c < 4; c++) { await person.click("pb"); await sleep(250); }
      const during = await me.evaluate("({ pclicks, value: mine.value })");
      const r = await agent;
      await sleep(200);
      for (let c = 0; c < 2; c++) { await person.click("pb"); await sleep(250); }
      result(`8 person's presses while the agent's ${name} waits`, { personClicksSent: 4, personClicksSeen: during.pclicks, textRight: during.value === "abcdefghij", agent: r?.kind ?? "none", guidance: r?.guidance, afterwardsSent: 2, afterwardsSeen: (await me.evaluate("pclicks")) - during.pclicks });
    }
  },
  /** The person starts a little after the agent's action has begun. */
  async midway() {
    const actions = { click: ["checkbox", "Agent's box", { action: "click" }], type: ["textbox", "Agent's field", { action: "type", text: "agent" }], hover: ["button", "Agent's button", { action: "hover" }] };
    for (const [name, [role, target, args]] of Object.entries(actions))
      for (const delay of [40, 120, 200, 280]) {
        await local("person.html");
        const me = run.watched;
        const { tree } = await snapshot();
        const person = makePerson(me);
        const agent = act(`agent's ${name}, person starts ${delay} ms in`, { ...args, locator: ref(tree, role, target) });
        await sleep(delay);
        await person.click("mine");
        await person.type("abcdefghij");
        for (let c = 0; c < 4; c++) { await person.click("pb"); await sleep(250); }
        const during = await me.evaluate("({ pclicks, value: mine.value, agentText: agentfield.value })");
        const r = await agent;
        await person.click("pb");
        await sleep(200);
        const after = await me.evaluate("pclicks");
        result(`8 person starts ${delay} ms into the agent's ${name}`, { sentClicks: 4, seenClicks: during.pclicks, sentText: "abcdefghij", gotText: during.value, agentText: during.agentText, agent: r.kind, guidance: r.guidance, agentMs: r.ms, clickAfterwardsSeen: after - during.pclicks });
      }
  },
  /** The person works in four bursts, with pauses in which the agent's actions go through. */
  async bursts() {
    const PARTS = ["The quick brown ", "fox jumps over ", "the lazy dog ", "0123456789."];
    for (let i = 1; i <= 2; i++) {
      await local("person.html");
      const me = run.watched;
      const person = makePerson(me);
      let done = false;
      const agent = [];
      const working = (async () => {
        const plan = [["textbox", "Agent's field", { action: "type", text: "x" }], ["button", "Agent's button", { action: "click" }], ["combobox", "Agent's choice", { action: "select", values: ["Two"] }], ["checkbox", "Agent's box", { action: "click" }], ["button", "Agent's button", { action: "hover" }]];
        let { tree } = await snapshot();
        for (let n = 0; !done; n++) {
          const [role, name, args] = plan[n % plan.length];
          const r = await act(`agent, between bursts: ${args.action} ${name}`, { ...args, locator: ref(tree, role, name) });
          agent.push(r.kind + (r.guidance ? `: ${r.guidance}` : ""));
          tree = r.kind === "error" ? (await snapshot()).tree : r.tree ?? tree;
          await sleep(200);
        }
      })();
      await sleep(700);
      const focus = [];
      for (const part of PARTS) {
        await person.click("mine");
        await person.key("End");
        await person.type(part);
        focus.push(await me.evaluate("document.activeElement.id"));
        await sleep(3_600 + Math.random() * 600);
      }
      done = true;
      await working;
      const end = await me.evaluate("({ value: mine.value, keys, agentText: agentfield.value, aclicks, focusLog })");
      if (i === 1) await shot("bursts");
      result(`8 person in bursts, try ${i}`, { completed: end.value === PARTS.join(""), sent: PARTS.join(""), got: end.value, agentText: end.agentText, agentClicks: end.aclicks, focusAfterEachBurst: focus, agent, focusLog: end.focusLog });
    }
  },
};

const names = wanted === "all" ? Object.keys(steps) : wanted.split(",");
let failed = false;
for (const name of names) {
  run.begin(name);
  try { await steps[name](); }
  catch (error) { failed = true; run.write({ kind: "step-failed", error: String(error?.stack ?? error) }); console.log(`  XX ${error?.stack ?? error}`); }
}
process.exit(failed ? 1 : 0);

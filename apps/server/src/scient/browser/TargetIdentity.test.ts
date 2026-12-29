import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type ElementHandle,
  type JSHandle,
  type Page,
} from "playwright-core";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import * as ServerBrowserPage from "../../preview/ServerBrowserPage.ts";

const timeline = { consoleEntries: [], networkEntries: [], actionTimeline: [] };

let browser: Browser;
let context: BrowserContext;
let page: Page;
let cdp: CDPSession;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  context = await browser.newContext();
  page = await context.newPage();
  cdp = await context.newCDPSession(page);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await context.close();
});

/** Every button writes the item it stands for when pressed, as the page's own handler would. */
const show = async (body: string) => {
  await page.setContent(body);
  await page.evaluate(`
    globalThis.sent = [];
    document.addEventListener("click", (event) => {
      const button = event.target.closest("button, a");
      if (!button) return;
      event.preventDefault();
      sent.push(button.dataset.item ?? document.querySelector("[aria-selected=true]")?.textContent ?? button.textContent);
    });
    globalThis.mark = () => document.getElementById("mark");
  `);
};
const sent = () => page.evaluate("sent") as Promise<Array<string>>;

/** The refs one snapshot gives the controls with these names. */
const refsOf = async (...names: ReadonlyArray<string>) => {
  const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
    page,
    cdp,
    renderScale: 1,
    ...timeline,
  });
  const lines = String(accessibilityTree).split("\n");
  return names.map((name) => {
    const line = lines.find((each) => each.includes(`"${name}"`));
    return `aria-ref=${/\[ref=(\S+?)\]/.exec(line ?? "")![1]!}`;
  });
};

const refusal = (act: Promise<unknown>) =>
  act.then(
    () => "sent",
    (cause: Error) => ServerBrowserPage.toOperationError(cause).message,
  );

/** Clicks a target that isn't ready, and changes the page while the click waits for it. */
const clickWhile = (locator: string, change: string) =>
  refusal(
    ServerBrowserPage.click(page, { locator, timeoutMs: 5_000 }, async () => {
      await page.evaluate(`void setTimeout(() => { ${change} }, 100)`);
    }),
  );

const save = `<button id="mark" data-item="A" disabled>Save</button>`;
const rows = (selected: "A" | "B") =>
  `<table role="grid"><tbody>${["A", "B"]
    .map((item) => `<tr role="row" aria-selected="${item === selected}"><td>Item ${item}</td></tr>`)
    .join("")}</tbody></table>`;
/** The page draws the same control again as a new element, still for `item`. */
const redraw = (item: string) =>
  `{ const next = mark().cloneNode(true); next.dataset.item = "${item}"; next.disabled = false; next.className = "ready"; mark().replaceWith(next); }`;

describe("a click whose target changes while it waits", () => {
  it.each([
    ["a selector that now finds the button of another item", save, "#mark", redraw("B")],
    [
      "the same button given another label and item",
      `<button id="mark" data-item="A" disabled>Save item A</button>`,
      "ref:Save item A",
      `mark().textContent = "Save item B"; mark().dataset.item = "B"; mark().disabled = false`,
    ],
    [
      "an unchanged Save once another row is selected",
      `${rows("A")}<button id="mark" disabled>Save</button>`,
      "ref:Save",
      `for (const row of document.querySelectorAll("tr")) row.ariaSelected = String(row.ariaSelected !== "true"); mark().disabled = false`,
    ],
    [
      "an unchanged Edit in a row reused for another record",
      `<ul><li><h3>Item A</h3><button id="mark" disabled>Edit</button></li></ul>`,
      "#mark",
      `document.querySelector("h3").textContent = "Item B"; mark().disabled = false`,
    ],
    [
      "another selected row that begins like the first, where only the selected one is marked",
      `<ul><li id="news">News</li></ul><table role="grid"><tr role="row" aria-selected="true"><td>Draft</td><td>Item A</td></tr><tr role="row"><td>Draft</td><td>Item B</td></tr></table><button id="mark" disabled>Save</button>`,
      "#mark",
      `{ const [a, b] = document.querySelectorAll("tr"); a.removeAttribute("aria-selected"); b.ariaSelected = "true"; document.getElementById("news").remove(); mark().disabled = false; }`,
    ],
  ])("is refused: %s", async (_case, body, target, change) => {
    await show(body);
    const locator = target.startsWith("ref:") ? (await refsOf(target.slice(4)))[0]! : target;
    expect(await clickWhile(locator, change)).toMatch(/was not sent/);
    expect(await sent()).toEqual([]);
  });

  it("is refused when the change comes after the pointer moved and before the press", async () => {
    await show(`<button id="mark" data-item="A">Save item A</button>`);
    // This page listens ahead of the guard, so the reply can't promise that it saw nothing.
    await page.evaluate(`{
      globalThis.early = 0;
      window.addEventListener("pointerdown", () => early++, true);
      mark().addEventListener("mousemove", () => {
        mark().textContent = "Save item B"; mark().dataset.item = "B";
      });
    }`);
    expect(await clickWhile("#mark", "")).toMatch(/was stopped as it arrived\. Check/);
    expect(await page.evaluate("early")).toBe(1);
    expect(await sent()).toEqual([]);
    // Only that click is stopped.
    await page.locator("#mark").click();
    expect(await sent()).toEqual(["B"]);
  });

  it("goes to a control redrawn under the pointer only if it stands for the same", async () => {
    for (const item of ["B", "A"]) {
      await show(`<button id="mark" data-item="A">Save</button>`);
      await page.evaluate(`mark().addEventListener("mousemove", () => ${redraw(item)})`);
      const outcome = await clickWhile("#mark", "");
      if (item === "B") expect(outcome).toMatch(/another item .*was not sent/);
      else expect(outcome).toBe("sent");
      expect(await sent()).toEqual(item === "B" ? [] : ["A"]);
      // The next page starts with the pointer elsewhere.
      await page.mouse.move(700, 500);
    }
  });

  it.each([
    ["control", `mark().textContent = "Save item B"; mark().dataset.item = "B"`],
    [
      "selected row",
      `for (const row of document.querySelectorAll("tr")) row.ariaSelected = String(row.ariaSelected !== "true")`,
    ],
  ])("is refused by ref when the %s changed since the snapshot", async (_case, change) => {
    await show(`${rows("A")}<button id="mark" data-item="A">Save item A</button>`);
    const [ref] = await refsOf("Save item A");
    await page.evaluate(change);
    expect(await clickWhile(ref!, "")).toMatch(/was not sent/);
    expect(await sent()).toEqual([]);
  });

  it.each([
    ["its label", `<button id="mark" data-item="A">Resend code in <b>900</b>s</button>`],
    [
      "what names its row",
      `<ul><li><b>900</b> seconds ago <i>Ada</i><button id="mark" data-item="A">Open</button></li></ul>`,
    ],
  ])("interrupts at most once for a control when %s ticks by itself", async (_case, body) => {
    await show(body);
    await page.evaluate(`setInterval(() => { document.querySelector("b").textContent--; }, 150)`);
    /** Presses by a new snapshot's ref, once the page has ticked on from it as in a model's turn. */
    const pressLater = async () => {
      const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
        page,
        cdp,
        renderScale: 1,
        ...timeline,
      });
      const ref = /button .*?\[ref=(\S+?)\]/.exec(String(accessibilityTree))![1]!;
      await page.evaluate(`globalThis.seen = document.querySelector("b").textContent`);
      await page.waitForFunction(`document.querySelector("b").textContent < seen - 2`);
      return clickWhile(`aria-ref=${ref}`, "");
    };
    const first = await pressLater();
    if (first !== "sent") expect(first).toMatch(/was (not sent|stopped as it arrived)/);
    // Every later press goes through, not only the next.
    for (let press = 0; press < 3; press++) expect(await pressLater()).toBe("sent");
    expect(await sent()).toHaveLength(first === "sent" ? 4 : 3);
  });

  it("is refused every time a number names an item, or comes with another item", async () => {
    await show(`<button id="mark">Open ticket 101</button>`);
    for (const next of [102, 103, 104]) {
      const [ref] = await refsOf(`Open ticket ${next - 1}`);
      await page.evaluate(`mark().textContent = "Open ticket ${next}"`);
      expect(await clickWhile(ref!, "")).toMatch(/was not sent/);
    }
    // The selected row ticks, then is reused for someone else at the same place.
    await show(`<table role="grid"><tr role="row" aria-selected="true"><td>3s ago</td><td>Ada</td></tr></table>
      <button id="mark">Save</button>`);
    for (const [ago, name] of [
      ["4s ago", "Ada"],
      ["5s ago", "Bob"],
    ]) {
      const [ref] = await refsOf("Save");
      await page.evaluate(`{ const [ago, name] = document.querySelectorAll("td");
        ago.textContent = "${ago}"; name.textContent = "${name}"; }`);
      expect(await clickWhile(ref!, "")).toMatch(/is now selected, so the click was not sent/);
    }
    // The first row of one list, then of another, begin alike.
    await show(
      ["Ada", "Bob"]
        .map(
          (name, index) =>
            `<table role="grid"><tr role="row" aria-selected="${index === 0}"><td>Draft</td><td>${name}</td></tr></table>`,
        )
        .join("") + `<button id="mark">Save</button>`,
    );
    const [ref] = await refsOf("Save");
    await page.evaluate(`{ const [a, b] = document.querySelectorAll("tr");
      a.ariaSelected = "false"; b.ariaSelected = "true"; }`);
    expect(await clickWhile(ref!, "")).toMatch(/Bob" is now selected, so the click was not sent/);
    expect(await sent()).toEqual([]);
  });

  it("is refused once when the agent's own earlier action renamed the control", async () => {
    await show(`<input id="tick" type="checkbox" aria-label="Second" onchange="mark().textContent = 'Delete (2)'">
      <button id="mark">Delete (1)</button>`);
    const [tick, remove] = await refsOf("Second", "Delete (1)");
    expect(await clickWhile(tick!, "")).toBe("sent");
    expect(await clickWhile(remove!, "")).toMatch(/now reads "Delete \(2\)", so .* was not sent/);
    expect(await clickWhile((await refsOf("Delete (2)"))[0]!, "")).toBe("sent");
    expect(await sent()).toEqual(["Delete (2)"]);
  });

  it("never repeats what the page hid when the target was chosen", async () => {
    await show(`<input type="password" value="hidden-value-1">
      <button id="mark" disabled>Use hidden-value-1</button>`);
    const reply = await clickWhile(
      "#mark",
      `document.querySelector("input").remove(); mark().textContent = "Use B"; mark().disabled = false`,
    );
    expect(reply).toMatch(/now reads "Use B", so the click was not sent/);
    expect(reply).not.toContain("hidden-value");
  });

  it("stops the rest of an action whose item changes after its first press or key", async () => {
    await show(`<button id="mark" data-item="A">Save</button><input id="note" data-item="A">`);
    await page.evaluate(`{
      mark().addEventListener("click", () => { mark().dataset.item = "B"; });
      const note = document.getElementById("note");
      note.addEventListener("input", () => { note.dataset.item = "B"; });
    }`);
    const doubled = ServerBrowserPage.click(page, { locator: "#mark", clickCount: 2 });
    expect(await refusal(doubled)).toMatch(/after part of the click was sent.*Check the outcome/);
    expect(await sent()).toHaveLength(1);
    const typed = ServerBrowserPage.type(page, { locator: "#note", text: "abc" });
    expect(await refusal(typed)).toMatch(/after part of the text was sent.*Check the outcome/);
    expect(await page.locator("#note").inputValue()).toBe("a");
  });

  it("says so for every other action on a target, and sends none of them", async () => {
    await show(`<form><label>Note for A <input id="note"></label>
      <label>Date for A <input id="date" type="date"></label>
      <label>Owner of A <select id="owner"><option>Ada</option><option>Bo</option></select></label>
      <label>File for A <input id="file" type="file"></label>
      <button id="card" type="button" onmousedown="sent.push('dragged')" onmouseover="sent.push('hovered')">Card A</button>
      <button id="lane" type="button">Lane A</button></form>`);
    const [note, date, owner, file, card, lane] = await refsOf(
      "Note for A",
      "Date for A",
      "Owner of A",
      "File for A",
      "Card A",
      "Lane A",
    );
    await page.evaluate(`{
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) walker.currentNode.data = walker.currentNode.data.replace(/ A\\b/, " B");
    }`);
    const upload = { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") };
    for (const act of [
      () => ServerBrowserPage.type(page, { locator: note!, text: "x" }),
      () => ServerBrowserPage.type(page, { locator: note!, text: "x", clear: true }),
      () => ServerBrowserPage.type(page, { locator: date!, text: "2026-01-31", clear: true }),
      () => ServerBrowserPage.select(page, { locator: owner!, values: ["Bo"] }),
      () => ServerBrowserPage.setInputFiles(page, { locator: file!, paths: [] }, upload),
      () => ServerBrowserPage.hover(page, { locator: card! }),
      () => ServerBrowserPage.drag(page, { source: card!, target: "#lane" }),
      () => ServerBrowserPage.drag(page, { source: "#card", target: lane! }),
    ])
      expect(await refusal(act())).toMatch(/now reads ".* B", so the \w+ was not sent/);
    expect(
      await page.evaluate(`((form) =>
        [form.note.value, form.date.value, form.owner.value, form.file.files.length, sent.length]
      )(document.forms[0])`),
    ).toEqual(["", "", "Ada", 0, 0]);
    // A refused edit leaves nothing behind that keeps later typing from the page.
    await ServerBrowserPage.type(page, { locator: "#note", text: "later" });
    expect(await page.locator("#note").inputValue()).toBe("later");
  });

  it("is seen while a choice, a date, a hover or a drop waits its turn", async () => {
    await show(`<label>Owner of A <select id="owner" disabled><option>Ada</option><option>Bo</option></select></label>
      <label>Date for A <input id="date" type="date" disabled></label>
      <button id="card">Card A</button><button id="lane">Lane A</button>`);
    const [owner, date, card] = await refsOf("Owner of A", "Date for A", "Card A");
    await page.evaluate(`{
      globalThis.rename = (id) => {
        const node = document.getElementById(id);
        const text = node.labels?.[0]?.firstChild ?? node.firstChild;
        text.data = text.data.replace(" A", " B");
        node.disabled = false;
        node.style.visibility = "visible";
      };
      const [card, lane] = ["card", "lane"].map((id) => document.getElementById(id));
      card.style.visibility = "hidden";
      card.onmouseover = () => sent.push("hovered");
      lane.onmouseup = () => sent.push("dropped");
    }`);
    const later = (id: string) => page.evaluate(`void setTimeout(rename, 300, "${id}")`);
    await later("owner");
    const chosen = ServerBrowserPage.select(page, { locator: owner!, values: ["Bo"] });
    expect(await refusal(chosen)).toMatch(/"Owner of B.*, so the choice was not sent/);
    // Its option and its being enabled never come together until it is another item's.
    await page.evaluate(`{
      const owner = document.getElementById("owner");
      owner.labels[0].firstChild.data = "Owner of A";
      setTimeout(() => { owner.disabled = true; owner.add(new Option("Cy")); }, 200);
      setTimeout(() => { owner.lastChild.remove(); owner.disabled = false; }, 400);
      setTimeout(() => { owner.add(new Option("Cy")); rename("owner"); }, 700);
    }`);
    const added = ServerBrowserPage.select(page, { locator: "#owner", values: ["Cy"] });
    expect(await refusal(added)).toMatch(/"Owner of B.*, so the choice was not sent/);
    // It is hidden as its option loads, then comes back as another item's.
    await page.evaluate(`{
      const owner = document.getElementById("owner");
      owner.labels[0].firstChild.data = "Owner of A";
      setTimeout(() => { owner.style.visibility = "hidden"; owner.add(new Option("Di")); }, 200);
      setTimeout(rename, 700, "owner");
    }`);
    const hidden = ServerBrowserPage.select(page, { locator: "#owner", values: ["Di"] });
    expect(await refusal(hidden)).toMatch(/"Owner of B.*, so the choice was not sent/);
    // The same while the option itself can't be chosen yet.
    await page.evaluate(`{
      const owner = document.getElementById("owner");
      owner.labels[0].firstChild.data = "Owner of A";
      owner.lastChild.disabled = true;
      setTimeout(() => { owner.lastChild.disabled = false; rename("owner"); }, 400);
    }`);
    const barred = ServerBrowserPage.select(page, { locator: "#owner", values: ["Di"] });
    expect(await refusal(barred)).toMatch(/"Owner of B.*, so the choice was not sent/);
    // A disabled fieldset leaves the fields in its legend usable, and at once.
    await page.evaluate(`document.body.insertAdjacentHTML("beforeend",
      '<fieldset disabled><legend><select id="legend"><option>Ada<option>Bo</select></legend></fieldset>')`);
    const legend = { locator: "#legend", values: ["Bo"], timeoutMs: 5_000 };
    await page.evaluate(
      `globalThis.closing = setTimeout(() => document.querySelector("fieldset").remove(), 3_000)`,
    );
    expect(await refusal(ServerBrowserPage.select(page, legend))).toBe("sent");
    await page.evaluate(`clearTimeout(closing); document.querySelector("fieldset").remove()`);
    await later("date");
    const dated = ServerBrowserPage.type(page, { locator: date!, text: "2026-01-31", clear: true });
    expect(await refusal(dated)).toMatch(/"Date for B.*, so the text was not sent/);
    await later("card");
    const hovered = ServerBrowserPage.hover(page, { locator: card! });
    expect(await refusal(hovered)).toMatch(/"Card B", so the hover was not sent/);
    expect(await sent()).toEqual([]);

    await page.evaluate(`{
      const card = document.getElementById("card");
      card.onmouseover = null;
      card.onmousedown = () => rename("lane");
    }`);
    const drop = () => refusal(ServerBrowserPage.drag(page, { source: "#card", target: "#lane" }));
    expect(await drop()).toMatch(/"Lane B", after part of the drag was sent/);
    // The same when the page puts a new element in its place.
    await page.evaluate(`{
      const lane = document.getElementById("lane");
      lane.textContent = "Lane A";
      document.getElementById("card").onmousedown = () => {
        const next = lane.cloneNode();
        next.textContent = "Lane B";
        next.onmouseup = () => sent.push("dropped");
        lane.replaceWith(next);
      };
    }`);
    expect(await drop()).toMatch(/"Lane B", after part of the drag was sent/);
    expect(await sent()).toEqual([]);
    // One drawn the same, inside the control it belongs to, still gets its drop.
    await page.evaluate(`{
      document.getElementById("lane").outerHTML = '<button id="place"><i id="lane">Lane A</i></button>';
      const place = document.getElementById("place");
      place.onmouseup = () => sent.push("dropped");
      document.getElementById("card").onmousedown = () => { place.innerHTML = place.innerHTML; };
    }`);
    expect(await drop()).toBe("sent");
    expect(await sent()).toContain("dropped");
    // Two lanes that change places: drawn afresh, or moved, before the drop or once over it.
    const lanes = (change: string) =>
      page.evaluate(`{
        document.getElementById("board")?.remove();
        document.body.insertAdjacentHTML("beforeend", '<div id="board"><p id="dragged" draggable="true">Card</p></div>');
        const board = document.getElementById("board");
        const lane = (key) => {
          const next = document.createElement("section");
          next.dataset.key = key;
          const list = '<ul data-key="list-' + key + '" style="height:60px"></ul>';
          next.innerHTML = key === "doing" ? "<div>" + list + "</div>" : list;
          next.ondragover = (event) => { event.preventDefault(); globalThis.over?.(); };
          next.ondrop = () => sent.push("on " + key);
          return next;
        };
        let both = [lane("doing"), lane("done")];
        const lanes = document.createElement("div");
        board.append(lanes);
        const holder = "${change}".includes("shadow") ? lanes.attachShadow({ mode: "open" }) : lanes;
        holder.append(...both);
        const swap = { redraw: () => [lane("done"), lane("doing")], move: () => both.toReversed(), same: () => [lane("doing"), lane("done")] };
        const change = () => {
          globalThis.over = undefined;
          const next = swap["${change}".split(" ")[0]]();
          for (const each of both) each.remove();
          holder.append(...next);
        };
        if ("${change}".endsWith("over")) globalThis.over = change;
        else document.getElementById("dragged").ondragstart = () => setTimeout(change);
      }`);
    const onDone = (target: string) =>
      refusal(ServerBrowserPage.drag(page, { source: "#dragged", target }));
    for (const change of ["redraw", "move", "redraw over", "move over", "redraw shadow"])
      for (const target of ["[data-key=done]", "[data-key=list-done]"]) {
        await lanes(change);
        expect(await onDone(target), `${change} ${target}`).toMatch(
          /doing"?\), after part of the drag was sent/,
        );
      }
    expect((await sent()).filter((each) => each.startsWith("on "))).toEqual([]);
    await lanes("same");
    expect(await onDone("[data-key=done]")).toBe("sent");
    expect(await sent()).toContain("on done");
    // A list that makes room moves the target aside, leaving the dragged row under the pointer.
    await page.evaluate(`{
      document.getElementById("board").innerHTML =
        ["one", "two", "three"].map((key) => '<p style="height:60px;margin:0" draggable="true" data-key="' + key + '">' + key + "</p>").join("");
      const [one, two, three] = document.querySelectorAll("#board p");
      two.ondragover = () => { one.remove(); three.after(one.cloneNode(true)); };
      document.getElementById("board").addEventListener("dragover", (event) => event.preventDefault());
      document.getElementById("board").ondrop = () => sent.push("sorted");
    }`);
    expect(
      await refusal(
        ServerBrowserPage.drag(page, { source: "[data-key=one]", target: "[data-key=three]" }),
      ),
    ).toBe("sent");
    expect(await sent()).toContain("sorted");
    // The same for a row held by its handle and moved by pointer events.
    await page.evaluate(`{
      const board = document.getElementById("board");
      board.ondrop = null;
      board.innerHTML = ["one", "two", "three"].map((key) =>
        '<li style="height:60px" data-key="' + key + '"><button aria-label="Move ' + key + '">=</button></li>').join("");
      const [one, two, three] = board.children;
      two.onpointermove = () => three.after(one);
      board.onpointerup = () => sent.push("released");
    }`);
    expect(
      await refusal(
        ServerBrowserPage.drag(page, {
          source: "[aria-label='Move one']",
          target: "[data-key=three]",
        }),
      ),
    ).toBe("sent");
    expect(await sent()).toContain("released");
    expect(
      await page.evaluate(`["owner", "date"].map((id) => document.getElementById(id).value)`),
    ).toEqual(["Ada", ""]);
  });

  it("shares one second across unanswered checks and still reports changes when the page resumes", async () => {
    const board = `<button id="mark">Save A</button><button id="lane">Lane A</button>`;
    await show(board);
    const handles = Object.getPrototypeOf(await page.evaluateHandle("0")) as JSHandle;
    const elements = Object.getPrototypeOf(await page.$("#mark")) as ElementHandle;
    const { evaluate } = handles;
    const never = () => new Promise<never>(() => {});
    for (const silence of [
      // No identity read or guard answers, or the guard itself is never placed.
      () =>
        vi.spyOn(handles, "evaluate").mockImplementation(function (this: JSHandle, ...args) {
          // Keep Playwright's ordinary element checks, including the download link check.
          const task = args[1];
          if (this.asElement() && !(task && typeof task === "object" && "byRef" in task))
            return evaluate.apply(this, args);
          return never();
        }),
      () => vi.spyOn(elements, "evaluateHandle").mockImplementation(never),
    ]) {
      await show(board);
      const silent = silence();
      // Allow for Playwright's own action time on top of the shared second.
      const timeoutMs = 1_750;
      const click = { locator: "#mark", timeoutMs };
      const drag = { source: "#mark", target: "#lane", timeoutMs };
      expect(await refusal(ServerBrowserPage.click(page, click))).toBe("sent");
      expect(await refusal(ServerBrowserPage.drag(page, drag))).toBe("sent");
      silent.mockRestore();
      expect(await sent()).toEqual(["Save A"]);
    }

    // One placed too late for its first check still counts.
    await show(board);
    const place = elements.evaluateHandle;
    const late = vi.spyOn(elements, "evaluateHandle").mockImplementation(async function (
      this: ElementHandle,
      ...args: Parameters<ElementHandle["evaluateHandle"]>
    ) {
      const { waitForElementState } = this;
      const placed = new Promise<void>((resolve) => {
        this.waitForElementState = async (...state) => {
          await waitForElementState.apply(this, state);
          resolve();
        };
      });
      await placed;
      await page.evaluate(`mark().textContent = "Save B"`);
      return place.bind(this)(...args);
    } as typeof place);
    expect(await refusal(ServerBrowserPage.click(page, { locator: "#mark" }))).toMatch(
      /now reads "Save B", so the click was /,
    );
    late.mockRestore();
    expect(await sent()).toEqual([]);

    // The page stands still for longer than that wait, then shows another item.
    await show(board);
    await cdp.send("Debugger.enable");
    cdp.once("Debugger.paused", () => {
      // oxlint-disable-next-line effecttsgo/global-timers -- Holds a real page still.
      setTimeout(() => void cdp.send("Debugger.resume"), 1_500);
    });
    const click = ServerBrowserPage.click(page, { locator: "#mark" }, async () => {
      await page.evaluate(`void setTimeout(() => { debugger; mark().textContent = "Save B"; })`);
    });
    expect(await refusal(click)).toMatch(/now reads "Save B", so the click was not sent/);
    expect(await sent()).toEqual([]);
  });

  it("types nothing in a field that becomes another item's once focused", async () => {
    await show(`<label id="label" for="note">Note for A</label><input id="note"
      onfocus="document.getElementById('label').textContent = 'Note for B'">`);
    expect(
      await refusal(ServerBrowserPage.type(page, { locator: "#note", text: "hello" })),
    ).toMatch(/now reads "Note for B", so the text was/);
    expect(await page.locator("#note").inputValue()).toBe("");
  });

  it.each([
    ["the page draws the same control again", save, redraw("A")],
    ["the button is enabled, unchanged", save, `mark().disabled = false`],
    [
      "something else on the page changes",
      `${save}<p id="news">1</p><div role="tablist"><i role="tab" aria-selected="true">1</i><i role="tab">2</i></div>`,
      `document.getElementById("news").textContent = "2";
       for (const tab of document.querySelectorAll("[role=tab]")) tab.ariaSelected = String(tab.ariaSelected !== "true");
       mark().className = "ready"; mark().dataset.state = "open"; mark().disabled = false`,
    ],
    [
      "a link to the same page counts up",
      `<a id="mark" data-item="A" href="/inbox" style="pointer-events: none">Inbox 1</a>`,
      `mark().textContent = "Inbox 2"; mark().style = ""`,
    ],
    [
      "a choice elsewhere on the page changes",
      `<form><label><input type="radio" name="theme" checked>Light</label><label><input type="radio" name="theme" id="dark">Dark</label></form>${save}`,
      `document.getElementById("dark").checked = true; mark().disabled = false`,
    ],
    [
      "the label only said the page was busy",
      `<button id="mark" data-item="A" disabled>Loading…</button>`,
      `mark().textContent = "Save"; mark().disabled = false`,
    ],
  ])("fires exactly once when %s", async (_case, body, change) => {
    await show(body);
    expect(await clickWhile("#mark", change)).toBe("sent");
    expect(await sent()).toEqual(["A"]);
  });
});

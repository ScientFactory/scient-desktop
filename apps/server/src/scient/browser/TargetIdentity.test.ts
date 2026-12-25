import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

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

/** Clicks, changing the page once the click has found its target and before any input is sent. */
const clickWhile = (locator: string, change: string) =>
  refusal(
    ServerBrowserPage.click(page, { locator, timeoutMs: 5_000 }, async () => {
      await page.evaluate(change);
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
  ])("is refused: %s", async (_case, body, target, change) => {
    await show(body);
    const locator = target.startsWith("ref:") ? (await refsOf(target.slice(4)))[0]! : target;
    expect(await clickWhile(locator, change)).toMatch(/was not sent/);
    expect(await sent()).toEqual([]);
  });

  it("is refused when the change comes after the pointer moved and before the press", async () => {
    await show(`<button id="mark" data-item="A">Save item A</button>`);
    await page.evaluate(`mark().addEventListener("mousemove", () => {
      mark().textContent = "Save item B"; mark().dataset.item = "B";
    })`);
    expect(await clickWhile("#mark", "0")).toMatch(/was not sent/);
    expect(await sent()).toEqual([]);
    // Only that click is stopped.
    await page.locator("#mark").click();
    expect(await sent()).toEqual(["B"]);
  });

  it("goes to a control redrawn under the pointer only if it stands for the same", async () => {
    for (const item of ["B", "A"]) {
      await show(`<button id="mark" data-item="A">Save</button>`);
      await page.evaluate(`mark().addEventListener("mousemove", () => ${redraw(item)})`);
      const outcome = await clickWhile("#mark", "0");
      if (item === "B") expect(outcome).toMatch(/another item .*was not sent/);
      else expect(outcome).toBe("sent");
      expect(await sent()).toEqual(item === "B" ? [] : ["A"]);
      // The next page starts with the pointer elsewhere.
      await page.mouse.move(700, 500);
    }
  });

  it("is refused by ref when the control changed since the snapshot", async () => {
    await show(`<button id="mark" data-item="A">Save item A</button>`);
    const [ref] = await refsOf("Save item A");
    await page.evaluate(`mark().textContent = "Save item B"; mark().dataset.item = "B"`);
    expect(await clickWhile(ref!, "0")).toMatch(/was not sent/);
    expect(await sent()).toEqual([]);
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
      expect(await refusal(act())).toMatch(/A" to ".* B", so the \w+ was not sent/);
    expect(
      await page.evaluate(`((form) =>
        [form.note.value, form.date.value, form.owner.value, form.file.files.length, sent.length]
      )(document.forms[0])`),
    ).toEqual(["", "", "Ada", 0, 0]);
  });

  it("types nothing in a field that becomes another item's once focused", async () => {
    await show(`<label id="label" for="note">Note for A</label><input id="note"
      onfocus="document.getElementById('label').textContent = 'Note for B'">`);
    expect(
      await refusal(ServerBrowserPage.type(page, { locator: "#note", text: "hello" })),
    ).toMatch(/"Note for A" to "Note for B", so the text was not sent/);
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
      `<a id="mark" data-item="A" href="/inbox">Inbox 1</a>`,
      `mark().textContent = "Inbox 2"`,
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

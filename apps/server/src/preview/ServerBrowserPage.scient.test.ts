import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import * as ServerBrowserPage from "./ServerBrowserPage.ts";

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  // Every site in its own process, as in the desktop app, so the other origin's frame is remote.
  browser = await chromium.launch({ headless: true, args: ["--site-per-process"] });
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  page = await context.newPage();
});
afterEach(async () => {
  await context.close();
});

/** Serves `pages` by URL, so a test can put frames on other origins. */
const serve = (pages: Readonly<Record<string, string>>) =>
  context.route("http://*.test/**", (route) => {
    const body = pages[route.request().url()];
    return body === undefined
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: "text/html", body });
  });

describe("typing without a target", () => {
  // As in Google Docs: the page keeps focus on a frame whose document holds an editable element.
  const EDITOR = `<div contenteditable id=editor></div>`;

  it("types into the editable element focused inside a cross-origin frame", async () => {
    await serve({
      "http://outer.test/": `<input id=outside><iframe src="http://inner.test/"></iframe>`,
      "http://inner.test/": EDITOR,
    });
    await page.goto("http://outer.test/");
    const inner = page.frameLocator("iframe");
    await inner.locator("#editor").focus();
    // The page's script cannot see into the frame.
    expect(await page.evaluate("document.querySelector('iframe').contentDocument")).toBeNull();

    await ServerBrowserPage.type(page, { text: "Hello Docs" });

    expect(await inner.locator("#editor").textContent()).toBe("Hello Docs");
    expect(await page.locator("#outside").inputValue()).toBe("");
  });

  it("types into a field focused inside a same-origin frame, through a shadow root", async () => {
    await page.setContent(
      `<iframe srcdoc="<div id=host></div><script>host.attachShadow({mode:'open'}).innerHTML='<textarea></textarea>'</script>"></iframe>`,
    );
    const frame = page.frames()[1]!;
    await frame.waitForFunction(() => {
      const view = globalThis as unknown as {
        document: { getElementById(id: string): { shadowRoot: unknown } | null };
      };
      return view.document.getElementById("host")?.shadowRoot != null;
    });
    await frame.locator("textarea").focus();

    await ServerBrowserPage.type(page, { text: "inside" });

    expect(await frame.locator("textarea").inputValue()).toBe("inside");
  });

  it("stops when focus leaves the frame mid-text", async () => {
    await page.setContent(
      `<input id=outside><iframe srcdoc="<div contenteditable id=editor oninput=&quot;parent.document.getElementById('outside').focus()&quot;></div>"></iframe>`,
    );
    const frame = page.frames()[1]!;
    await frame.locator("#editor").focus();

    await expect(ServerBrowserPage.type(page, { text: "draft" })).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
      message: expect.stringContaining("1 of 5"),
    });
    expect(await frame.locator("#editor").textContent()).toBe("d");
    expect(await page.locator("#outside").inputValue()).toBe("");
  });

  it("still refuses when the focused element in the frame takes no text", async () => {
    await page.setContent(`<iframe srcdoc="<button>Go</button>"></iframe>`);
    await page.frames()[1]!.locator("button").focus();

    await expect(ServerBrowserPage.type(page, { text: "x" })).rejects.toMatchObject({
      tag: "PreviewAutomationTargetNotEditableError",
    });
  });
});

describe("wheel scrolling", () => {
  // A canvas grid, like Google Sheets, moves its own drawing on wheel events and never scrolls.
  const CANVAS = `<style>body{margin:0}</style><canvas id=grid width=400 height=300 style="margin:100px"></canvas>
    <script>window.wheels=[];grid.addEventListener("wheel",e=>{e.preventDefault();wheels.push({deltaX:e.deltaX,deltaY:e.deltaY,x:e.offsetX,y:e.offsetY})},{passive:false})</script>`;
  type Wheel = { deltaX: number; deltaY: number; x: number; y: number };
  const wheels = () =>
    page.evaluate(() => (globalThis as unknown as { wheels: Array<Wheel> }).wheels);

  it("sends wheel input to a canvas at its center", async () => {
    await page.setContent(CANVAS);

    const result = await ServerBrowserPage.scroll(page, { locator: "#grid", deltaY: 120 });

    expect(await wheels()).toEqual([{ deltaX: 0, deltaY: 120, x: 200, y: 150 }]);
    expect(result).toEqual({});
  });

  it("sends wheel input at the given point", async () => {
    await page.setContent(CANVAS);

    await ServerBrowserPage.scroll(page, { x: 110, y: 120, deltaX: 40 });

    expect(await wheels()).toEqual([{ deltaX: 40, deltaY: 0, x: 10, y: 20 }]);
  });

  it("reports how far a scrollable container moved", async () => {
    await page.setContent(
      `<div id=list style="height:200px;overflow:auto"><div style="height:2000px"></div></div>`,
    );

    const result = await ServerBrowserPage.scroll(page, { locator: "#list", deltaY: 300 });

    const scrollTop = await page.locator("#list").evaluate((list) => list.scrollTop);
    expect(scrollTop).toBe(300);
    expect(result).toEqual({ scrolled: { x: 0, y: 300 } });
  });

  it("scrolls the page under its center when given no target", async () => {
    await page.setContent(`<div style="height:5000px"></div>`);

    const result = await ServerBrowserPage.scroll(page, { deltaY: 250 });

    expect(await page.evaluate("scrollY")).toBe(250);
    expect(result).toEqual({ scrolled: { x: 0, y: 250 } });
  });
});

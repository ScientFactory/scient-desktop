import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import type { PreviewAutomationPressInput } from "@t3tools/contracts";

import * as PageClipboard from "./PageClipboard.ts";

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
  context = await browser.newContext();
  page = await context.newPage();
});
afterEach(async () => {
  await context.close();
});

// Sheets' own clipboard format, which only its own copy produces and its paste reads.
const SHEETS_FORMAT = "application/x-vnd.google-docs-embedded-grid_range_clip+wrapped";

// Records every format a paste event carries and takes the paste, as a rich editor does.
const RECORDING_EDITOR = `<div contenteditable id=editor></div><script>
  window.pasted = [];
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    pasted.push(Object.fromEntries([...event.clipboardData.types].map((type) => [type, event.clipboardData.getData(type)])));
  });
</script>`;

// Puts its own formats on the clipboard and takes the copy or cut, as Sheets does for a range.
const COPYING_GRID = (
  formats: Record<string, string>,
) => `<div tabindex=0 id=grid>grid</div><script>
  for (const kind of ["copy", "cut"]) grid.addEventListener(kind, (event) => {
    event.preventDefault();
    for (const [type, value] of Object.entries(${JSON.stringify(formats)})) event.clipboardData.setData(type, value);
  });
</script>`;

// A raster image that fails to load, so its error event shows when handlers would have run.
const BROKEN_PNG = "data:image/png;base64,AAAA";

// Script, frames, plugins, styles, SVG and a refresh, each of which records that it ran.
const ATTACKS =
  `<script>window.ran="script"</script><a href="javascript:window.ran='href'">a</a>` +
  `<iframe srcdoc="<script>parent.ran='srcdoc'</script>"></iframe>` +
  `<object data="data:text/html,<script>parent.ran='object'</script>"></object><embed src="data:text/html,x">` +
  `<div style="background:url(javascript:window.ran='style');width:expression(window.ran='expression')">d</div>` +
  `<svg onload="window.ran='svg'"><script>window.ran='svg script'</script><foreignObject><img src="${BROKEN_PNG}" onerror="window.ran='foreignObject'"></foreignObject></svg>` +
  `<meta http-equiv="refresh" content="0;url=http://elsewhere.test/">`;

/** A rich editor at `url`, optionally on a page that refuses HTML strings (Trusted Types). */
const serveEditor = (url: string, trustedTypes: boolean) =>
  context.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: trustedTypes
        ? { "Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types 'none'" }
        : {},
      body: `<div contenteditable id=editor>start </div><script>window.inputs=[];editor.oninput=(e)=>inputs.push(e.inputType);addEventListener("error", () => { window.failed = true }, true)</script>`,
    }),
  );

const pastedIn = (frame = page.mainFrame()) =>
  frame.evaluate(() => (globalThis as unknown as { pasted: Array<Record<string, string>> }).pasted);

describe("paste", () => {
  it("delivers every format to the element focused inside a cross-origin frame", async () => {
    await context.route("http://*.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().startsWith("http://outer.test")
          ? `<iframe src="http://inner.test/"></iframe>`
          : RECORDING_EDITOR,
      }),
    );
    await page.goto("http://outer.test/");
    const frame = page.frames()[1]!;
    await frame.locator("#editor").focus();
    const formats = {
      "text/plain": "a\tb",
      // The page's own handler gets the markup as given, its own attributes included.
      "text/html":
        '<google-sheets-html-origin><table data-sheets-root="1"><tr><td data-sheets-value=\'{"1":2,"2":"a"}\'>a</td><td>b</td></tr></table>',
      [SHEETS_FORMAT]: '{"grid":[["a","b"]]}',
    };

    expect(await PageClipboard.paste(page, formats)).toEqual({ paste: "handled" });

    expect(await pastedIn(frame)).toEqual([formats]);
  });

  it("inserts the HTML into a rich editable element the page leaves alone", async () => {
    await page.setContent(
      `<div contenteditable id=editor>start</div><script>addEventListener("error", () => { window.failed = true }, true)</script>`,
    );
    await page.evaluate(
      "editor.focus(); getSelection().selectAllChildren(editor); getSelection().collapseToEnd()",
    );

    expect(
      await PageClipboard.paste(page, {
        "text/html": `<b>bold</b> pasted<img src="${BROKEN_PNG}" onerror="window.ran=1">`,
        "text/plain": "bold pasted",
      }),
    ).toEqual({ paste: "inserted", as: "html" });

    expect(await page.locator("#editor").innerHTML()).toBe(
      `start<b>bold</b> pasted<img src="${BROKEN_PNG}">`,
    );
    // Once the image has failed to load, a pasted error handler would have run.
    await page.waitForFunction("window.failed");
    expect(await page.evaluate("window.ran ?? null")).toBeNull();
  });

  it("builds the HTML from elements where Trusted Types refuse HTML strings", async () => {
    await serveEditor("http://tt.test/", true);
    await page.goto("http://tt.test/");
    await page.evaluate(
      "editor.focus(); getSelection().selectAllChildren(editor); getSelection().collapseToEnd()",
    );

    expect(
      await PageClipboard.paste(page, {
        "text/html":
          '<p><b>bold</b> <a href="https://example.com/" onclick="ran=1">link</a></p><table><tr><td colspan="2">c</td></tr></table>',
        "text/plain": "bold link",
      }),
    ).toEqual({ paste: "inserted", as: "nodes" });

    expect(await page.locator("#editor").innerHTML()).toBe(
      'start <p><b>bold</b> <a href="https://example.com/">link</a></p><table><tbody><tr><td colspan="2">c</td></tr></tbody></table>',
    );
    expect(await page.evaluate("[window.ran ?? null, inputs]")).toEqual([
      null,
      ["insertFromPaste"],
    ]);
  });

  it.each([
    ["html", false],
    ["nodes", true],
  ] as const)(
    "never inserts or runs pasted script, frames or styles (%s)",
    async (path, trustedTypes) => {
      const url = `http://${path}.test/`;
      await serveEditor(url, trustedTypes);
      await page.goto(url);
      await page.evaluate("editor.focus()");

      expect(
        await PageClipboard.paste(page, {
          "text/html": `<b>bold</b>${ATTACKS}<img src="${BROKEN_PNG}" onerror="window.ran='img'">`,
          "text/plain": "bold",
        }),
      ).toEqual({ paste: "inserted", as: path });

      // Once the last image has failed to load, any pasted handler or frame would have run.
      await page.waitForFunction("window.failed");
      expect(await page.evaluate("[window.ran ?? null, location.href]")).toEqual([null, url]);
      expect(page.frames()).toHaveLength(1);
      expect(
        await page.evaluate(`[...editor.querySelectorAll("*")].flatMap((element) => [
          element.localName,
          ...[...element.attributes].map((attribute) => attribute.name + "=" + attribute.value),
        ])`),
      ).toEqual(["b", "a", "div", "img", `src=${BROKEN_PNG}`]);
    },
  );

  it("inserts only the text into a plain-text editable element", async () => {
    await page.setContent(`<div contenteditable=plaintext-only id=editor></div>`);
    await page.evaluate("editor.focus()");

    expect(
      await PageClipboard.paste(page, { "text/html": "<b>bold</b>", "text/plain": "bold" }),
    ).toEqual({ paste: "inserted", as: "text" });

    expect(await page.locator("#editor").innerHTML()).toBe("bold");
  });

  it("inserts the plain text into a field the page leaves alone", async () => {
    await page.setContent(
      `<input id=field value="ab"><script>window.inputs=[];field.oninput=(e)=>inputs.push(e.inputType)</script>`,
    );
    await page.evaluate("field.focus(); field.setSelectionRange(1, 1)");

    expect(
      await PageClipboard.paste(page, { "text/plain": "XY", "text/html": "<b>XY</b>" }),
    ).toEqual({ paste: "inserted", as: "text" });

    expect(await page.locator("#field").inputValue()).toBe("aXYb");
    expect(await page.evaluate("inputs")).toEqual(["insertText"]);
  });

  it("reports a paste nothing took", async () => {
    await page.setContent(`<button>Go</button>`);
    await page.locator("button").focus();

    expect(await PageClipboard.paste(page, { "text/plain": "x" })).toEqual({ paste: "ignored" });
  });
});

describe("copy and cut", () => {
  it("return every format the page put on the clipboard and keep them for paste", async () => {
    const formats = {
      "text/plain": "1\t2",
      "text/html": "<table><tr><td>1</td><td>2</td></tr></table>",
      [SHEETS_FORMAT]: '{"grid":[[1,2]]}',
    };
    await page.setContent(`${COPYING_GRID(formats)}${RECORDING_EDITOR}`);
    await page.locator("#grid").focus();

    expect(await PageClipboard.copy(page, "copy")).toEqual({ formats });

    await page.locator("#editor").focus();
    expect(await PageClipboard.paste(page, undefined)).toEqual({ paste: "handled" });
    expect(await pastedIn()).toEqual([formats]);
  });

  it("copy the selected text when the page leaves the event alone, and cut removes it", async () => {
    await page.setContent(`<input id=field value="keep cut keep">`);
    await page.evaluate("field.focus(); field.setSelectionRange(5, 8)");

    expect(await PageClipboard.copy(page, "copy")).toEqual({ formats: { "text/plain": "cut" } });
    expect(await page.locator("#field").inputValue()).toBe("keep cut keep");

    expect(await PageClipboard.copy(page, "cut")).toEqual({ formats: { "text/plain": "cut" } });
    expect(await page.locator("#field").inputValue()).toBe("keep  keep");
  });

  it("copies a document selection as text and HTML", async () => {
    await page.setContent(`<p id=p>plain <b>bold</b></p>`);
    await page.evaluate("getSelection().selectAllChildren(p)");

    expect(await PageClipboard.copy(page, "copy")).toEqual({
      formats: { "text/plain": "plain bold", "text/html": "plain <b>bold</b>" },
    });
  });

  it("leaves out formats too large to return but still pastes them", async () => {
    const formats = { "text/plain": "small", [SHEETS_FORMAT]: "x".repeat(250_000) };
    await page.setContent(`${COPYING_GRID(formats)}${RECORDING_EDITOR}`);
    await page.locator("#grid").focus();

    expect(await PageClipboard.copy(page, "copy")).toEqual({
      formats: { "text/plain": "small" },
      omitted: { [SHEETS_FORMAT]: 250_000 },
    });

    await page.locator("#editor").focus();
    await PageClipboard.paste(page, undefined);
    expect(await pastedIn()).toEqual([formats]);
  });

  it("keeps each tab's clipboard to itself", async () => {
    const formats = { "text/plain": "first tab" };
    await page.setContent(COPYING_GRID(formats));
    await page.locator("#grid").focus();
    await PageClipboard.copy(page, "copy");
    const other = await context.newPage();
    await other.setContent(RECORDING_EDITOR);
    await other.locator("#editor").focus();

    await PageClipboard.paste(other, undefined);

    expect(
      await other.evaluate(
        () => (globalThis as unknown as { pasted: Array<Record<string, string>> }).pasted,
      ),
    ).toEqual([{}]);
  });
});

describe("clipboard shortcuts", () => {
  it("use the tab's clipboard for the platform's copy and paste keys", async () => {
    const formats = { "text/plain": "row", [SHEETS_FORMAT]: "{}" };
    await page.setContent(`${COPYING_GRID(formats)}${RECORDING_EDITOR}`);
    await page.locator("#grid").focus();

    expect(await PageClipboard.press(page, { key: "ControlOrMeta+c" }, "linux")).toEqual({
      formats,
    });

    await page.locator("#editor").focus();
    expect(await PageClipboard.press(page, { key: "ControlOrMeta+v" }, "linux")).toEqual({
      paste: "handled",
    });
    expect(await PageClipboard.press(page, { key: "ControlOrMeta+Shift+V" }, "linux")).toEqual({
      paste: "handled",
    });
    expect(await pastedIn()).toEqual([formats, { "text/plain": "row" }]);
  });

  it("follow the page's platform", () => {
    const shortcut = (
      key: string,
      modifiers: ReadonlyArray<"Alt" | "Control" | "Meta" | "Shift">,
      mac: boolean,
    ) => PageClipboard.clipboardShortcut({ key, modifiers }, mac);
    expect(shortcut("c", ["Meta"], true)).toBe("copy");
    expect(shortcut("KeyX", ["Meta"], true)).toBe("cut");
    expect(shortcut("V", ["Meta", "Shift"], true)).toBe("pasteText");
    // Control+C interrupts a web terminal on a Mac; it is not copy there.
    expect(shortcut("c", ["Control"], true)).toBeNull();
    expect(shortcut("Insert", ["Shift"], true)).toBeNull();
    expect(shortcut("c", ["Control"], false)).toBe("copy");
    expect(shortcut("c", ["Meta"], false)).toBeNull();
    expect(shortcut("Insert", ["Shift"], false)).toBe("paste");
    expect(shortcut("Insert", ["Control"], false)).toBe("copy");
    expect(shortcut("Delete", ["Shift"], false)).toBe("cut");
    expect(shortcut("c", ["Control", "Alt"], false)).toBeNull();
    expect(shortcut("a", ["Meta"], true)).toBeNull();
    expect(shortcut("+", ["Meta"], true)).toBeNull();
  });

  // Every spelling Playwright accepts for each platform's clipboard shortcuts: side-specific
  // modifiers, ControlOrMeta, a held modifier named twice, letters by key or code, and the
  // keypad Insert (Numpad0 without Shift).
  const spellings = (mac: boolean) => {
    const aliases = (base: "Meta" | "Control" | "Shift") => [
      base,
      `${base}Left`,
      `${base}Right`,
      ...((base === "Meta") === mac && base !== "Shift" ? ["ControlOrMeta"] : []),
    ];
    const command = mac ? "Meta" : "Control";
    const letters = (letter: string) => [
      letter,
      letter.toUpperCase(),
      `Key${letter.toUpperCase()}`,
    ];
    type Shortcut = readonly [
      ReadonlyArray<"Meta" | "Control" | "Shift">,
      ReadonlyArray<string>,
      string,
    ];
    const shortcuts: ReadonlyArray<Shortcut> = [
      [[command], letters("c"), "copy"],
      [[command], letters("x"), "cut"],
      [[command], letters("v"), "paste"],
      [[command, "Shift"], letters("v"), "pasteText"],
      ...(mac
        ? []
        : ([
            [["Control"], ["Insert", "Numpad0"], "copy"],
            [["Shift"], ["Delete"], "cut"],
            [["Shift"], ["Insert"], "paste"],
          ] satisfies ReadonlyArray<Shortcut>)),
    ];
    return shortcuts.flatMap(([modifiers, keys, operation]) =>
      keys.flatMap((key): Array<{ input: PreviewAutomationPressInput; operation: string }> => {
        const combos = modifiers.reduce<Array<Array<string>>>(
          (sets, base) => sets.flatMap((set) => aliases(base).map((alias) => [...set, alias])),
          [[]],
        );
        return [
          ...combos.map((combo) => ({ input: { key: [...combo, key].join("+") }, operation })),
          { input: { key, modifiers }, operation },
          {
            input: {
              key: [modifiers[0], `${modifiers[0]}Left`, ...modifiers.slice(1), key].join("+"),
            },
            operation,
          },
        ];
      }),
    );
  };

  it("recognize every Playwright spelling of each platform's clipboard shortcuts", () => {
    for (const mac of [true, false]) {
      for (const { input, operation } of spellings(mac)) {
        expect([input, PageClipboard.clipboardShortcut(input, mac)]).toEqual([input, operation]);
      }
    }
    // With Shift held, Playwright sends the keypad's 0, not Insert, and its ".", not Delete.
    expect(PageClipboard.clipboardShortcut({ key: "Shift+Numpad0" }, false)).toBeNull();
    expect(PageClipboard.clipboardShortcut({ key: "Shift+NumpadDecimal" }, false)).toBeNull();
  });

  it("never send a clipboard shortcut to the keyboard, whatever the page claims to run on", async () => {
    const native: Array<string> = [];
    Object.assign(page.keyboard, {
      press: async (key: string) => {
        native.push(key);
      },
    });
    for (const [browserPlatform, claimed] of [
      ["darwin", "Win32"],
      ["linux", "MacIntel"],
      ["win32", "MacIntel"],
    ] as const) {
      // Only the browser's own platform decides what its keys do; a page can report any.
      await page.setContent(RECORDING_EDITOR);
      await page.evaluate(
        `Object.defineProperty(navigator, "platform", { configurable: true, get: () => ${JSON.stringify(claimed)} })`,
      );
      await page.locator("#editor").focus();

      for (const { input } of spellings(browserPlatform === "darwin")) {
        const result = await PageClipboard.press(page, input, browserPlatform);
        expect([browserPlatform, input, result]).not.toEqual([browserPlatform, input, undefined]);
      }
    }

    expect(native).toEqual([]);
  });

  it("never let a chord's earlier keys run a clipboard command on the keyboard", async () => {
    await page.setContent(RECORDING_EDITOR);
    await page.locator("#editor").focus();
    const native: Array<string> = [];
    Object.assign(page.keyboard, {
      press: async (key: string) => {
        native.push(key);
      },
    });
    // Playwright presses every key of a chord in order, each with the modifiers held before it.
    for (const [key, browserPlatform] of [
      ["Meta+v+a", "darwin"],
      ["Meta+c+x", "darwin"],
      ["a+Meta+v", "darwin"],
      ["Control+v+a", "linux"],
      ["Shift+Insert+a", "win32"],
      ["x+Shift+Delete", "linux"],
    ] as const) {
      await expect(
        PageClipboard.press(page, { key }, browserPlatform),
        `${key} on ${browserPlatform}`,
      ).rejects.toMatchObject({ message: expect.stringContaining("on its own") });
    }

    expect(native).toEqual([]);
    expect(await pastedIn()).toEqual([]);
    // A chord with no clipboard key still goes to the keyboard, as before.
    expect(await PageClipboard.press(page, { key: "Meta+a+b" }, "darwin")).toBeUndefined();
    expect(PageClipboard.clipboardShortcut({ key: "Shift++" }, false)).toBeNull();
    // A modifier pressed after the shortcut's key changes nothing it does.
    expect(PageClipboard.clipboardShortcut({ key: "Control+Numpad0+Shift" }, false)).toBe("copy");
    expect(native).toEqual(["Meta+a+b"]);
  });

  it("leave other keys to the keyboard", async () => {
    await page.setContent(`<input id=field>`);
    await page.locator("#field").focus();

    expect(await PageClipboard.press(page, { key: "a" }, "linux")).toBeUndefined();

    expect(await page.locator("#field").inputValue()).toBe("a");
  });
});

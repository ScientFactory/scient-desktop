import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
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

import * as ServerBrowserPage from "./ServerBrowserPage.ts";

const timeline = { consoleEntries: [], networkEntries: [], actionTimeline: [] };

describe("a snapshot keeps the page's text whatever happens to its picture", () => {
  const never = () => new Promise<never>(() => {});
  const fakePage = () => {
    const frame = {};
    return {
      viewportSize: () => ({ width: 1600, height: 1000 }),
      mainFrame: () => frame,
      frames: () => [frame],
      on: () => {},
      evaluate: async () => ({
        url: "https://example.test/",
        title: "Example",
        loading: false,
        visibleText: "Quarterly report",
      }),
      ariaSnapshot: async () => '- heading "Quarterly report" [level=1]',
    } as unknown as Page;
  };
  const fakeCdp = (
    capture: () => Promise<{ data: string }>,
    sent: Array<string> = [],
  ): CDPSession =>
    ({
      send: async (method: string) => {
        sent.push(method);
        if (method === "Page.captureScreenshot") return capture();
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "Runtime.evaluate") return { result: { value: [] } };
        throw new Error(`Unexpected command: ${method}`);
      },
    }) as unknown as CDPSession;

  it("propagates a permanent frame error without retrying it as navigation", async () => {
    vi.useFakeTimers();
    try {
      const failure = new Error("CDP session closed");
      const send = vi.fn(async () => {
        throw failure;
      });
      const result = ServerBrowserPage.snapshotMetadata({
        page: fakePage(),
        cdp: { send } as unknown as CDPSession,
        renderScale: 1,
        ...timeline,
      }).catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toBe(failure);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("charges time in the queue and stops after a late frame answer", async () => {
    vi.useFakeTimers();
    try {
      const gate = Promise.withResolvers<void>();
      const page = fakePage();
      const tree = vi.spyOn(page, "ariaSnapshot");
      const session = fakeCdp(never);
      const cdp = {
        send: async (method: "Page.getFrameTree") => {
          if (method === "Page.getFrameTree") await gate.promise;
          return session.send(method);
        },
      } as unknown as CDPSession;
      const input = { page, cdp, renderScale: 1, ...timeline, deadlineMs: 350 };
      let failure: unknown;
      void ServerBrowserPage.snapshotMetadata(input).catch((cause: unknown) => (failure = cause));
      await vi.advanceTimersByTimeAsync(351);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(failure).toMatchObject({
        tag: "PreviewAutomationTimeoutError",
        detail: { timeoutMs: 350, pendingStages: ["frames"] },
      });
      expect(tree).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a navigation stopped during a busy-page probe leaves the script running", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(never);
      const stopped = new AbortController();
      const probe = ServerBrowserPage.stopUnresponsiveScript(
        { send } as unknown as CDPSession,
        100,
        () => stopped.signal.throwIfAborted(),
      );
      const refused = expect(probe).rejects.toMatchObject({ name: "AbortError" });
      stopped.abort();
      await vi.advanceTimersByTimeAsync(101);
      await refused;
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith("Runtime.evaluate", { expression: "0" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with text, tree and the reason when the browser draws no frame", async () => {
    vi.useFakeTimers();
    try {
      const sent: Array<string> = [];
      const captured = ServerBrowserPage.snapshot({
        page: fakePage(),
        cdp: fakeCdp(never, sent),
        renderScale: 2,
        ...timeline,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const snapshot = await captured;

      expect(snapshot).toMatchObject({
        visibleText: "Quarterly report",
        accessibilityTree: '- heading "Quarterly report" [level=1]',
        // The size the picture would have had: 3200 device pixels, capped at 1280.
        screenshot: { width: 1280, height: 800 },
        imageUnavailable: {
          reason: expect.stringContaining("not producing screenshot frames"),
          failureClass: "screenshot_no_frames",
        },
      });
      expect(snapshot.screenshot).not.toHaveProperty("data");
      // A frameless capture is tried once more, never again.
      expect(sent.filter((method) => method === "Page.captureScreenshot")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with text when the browser refuses the capture", async () => {
    const snapshot = await ServerBrowserPage.snapshot({
      page: fakePage(),
      cdp: fakeCdp(() => Promise.reject(new Error("Protocol error: Unable to capture screenshot"))),
      renderScale: 2,
      ...timeline,
    });

    expect(snapshot).toMatchObject({
      visibleText: "Quarterly report",
      imageUnavailable: {
        reason:
          "The browser could not take the picture: Protocol error: Unable to capture screenshot",
        failureClass: "screenshot_failed",
      },
    });
  });

  it("observes the late picture after a tree failure ends the snapshot", async () => {
    const page = fakePage();
    const late = Promise.withResolvers<{ data: string }>();
    const sent: string[] = [];
    const cdp = fakeCdp(() => late.promise, sent);
    vi.spyOn(page, "ariaSnapshot").mockRejectedValue(new Error("tree unavailable"));
    await expect(
      ServerBrowserPage.snapshot({ page, cdp, renderScale: 1, ...timeline }),
    ).rejects.toThrow("tree unavailable");
    expect(sent).toContain("Page.captureScreenshot");
    // The suite's unhandled-rejection check waits one turn for the picture to settle.
    late.resolve({ data: "" });
  });

  it("takes no picture for a text snapshot and sizes it from the page", async () => {
    const sent: Array<string> = [];
    const snapshot = await ServerBrowserPage.snapshotMetadata({
      page: fakePage(),
      cdp: fakeCdp(never, sent),
      renderScale: 2,
      ...timeline,
    });

    expect(snapshot.screenshot).toEqual({ width: 1280, height: 800 });
    expect(snapshot).not.toHaveProperty("imageUnavailable");
    expect(sent).not.toContain("Page.captureScreenshot");
  });
});

describe("server browser pages in Chromium", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;

  beforeAll(async () => {
    // As ServerBrowserContexts launches it, so the picture is as large as the server's.
    browser = await chromium.launch({
      headless: true,
      args: ["--disable-gpu", "--force-device-scale-factor=2"],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    // 3200 device pixels wide, so the agent's picture is cut to 1280: 1.25 CSS pixels each.
    context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      deviceScaleFactor: 2,
    });
    page = await context.newPage();
    cdp = await context.newCDPSession(page);
  });
  afterEach(async () => {
    await context.close();
  });

  it.each(["stop", "record", "same address"] as const)(
    "does not click after a change during Playwright's actionability wait (%s)",
    async (change) => {
      await page.route("https://records.example/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<button onclick="document.title='sent'">Save</button>
          <div style="position:fixed;inset:0"></div>`,
        }),
      );
      await page.goto("https://records.example/item?id=1");
      await cdp.send("Page.enable");
      ServerBrowserPage.watchPage(page, cdp);
      const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
        page,
        cdp,
        renderScale: 2,
        ...timeline,
      });
      const locator = "aria-ref=" + /"Save".*?\[ref=(\S+?)\]/.exec(String(accessibilityTree))![1];
      const controller = new AbortController();
      const pointed = Promise.withResolvers<void>();
      const click = ServerBrowserPage.click(
        page,
        { locator, timeoutMs: 3000 },
        async () => pointed.resolve(),
        undefined,
        controller.signal,
      ).then(
        () => "sent",
        () => "refused",
      );
      await pointed.promise;
      // Hold the overlay beyond the enabled-state check.
      await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
      if (change === "stop") controller.abort();
      else
        await page.evaluate(
          change === "record"
            ? "history.pushState({}, '', '?id=2')"
            : "history.pushState({ record: 2 }, '')",
        );
      await page.evaluate("document.querySelector('div').remove()");
      expect(await click).toBe("refused");
      expect(await page.title()).toBe("");
      await ServerBrowserPage.click(page, { selector: "button" });
      expect(await page.title()).toBe("sent");
    },
  );

  it("a ref click may itself navigate once", async () => {
    await page.route("https://records.example/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<a href="/next">Next</a>',
      }),
    );
    await page.goto("https://records.example/start");
    const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
      page,
      cdp,
      renderScale: 2,
      ...timeline,
    });
    const locator = "aria-ref=" + /"Next".*?\[ref=(\S+?)\]/.exec(String(accessibilityTree))![1];
    expect(await ServerBrowserPage.click(page, { locator })).toMatchObject({ pending: false });
    await page.waitForURL("https://records.example/next");
    await expect(ServerBrowserPage.click(page, { locator })).rejects.toMatchObject({
      detail: { staleRef: true },
    });
  });

  it("stops a missing-ref probe at cancellation or the wait's own deadline", async () => {
    await page.setContent("<button>Save</button>");
    const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
      page,
      cdp,
      renderScale: 2,
      ...timeline,
    });
    const locator = "aria-ref=" + /"Save".*?\[ref=(\S+?)\]/.exec(String(accessibilityTree))![1];
    await page.evaluate("document.querySelector('button').remove()");
    const controller = new AbortController();
    const waiting = ServerBrowserPage.waitFor(
      page,
      { locator, timeoutMs: 1000 },
      controller.signal,
    );
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(ServerBrowserPage.waitFor(page, { locator, timeoutMs: 20 })).rejects.toMatchObject(
      {
        tag: "PreviewAutomationTimeoutError",
      },
    );
  });

  it("clicks where the agent looked in the picture", async () => {
    await page.setContent(`
      <style>body { margin: 0 } button { position: absolute; width: 40px; height: 40px }</style>
      <button style="left: 780px; top: 380px" onclick="document.title = 'near'">near</button>
      <button style="left: 980px; top: 480px" onclick="document.title = 'target'">target</button>`);
    const rendering = { page, cdp, renderScale: 2 };
    const { screenshot } = await ServerBrowserPage.snapshot({ ...rendering, ...timeline });
    expect([screenshot.width, screenshot.cssPerPixel]).toEqual([1280, 1.25]);

    // The target's center is at CSS (1000, 500), so (800, 400) in the picture.
    await ServerBrowserPage.click(
      page,
      await ServerBrowserPage.fromScreenshotPixels(rendering, {
        x: 800,
        y: 400,
        coordinateSpace: "screenshot" as const,
      }),
    );
    expect(await page.title()).toBe("target");
  });

  it("maps picture pixels to the zoomed headless page's CSS viewport", async () => {
    const zoomFactor = 1.25;
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2 * zoomFactor,
      mobile: false,
    });
    const rendering = { page, cdp, renderScale: 2, zoomFactor };
    const { screenshot } = await ServerBrowserPage.snapshot({ ...rendering, ...timeline });
    expect([screenshot.width, screenshot.cssPerPixel]).toEqual([1280, 1]);
    expect(
      await ServerBrowserPage.fromScreenshotPixels(rendering, {
        x: 640,
        y: 400,
        coordinateSpace: "screenshot" as const,
      }),
    ).toEqual({ x: 640, y: 400 });
  });

  describe("an agent's target it can't use", () => {
    const refusal = (act: Promise<unknown>) =>
      act.then(
        () => "sent",
        (error: ServerBrowserPage.ServerBrowserOperationError) => error.message,
      );

    it("refuses a missing target and names the closest controls, not what fields hold", async () => {
      await page.setContent(`<nav>${"<a href=x>Start</a><a href=y>Install</a>".repeat(5)}</nav>
        <button>Export table</button><button disabled>Export all</button>
        <input aria-label="Export name" value="draft-7"><input type="password" value="hunter22">
        <button>Copy hunter22</button>`);
      const targetWaitMs = 100;
      const click = await refusal(
        ServerBrowserPage.click(page, { selector: "#export-copy", targetWaitMs }),
      );
      expect(click).toMatch(
        /^No element matches the target, so no input was sent\. The page has: button "Export table"/,
      );
      expect(click).toContain('field "Export name"');
      expect(click).not.toMatch(/Export all|draft-7|hunter22/);
      expect(
        await refusal(
          ServerBrowserPage.type(page, { selector: "#name", text: "Ada", targetWaitMs }),
        ),
      ).toMatch(/^No element matches the target/);
    });

    it("distinguishes a hidden control from an absent one without putting either in diagnostics", async () => {
      await page.setContent("<button hidden>Private label</button>");
      for (const [selector, failureClass] of [
        ["button", "target_hidden"],
        ["#absent", "target_missing"],
      ] as const) {
        await expect(
          ServerBrowserPage.click(page, { selector, targetWaitMs: 100 }),
        ).rejects.toMatchObject({ detail: { failureClass } });
      }
    });

    it("names a target that matches several elements, without saying what a drag did", async () => {
      await page.setContent(`<p id="card" onmousedown="document.title = 'pressed'">Card</p>
        <button class="slot">Morning</button><button class="slot">Evening</button>`);
      const error = await ServerBrowserPage.drag(page, { source: "#card", target: ".slot" }).then(
        () => undefined,
        (cause: Error) => ServerBrowserPage.toOperationError(cause, 1_000),
      );
      expect(await page.title()).toBe("pressed");
      expect(error?.detail).toEqual({ failureClass: "target_ambiguous" });
      expect(error?.message).toBe(
        "locator('.slot') matches 2 elements. Use aria-ref=<ref> from a preview_snapshot, or a selector only one of them matches.",
      );
      await page.mouse.up();
    });

    it("refuses a click behind an open dialog, and sends it if the dialog closes in time", async () => {
      await page.setContent(`<button id="history" onclick="document.title = 'opened'">History</button>
        <dialog><button>Save review</button></dialog>`);
      await page.evaluate("document.querySelector('dialog').showModal()");
      const click = (targetWaitMs: number) =>
        refusal(ServerBrowserPage.click(page, { selector: "#history", targetWaitMs }));
      expect(await click(100)).toMatch(
        /^An open dialog covers the target.*The open dialog has: button "Save review"/,
      );
      expect(await page.title()).toBe("");

      await page.evaluate("setTimeout(() => document.querySelector('dialog').close(), 200)");
      expect(await click(5_000)).toBe("sent");
      expect(await page.title()).toBe("opened");
    });

    it("never edits the field in front of the one it was asked to clear", async () => {
      await page.setContent(`<div id="host"></div><dialog id="below"><input id="name" value="Ada"></dialog>
        <dialog id="top"><input id="front" value="keep"></dialog>`);
      await page.evaluate(`document.getElementById("host").attachShadow({ mode: "open" }).innerHTML =
          '<input id="nested" value="Ada">';
        for (const id of ["below", "top"]) document.getElementById(id).showModal()`);
      const clear = (selector: string) =>
        refusal(
          ServerBrowserPage.type(page, { selector, text: "Bo", clear: true, targetWaitMs: 100 }),
        );
      expect(await clear("#name")).toMatch(/^The target lost focus\. Sent 0 of 2/);
      expect(await clear("#nested")).toMatch(/^An open dialog covers the target/);
      expect(await page.locator("#front").inputValue()).toBe("keep");
      expect(await page.locator("#name").inputValue()).toBe("Ada");
      expect(await clear("#front")).toBe("sent");
      expect(await page.locator("#front").inputValue()).toBe("Bo");
    });

    it("types over no button or checkbox, whose keys would press it", async () => {
      await page.setContent(`<form onsubmit="document.title = 'submitted'; return false">
        <input type="submit"><input type="checkbox"></form>`);
      for (const type of ["submit", "checkbox"])
        expect(
          await refusal(
            ServerBrowserPage.type(page, {
              selector: `[type=${type}]`,
              text: "two words",
              clear: true,
            }),
          ),
        ).toContain("cannot be filled");
      expect(await page.title()).toBe("");
      expect(await page.locator("[type=checkbox]").isChecked()).toBe(false);
    });

    it("clicks in the top dialog, a wrapper without a box, and a download link", async () => {
      await page.setContent(`<dialog id="top"><button onclick="document.title += 'top,'">OK</button>
          <a style="display: contents" onclick="document.title += 'wrapped,'"><b>Open</b></a>
          <a id="save" download href="data:text/csv,a"><b>Save</b></a></dialog>
        <dialog id="below"><button>Below</button></dialog>`);
      await page.evaluate(
        "for (const id of ['below', 'top']) document.getElementById(id).showModal()",
      );
      const click = (selector: string) =>
        ServerBrowserPage.click(page, { selector, targetWaitMs: 1_000 });
      await click("#top button");
      await click("#top a >> nth=0");
      expect(await page.title()).toBe("top,wrapped,");
      expect(await click("#save b")).toMatchObject({ downloadLink: true });
    });

    it("refuses a click on a link in a closed menu", async () => {
      await page.setContent(`<details><summary>Guides</summary><a href="#x">Export</a></details>`);
      expect(
        await refusal(ServerBrowserPage.click(page, { selector: "a", targetWaitMs: 100 })),
      ).toMatch(/^The target is hidden/);
    });

    it("keeps waiting while the page fetches or says it is working", async () => {
      const show = `document.body.innerHTML = '<button onclick="document.title += 1">Go</button>'`;
      const click = (targetWaitMs = 100) =>
        refusal(ServerBrowserPage.click(page, { selector: "button", targetWaitMs }));
      let answerMs = 500;
      await page.route("https://app.test/**", async (route) => {
        if (route.request().resourceType() === "document")
          return route.fulfill({ contentType: "text/html", body: "<main>Results</main>" });
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- Real Chromium must still be fetching when the wait ends.
        await new Promise((resolve) => setTimeout(resolve, answerMs));
        return route.fulfill({ body: "[]" });
      });
      ServerBrowserPage.watchPage(page, cdp);
      await page.goto("https://app.test/");
      await page.evaluate(`void fetch("/results").then(() => { ${show} })`);
      // regression: only requests sent after the first snapshot counted.
      await ServerBrowserPage.snapshotMetadata({ page, cdp, renderScale: 2, ...timeline });
      expect(await click()).toBe("sent");
      // regression: idle at the limit, though drawing what a request had just brought.
      await page.setContent("<main>Results</main>");
      answerMs = 1_000;
      await page.evaluate(`void fetch("/results").then(() => setTimeout(() => { ${show} }, 400))`);
      expect(await click(1_200)).toBe("sent");
      // regression: refused while it was on screen, having come during the last look at the page.
      await page.setContent("<main>Results</main>");
      await page.evaluate(`{
        const find = document.querySelectorAll;
        let looks = 0;
        document.querySelectorAll = function (selector) {
          if (selector.includes("aria-busy") && ++looks === 2) { ${show} }
          return find.call(this, selector);
        };
      }`);
      expect(await click()).toBe("sent");
      await page.goto("https://app.test/");
      for (const busy of ["<p>Searching…</p>", '<ul aria-busy="true"><li>Trips</li></ul>']) {
        await page.setContent(busy);
        await page.evaluate(`void setTimeout(() => { ${show} }, 500)`);
        expect(await click()).toBe("sent");
      }
    });

    it("stops waiting for what a page left behind had asked for", async () => {
      await page.route("https://left.test/**", (route) => {
        if (route.request().resourceType() !== "document") return undefined;
        return route.request().url().endsWith("/file")
          ? route.fulfill({ headers: { "Content-Disposition": "attachment" }, body: "a,b" })
          : route.fulfill({ contentType: "text/html", body: "<main>Results</main>" });
      });
      await cdp.send("Page.enable");
      ServerBrowserPage.watchPage(page, cdp);
      const click = () =>
        refusal(
          ServerBrowserPage.click(page, { selector: "button", targetWaitMs: 100, timeoutMs: 700 }),
        );
      await page.goto("https://left.test/first");
      await page.evaluate("void fetch('/never')");
      // A download and a new address leave the page, and what it asked for, in place.
      const file = page.waitForEvent("download");
      await page.evaluate("void (location.href = '/file')");
      await file;
      await page.evaluate("history.pushState(null, '', '/still')");
      expect(await click()).not.toMatch(/^No element matches/);
      await page.goto("https://left.test/second");
      expect(await click()).toMatch(/^No element matches/);
    });

    it("keeps waiting while the page loads", async () => {
      await page.route("https://slow.test/**", async (route) => {
        if (route.request().resourceType() === "document")
          return route.fulfill({
            contentType: "text/html",
            body: `<script>addEventListener("load", () => {
              document.body.innerHTML = '<button onclick="document.title = 1">Go</button>';
            })</script><img src="/late.png">`,
          });
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- Real Chromium must still be loading when the wait ends.
        await new Promise((resolve) => setTimeout(resolve, 500));
        return route.fulfill({ status: 404 });
      });
      await page.goto("https://slow.test/", { waitUntil: "commit" });
      expect(
        await refusal(ServerBrowserPage.click(page, { selector: "button", targetWaitMs: 100 })),
      ).toBe("sent");
      expect(await page.title()).toBe("1");
    });
  });

  it("shows a whole form that fits the reply, and what is on screen of a page that does not", async () => {
    const fields = (count: number) =>
      page.setContent(
        Array.from(
          { length: count },
          (_, i) => `<p><label>Field ${i} <input></label> <button>Reset ${i}</button></p>`,
        ).join(""),
      );
    const read = async () =>
      String(
        (await ServerBrowserPage.snapshotMetadata({ page, cdp, renderScale: 2, ...timeline }))
          .accessibilityTree,
      );
    await fields(60);
    // regression: a form of this size lost two thirds of its controls.
    expect((await read()).match(/- (?:textbox|button) /g)).toHaveLength(120);

    await fields(600);
    await page.evaluate("document.querySelectorAll('button')[300].scrollIntoView()");
    const tree = await read();
    expect(tree).toContain('button "Reset 300"');
    expect(tree).not.toContain('button "Reset 299"');
  });

  it("finds a query's record anywhere on a page, with a ref that acts on it alone", async () => {
    await page.setContent(`<table>${Array.from(
      { length: 300 },
      (_, i) =>
        `<tr><td>R-${i}</td><td><button onclick="document.title = 'R-${i}'">Inspect</button></td></tr>`,
    ).join("")}</table>
      <details><summary>Guides</summary><a href="#x">Export a conversation</a></details>
      <input type="password" value="hunter22hunter22">
      <details><summary>${"Copy ".repeat(11)}hunter22hunter22</summary><p>Recovery codes</p></details>`);
    const read = (query: string) =>
      ServerBrowserPage.snapshotMetadata({ page, cdp, renderScale: 2, query, ...timeline });

    const { accessibilityTree, visibleText } = await read("r-208");
    const refs = String(accessibilityTree).match(/button "Inspect" \[ref=(\S+?)\]/g);
    expect(refs).toHaveLength(1);
    expect(visibleText).toContain("R-208");
    const ref = /ref=(\S+?)\]/.exec(refs![0]!)![1];
    await ServerBrowserPage.click(page, { locator: `aria-ref=${ref}` });
    expect(await page.title()).toBe("R-208");

    // What a closed section holds is not in the tree; the reply says where it is.
    expect((await read("Export a conversation")).accessibilityTree).toContain(
      'found in collapsed "Guides"',
    );
    // A password value its name repeats is masked before the name is cut.
    expect((await read("Recovery codes")).accessibilityTree).toMatch(
      /in collapsed "(?:Copy ){11}•/,
    );
  });

  it("names the steps Playwright took when a click times out", async () => {
    await page.setContent("<button disabled>Save</button>");
    const failure = await ServerBrowserPage.click(page, {
      selector: "button",
      timeoutMs: 300,
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ tag: "PreviewAutomationTimeoutError" });
    const { steps } = (failure as ServerBrowserPage.ServerBrowserOperationError).detail as {
      readonly steps: ReadonlyArray<string>;
    };
    expect(steps.length).toBeGreaterThan(1);
    expect(steps.length).toBeLessThanOrEqual(12);
    expect(steps.join("\n")).toMatch(/element is not enabled/);
    expect(steps.every((step) => step.length <= 200 && !step.startsWith("-"))).toBe(true);
  });

  // regression: a delivered click whose page was slow failed as "Click dispatch is unknown", so an
  // agent could submit the form twice.
  it("returns a click that was sent, though the page it leads to is still on its way", async () => {
    const answer = Promise.withResolvers<void>();
    const posts: string[] = [];
    await page.route("https://app.example/**", async (route) => {
      if (route.request().method() === "POST") {
        posts.push(route.request().url());
        await answer.promise;
      }
      await route.fulfill({
        contentType: "text/html",
        body: `<form method=post action=/order><button>Place order</button></form>`,
      });
    });
    await page.goto("https://app.example/cart");
    expect(
      await ServerBrowserPage.click(page, { selector: "button", timeoutMs: 2_000 }),
    ).toMatchObject({ pending: true });
    answer.resolve();
    await page.waitForURL("https://app.example/order");
    expect(posts).toEqual(["https://app.example/order"]);
    expect(await ServerBrowserPage.click(page, { selector: "form" })).toMatchObject({
      pending: false,
    });
  });

  it("says that no click was sent to a target something else covers", async () => {
    await page.setContent(`<button onclick="document.title = 'clicked'">Save</button>
      <p style="position: fixed; inset: 0; margin: 0">click action done</p>`);
    const failure = await ServerBrowserPage.click(page, {
      selector: "button",
      timeoutMs: 1_500,
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      tag: "PreviewAutomationTimeoutError",
      message: expect.stringMatching(
        /^No click was sent\. .*another element intercepts pointer events\.$/,
      ),
    });
    expect(await page.title()).toBe("");
  });

  it.each([
    "getByRole('button', { name: 'Save' })",
    "button:contains('Save\\nas')",
    "#1st",
    "//button[",
    "role=button[title='Save']",
    "text=/Save(/",
  ])("tells a target it cannot read from one that is missing: %s", async (locator) => {
    await page.setContent("<button>Save</button>");
    const failure = await ServerBrowserPage.click(page, { locator }).catch((error: unknown) =>
      ServerBrowserPage.toOperationError(error),
    );
    expect(failure).toMatchObject({ tag: "PreviewAutomationInvalidSelectorError" });
  });

  // regression: an ad, chat or payment frame coming or going revoked every ref on the page.
  it("keeps a ref while other frames change, and revokes it when its own page does", async () => {
    await page.route("https://app.example/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().endsWith("/frame")
          ? "<button>Pay</button>"
          : `<h1>Board</h1><button onclick="document.title += 'x'">Save</button>`,
      }),
    );
    await cdp.send("Page.enable");
    ServerBrowserPage.watchPage(page, cdp);
    await page.goto("https://app.example/board");
    const refsOf = async (...names: ReadonlyArray<string>) => {
      const { accessibilityTree } = await ServerBrowserPage.snapshotMetadata({
        page,
        cdp,
        renderScale: 2,
        ...timeline,
      });
      return names.map((name) => {
        const shown = new RegExp(`"${name}".*?\\[ref=(\\S+?)\\]`).exec(String(accessibilityTree));
        return `aria-ref=${shown![1]!}`;
      });
    };
    const refOf = async (name: string) => (await refsOf(name))[0]!;
    const click = (locator: string) =>
      ServerBrowserPage.click(page, { locator }).then(
        () => "sent",
        (error: ServerBrowserPage.ServerBrowserOperationError) => error.detail,
      );
    const stale = { staleRef: true };
    const addFrame = async () => {
      await page.evaluate(`{
        const frame = document.createElement("iframe");
        frame.src = "/frame";
        document.body.append(frame);
      }`);
      await page.frameLocator("iframe").last().getByRole("button").waitFor();
    };

    const save = await refOf("Save");
    await addFrame();
    expect(await click(save)).toBe("sent");
    await page.evaluate("history.pushState({ item: 2 }, '')");
    expect(await click(save)).toEqual(stale);

    // A frame's own refs still end with any frame change, and the page's do not.
    const [pay, saveAgain] = (await refsOf("Pay", "Save")) as [string, string];
    expect(await click(pay)).toBe("sent");
    await addFrame();
    expect(await click(pay)).toEqual(stale);
    await page.evaluate("document.querySelector('iframe').remove()");
    expect(await click(saveAgain)).toBe("sent");
    expect(await page.title()).toBe("xx");

    // The same controls at another address can stand for another record.
    await page.evaluate("history.pushState({}, '', '/board?item=2')");
    await page.waitForURL("**/board?item=2");
    expect(await click(saveAgain)).toEqual(stale);
    const reloaded = await refOf("Save");
    await page.reload();
    expect(await click(reloaded)).toEqual(stale);
    // One the page took out is stale too: no wait brings it back.
    const removed = await refOf("Save");
    await page.evaluate("document.querySelector('button').remove()");
    expect(await click(removed)).toEqual(stale);
  });

  it("keeps a slow script running and gives its result to a later wait", async () => {
    await page.setContent("<title>Ready</title>");
    // The page's own clock runs the script, so its delay is real; the wait outlasts the limit.
    const pending = await ServerBrowserPage.evaluate(
      page,
      cdp,
      { expression: "new Promise((resolve) => setTimeout(() => resolve(document.title), 900))" },
      600,
    ).catch((error: unknown) => error);
    expect(pending).toMatchObject({ tag: "PreviewAutomationTimeoutError" });
    const { reason } = (pending as ServerBrowserPage.ServerBrowserOperationError).detail as {
      readonly reason: string;
    };
    const jobId = /jobId: "([^"]+)"/.exec(reason)?.[1];
    expect(jobId).toBeDefined();

    expect(await ServerBrowserPage.evaluate(page, cdp, { jobId: jobId! }, 5_000)).toBe("Ready");
    // The result is given once.
    await expect(
      ServerBrowserPage.evaluate(page, cdp, { jobId: jobId! }, 1_000),
    ).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
  });

  it("keeps a waiting script running when almost no time was left for it", async () => {
    // What a call queued behind another is left with.
    const pending = await ServerBrowserPage.evaluate(
      page,
      cdp,
      { expression: "new Promise((resolve) => setTimeout(() => resolve('done'), 300))" },
      1,
    ).catch((error: unknown) => error);
    const { reason } = (pending as ServerBrowserPage.ServerBrowserOperationError).detail as {
      readonly reason: string;
    };
    const jobId = /jobId: "([^"]+)"/.exec(reason)?.[1];
    expect(jobId, reason).toBeDefined();
    expect(await ServerBrowserPage.evaluate(page, cdp, { jobId: jobId! }, 5_000)).toBe("done");
  });

  it("stops a script that keeps the page busy, and the page answers again", async () => {
    await expect(
      ServerBrowserPage.evaluate(page, cdp, { expression: "for (;;) {}" }, 1_000),
    ).rejects.toMatchObject({
      tag: "PreviewAutomationTimeoutError",
      detail: { reason: expect.stringContaining("was stopped") },
    });
    expect(await ServerBrowserPage.evaluate(page, cdp, { expression: "1 + 1" }, 5_000)).toBe(2);
  });

  it("returns a result larger than a tool answer whole", async () => {
    const value = await ServerBrowserPage.evaluate(
      page,
      cdp,
      { expression: "'x'.repeat(200_000)" },
      5_000,
    );
    expect(value).toHaveLength(200_000);
  });
});

describe("input in real Chromium", () => {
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
});

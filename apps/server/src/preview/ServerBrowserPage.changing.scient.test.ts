// oxlint-disable effecttsgo/global-timers -- These pages change while a real browser reads them, outside the Effect runtime.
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
const ORIGIN = "http://page.test";

/** Snapshots of pages that load slowly, change while they are read, or have no body to read. */
describe("a snapshot of a page that is not settled", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;
  let bodies: Record<string, { readonly body: string; readonly contentType?: string }>;

  beforeAll(async () => {
    // Frames of another site run in their own process, as in the desktop app and Chrome.
    browser = await chromium.launch({ headless: true, args: ["--site-per-process"] });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    bodies = {};
    context = await browser.newContext();
    await context.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      const found = bodies[pathname];
      // Anything else is a server that never answers.
      if (found) await route.fulfill({ contentType: "text/html", ...found });
    });
    page = await context.newPage();
    cdp = await context.newCDPSession(page);
  });
  afterEach(async () => {
    await context.close();
  });

  const read = () => ServerBrowserPage.snapshotMetadata({ page, cdp, renderScale: 1, ...timeline });
  const show = async (body: string, contentType = "text/html") => {
    bodies["/"] = { body, contentType };
    await page.goto(`${ORIGIN}/`, { waitUntil: "commit" });
  };
  /** Runs `change` after each pass has read the page's hidden values and before its tree. */
  const duringEachRead = (change: (pass: number) => Promise<unknown>) => {
    const ariaSnapshot = page.ariaSnapshot.bind(page);
    let passes = 0;
    page.ariaSnapshot = async (options) => {
      await change(++passes);
      return ariaSnapshot(options);
    };
    return () => passes;
  };
  const addFrame = (html: string, style: string) =>
    page.evaluate(
      `new Promise((done) => {
        const frame = document.createElement("iframe");
        frame.style = ${JSON.stringify(style)};
        frame.onload = done;
        frame.srcdoc = ${JSON.stringify(html)};
        document.body.append(frame);
      })`,
    );

  it("says a page still waiting for its first content is loading, instead of timing out", async () => {
    await show(
      `<title>Dashboard</title><script src="/never.js"></script><body><button>Go</button></body>`,
    );
    expect(await read()).toMatchObject({
      url: `${ORIGIN}/`,
      title: "Dashboard",
      loading: true,
      visibleText: "",
      accessibilityTree: "",
    });
  });

  it("still waits a moment for content that is about to arrive", async () => {
    await show(`<script src="/soon.js"></script><body><button>Go</button></body>`);
    setTimeout(() => void page.evaluate("document.write('<button>Go</button>')"), 800);
    expect((await read()).accessibilityTree).toContain('button "Go"');
  });

  it("reads a document that never has a body, such as an SVG image", async () => {
    await show(
      `<svg xmlns="http://www.w3.org/2000/svg"><text y="20">Figure 1</text></svg>`,
      "image/svg+xml",
    );
    await page.waitForLoadState();
    expect(await read()).toMatchObject({ visibleText: "Figure 1", accessibilityTree: "" });
  });

  it("keeps time to read the page again beside a frame that never loads", async () => {
    await show(`<button>Go</button><iframe src="/never"></iframe>`);
    await page.getByRole("button").waitFor();
    // The page changes once, while the first pass still waits for the frame.
    setTimeout(() => void page.evaluate("history.replaceState(null, '', '/inbox')"), 1_500);
    // The second pass has no frame to wait for, but needs time left.
    const passes = duringEachRead(async (pass) => {
      if (pass === 2) await page.evaluate("document.querySelector('iframe').remove()");
    });
    const { url, accessibilityTree } = await read();
    expect(url).toBe(`${ORIGIN}/inbox`);
    expect(accessibilityTree).toContain('button "Go"');
    expect(passes()).toBe(2);
  });

  it("is not disturbed by frames the page does not show", async () => {
    await show(`<button>Go</button>`);
    await page.waitForLoadState();
    const passes = duringEachRead(async () => {
      await addFrame("<p>sync</p>", "display: none");
      await page.evaluate("document.querySelector('iframe').remove()");
      await addFrame("<p>pixel</p>", "display: none");
    });
    const { accessibilityTree } = await read();
    expect(passes()).toBe(1);
    const ref = /button "Go" \[ref=([^\]]+)\]/.exec(String(accessibilityTree))?.[1];
    await page.evaluate(
      "document.querySelector('button').onclick = () => (document.title = 'hit')",
    );
    await ServerBrowserPage.click(page, { locator: `aria-ref=${ref}` });
    expect(await page.title()).toBe("hit");
  });

  it("takes a screenshot while frames come and go", async () => {
    await show(`<button>Go</button>`);
    await page.waitForLoadState();
    const send = cdp.send.bind(cdp) as (method: string, params?: unknown) => Promise<unknown>;
    cdp.send = (async (method: string, params?: unknown) => {
      if (method === "Page.captureScreenshot") {
        await addFrame("<p>ad</p>", "display: none");
        await page.evaluate("document.querySelector('iframe').remove()");
      }
      return send(method, params);
    }) as typeof cdp.send;
    const { screenshot } = await ServerBrowserPage.snapshotPixels({
      page,
      cdp,
      renderScale: 1,
      ...timeline,
    });
    expect(screenshot.width).toBe(1280);
  });

  it("reads again when a frame it shows changed, and never shows a hidden value from it", async () => {
    const secret = "hunter2-in-a-frame";
    bodies["/form"] = { body: `<input type="password" value="${secret}"><p>Sign in</p>` };
    await show(`<button>Go</button>`);
    await page.waitForLoadState();
    await addFrame("<p>Welcome</p>", "");
    const passes = duringEachRead(async (pass) => {
      // First an existing frame moves to a form, then a new frame with one arrives.
      if (pass === 1)
        await page.evaluate(
          `new Promise((done) => {
            const frame = document.querySelector("iframe");
            frame.onload = done;
            frame.removeAttribute("srcdoc");
            frame.src = "/form";
          })`,
        );
      if (pass === 2) await addFrame(bodies["/form"]!.body, "");
    });
    const { accessibilityTree, visibleText } = await read();
    expect(passes()).toBe(3);
    expect(String(accessibilityTree).match(/Sign in/g)).toHaveLength(2);
    expect(`${String(accessibilityTree)}${visibleText}`).not.toContain(secret);
  });

  it("shows nothing of a named frame that stopped answering after its content was read", async () => {
    const secret = "hunter2-across-sites";
    bodies["/login"] = { body: `<p>Sign in</p><input type="password" value="${secret}">` };
    await show(`<button>Go</button><iframe title="Log in" src="http://login.test/login"></iframe>`);
    await page.waitForLoadState();
    const ariaSnapshot = page.ariaSnapshot.bind(page);
    const trees: Array<string> = [];
    page.ariaSnapshot = async (options) => {
      const tree = await ariaSnapshot(options);
      trees.push(tree);
      if (trees.length === 1)
        void page
          .frames()[1]!
          .evaluate("for (;;);")
          .catch(() => {});
      return tree;
    };
    const { accessibilityTree } = await read();
    // The first tree held the frame's form, which could not be checked again.
    expect(trees[0]).toContain("Sign in");
    expect(trees).toHaveLength(2);
    expect(accessibilityTree).toContain('button "Go"');
    expect(accessibilityTree).not.toContain("Sign in");
    expect(accessibilityTree).not.toContain(secret);
  });

  it("rechecks the refs after a child navigates during a focused read", async () => {
    await show('<button autofocus onclick="document.title=123">Active</button><iframe></iframe>');
    await page.locator("button").focus();
    const evaluate = page.evaluate.bind(page);
    let changed = false;
    page.evaluate = (async (fn: string, arg: string) => {
      if (!changed && arg === "missing text") {
        changed = true;
        await page.frames()[1]!.goto("about:blank#updated");
      }
      return evaluate(fn, arg);
    }) as Page["evaluate"];
    const result = await ServerBrowserPage.snapshotMetadata({
      page,
      cdp,
      renderScale: 1,
      query: "missing text",
      ...timeline,
    });
    expect(changed).toBe(true);
    const ref = /button "Active".*?\[ref=([^\]]+)\]/.exec(String(result.accessibilityTree))?.[1];
    expect(ref).toBeDefined();
    await ServerBrowserPage.click(page, { locator: "aria-ref=" + ref });
    expect(await page.title()).toBe("123");
  });

  it("reads the page a chain of redirects ends on", async () => {
    for (const step of [0, 1, 2, 3]) bodies[`/step${step}`] = { body: `<h1>Step ${step}</h1>` };
    await show("<h1>Start</h1>");
    await page.waitForLoadState();
    const passes = duringEachRead(async (pass) => {
      if (pass <= 3) await page.goto(`${ORIGIN}/step${pass}`);
    });
    const { url, accessibilityTree } = await read();
    expect(passes()).toBe(4);
    expect(url).toBe(`${ORIGIN}/step3`);
    expect(accessibilityTree).toContain('heading "Step 3"');
  });

  it("reads again after a takeover revoked the refs it was giving out", async () => {
    await show(`<button>Go</button>`);
    await page.waitForLoadState();
    const passes = duringEachRead(async (pass) => {
      if (pass === 1) ServerBrowserPage.invalidateRefs(page);
    });
    await read();
    expect(passes()).toBe(2);
  });

  it("hands back a dialog that opens while the page is read", async () => {
    await show(`<button>Go</button>`);
    await page.waitForLoadState();
    duringEachRead(async () => {
      void page.evaluate("alert('Session expired')").catch(() => {});
      await page.waitForEvent("dialog");
    });
    // Listening keeps Playwright from dismissing it.
    page.on("dialog", () => {});
    await expect(read()).rejects.toMatchObject({
      _tag: "BrowserControlInterrupted",
      reason: "dialogPending",
    });
  });
});

it("a cancelled waiter leaves a settled job for the next caller", async () => {
  vi.useFakeTimers();
  try {
    const page = { once: () => {}, off: () => {} } as unknown as Page;
    const pending = Promise.withResolvers<unknown>();
    const cdp = {
      send: async (_: string, params: { expression: string }) =>
        params.expression === "0" ? { result: { value: 0 } } : pending.promise,
    } as unknown as CDPSession;
    const started = ServerBrowserPage.evaluate(page, cdp, { expression: "work()" }, 1_000).catch(
      (cause: Error) => cause.message,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const jobId = /jobId: "([^"]+)"/.exec(String(await started))?.[1];
    if (!jobId) throw new Error("Missing job");
    pending.resolve({ result: { type: "string", value: "done" } });
    await vi.advanceTimersByTimeAsync(0);
    const controller = new AbortController();
    const waiting = ServerBrowserPage.evaluate(
      page,
      cdp,
      { jobId },
      1_000,
      undefined,
      controller.signal,
    );
    queueMicrotask(() => controller.abort());
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(await ServerBrowserPage.evaluate(page, cdp, { jobId }, 1_000)).toBe("done");
  } finally {
    vi.useRealTimers();
  }
});

it("a fragment commit cannot answer an interrupted document navigation", async () => {
  const url = ORIGIN + "/report";
  const frame = { url: () => url + "#earlier" };
  const request = {
    isNavigationRequest: () => true,
    frame: () => frame,
    url: () => url,
    failure: () => ({ errorText: "net::ERR_ABORTED" }),
  };
  const listeners = new Map<string, (arg: unknown) => void>();
  const interrupted = new Error("is interrupted by another navigation");
  const page = {
    on: (event: string, fn: (arg: unknown) => void) => listeners.set(event, fn),
    off: (event: string) => listeners.delete(event),
    mainFrame: () => frame,
    waitForNavigation: async () => null,
    goto: async () => {
      listeners.get("request")?.(request);
      listeners.get("framenavigated")?.(frame);
      listeners.get("requestfailed")?.(request);
      throw interrupted;
    },
  } as unknown as Page;
  await expect(ServerBrowserPage.goTo(page, url, 500)).rejects.toBe(interrupted);
  expect(listeners.size).toBe(0);
});

it.each(["commit", "timeout"] as const)(
  "waits for its own response after another matching commit (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    try {
      const url = ORIGIN + "/report";
      const frame = { url: () => url };
      const request = {
        isNavigationRequest: () => true,
        frame: () => frame,
        url: () => url,
        failure: () => null,
      };
      const listeners = new Map<string, (arg: unknown) => void>();
      const own = Promise.withResolvers<unknown>();
      const wait = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ request: () => ({}) })
        .mockReturnValue(own.promise);
      const page = {
        on: (event: string, fn: (arg: unknown) => void) => listeners.set(event, fn),
        off: (event: string) => listeners.delete(event),
        mainFrame: () => frame,
        waitForNavigation: wait,
        goto: async () => {
          listeners.get("request")?.(request);
          throw new Error("is interrupted by another navigation");
        },
      } as unknown as Page;
      const result = ServerBrowserPage.goTo(page, url, 500).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(100);
      if (outcome === "commit") own.resolve({ request: () => request });
      await vi.advanceTimersByTimeAsync(400);
      if (outcome === "commit") expect(await result).toBeUndefined();
      else expect(await result).toMatchObject({ name: "TimeoutError" });
      expect(wait).toHaveBeenCalledTimes(3);
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("calls a page that never stops navigating changed, in time for its caller", async () => {
  vi.useFakeTimers();
  try {
    const frame = {};
    const page = {
      mainFrame: () => frame,
      frames: () => [frame],
      on: () => {},
    } as unknown as Page;
    const cdp = {
      send: async (method: string) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        throw new Error(
          `cdpSession.send: Protocol error (${method}): Cannot find context with specified id`,
        );
      },
    } as unknown as CDPSession;
    let failure: unknown;
    void ServerBrowserPage.snapshotMetadata({
      page,
      cdp,
      renderScale: "display",
      ...timeline,
    }).catch((cause: unknown) => (failure = cause));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failure).toMatchObject({
      tag: "PreviewAutomationExecutionError",
      detail: { failureClass: "snapshot_page_changed" },
    });
  } finally {
    vi.useRealTimers();
  }
});

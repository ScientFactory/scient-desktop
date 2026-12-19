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

  it("keeps a slow script running and gives its result to a later wait", async () => {
    await page.setContent("<title>Ready</title>");
    // The page's own clock runs the script, so its delay is real; the wait outlasts the limit.
    const pending = await ServerBrowserPage.evaluate(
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

    expect(await ServerBrowserPage.evaluate(cdp, { jobId: jobId! }, 5_000)).toBe("Ready");
    // The result is given once.
    await expect(ServerBrowserPage.evaluate(cdp, { jobId: jobId! }, 1_000)).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
  });

  it("stops a script that keeps the page busy, and the page answers again", async () => {
    await expect(
      ServerBrowserPage.evaluate(cdp, { expression: "for (;;) {}" }, 1_000),
    ).rejects.toMatchObject({
      tag: "PreviewAutomationTimeoutError",
      detail: { reason: expect.stringContaining("was stopped") },
    });
    expect(await ServerBrowserPage.evaluate(cdp, { expression: "1 + 1" }, 5_000)).toBe(2);
  });

  it("returns a result larger than a tool answer whole", async () => {
    const value = await ServerBrowserPage.evaluate(
      cdp,
      { expression: "'x'.repeat(200_000)" },
      5_000,
    );
    expect(value).toHaveLength(200_000);
  });
});

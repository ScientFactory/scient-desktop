import { expect, it } from "vite-plus/test";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { BrowserControlInterrupted, SessionControl } from "../../preview/SessionControl.ts";
import { type as typeText } from "../../preview/ServerBrowserPage.ts";
import { BrowserActivity } from "./BrowserActivity.ts";
import { HumanControl } from "./HumanControl.ts";

function tab() {
  let time = 0;
  const control = new SessionControl("owner");
  const human = new HumanControl(control, () => time);
  return {
    control,
    human,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

it("requires a successful fresh snapshot after five idle seconds outside an editor", async () => {
  const { human, advance } = tab();
  const read = () => human.observe(async () => "current");
  human.input({ editable: true });
  advance(5_000);
  await read();
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  human.focus({ editable: false, composing: true });
  advance(5_000);
  await read();
  expect(human.paused).toBe(true);
  human.focus({ composing: false });
  advance(4_999);
  await read();
  expect(human.paused).toBe(true);
  advance(1);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  await expect(
    human.observe(async () => {
      throw new Error("private");
    }),
  ).rejects.toThrow("private");
  expect(human.paused).toBe(true);
  await read();
  expect(human.paused).toBe(false);
  human.input({ pressed: true });
  advance(6_000);
  await read();
  expect(human.paused).toBe(true);
  human.leave();
  human.focus({ editable: true });
  await read();
  expect(human.paused).toBe(false);
});

it("resumes after 15 seconds in a focused editor, restarting on every edit and holding composition", async () => {
  const { human, advance } = tab();
  const read = () => human.observe(async () => "draft");
  human.input({ editable: true });
  advance(14_999);
  expect(human.ready).toBe(false);
  human.input({ editable: true });
  advance(14_999);
  expect(human.ready).toBe(false);
  human.input({ composing: true });
  advance(30_000);
  expect(human.ready).toBe(false);
  human.focus({ composing: false });
  advance(14_999);
  await read();
  expect(human.paused).toBe(true);
  advance(1);
  expect(human.ready).toBe(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  await read();
  human.assertWritable();
});

it("a page change invalidates an old snapshot and cannot undo a real leave or Stop", async () => {
  const { control, human, advance } = tab();
  const read = () => human.observe(async () => "current");
  human.input();
  advance(5_000);
  const pending = read();
  human.documentChanging();
  await pending;
  advance(6_000);
  await read();
  expect(human.paused).toBe(true);
  expect(human.ready).toBe(false);
  human.leave();
  human.documentChanged({ editable: true });
  expect(human.ready).toBe(true);
  await read();
  expect(human.paused).toBe(false);
  human.input();
  human.documentChanging();
  await control.close();
  human.documentChanged();
  advance(5_000);
  await read();
  expect(human.ready).toBe(false);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
});

it("a fresh private sign-in inspection resumes only the sign-in engine", async () => {
  const { human } = tab();
  human.input({ editable: true });
  await human.observe(async () => "sign-in", true);
  expect(() => human.assertWritable(true)).toThrow(BrowserControlInterrupted);
  human.leave();
  await human.observe(async () => "sign-in", true);
  const submit = human.assertWritable(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  human.input();
  expect(submit).toThrow(BrowserControlInterrupted);
  human.leave();
  await human.observe(async () => "current");
  human.assertWritable();
  expect(submit).toThrow(BrowserControlInterrupted);
});

it("a person who is done lets Scient's own work on, never an agent before it looks", async () => {
  const { control, human, advance } = tab();
  human.input();
  human.settle();
  expect(() => human.assertWritable(true)).toThrow(BrowserControlInterrupted);
  advance(5_000);
  await control.take("viewer");
  human.settle();
  await control.release("viewer");
  expect(() => human.assertWritable(true)).toThrow(BrowserControlInterrupted);
  human.settle();
  const close = human.assertWritable(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  human.input();
  expect(close).toThrow(BrowserControlInterrupted);
});

it("a new gesture, explicit takeover or Stop defeats an observation already in flight", async () => {
  const { control, human, advance } = tab();
  const read = () => human.observe(async () => "current");
  human.input();
  advance(5_000);
  const pending = read();
  human.input();
  await pending;
  expect(human.paused).toBe(true);
  human.leave();
  await control.take("viewer");
  await read();
  expect(human.paused).toBe(true);
  await control.release("viewer");
  const final = read();
  await control.close();
  await final;
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
});

it("rejects a resume snapshot overtaken by a new gesture and waits for the next leave", async () => {
  const { human } = tab();
  human.input({ editable: true });
  human.leave();
  const pending = human.resume(async () => "old");
  human.input({ editable: true });
  await expect(pending).rejects.toThrow(BrowserControlInterrupted);
  expect(human.paused).toBe(true);
  human.leave();
  expect(await human.resume(async () => "current")).toBe("current");
});

it("drops queued work and does not type the remaining pieces after intervention", async () => {
  const { human, control } = tab();
  const started = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const typed: string[] = [];
  const typing = { lost: new Promise<void>(() => {}), ready: () => true, stop: () => false };
  const handle = <A>(value: A) => ({
    asElement: () => value,
    evaluate: async <B>(read: (value: A) => B) => read(value),
    evaluateHandle: async () => handle(typing),
    [Symbol.asyncDispose]: async () => {},
  });
  const page = {
    // The focused field is in the page itself, not in a frame.
    mainFrame: (): unknown => page,
    evaluateHandle: async () => handle({ contentFrame: async () => null }),
    frames: () => [{}],
    keyboard: {
      type: async (piece: string) => {
        typed.push(piece);
        started.resolve();
        await next.promise;
      },
      insertText: async (piece: string) => typed.push(piece),
    },
  } as unknown as Page;
  const running = control.agent("owner", async () =>
    typeText(page, { text: "first\nnext" }, human.assertWritable()),
  );
  await started.promise;
  const queued = control.agent("owner", async () => typed.push("stale"));
  human.input();
  next.resolve();
  await Promise.all([
    expect(running).rejects.toThrow(BrowserControlInterrupted),
    expect(queued).rejects.toThrow(BrowserControlInterrupted),
  ]);
  expect(typed).toEqual(["f"]);
});

it("a streamed paste into an already focused field holds through navigation and five idle seconds", async () => {
  const browser = await chromium.launch({ headless: true });
  const stop = new AbortController();
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const { human, advance } = tab();
    await page.goto("data:text/html,<input>");
    await page.locator("input").focus();
    const activity = new BrowserActivity();
    await activity.watch(page, cdp, human, stop.signal, { acceptsInput: () => false });
    await page.keyboard.type("agent");
    expect(human.paused).toBe(false);
    human.input();
    await page.keyboard.insertText("synthetic-paste");
    await page.evaluate("true");
    advance(5_000);
    expect(human.ready).toBe(false);
    await page.keyboard.insertText("again");
    await page.evaluate("true");
    advance(10_000);
    expect(human.ready).toBe(false);
    await page.goto("data:text/html,<p>Done</p>");
    expect(human.ready).toBe(false);
    advance(4_999);
    await human.observe(() => page.title());
    expect(human.paused).toBe(true);
    advance(1);
    expect(human.ready).toBe(true);
    await human.observe(() => page.title());
    expect(human.paused).toBe(false);
  } finally {
    stop.abort();
    await browser.close();
  }
});

it("keeps a multi-step form with the person through submission, autofocus and the next edit", async () => {
  const browser = await chromium.launch({ headless: true });
  const stop = new AbortController();
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const { human, advance } = tab();
    const activity = new BrowserActivity();
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          new URL(route.request().url()).pathname === "/first"
            ? '<form action="/continue"><input><button>Next</button></form>'
            : '<form action="/done"><input autofocus></form><p>Outside the editor</p>',
      }),
    );
    await page.goto("https://example.test/first");
    await activity.watch(page, cdp, human, stop.signal);
    await page.locator("input").press("Enter");
    await page.waitForURL("**/continue*");
    await page.waitForFunction("document.activeElement?.tagName === 'INPUT'");
    await human.observe(() => page.title());
    expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
    advance(6_000);
    await human.observe(() => page.title());
    expect(human.paused).toBe(true);
    await page.keyboard.type("continued");
    await page.locator("p").click();
    advance(4_999);
    await human.observe(() => page.title());
    expect(human.paused).toBe(true);
    advance(1);
    await human.observe(() => page.title());
    expect(human.paused).toBe(false);
  } finally {
    stop.abort();
    await browser.close();
  }
});

it("does not count a drag's drop or a shortcut's cut as a second human press", async () => {
  const browser = await chromium.launch({ headless: true });
  const stop = new AbortController();
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const { human } = tab();
    const activity = new BrowserActivity();
    await page.setContent(`
      <div style="height:100px" draggable="true"
        ondragstart="event.dataTransfer.setData('text/plain','fixture')">Drag</div>
      <input style="width:300px;height:100px"
        ondrop="event.preventDefault(); this.dataset.dropped='yes'"
        oncut="event.preventDefault(); this.dataset.cut='yes'">
    `);
    await activity.watch(page, cdp, human, stop.signal);
    const mouse = async (type: "mousePressed" | "mouseMoved" | "mouseReleased", y: number) => {
      const params = {
        type,
        x: 20,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      } as const;
      await cdp.send("Input.dispatchMouseEvent", {
        ...params,
        ...activity.command("Input.dispatchMouseEvent", params),
      });
    };
    await mouse("mousePressed", 40);
    for (const y of [55, 80, 110, 145, 175]) await mouse("mouseMoved", y);
    await mouse("mouseReleased", 175);
    const input = page.locator("input");
    expect(await input.getAttribute("data-dropped")).toBe("yes");
    expect(human.paused).toBe(false);
    await input.focus();
    const key = { type: "rawKeyDown" as const, key: "x", modifiers: 2, commands: ["cut"] };
    await cdp.send("Input.dispatchKeyEvent", {
      ...key,
      ...activity.command("Input.dispatchKeyEvent", key),
    });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "x", modifiers: 2 });
    expect(await input.getAttribute("data-cut")).toBe("yes");
    expect(human.paused).toBe(false);
  } finally {
    stop.abort();
    await browser.close();
  }
});

/** A page's reports, made by hand: what kind of input, and when the page says it happened. */
const reporting = async () => {
  const { human } = tab();
  const stop = new AbortController();
  const listeners: Array<(event: { name: string; payload: string }) => void> = [];
  const cdp = {
    on: (event: string, run: (typeof listeners)[number]) => {
      if (event === "Runtime.bindingCalled") listeners.push(run);
      return { off: () => {} };
    },
    send: async () => undefined,
  } as unknown as CDPSession;
  const page = { frames: () => [], on: () => {}, off: () => {} } as unknown as Page;
  const activity = new BrowserActivity();
  await activity.watch(page, cdp, human, stop.signal);
  const send = (method: string, type: string, id?: number) =>
    Number(activity.command(method, { type }, id).timestamp) * 1_000;
  return {
    human,
    activity,
    stop: () => stop.abort(),
    key: (id?: number) => send("Input.dispatchKeyEvent", "keyDown", id),
    click: () => send("Input.dispatchMouseEvent", "mousePressed"),
    report: (kind: string, stamp: number) => {
      const payload = JSON.stringify([kind, stamp, true, false]);
      for (const run of listeners) run({ name: "__scientBrowserActivity", payload });
    },
  };
};

// regression: a key whose event came after its release, a millisecond late, read as a person's. The
// agent's password was cut short and the wrong one was sent.
it("takes a late or wrongly dated event for the press it answers, and only that one", async () => {
  const { human, activity, key, click, report, stop } = await reporting();
  const first = key();
  activity.command("Input.dispatchKeyEvent", { type: "keyUp" });
  const second = key();
  report("keydown", first + 1.2);
  report("keydown", second + 40);
  // The page's clock is eight hours behind after the computer slept.
  report("pointerdown", click() - 8 * 3_600_000);
  expect(human.paused).toBe(false);
  // A refused key answers nothing, so the next one is the person's.
  const refused = key(7);
  activity.answered(JSON.stringify({ id: 7, error: { message: "refused" } }));
  report("keydown", refused + 2);
  expect(human.paused).toBe(true);
  stop();
});

it("a person's press while the agent's is on its way still pauses the tab", async () => {
  const { human, key, report, stop } = await reporting();
  const sent = key();
  report("keydown", sent + 5);
  expect(human.paused).toBe(false);
  report("keydown", sent + 6);
  expect(human.paused).toBe(true);
  stop();
});

it("distinguishes individual relay presses from real trusted input in a loaded page and after navigation", async () => {
  const browser = await chromium.launch({ headless: true });
  const stop = new AbortController();
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const { human, advance } = tab();
    const activity = new BrowserActivity();
    const url = "data:text/html,<input autofocus><p>Elsewhere</p>";
    await page.goto(url);
    await activity.watch(page, cdp, human, stop.signal);
    const key = { type: "keyDown", key: "a", code: "KeyA", text: "a" } as const;
    const pressed = { type: "mousePressed", x: 20, y: 10, button: "left", clickCount: 1 } as const;
    await cdp.send("Input.dispatchMouseEvent", {
      ...pressed,
      ...activity.command("Input.dispatchMouseEvent", pressed),
    });
    await cdp.send("Input.dispatchMouseEvent", { ...pressed, type: "mouseReleased" });
    const original = { id: 10, sessionId: "guest", method: "Input.dispatchKeyEvent", params: key };
    const forward = activity.forward(JSON.stringify(original));
    if (!("message" in forward)) throw new Error("The initial key was not forwarded.");
    const recorded = JSON.parse(forward.message);
    expect(recorded).toMatchObject(original);
    expect(recorded.params.timestamp).toBeGreaterThan(0);
    await cdp.send("Input.dispatchKeyEvent", recorded.params);
    await cdp.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
    expect(await page.locator("input").inputValue()).toBe("a");
    expect(human.paused).toBe(false);
    await page.evaluate("document.dispatchEvent(new KeyboardEvent('keydown'))");
    await page.mouse.move(100, 90);
    expect(human.paused).toBe(false);
    await page.keyboard.press("b");
    expect(await page.locator("input").inputValue()).toBe("ab");
    expect(human.paused).toBe(true);
    expect(() => activity.command("Input.dispatchKeyEvent", key)).toThrow(
      BrowserControlInterrupted,
    );
    const blocked = activity.forward(JSON.stringify(original));
    if (!("rejected" in blocked)) throw new Error("An interrupted key was dispatched.");
    expect(JSON.parse(blocked.rejected)).toMatchObject({
      id: 10,
      sessionId: "guest",
      error: { code: -32000 },
    });
    const release = JSON.stringify({ ...original, params: { ...key, type: "keyUp" } });
    expect(activity.forward(release)).toEqual({ message: release });
    advance(6_000);
    expect(human.ready).toBe(false);
    await page.mouse.click(25, 65);
    await page.evaluate("true");
    advance(5_000);
    await human.observe(() => page.title());
    expect(human.paused).toBe(false);
    await page.reload();
    await page.locator("input").click();
    await page.evaluate("true");
    expect(human.paused).toBe(true);
    await page.goto('data:text/html,<iframe srcdoc="<input>"></iframe>');
    await page.frameLocator("iframe").locator("input").click();
    await page.evaluate("true");
    advance(5_000);
    expect(human.ready).toBe(false);
    await page.evaluate("document.querySelector('iframe').remove()");
    await page.evaluate("true");
    advance(5_000);
    expect(human.ready).toBe(true);
  } finally {
    stop.abort();
    await browser.close();
  }
});

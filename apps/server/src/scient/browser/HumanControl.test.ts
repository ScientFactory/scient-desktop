import { expect, it, vi } from "vite-plus/test";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { BrowserControlInterrupted, SessionControl } from "../../preview/SessionControl.ts";
import { type as typeText } from "../../preview/ServerBrowserPage.ts";
import { BrowserActivity, PERSON_SESSION_METHOD } from "./BrowserActivity.ts";
import { typeAndObserve } from "./BrowserActivity.testkit.ts";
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

/** The person keeps using the tab past LONG_USE_MS, with an input every 900 ms. */
const useLong = (human: HumanControl, advance: (ms: number) => void, state = {}) => {
  human.input(state);
  for (let used = 0; used < 10_000; used += 900) {
    advance(900);
    human.input(state);
  }
};

it("ends a short use once the person pauses, and asks for a look only after a long one", async () => {
  const { human, advance } = tab();
  const read = () => human.observe(async () => "current");
  human.input();
  expect(human.busy).toBe(true);
  // The agent's step waits where it sends input; nothing is refused meanwhile.
  human.assertWritable();
  advance(999);
  expect(human.busy).toBe(true);
  advance(1);
  expect(human.paused).toBe(false);
  human.assertWritable();
  // A person pauses between words longer than between clicks.
  human.input({ editable: true });
  advance(2_999);
  expect(human.busy).toBe(true);
  advance(1);
  expect(human.busy).toBe(false);
  // A held button keeps the tab theirs however long it lasts.
  human.input({ editable: false, pressed: true });
  advance(11_000);
  expect(human.busy).toBe(true);
  human.focus({ pressed: false });
  advance(1_000);
  // Holding it that long was a long use.
  expect(human.ready).toBe(true);
  expect(() => human.assertWritable()).toThrow("The person used this tab for 11 seconds");
  await read();
  expect(human.paused).toBe(false);

  useLong(human, advance);
  advance(999);
  expect(human.ready).toBe(false);
  advance(1);
  expect(human.ready).toBe(true);
  expect(() => human.assertWritable()).toThrow("The person used this tab for 11 seconds");
  await expect(
    human.observe(async () => {
      throw new Error("private");
    }),
  ).rejects.toThrow("private");
  expect(human.paused).toBe(true);
  await read();
  expect(human.paused).toBe(false);
  human.assertWritable();
});

it("holds an editor use through composition, which then counts toward a long use", async () => {
  const { human, advance } = tab();
  human.input({ editable: true });
  advance(2_999);
  human.input({ editable: true });
  advance(2_999);
  expect(human.busy).toBe(true);
  human.input({ composing: true });
  advance(30_000);
  expect(human.busy).toBe(true);
  human.focus({ composing: false });
  advance(2_999);
  await human.observe(async () => "draft");
  expect(human.paused).toBe(true);
  advance(1);
  expect(human.ready).toBe(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  await human.observe(async () => "draft");
  human.assertWritable();
});

it("a page the person changed needs a look however short the use, and Stop still wins", async () => {
  const { control, human, advance } = tab();
  const read = () => human.observe(async () => "current");
  human.input();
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
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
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
  const { human, advance } = tab();
  useLong(human, advance, { editable: true });
  await human.observe(async () => "sign-in", true);
  expect(human.paused).toBe(true);
  human.leave();
  await human.observe(async () => "sign-in", true);
  human.assertWritable(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
  await human.observe(async () => "current");
  human.assertWritable();
});

it("a person who is done lets Scient's own work on, never an agent before it looks", async () => {
  const { control, human, advance } = tab();
  useLong(human, advance);
  human.settle();
  advance(1_000);
  await control.take("viewer");
  human.settle();
  expect(() => human.assertWritable(true)).toThrow("A human controls this tab.");
  await control.release("viewer");
  human.settle();
  human.assertWritable(true);
  expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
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
  const { human, advance } = tab();
  useLong(human, advance, { editable: true });
  human.leave();
  const pending = human.resume(async () => "old");
  human.input({ editable: true });
  await expect(pending).rejects.toThrow(BrowserControlInterrupted);
  expect(human.paused).toBe(true);
  human.leave();
  expect(await human.resume(async () => "current")).toBe("current");
});

it("stops typing the remaining pieces once the person has used the tab long", async () => {
  const { human, control, advance } = tab();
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
  const queued = control.agent("owner", async () => {
    human.assertWritable();
    typed.push("stale");
  });
  useLong(human, advance);
  advance(1_000);
  next.resolve();
  await Promise.all([
    expect(running).rejects.toThrow(BrowserControlInterrupted),
    expect(queued).rejects.toThrow(BrowserControlInterrupted),
  ]);
  expect(typed).toEqual(["f"]);
});

/** A page's agent dispatches, by hand: the clock and its timers move together. */
const holding = async () => {
  vi.useFakeTimers();
  const { human, control, advance } = tab();
  const activity = new BrowserActivity();
  const stop = new AbortController();
  const cdp = {
    on: () => ({ off: () => {} }),
    send: async () => undefined,
  } as unknown as CDPSession;
  const page = { frames: () => [], on: () => {}, off: () => {} } as unknown as Page;
  let action = {};
  await activity.watch(page, cdp, human, stop.signal, { action: () => action });
  const key = (id: number, type = "keyDown") =>
    activity.forward(JSON.stringify({ id, method: "Input.dispatchKeyEvent", params: { type } }));
  return {
    human,
    control,
    key,
    nextAction: () => {
      action = {};
    },
    wait: async (ms: number) => {
      advance(ms);
      await vi.advanceTimersByTimeAsync(ms);
    },
    stop: () => {
      stop.abort();
      vi.useRealTimers();
    },
  };
};

it("holds the agent's input while the person acts and sends it in order once they pause", async () => {
  const page = await holding();
  try {
    page.human.input({ editable: true });
    const sent: number[] = [];
    const first = page.key(1).then((next) => sent.push(1) && next);
    const second = page.key(2).then((next) => sent.push(2) && next);
    await page.wait(2_000);
    expect(sent).toEqual([]);
    // Each of their edits keeps the tab theirs a little longer.
    page.human.typing({ editable: true });
    await page.wait(2_900);
    expect(sent).toEqual([]);
    await page.wait(200);
    expect(await first).toMatchObject({ message: expect.stringContaining('"id":1') });
    expect(await second).toMatchObject({ message: expect.stringContaining('"id":2') });
    expect(sent).toEqual([1, 2]);
    // A release finishes a press already sent, so it is never held apart from it.
    page.human.input();
    expect(await page.key(3, "keyUp")).toMatchObject({ message: expect.any(String) });
  } finally {
    page.stop();
  }
});

it("tells the desktop the agent action's deadline, and never holds the person's own view", async () => {
  const { human } = tab();
  const activity = new BrowserActivity();
  const stop = new AbortController();
  const cdp = {
    on: () => ({ off: () => {} }),
    send: async () => undefined,
  } as unknown as CDPSession;
  const page = { frames: () => [], on: () => {}, off: () => {} } as unknown as Page;
  await activity.watch(page, cdp, human, stop.signal, { deadline: () => 1_234 });
  try {
    const frame = (id: number, sessionId: string, method: string, params = {}) =>
      activity.forward(JSON.stringify({ id, sessionId, method, params }));
    const agent = await frame(1, "page", "Input.dispatchKeyEvent", { type: "keyDown" });
    if (!("message" in agent)) throw new Error("The agent's key was not sent.");
    expect(JSON.parse(agent.message).params).toMatchObject({ scientDeadline: 1_234 });
    const navigation = await frame(2, "page", "Page.navigate", { url: "https://example.test/" });
    if (!("message" in navigation)) throw new Error("The agent's navigation was not sent.");
    expect(JSON.parse(navigation.message).params).not.toHaveProperty("scientDeadline");

    expect(await frame(3, "viewer", PERSON_SESSION_METHOD)).toEqual({
      reply: JSON.stringify({ id: 3, sessionId: "viewer", result: {} }),
    });
    // The person's press marks them busy before it reaches the relay; it is not held for them.
    human.input({ pressed: true });
    const press = JSON.stringify({
      id: 4,
      sessionId: "viewer",
      method: "Input.dispatchMouseEvent",
      params: { type: "mousePressed", x: 1, y: 1 },
    });
    expect(await activity.forward(press)).toEqual({ message: press });
  } finally {
    stop.abort();
  }
});

it("marks the agent's page scripts as acting only while an action that can change the page runs", async () => {
  const { human } = tab();
  const activity = new BrowserActivity();
  const stop = new AbortController();
  const cdp = {
    on: () => ({ off: () => {} }),
    send: async () => undefined,
  } as unknown as CDPSession;
  const page = { frames: () => [], on: () => {}, off: () => {} } as unknown as Page;
  let acting = false;
  await activity.watch(page, cdp, human, stop.signal, { acts: () => acting });
  try {
    const script = async (id: number, sessionId: string, method = "Runtime.evaluate") => {
      const sent = await activity.forward(
        JSON.stringify({ id, sessionId, method, params: { expression: "1" } }),
      );
      if (!("message" in sent)) throw new Error("The script was not sent.");
      return JSON.parse(sent.message).params as Record<string, unknown>;
    };
    // Playwright reads the page all the time; a read never claims the person's download.
    expect(await script(1, "page")).not.toHaveProperty("scientActs");
    acting = true;
    expect(await script(2, "page")).toMatchObject({ scientActs: true });
    expect(await script(3, "page", "Runtime.callFunctionOn")).toMatchObject({ scientActs: true });
    // The person's own view is never the agent's, even during an action.
    await activity.forward(
      JSON.stringify({ id: 4, sessionId: "viewer", method: PERSON_SESSION_METHOD }),
    );
    expect(await script(5, "viewer")).not.toHaveProperty("scientActs");
  } finally {
    stop.abort();
  }
});

it("refuses held input after a long use, and drops it once its action has ended", async () => {
  const page = await holding();
  try {
    page.human.input();
    const held = page.key(1);
    for (let used = 0; used < 10_000; used += 500) {
      await page.wait(500);
      page.human.input();
    }
    const refused = await held;
    if (!("rejected" in refused)) throw new Error("Input held through a long use was sent.");
    expect(JSON.parse(refused.rejected)).toMatchObject({
      id: 1,
      error: { message: expect.stringContaining("The person used this tab for 10 seconds") },
    });

    await page.wait(1_000);
    await page.human.observe(async () => "current");
    page.human.input();
    const stale = page.key(2);
    page.nextAction();
    await page.wait(1_000);
    const dropped = await stale;
    if (!("rejected" in dropped)) throw new Error("Input outlived its action and was sent.");
    expect(JSON.parse(dropped.rejected).error.message).toContain("action ended");
  } finally {
    page.stop();
  }
});

it("a streamed paste into an already focused field holds through navigation, which needs a look", async () => {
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
    advance(2_000);
    expect(human.busy).toBe(true);
    await page.keyboard.insertText("again");
    await page.evaluate("true");
    advance(2_500);
    expect(human.busy).toBe(true);
    await page.goto("data:text/html,<p>Done</p>");
    expect(human.ready).toBe(false);
    advance(999);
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
    expect(human.busy).toBe(true);
    // The autofocused field holds the use as an editor.
    advance(2_999);
    expect(human.busy).toBe(true);
    advance(1);
    // The person submitted a page, so the agent looks before acting.
    expect(() => human.assertWritable()).toThrow(BrowserControlInterrupted);
    await page.keyboard.type("continued");
    await page.locator("p").click();
    advance(999);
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
    const forward = await activity.forward(JSON.stringify(original));
    if (!("message" in forward)) throw new Error("The initial key was not forwarded.");
    const recorded = JSON.parse(forward.message);
    expect(recorded).toMatchObject(original);
    expect(recorded.params.timestamp).toBeGreaterThan(0);
    await typeAndObserve(cdp, () => cdp.send("Input.dispatchKeyEvent", recorded.params));
    await cdp.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
    expect(await page.locator("input").inputValue()).toBe("a");
    expect(human.paused).toBe(false);
    await page.evaluate("document.dispatchEvent(new KeyboardEvent('keydown'))");
    await page.mouse.move(100, 90);
    expect(human.paused).toBe(false);
    await typeAndObserve(cdp, () => page.keyboard.press("b"));
    expect(await page.locator("input").inputValue()).toBe("ab");
    expect(human.paused).toBe(true);
    // The agent's next key waits for the person to pause, then goes.
    const held = activity.forward(JSON.stringify(original));
    advance(3_000);
    const released = await held;
    if (!("message" in released)) throw new Error("The held key was not sent.");
    await typeAndObserve(cdp, () =>
      cdp.send("Input.dispatchKeyEvent", JSON.parse(released.message).params),
    );
    await cdp.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
    expect(await page.locator("input").inputValue()).toBe("aba");
    // After a long use it is refused instead, and the agent looks first.
    for (let used = 0; used <= 10_000; used += 900) {
      await typeAndObserve(cdp, () => page.keyboard.press("c"));
      advance(900);
    }
    const blocked = await activity.forward(JSON.stringify(original));
    if (!("rejected" in blocked)) throw new Error("A key held through a long use was dispatched.");
    expect(JSON.parse(blocked.rejected)).toMatchObject({
      id: 10,
      sessionId: "guest",
      error: { code: -32000 },
    });
    const release = JSON.stringify({ ...original, params: { ...key, type: "keyUp" } });
    expect(await activity.forward(release)).toEqual({ message: release });
    advance(3_000);
    expect(human.ready).toBe(true);
    await human.observe(() => page.title());
    expect(human.paused).toBe(false);
    await page.reload();
    await page.locator("input").click();
    await page.evaluate("true");
    expect(human.paused).toBe(true);
    await page.goto('data:text/html,<iframe srcdoc="<input>"></iframe>');
    await page.frameLocator("iframe").locator("input").click();
    await page.evaluate("true");
    advance(1_000);
    expect(human.busy).toBe(true);
    // A focused frame removed from the page no longer holds the editor's longer pause.
    await page.evaluate("document.querySelector('iframe').remove()");
    await page.evaluate("true");
    advance(1_000);
    expect(human.busy).toBe(false);
  } finally {
    stop.abort();
    await browser.close();
  }
});

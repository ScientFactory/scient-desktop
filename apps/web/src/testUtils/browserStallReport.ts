import type { PlaywrightBrowserProvider } from "vite-plus/test/browser-playwright";

type Page = ReturnType<PlaywrightBrowserProvider["getPage"]>;
type Frame = ReturnType<Page["mainFrame"]>;
type CallFrame = {
  readonly callFrameId: string;
  readonly functionName: string;
  readonly location: { readonly scriptId: string; readonly lineNumber: number };
};

/** Tests stop at 30 s, so a page on one step for longer than this is not stopping by itself. */
const STALLED_MS = 90_000;
/** A finished page idles while other files run. Past this, its result may not have arrived. */
const IDLE_MS = 180_000;
const CHECK_MS = 15_000;
const ANSWER_MS = 10_000;
const STACK_FRAMES = 15;

/** What the page runs, as test/scientBrowserSetup.ts keeps it in the test's frame. */
const READ_STEP = "globalThis.__scientTestStep ?? ''";
/** How the setup file starts the step of a page whose file has run its last hook. */
const FINISHED = "finished ";

/** When any page last moved on. */
let lastProgress = Date.now();

const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> => {
  const timeout = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => timeout.resolve(undefined), ms);
  return Promise.race([promise.catch(() => undefined), timeout.promise]).finally(() =>
    clearTimeout(timer),
  );
};

/** The source file and line, without the server's address or query. */
export const sourcePlace = (url: string, line: number) => {
  const path = url.replace(/^https?:\/\/[^/]+/u, "").replace(/[?#].*$/u, "");
  return `${path === "" ? "(no file)" : path}:${line + 1}`;
};

/** The step a frame names, or the file it loads: Vitest puts that in the frame's own address. */
export const frameStep = (named: string, url: string) => {
  if (named !== "") return named;
  const file = URL.parse(url)?.searchParams.get("iframeId");
  return file ? `loading ${file}` : "";
};

/**
 * Names the step a page is stuck in, once per step, on the job's log. A page whose thread never
 * returns stops Vitest's own limits too, and a job that is then cancelled keeps no report.
 */
export async function watchForStall(
  page: Page,
  session: number,
  report: (message: string) => void,
): Promise<() => void> {
  const cdp = await page.context().newCDPSession(page);
  // A page in an endless loop still accepts a pause, but only from a debugger attached before it.
  const scripts = new Map<string, string>();
  cdp.on("Debugger.scriptParsed", ({ scriptId, url }) => scripts.set(scriptId, url));
  await cdp.send("Debugger.enable");
  let step = "";
  let since = Date.now();
  let reported = false;
  let checking = false;

  const stuckStack = async () => {
    const paused = Promise.withResolvers<readonly CallFrame[]>();
    cdp.once("Debugger.paused", ({ callFrames }) => paused.resolve(callFrames));
    await within(cdp.send("Debugger.pause"), ANSWER_MS);
    const frames = await within(paused.promise, ANSWER_MS);
    const top = frames?.[0];
    const named =
      top &&
      (await within(
        cdp.send("Debugger.evaluateOnCallFrame", {
          callFrameId: top.callFrameId,
          expression: READ_STEP,
          returnByValue: true,
        }),
        ANSWER_MS,
      ));
    void cdp.send("Debugger.resume").catch(() => undefined);
    return { frames, step: String(named?.result.value ?? "") };
  };

  const check = async () => {
    const frames: readonly Frame[] = page.frames();
    const answers = await within(
      Promise.all(
        frames.map((frame) =>
          frame.evaluate(READ_STEP).then(
            (named) => frameStep(String(named), frame.url()),
            () => "",
          ),
        ),
      ),
      ANSWER_MS,
    );
    const next = answers?.findLast((answer) => answer !== "");
    if (next !== undefined && next !== step) {
      step = next;
      since = lastProgress = Date.now();
      reported = false;
    }
    const stalled = step.startsWith(FINISHED)
      ? Date.now() - lastProgress >= IDLE_MS
      : Date.now() - since >= STALLED_MS;
    if (reported || !stalled) return;
    reported = true;
    const seconds = Math.round((Date.now() - since) / 1_000);
    if (page.isClosed()) {
      report(`Browser page ${session} closed during: ${step || "opening"}`);
      return;
    }
    if (answers) {
      report(`Browser page ${session} has been on one step for ${seconds} s: ${step || "opening"}`);
      return;
    }
    const stuck = await stuckStack();
    const stack = (stuck.frames ?? [])
      .slice(0, STACK_FRAMES)
      .map(
        ({ functionName, location }) =>
          `    at ${functionName || "(anonymous)"} (${sourcePlace(scripts.get(location.scriptId) ?? "", location.lineNumber)})`,
      );
    report(
      [
        `Browser page ${session} has not answered for ${seconds} s: ${stuck.step || step || "opening"}`,
        ...(stack.length > 0 ? stack : ["    no stack: the page did not pause"]),
      ].join("\n"),
    );
  };
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    void check()
      .catch(() => undefined)
      .finally(() => (checking = false));
  }, CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

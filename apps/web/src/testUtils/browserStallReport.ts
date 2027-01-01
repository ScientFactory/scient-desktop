import type { PlaywrightBrowserProvider } from "vite-plus/test/browser-playwright";

type Page = ReturnType<PlaywrightBrowserProvider["getPage"]>;
type Frame = ReturnType<Page["mainFrame"]>;

/** Tests stop at 30 s, so a page on one step for longer than this is not stopping by itself. */
const STALLED_MS = 90_000;
/** A finished page idles while other files run. Past this, its result may not have arrived. */
const IDLE_MS = 180_000;
const CHECK_MS = 15_000;
const ANSWER_MS = 10_000;

/** The function test/scientBrowserSetup.ts calls with each step. */
const STEP_BINDING = "__scientTestStep";
/** How the setup file starts the step of a page whose file has run its last hook. */
const FINISHED = "finished ";

/** When any page last moved on. */
let lastProgress = Date.now();

/** The test file a frame loads, which Vitest puts in the frame's own address. */
export const loadingStep = (url: string) => {
  const file = URL.parse(url)?.searchParams.get("iframeId");
  return file ? `loading ${file}` : null;
};

const answers = (page: Page) => {
  const late = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => late.resolve(false), ANSWER_MS);
  const answered = page.evaluate("0").then(
    () => true,
    () => false,
  );
  return Promise.race([answered, late.promise]).finally(() => clearTimeout(timer));
};

/**
 * Names the step a page is stuck in, once per step, on the job's log. A page whose thread never
 * returns stops Vitest's own limits too, and a job that is then cancelled keeps no report.
 *
 * The page announces its steps, so nothing polls it. Never enable CDP's Debugger for a stack:
 * Chromium then keeps every script each file loaded, and the web shards ran out of memory.
 */
export async function watchForStall(
  page: Page,
  session: number,
  report: (message: string) => void,
): Promise<() => void> {
  let step = "opening";
  let since = Date.now();
  let reported = false;
  const moveTo = (next: string) => {
    step = next;
    since = lastProgress = Date.now();
    reported = false;
  };
  const check = async () => {
    const stalled = step.startsWith(FINISHED)
      ? Date.now() - lastProgress >= IDLE_MS
      : Date.now() - since >= STALLED_MS;
    if (reported || !stalled) return;
    reported = true;
    const [stuckStep, seconds] = [step, Math.round((Date.now() - since) / 1_000)];
    const state = (await answers(page)) ? "has been on one step" : "has not answered";
    report(`Browser page ${session} ${state} for ${seconds} s: ${stuckStep}`);
  };
  const onNavigated = (frame: Frame) => {
    const loading = loadingStep(frame.url());
    if (loading) moveTo(loading);
  };
  const timer = setInterval(() => void check(), CHECK_MS);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    page.off("framenavigated", onNavigated);
  };
  page.on("framenavigated", onNavigated);
  // A closed page already fails the run.
  page.once("close", stop);

  await page.exposeBinding(STEP_BINDING, (_source, next: string) => moveTo(next));
  return stop;
}

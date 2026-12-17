import { latexReadingCacheBudget } from "./latexReadingCache";
import { MathfieldElement, type MacroDictionary } from "mathlive";
import type { DocumentMathMacro } from "./latexDocumentMacros";
import { mathSymbolMacros } from "./mathSymbolPresentation";
import staticMathStyles from "mathlive/static.css?inline";
import { mathLanguageStyles } from "./mathTextFormatting";
import type { MathPreviewContext, MathPreviewRequest } from "./mathReadingPreviewProtocol";

let previewStyleText: string | undefined;

function mathReadingStyles() {
  // Every formula uses the same CSS. Strip global font declarations once.
  return (previewStyleText ??= `${staticMathStyles.replace(/@font-face\s*\{[^}]*\}/gu, "")}
    ::selection { background: transparent; color: inherit; }
    ${mathLanguageStyles}
  `);
}
/** Passive completion state stays inside the shadow root, outside the editor's DOM observer. */
export function mathReadingPreviewReady(element: Element): boolean {
  // Admission keeps the compatible passive formula visible. Hidden editor
  // preparation must not cover its already readable page with a loading mask.
  if (element.closest("[data-math-editor-staging]")) return true;
  return (
    element.hasAttribute("data-math-preview-ready") ||
    Boolean(
      element.shadowRoot?.querySelector("[data-math-preview-content][data-math-preview-ready]"),
    )
  );
}

/** Keep mathematical layout independent of prose CSS and document invalidation. */
export function installMathReadingPreview(element: HTMLElement): ShadowRoot {
  const root = element.shadowRoot ?? element.attachShadow({ mode: "open" });
  if (root.querySelector("[data-math-preview-content]")) return root;
  // Fonts are already bundled globally by MathLive's fonts.css. A style
  // element per formula, not one shared adopted stylesheet: Chromium parses
  // identical text once, while every adopter of a shared sheet made each later
  // style update cost time in proportion to all formulas in the document.
  const style = document.createElement("style");
  style.textContent = mathReadingStyles();
  root.append(style);
  const content = document.createElement("span");
  content.dataset.mathPreviewContent = "";
  root.append(content);
  return root;
}

let defaults: MacroDictionary | undefined;
const dictionaries = new WeakMap<object, MacroDictionary>();

function previewMacros(macros: Readonly<Record<string, DocumentMathMacro>>) {
  const cached = dictionaries.get(macros);
  if (cached) return cached;
  // The static renderer replaces rather than extends its macro dictionary.
  // Obtain the library's defaults once, including built-in aliases, using a
  // temporary connected field. It owns no user input or document listeners.
  if (!defaults) {
    const host = document.createElement("span");
    host.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
    const seed = new MathfieldElement();
    host.append(seed);
    document.body.append(host);
    try {
      defaults = { ...seed.macros, ...mathSymbolMacros() };
    } finally {
      host.remove();
    }
  }
  const dictionary = { ...defaults, ...macros };
  dictionaries.set(macros, dictionary);
  return dictionary;
}

type PreviewJob = {
  id: number;
  key: string;
  source: string;
  display: boolean;
  contextId: number;
  context: MathPreviewContext;
  subscribers: Map<
    symbol,
    {
      complete: (markup: string | null, cached?: boolean, transient?: boolean) => void;
      priority: () => number;
    }
  >;
};
// The worker processes messages in order. A short queue keeps it converting
// while Chromium lays out the paper, and limits the backlog ahead of new input.
const inFlight: PreviewJob[] = [];
const LOOKAHEAD = 8;
const requests = new Map<string, PreviewJob>();
const markupCache = latexReadingCacheBudget.cache<string | null>("formula");
let worker: Worker | undefined;
let ready = false;
let sequence = 0;
let deadline: ReturnType<typeof setTimeout> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
const contexts = new WeakMap<object, WeakMap<object, { id: number; value: MathPreviewContext }>>();
const equivalentContexts = new Map<string, { id: number; value: MathPreviewContext }>();
const noColors = {};
let contextSequence = 0;
const sentContexts = new Set<number>();

function contextFor(
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
) {
  let byColor = contexts.get(macros);
  if (!byColor) {
    byColor = new WeakMap();
    contexts.set(macros, byColor);
  }
  const colorKey = colors ?? noColors;
  let context = byColor.get(colorKey);
  if (context) return context;
  const signature = JSON.stringify([macros, colors]);
  context = equivalentContexts.get(signature);
  if (!context) {
    context = {
      id: ++contextSequence,
      value: { macros: previewMacros(macros), documentMacros: macros, colors },
    };
    if (equivalentContexts.size >= 16)
      equivalentContexts.delete(equivalentContexts.keys().next().value!);
  } else equivalentContexts.delete(signature);
  equivalentContexts.set(signature, context);
  byColor.set(colorKey, context);
  return context;
}

/** Stable for equivalent immutable document settings, even after source reparsing. */
export function mathReadingPreviewContextId(
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
) {
  return contextFor(macros, colors).id;
}

function mathReadingPreviewKey(
  source: string,
  display: boolean,
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
) {
  return JSON.stringify([contextFor(macros, colors).id, display, source]);
}

function stopWorker() {
  clearTimeout(deadline);
  clearTimeout(idle);
  worker?.terminate();
  worker = undefined;
  ready = false;
  sentContexts.clear();
  inFlight.length = 0;
}

function remember(key: string, markup: string | null, reading: boolean) {
  if (!markupCache.canRetain(key, (markup?.length ?? 0) * 2)) return;
  markupCache.put(
    key,
    markup,
    (markup?.length ?? 0) * 2,
    reading,
    reading ? "replace" : "available",
  );
}

/** A visited offscreen result, or a final fallback (null), joins the reading cache. */
export function retainMathReadingPreview(
  source: string,
  display: boolean,
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
  markup: string | null,
) {
  remember(mathReadingPreviewKey(source, display, macros, colors), markup, true);
}

function deliver(job: PreviewJob, markup: string | null, transient = false) {
  if (requests.get(job.key) === job) requests.delete(job.key);
  for (const [id, subscriber] of job.subscribers) {
    job.subscribers.delete(id);
    try {
      if (transient) subscriber.complete(markup, false, true);
      else subscriber.complete(markup);
    } catch (error) {
      // A detached view must not strand every other formula in the queue.
      reportError(error);
    }
  }
}

function unavailable() {
  stopWorker();
  const jobs = [...requests.values()];
  requests.clear();
  for (const job of jobs) deliver(job, null, true);
}

function watchFirst() {
  clearTimeout(deadline);
  const job = inFlight[0];
  if (job)
    deadline = setTimeout(() => {
      stopWorker();
      deliver(job, null, true);
      pump();
    }, 3000);
}

function finish(markup: string | null) {
  const job = inFlight.shift()!;
  watchFirst();
  try {
    if (markup !== null)
      remember(
        job.key,
        markup,
        [...job.subscribers.values()].some((subscriber) => subscriber.priority() >= 2),
      );
    deliver(job, markup);
  } finally {
    pump();
  }
}

function pump(): void {
  clearTimeout(idle);
  if (!requests.size) {
    idle = setTimeout(stopWorker, 30_000);
    return;
  }
  if (!worker) {
    try {
      worker = new Worker(new URL("./mathReadingPreview.worker.ts", import.meta.url), {
        type: "module",
      });
      const owner = worker;
      worker.addEventListener(
        "message",
        (event: MessageEvent<{ ready?: boolean; id?: number; markup?: string | null }>) => {
          if (worker !== owner) return;
          if (event.data.ready) {
            clearTimeout(deadline);
            ready = true;
            pump();
          } else if (inFlight.length && event.data.id === inFlight[0]!.id)
            finish(event.data.markup ?? null);
        },
      );
      const failed = () => {
        if (worker === owner) unavailable();
      };
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        failed();
      });
      deadline = setTimeout(failed, import.meta.env.DEV ? 60_000 : 15_000);
    } catch {
      unavailable();
    }
    return;
  }
  if (!ready) return;
  while (inFlight.length < LOOKAHEAD && inFlight.length < requests.size) {
    let active: PreviewJob | undefined;
    let maximum = -Infinity;
    for (const job of requests.values()) {
      if (inFlight.includes(job)) continue;
      let priority = -Infinity;
      for (const subscriber of job.subscribers.values())
        priority = Math.max(priority, subscriber.priority());
      if (priority > maximum) {
        active = job;
        maximum = priority;
      }
    }
    if (!active) return;
    try {
      const resetContexts = sentContexts.size >= 16 && !sentContexts.has(active.contextId);
      // Send a document's dictionary once per worker, rather than cloning the
      // full dictionary hundreds of times while its formulas open.
      const input: MathPreviewRequest = {
        id: active.id,
        source: active.source,
        display: active.display,
        contextId: active.contextId,
        ...(resetContexts ? { resetContexts: true } : {}),
        ...(!sentContexts.has(active.contextId) ? { context: active.context } : {}),
      };
      worker.postMessage(input, []);
      if (resetContexts) sentContexts.clear();
      sentContexts.add(active.contextId);
      inFlight.push(active);
      if (inFlight.length === 1) watchFirst();
    } catch {
      stopWorker();
      deliver(active, null, true);
      return pump();
    }
  }
}

/** Share immutable markup and in-flight work; cancellation belongs to each view. */
export function mathReadingPreview(
  source: string,
  display: boolean,
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
  complete: (markup: string | null, cached?: boolean, transient?: boolean) => void,
  priority: () => number = () => 0,
) {
  const context = contextFor(macros, colors);
  const key = mathReadingPreviewKey(source, display, macros, colors);
  const cached = markupCache.get(key, priority() >= 2);
  if (cached !== undefined) {
    complete(cached, true);
    return () => {};
  }
  let job = requests.get(key);
  if (!job) {
    job = {
      id: ++sequence,
      key,
      source,
      display,
      contextId: context.id,
      context: context.value,
      subscribers: new Map(),
    };
    requests.set(key, job);
  }
  const subscriber = Symbol();
  job.subscribers.set(subscriber, { complete, priority });
  pump();
  return () => {
    if (!job.subscribers.delete(subscriber)) return;
    if (job.subscribers.size) return;
    if (requests.get(key) === job) requests.delete(key);
    // A synchronous expansion cannot be interrupted by a cancellation
    // message. Unanswered requests still belong to their subscribers.
    if (inFlight.includes(job)) stopWorker();
    pump();
  };
}

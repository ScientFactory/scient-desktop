import { mathReadingPriority, mathReadingPriorityRevision } from "./mathReadingPriority";
import { latexReadingCacheBudget } from "./latexReadingCache";
import { MathfieldElement, type MacroDictionary } from "mathlive";
import type { DocumentMathMacro } from "./latexDocumentMacros";
import { mathSymbolMacros } from "./mathSymbolPresentation";
import { withOptionalForms } from "./mathOptionalMacros";
import staticMathStyles from "mathlive/static.css?inline";
import { mathLanguageStyles } from "./mathTextFormatting";
import type { MathPreviewContext, MathPreviewRequest } from "./mathReadingPreviewProtocol";

// Detached and never populated with formula markup or exposed to a caller.
const previewTemplates = new WeakMap<Document, DocumentFragment>();

function previewTemplate(doc: Document) {
  const cached = previewTemplates.get(doc);
  if (cached) return cached;
  const template = doc.createDocumentFragment();
  const style = doc.createElement("style");
  // Every formula uses the same CSS. Strip global font declarations once.
  style.textContent = `${staticMathStyles.replace(/@font-face\s*\{[^}]*\}/gu, "")}
    /* An empty inline block sits entirely above the baseline. Give it a text
       baseline while waiting for the worker so ordinary lines don't shrink. */
    [data-math-preview-content]:empty::before { content: "\\200b"; }
    ::selection { background: transparent; color: inherit; }
    ${mathLanguageStyles}
  `;
  const content = doc.createElement("span");
  content.dataset.mathPreviewContent = "";
  template.append(style, content);
  previewTemplates.set(doc, template);
  return template;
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
  if (root.firstChild && root.querySelector("[data-math-preview-content]")) return root;
  // Fonts are already bundled globally by MathLive's fonts.css. A style
  // element per formula, not one shared adopted stylesheet: Chromium parses
  // identical text once, while every adopter of a shared sheet made each later
  // style update cost time in proportion to all formulas in the document.
  root.appendChild(previewTemplate(element.ownerDocument).cloneNode(true));
  return root;
}

let defaults: MacroDictionary | undefined;
const dictionaries = new WeakMap<object, MacroDictionary>();

function previewMacros(macros: Readonly<Record<string, DocumentMathMacro>>) {
  const cached = dictionaries.get(macros);
  if (cached) return cached;
  const dictionary = { ...defaultMacros(), ...withOptionalForms(macros) };
  dictionaries.set(macros, dictionary);
  return dictionary;
}

function defaultMacros() {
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
  return defaults;
}

type PreviewPriority = Element | (() => number) | undefined;
function readPriority(priority: PreviewPriority) {
  if (typeof priority === "function") return priority();
  return priority ? mathReadingPriority(priority) : 0;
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
      priority: PreviewPriority;
    }
  >;
};
const pending = new Map<number, PreviewJob>();
const requests = new Map<string, PreviewJob>();
const markupCache = latexReadingCacheBudget.cache<string | null>("formula");
let worker: Worker | undefined;
let ready = false;
let active: PreviewJob | undefined;
// A single synchronous converter replies in post order. Keep a small window
// of work in its inbox during large opens so a busy renderer does not idle it.
const posted: PreviewJob[] = [];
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

// Cache only the dispatch order, never the visibility used for cache admission.
// Pending membership, shared subscribers and observer changes invalidate the order.
// Arbitrary priority callbacks may change between any two dispatch windows.
let ranked: { revision: number; jobs: PreviewJob[] } | undefined;
function dispatchWindow() {
  const slots = 8 - posted.length - (active ? 1 : 0);
  if (slots <= 0) return [];
  const revision = mathReadingPriorityRevision();
  if (!ranked || ranked.revision !== revision) {
    let dynamic = false;
    const order = [];
    for (const job of pending.values()) {
      let priority = -Infinity;
      for (const subscriber of job.subscribers.values()) {
        if (typeof subscriber.priority === "function") dynamic = true;
        priority = Math.max(priority, readPriority(subscriber.priority));
      }
      order.push({ job, priority });
    }
    // Stable sort in Map insertion order for ties. Consume from the end.
    const jobs = order
      .sort((a, b) => b.priority - a.priority || a.job.id - b.job.id)
      .map(({ job }) => job)
      .reverse();
    if (dynamic) {
      ranked = undefined;
      return jobs.slice(-slots).reverse();
    }
    ranked = { revision, jobs };
  }
  return ranked.jobs.splice(-slots).reverse();
}

function stopWorker() {
  ranked = undefined;
  for (const job of posted.splice(0)) {
    if (job.subscribers.size) pending.set(job.id, job);
  }
  clearTimeout(deadline);
  clearTimeout(idle);
  worker?.terminate();
  worker = undefined;
  ready = false;
  sentContexts.clear();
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
  requests.delete(job.key);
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

function finish(markup: string | null, transient = false) {
  clearTimeout(deadline);
  const job = active;
  active = posted.shift();
  if (active) armDeadline();
  try {
    if (job?.subscribers.size) {
      if (markup !== null)
        remember(
          job.key,
          markup,
          [...job.subscribers.values()].some(
            (subscriber) => readPriority(subscriber.priority) >= 2,
          ),
        );
      deliver(job, markup, transient);
    }
  } finally {
    pump();
  }
}

let preparingDefaults = false;

/** Overlap converter startup and the one-time MathLive seed with project
 * assembly. Never queue a formula, focus a field or wait on idle work. */
export function warmMathReadingPreview() {
  if (!worker && typeof Worker !== "undefined") pump(true);
  if (defaults || preparingDefaults || typeof requestIdleCallback !== "function") return;
  preparingDefaults = true;
  requestIdleCallback((idle) => {
    preparingDefaults = false;
    if (defaults || !worker || idle.timeRemaining() < 10 || !document.body) return;
    if (document.activeElement?.matches("input,textarea,[contenteditable=true],math-field")) return;
    try {
      defaultMacros();
    } catch {
      // Speculative only. The first actual subscriber can initialize normally.
    }
  });
}

function pump(warm = false) {
  clearTimeout(idle);
  if (active && (!pending.size || posted.length >= 7)) return;
  if (!warm && pending.size === 0) {
    // Keep the converter warm across ordinary view switches, then release it.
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
          } else if (event.data.id === active?.id) finish(event.data.markup ?? null);
        },
      );
      const unavailable = () => {
        if (worker !== owner) return;
        stopWorker();
        const jobs = [...pending.values()];
        pending.clear();
        const current = active;
        active = undefined;
        if (current) deliver(current, null, true);
        for (const job of jobs) deliver(job, null, true);
      };
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        unavailable();
      });
      deadline = setTimeout(unavailable, import.meta.env.DEV ? 60_000 : 15_000);
    } catch {
      stopWorker();
      const jobs = [...pending.values()];
      pending.clear();
      for (const job of jobs) deliver(job, null, true);
    }
    return;
  }
  if (!ready) return;
  for (const job of dispatchWindow()) {
    pending.delete(job.id);
    if (active) posted.push(job);
    else {
      active = job;
      armDeadline();
    }
    try {
      postPreview(worker, job);
    } catch {
      stopWorker();
      finish(null, true);
      return;
    }
  }
}

function armDeadline() {
  // Bound a pathological formula without blocking the renderer or losing its
  // source. The remaining formulas resume in a fresh worker.
  deadline = setTimeout(() => {
    stopWorker();
    finish(null, true);
  }, 3000);
}

function postPreview(worker: Worker, job: PreviewJob) {
  const resetContexts = sentContexts.size >= 16 && !sentContexts.has(job.contextId);
  // Send a document's dictionary once per worker, rather than cloning the
  // full dictionary hundreds of times while its formulas open.
  const input: MathPreviewRequest = {
    id: job.id,
    source: job.source,
    display: job.display,
    contextId: job.contextId,
    ...(resetContexts ? { resetContexts: true } : {}),
    ...(!sentContexts.has(job.contextId) ? { context: job.context } : {}),
  };
  worker.postMessage(input, []);
  if (resetContexts) sentContexts.clear();
  sentContexts.add(job.contextId);
}

/** Share immutable markup and in-flight work; cancellation belongs to each view. */
export function mathReadingPreview(
  source: string,
  display: boolean,
  macros: Readonly<Record<string, DocumentMathMacro>>,
  colors: Readonly<Record<string, string>> | undefined,
  complete: (markup: string | null, cached?: boolean, transient?: boolean) => void,
  priority?: PreviewPriority,
) {
  const context = contextFor(macros, colors);
  const key = mathReadingPreviewKey(source, display, macros, colors);
  const cached = markupCache.get(key, readPriority(priority) >= 2);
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
    pending.set(job.id, job);
  }
  const subscriber = Symbol();
  job.subscribers.set(subscriber, { complete, priority });
  if (pending.has(job.id)) ranked = undefined;
  pump();
  return () => {
    if (!job.subscribers.delete(subscriber)) return;
    if (pending.has(job.id)) ranked = undefined;
    if (job.subscribers.size) return;
    pending.delete(job.id);
    if (requests.get(key) === job) requests.delete(key);
    if (active === job) {
      // A converter cannot process a cancellation while stuck in synchronous
      // expansion. Release its owner and resume other views in a fresh worker;
      // late responses from the terminated worker are already owner-guarded.
      active = undefined;
      stopWorker();
      pump();
    } else if (pending.size === 0 && !active) pump();
  };
}

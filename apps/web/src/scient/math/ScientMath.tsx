import { msg, useMessages } from "gt-react";
import { Suspense, use, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import type { MessageResolver } from "~/i18n/messages";
import { LRUCache } from "~/lib/lruCache";
import { observeResize } from "~/lib/observeResize";

import "./scient-math.css";

let runtimePromise: Promise<typeof import("./katexRuntime")> | null = null;

/** Caches the promise rather than the module, so the chunk is requested once. */
export function getScientKatexRuntimePromise() {
  runtimePromise ??= import("./katexRuntime");
  return runtimePromise;
}

const MAX_MATH_CACHE_ENTRIES = 500;
const MAX_MATH_CACHE_MEMORY_BYTES = 5 * 1024 * 1024;
const renderedMathCache = new LRUCache<{ readonly html: string | null }>(
  MAX_MATH_CACHE_ENTRIES,
  MAX_MATH_CACHE_MEMORY_BYTES,
);

function estimateRenderedMathSize(html: string, tex: string): number {
  return Math.max(html.length * 2, tex.length * 3);
}

/** Shared by editor validation and presentation within the existing bounded cache. */
export function renderCachedScientMath(
  runtime: typeof import("./katexRuntime"),
  tex: string,
  displayMode: boolean,
): string | null {
  const key = `${displayMode}:${tex}`;
  const cached = renderedMathCache.get(key);
  if (cached !== null) return cached.html;
  const html = runtime.renderScientTexToHtml(tex, displayMode);
  renderedMathCache.set(key, { html }, estimateRenderedMathSize(html ?? "", tex));
  return html;
}

/**
 * Copy both inline and display math with double dollars so paste bypasses single-dollar
 * plausibility guards. Frame display source with newlines to preserve block intent; do not copy
 * KaTeX DOM.
 */
export function mathMarkdownCopySource(tex: string, displayMode: boolean): string {
  return displayMode ? `$$\n${tex}\n$$\n\n` : `$$${tex}$$`;
}

/** Where a chat formula was written in its message; read aloud tints it while saying it. */
export interface ScientMathReadAloudRange {
  readonly start: number;
  readonly end: number;
}

interface ScientMathProps {
  tex: string;
  displayMode: boolean;
  isStreaming: boolean;
  focusable: boolean;
  readAloudRange?: ScientMathReadAloudRange | undefined;
  find?: { readonly source: string; readonly text: string } | undefined;
}

// SCIENT-FORK:START — shared clipboard metadata and keyboard access stay on the Scient surface.
interface LiveMathSurface {
  readonly surface: HTMLElement;
  readonly measure: () => void;
  /** A fresh observation reports once the surface is rendered, even at its old size. */
  readonly observeAgain: () => void;
}

/** Each document's font set, listened to only while it shows formulas. */
const fontWatches = new Map<
  FontFaceSet,
  { readonly surfaces: Set<LiveMathSurface>; readonly remeasure: () => void }
>();

/**
 * A loaded font can widen a formula inside a box that keeps its size (a capped inline surface,
 * a display literal's long token), which no observer reports. Rendered formulas are read together
 * before any updates; skipped and hidden ones are observed again, to be measured once rendered.
 */
function watchFontLoads(live: LiveMathSurface): () => void {
  const fonts = live.surface.ownerDocument.fonts;
  if (!fonts) return () => {};
  let watch = fontWatches.get(fonts);
  if (!watch) {
    const surfaces = new Set<LiveMathSurface>();
    const remeasure = () => {
      const rendered: LiveMathSurface[] = [];
      for (const live of surfaces) {
        if (live.surface.checkVisibility?.({ contentVisibilityAuto: true }) ?? true) {
          rendered.push(live);
        } else {
          live.observeAgain();
        }
      }
      flushSync(() => {
        for (const { measure } of rendered) measure();
      });
    };
    watch = { surfaces, remeasure };
    fontWatches.set(fonts, watch);
    fonts.addEventListener("loadingdone", remeasure);
  }
  const { surfaces, remeasure } = watch;
  surfaces.add(live);
  return () => {
    surfaces.delete(live);
    if (surfaces.size > 0) return;
    fonts.removeEventListener("loadingdone", remeasure);
    fontWatches.delete(fonts);
  };
}

/**
 * Boxes whose size changes whenever the formula starts or stops overflowing: the surface itself
 * (an inline surface shrink-wraps up to its cap) and, for display math, the KaTeX row, which is
 * `fit-content` with a 100% minimum and so grows past the surface only while it overflows.
 */
function mathOverflowTargets(surface: HTMLElement): Element[] {
  const row = surface.classList.contains("scient-math-display")
    ? surface.querySelector(":scope > .katex-display > .katex > .katex-html")
    : null;
  return row ? [surface, row] : [surface];
}

/**
 * Only overflowing formulas need a keyboard stop. Batch reads on resize and font load.
 * Reading during each React root's commit forced repeated layout across the document.
 */
function useMathOverflow<T extends HTMLElement>(focusable: boolean, content: string) {
  const resolve = useMessages();
  const ref = useRef<T>(null);
  const [overflows, setOverflows] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures rendered math against its box, which only the browser knows
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!focusable || !surface) return;
    const measure = () => setOverflows(surface.scrollWidth > surface.clientWidth);
    const targets = mathOverflowTargets(surface);
    let stopResize = observeResize(targets, measure);
    const observeAgain = () => {
      stopResize();
      stopResize = observeResize(targets, measure);
    };
    const stopFonts = watchFontLoads({ surface, measure, observeAgain });
    return () => {
      stopResize();
      stopFonts();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- New content replaces the formula element, so it needs a new observation.
  }, [focusable, content]);
  return { ref, scrollable: focusable && overflows, resolve };
}

function mathSurfaceProps(
  tex: string,
  displayMode: boolean,
  scrollable: boolean,
  resolve: MessageResolver,
  readAloudRange: ScientMathReadAloudRange | undefined,
  find: ScientMathProps["find"],
) {
  return {
    className: displayMode ? "scient-math-display" : "scient-math-inline",
    dir: "ltr" as const,
    "data-markdown-math": displayMode ? "display" : "inline",
    "data-markdown-copy": mathMarkdownCopySource(tex, displayMode),
    "data-thread-find-math": find?.text,
    "data-scient-math-source": find?.source,
    "data-math-start": readAloudRange?.start,
    "data-math-end": readAloudRange?.end,
    role: scrollable ? "group" : undefined,
    tabIndex: scrollable ? 0 : undefined,
    "aria-label": scrollable
      ? displayMode
        ? resolve(msg("Scroll display equation"))
        : resolve(msg("Scroll inline equation"))
      : undefined,
  };
}

/** Loading and unsupported TeX retain the same atomic source-copy surface. */
function ScientMathLiteral({
  tex,
  displayMode,
  focusable,
  readAloudRange,
  find,
}: Omit<ScientMathProps, "isStreaming">) {
  const { ref, scrollable, resolve } = useMathOverflow<HTMLElement>(focusable, tex);
  return (
    <code
      ref={ref}
      {...mathSurfaceProps(tex, displayMode, scrollable, resolve, readAloudRange, find)}
    >
      {`$$${tex}$$`}
    </code>
  );
}

function ScientMathHtml({
  html,
  tex,
  displayMode,
  focusable,
  readAloudRange,
  find,
}: Omit<ScientMathProps, "isStreaming"> & { html: string }) {
  const { ref, scrollable, resolve } = useMathOverflow<HTMLSpanElement>(focusable, html);
  // KaTeX's escaped, untrusted-command-disabled output is the only injected markup.
  return (
    <span
      ref={ref}
      {...mathSurfaceProps(tex, displayMode, scrollable, resolve, readAloudRange, find)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
// SCIENT-FORK:END

function UncachedScientMath({ isStreaming, ...props }: ScientMathProps) {
  const { tex, displayMode } = props;
  const runtime = use(getScientKatexRuntimePromise());
  // Streaming prefixes stay outside the cache. Settled math, including failed
  // parses, shares one bounded result with editor validation.
  const html = isStreaming
    ? runtime.renderScientTexToHtml(tex, displayMode)
    : renderCachedScientMath(runtime, tex, displayMode);

  if (html === null) {
    return <ScientMathLiteral {...props} />;
  }
  return <ScientMathHtml html={html} {...props} />;
}

function ScientMath({ isStreaming, ...props }: ScientMathProps) {
  const { tex, displayMode } = props;
  const literal = <ScientMathLiteral {...props} />;

  const cacheKey = `${displayMode}:${tex}`;
  const cachedHtml = isStreaming ? null : renderedMathCache.get(cacheKey);
  if (cachedHtml != null) {
    return cachedHtml.html === null ? (
      literal
    ) : (
      <ScientMathHtml html={cachedHtml.html} {...props} />
    );
  }

  return (
    <RenderErrorBoundary resetKeys={[tex]} fallback={literal}>
      <Suspense fallback={literal}>
        <UncachedScientMath isStreaming={isStreaming} {...props} />
      </Suspense>
    </RenderErrorBoundary>
  );
}

interface ScientMathElementProps {
  tex: string;
  isStreaming?: boolean;
  focusable?: boolean;
  readAloudRange?: ScientMathReadAloudRange | undefined;
  find?: { readonly source: string; readonly text: string } | undefined;
}

export function ScientInlineMath({
  isStreaming = false,
  focusable = true,
  ...props
}: ScientMathElementProps) {
  return (
    <ScientMath displayMode={false} isStreaming={isStreaming} focusable={focusable} {...props} />
  );
}

export function ScientDisplayMath({
  isStreaming = false,
  focusable = true,
  ...props
}: ScientMathElementProps) {
  return (
    <ScientMath displayMode={true} isStreaming={isStreaming} focusable={focusable} {...props} />
  );
}

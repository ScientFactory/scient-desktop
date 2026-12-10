import { msg, useMessages } from "gt-react";
import { Suspense, use, useLayoutEffect, useRef, useState } from "react";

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
}

// SCIENT-FORK:START — shared clipboard metadata and keyboard access stay on the Scient surface.
/** Math is reading, not a control: only a formula too wide to show needs keyboard scrolling. */
function useMathOverflow<T extends HTMLElement>(focusable: boolean, content: string) {
  const resolve = useMessages();
  const ref = useRef<T>(null);
  const [overflows, setOverflows] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures rendered math against its box, which only the browser knows
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!focusable || !surface) return;
    const measure = () => setOverflows(surface.scrollWidth > surface.clientWidth);
    measure();
    // Fonts and streamed TeX change the formula's width without resizing its box.
    const formula = surface.firstElementChild;
    return observeResize(formula ? [surface, formula] : surface, measure);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- New content replaces the formula element, so it needs a new measure and observer.
  }, [focusable, content]);
  return { ref, scrollable: focusable && overflows, resolve };
}

function mathSurfaceProps(
  tex: string,
  displayMode: boolean,
  scrollable: boolean,
  resolve: MessageResolver,
  readAloudRange: ScientMathReadAloudRange | undefined,
) {
  return {
    className: displayMode ? "scient-math-display" : "scient-math-inline",
    dir: "ltr" as const,
    "data-markdown-math": displayMode ? "display" : "inline",
    "data-markdown-copy": mathMarkdownCopySource(tex, displayMode),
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
}: Omit<ScientMathProps, "isStreaming">) {
  const { ref, scrollable, resolve } = useMathOverflow<HTMLElement>(focusable, tex);
  return (
    <code ref={ref} {...mathSurfaceProps(tex, displayMode, scrollable, resolve, readAloudRange)}>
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
}: Omit<ScientMathProps, "isStreaming"> & { html: string }) {
  const { ref, scrollable, resolve } = useMathOverflow<HTMLSpanElement>(focusable, html);
  // KaTeX's escaped, untrusted-command-disabled output is the only injected markup.
  return (
    <span
      ref={ref}
      {...mathSurfaceProps(tex, displayMode, scrollable, resolve, readAloudRange)}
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

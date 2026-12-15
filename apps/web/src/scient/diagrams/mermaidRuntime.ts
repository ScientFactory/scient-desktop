import type { MarkedText } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { msg, mSource } from "gt-react";
import { LRUCache } from "~/lib/lruCache";
import { dependencies } from "../../../package.json";
import { renderMermaidSvg } from "../../components/chat/MermaidDiagram";
import { blockedMermaidResources } from "./blockedMermaidResources";
import { applyMermaidPalette } from "./mermaidPalette";
import {
  isMermaidSyntaxError,
  planMermaidRecovery,
  MAX_MERMAID_SOURCE_LENGTH,
  type MermaidRecovery,
} from "./mermaidRecovery";
import { stripSvgExternalResources } from "./svgExternalResources";
export { MAX_MERMAID_SOURCE_LENGTH } from "./mermaidRecovery";

export const MERMAID_RENDERER = `Pele ${dependencies.pele} (Mermaid syntax)`;

export type MermaidTheme = "light" | "dark";

export interface RenderedMermaidDiagram {
  readonly svg: string;
  readonly diagramType: string;
  readonly recovery?: MermaidRecovery;
  /** Outside addresses the diagram named and that were left out of it. */
  readonly blocked?: ReadonlyArray<string>;
}

const MAX_RENDER_CACHE_ENTRIES = 100;
const MAX_RENDER_CACHE_MEMORY_BYTES = 20 * 1024 * 1024;

interface CachedMermaidDiagram {
  readonly svgTemplate: string;
  readonly diagramType: string;
  readonly recovery?: MermaidRecovery;
  readonly blocked?: ReadonlyArray<string>;
}

let renderQueue: Promise<void> = Promise.resolve();
let renderSequence = 0;

const renderCache = new LRUCache<CachedMermaidDiagram>(
  MAX_RENDER_CACHE_ENTRIES,
  MAX_RENDER_CACHE_MEMORY_BYTES,
);
const inFlightRenders = new Map<string, Promise<CachedMermaidDiagram>>();

function nextRenderId(prefix: string): string {
  renderSequence += 1;
  return `scient-${prefix}-${renderSequence.toString(36)}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Cached Mermaid SVGs contain document-level ids for markers, masks, and
 * accessibility labels. Rebase every id and its fragment/list references so
 * two copies of the same diagram can coexist without cross-wiring their SVGs.
 */
export function rebaseMermaidSvgIds(svg: string, prefix: string): string {
  const idPattern = /\bid=(['"])([^'"\s<>]+)\1/g;
  const replacements = new Map<string, string>();
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = idPattern.exec(svg)) != null) {
    const currentId = match[2];
    if (currentId && !replacements.has(currentId)) {
      replacements.set(currentId, `${prefix}-${index.toString(36)}`);
      index += 1;
    }
  }

  if (replacements.size === 0) return svg;

  let rebased = svg.replace(idPattern, (fullMatch, quote: string, currentId: string) => {
    const replacement = replacements.get(currentId);
    return replacement == null ? fullMatch : `id=${quote}${replacement}${quote}`;
  });

  for (const [currentId, replacement] of replacements) {
    const fragmentPattern = new RegExp(`#${escapeRegExp(currentId)}(?![\\w:.-])`, "g");
    rebased = rebased.replace(fragmentPattern, `#${replacement}`);
  }

  const listReferencePattern = /\b(aria-labelledby|aria-describedby)=(["'])([^"']*)\2/g;
  rebased = rebased.replace(
    listReferencePattern,
    (fullMatch, attribute: string, quote: string, value: string) => {
      const tokens = value.split(/\s+/).map((token) => replacements.get(token) ?? token);
      return `${attribute}=${quote}${tokens.join(" ")}${quote}`;
    },
  );

  return rebased;
}

function validateSource(source: string): string {
  if (source.trim().length === 0) {
    throw new Error("The diagram source is empty.");
  }
  if (source.length > MAX_MERMAID_SOURCE_LENGTH) {
    throw new Error(
      `The diagram is too large to render (${source.length.toLocaleString()} characters; maximum ${MAX_MERMAID_SOURCE_LENGTH.toLocaleString()}).`,
    );
  }
  return source;
}

function renderCacheKey(source: string, theme: MermaidTheme): string {
  return `${theme}\u0000${source}`;
}

function estimateDiagramSize(source: string, rendered: CachedMermaidDiagram): number {
  return (
    source.length * 2 +
    rendered.svgTemplate.length * 2 +
    (rendered.recovery ? JSON.stringify(rendered.recovery).length * 2 : 0) +
    (rendered.blocked ? JSON.stringify(rendered.blocked).length * 2 : 0)
  );
}

const MERMAID_RENDER_FAILED = msg("Mermaid could not render this diagram.");

/** Keep the parser's source excerpt/caret for repair, without exposing a stack trace. */
export class MermaidRenderError extends Schema.TaggedError<MermaidRenderError>()(
  "MermaidRenderError",
  { cause: Schema.Defect() },
) {
  private get causeDetail(): string | null {
    return this.cause instanceof Error && this.cause.message.trim()
      ? this.cause.message.trim()
      : null;
  }

  /** The fallback in the reader's language where it is shown; `details` stays English for repair. */
  get i18nMessage(): MarkedText | undefined {
    return this.causeDetail === null ? [MERMAID_RENDER_FAILED] : undefined;
  }

  private get detail(): string {
    return this.causeDetail ?? mSource(MERMAID_RENDER_FAILED);
  }

  override get message(): string {
    return this.detail.split("\n")[0]?.slice(0, 240) ?? "";
  }

  get details(): string {
    const detail = this.detail;
    return detail.length > 8_000 ? `${detail.slice(0, 8_000)}\n[Error truncated]` : detail;
  }
}

export const isMermaidRenderError = Schema.is(MermaidRenderError);

function enqueueRender<T>(operation: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(operation, operation);
  renderQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function renderNativeTemplate(
  source: string,
  theme: MermaidTheme,
): Promise<CachedMermaidDiagram> {
  const result = await renderMermaidSvg(source);
  const stripped = stripSvgExternalResources(result.svg);
  const blocked = [
    ...new Set([...blockedMermaidResources(source, result.resources), ...stripped.blocked]),
  ];
  return {
    svgTemplate: applyMermaidPalette(stripped.svg, theme),
    diagramType: result.diagramType,
    ...(blocked.length > 0 ? { blocked } : {}),
  };
}

async function renderTemplate(source: string, theme: MermaidTheme): Promise<CachedMermaidDiagram> {
  return enqueueRender(async () => {
    try {
      return await renderNativeTemplate(source, theme);
    } catch (originalError) {
      if (
        isMermaidSyntaxError(originalError) ||
        (originalError instanceof Error &&
          "code" in originalError &&
          (originalError.code === "syntax" || originalError.code === "unsupported-diagram"))
      ) {
        try {
          const recovery = planMermaidRecovery(source);
          if (recovery) {
            // One atomic candidate, containing every compatible edit. A later
            // parse/layout failure must not expose partial repairs or its error.
            const rendered = await renderNativeTemplate(recovery.source, theme);
            return { ...rendered, recovery };
          }
        } catch {
          // Preserve the original diagnostic, source and existing agent fallback.
        }
      }
      throw originalError;
    }
  });
}

async function getTemplate(source: string, theme: MermaidTheme): Promise<CachedMermaidDiagram> {
  const key = renderCacheKey(source, theme);
  const cached = renderCache.get(key);
  if (cached != null) return cached;

  const existing = inFlightRenders.get(key);
  if (existing != null) return existing;

  const pending = renderTemplate(source, theme)
    .then((rendered) => {
      renderCache.set(key, rendered, estimateDiagramSize(source, rendered));
      return rendered;
    })
    .finally(() => {
      inFlightRenders.delete(key);
    });
  inFlightRenders.set(key, pending);
  return pending;
}

/** All consumers use the upstream lazy renderer; no parallel Mermaid runtime is loaded. */
export async function renderMermaidDiagram(
  unvalidatedSource: string,
  theme: MermaidTheme,
): Promise<RenderedMermaidDiagram> {
  const source = validateSource(unvalidatedSource);

  try {
    const template = await getTemplate(source, theme);
    return {
      svg: rebaseMermaidSvgIds(template.svgTemplate, nextRenderId("instance")),
      diagramType: template.diagramType,
      ...(template.recovery ? { recovery: template.recovery } : {}),
      ...(template.blocked ? { blocked: template.blocked } : {}),
    };
  } catch (cause) {
    throw new MermaidRenderError({ cause });
  }
}

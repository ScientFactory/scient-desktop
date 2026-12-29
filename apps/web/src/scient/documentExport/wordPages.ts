import {
  openFontBackedDocumentForExport,
  type ExportSemanticLayout,
  type FontBackedExportCapabilities,
} from "@docx-editor.dev/core/export";
import { GLYPH_FALLBACK_FACES } from "@docx-editor.dev/core/layout";
import { paintSemanticLayout } from "@docx-editor.dev/core/output";
import { packagedFonts } from "@docx-editor.dev/fonts";
import { readWord } from "@scientfactory/scient-office";
import type { WordPageRequest, WordPageResult } from "@t3tools/contracts/scientDocumentHost";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

import { ScientDocumentHostExecutionError } from "./documentHostRequestConsumer";

// Chromium can encode directly without building an intermediate JS string.
function base64(bytes: Uint8Array) {
  return "toBase64" in bytes && typeof bytes.toBase64 === "function"
    ? (bytes.toBase64 as () => string)()
    : Base64.encode(bytes);
}

type Sheet = ExportSemanticLayout["pages"][number];
function* paragraphs(
  blocks: Sheet["fragments"],
): Generator<Extract<Sheet["fragments"][number], { kind: "paragraph" }>> {
  for (const block of blocks) {
    if (block.kind === "paragraph") yield block;
    else for (const row of block.rows) for (const cell of row.cells) yield* paragraphs(cell.blocks);
  }
}
function* contents(page: Sheet) {
  yield* paragraphs(page.fragments);
  for (const part of [page.header, page.footer]) if (part) yield* paragraphs(part.fragments);
  for (const area of [page.footnotes, page.endnotes])
    for (const note of area?.notes ?? []) yield* paragraphs(note.fragments);
}

function choose(
  input: WordPageRequest,
  bytes: Uint8Array,
  layout: ExportSemanticLayout,
  notices: Set<string>,
) {
  if (input.around !== undefined) {
    const matches = readWord(bytes).filter((p) => p.id === input.around);
    if (matches.length !== 1)
      throw new ScientDocumentHostExecutionError({
        message: "Unknown or ambiguous paragraph. Read it again.",
      });
    const target = matches[0]!.nodeId;
    const pages = layout.pages.flatMap((sheet, index) =>
      Array.from(contents(sheet)).some((p) => p.paragraphId === target) ? [index + 1] : [],
    );
    if (!pages.length)
      throw new ScientDocumentHostExecutionError({
        message: "Paragraph is not visible in this review mode.",
      });
    if (pages.length > 4)
      notices.add("Only the first four matching pages are shown. Request other pages by number.");
    return pages.slice(0, 4);
  }
  const pages = [...new Set(input.pages ?? [1])];
  if (pages.some((n) => n < 1 || n > layout.pages.length))
    throw new ScientDocumentHostExecutionError({
      message: `Choose a page between 1 and ${layout.pages.length}.`,
    });
  return pages;
}

function pictures(session: FontBackedExportCapabilities, sheets: Sheet[], notices: Set<string>) {
  const images = new Map<string, string>();
  function add(item: Parameters<typeof session.validatedImageBytes>[0]) {
    const r = item.resource;
    if (!r) return;
    if (
      r.kind === "unrenderable" &&
      r.reason === "non-picture-graphic" &&
      "textboxStory" in item &&
      item.textboxStory
    )
      return;
    if (r.kind === "ready") {
      if (images.has(r.contentId)) return;
      const data = session.validatedImageBytes(item);
      if (data) {
        images.set(r.contentId, `data:${r.mime};base64,${base64(data)}`);
        return;
      }
    }
    notices.add("A drawing may be missing or represented by a placeholder.");
  }
  for (const sheet of sheets) {
    for (const part of [sheet, sheet.header, sheet.footer]) part?.anchoredDrawings?.forEach(add);
    for (const p of contents(sheet)) {
      if (p.marker?.picture) add(p.marker.picture);
      for (const line of p.lines) line.drawings?.forEach(add);
    }
  }
  return images;
}

// Keep the renderer detached. Paint only engine-created nodes, embed the
// admitted faces under local aliases and rasterize without capturing the app.
function dimensions(width: number, height: number) {
  const scale = Math.min(1.25, 2000 / Math.max(width, height));
  return { width: Math.ceil(width * scale), height: Math.ceil(height * scale) };
}

async function raster(page: HTMLElement, width: number, height: number, css: string) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const frame = document.createElementNS(ns, "foreignObject");
  frame.setAttribute("width", "100%");
  frame.setAttribute("height", "100%");
  svg.append(frame);
  const root = document.createElement("div");
  root.setAttribute(
    "style",
    "position:relative;background:white;color:black;overflow:hidden;width:100%;height:100%",
  );
  const style = document.createElement("style");
  // SVG images do not inherit editor.css. Keep the editor's paper palette
  // inside the isolated image so markup remains distinct from direct formatting.
  style.textContent = `div.word-paper {
    --doc-review-author-0:#c0392b; --doc-review-author-1:#1f6fb2;
    --doc-review-author-2:#7d3c98; --doc-review-author-3:#117a65;
    --doc-review-author-4:#9a6206; --doc-review-author-5:#c2185b;
    --doc-review-author-6:#2e4053; --doc-review-author-7:#2e7d32;
    --doc-review-change-bar:#a4a4a4; --doc-review-change-bar-width:1px;
    --doc-revision-insertion:#2e7d32; --doc-revision-deletion:#c62828;
    --doc-revision-format:#6b7f8c; --doc-revision-insertion-decoration-style:solid;
    --doc-revision-insertion-decoration-thickness:0.06em;
    --doc-revision-insertion-underline-offset:0.15em;
  }
${css}`;
  root.className = "word-paper";
  page.style.top = "0px";
  page.style.left = "0px";
  page.style.margin = "0";
  page.style.transform = "none";
  root.append(style, page);
  frame.append(root);
  const source = new XMLSerializer().serializeToString(svg);
  const image = new Image();
  image.src = "data:image/svg+xml;base64," + base64(new TextEncoder().encode(source));
  await image.decode();
  const canvas = document.createElement("canvas");
  const size = dimensions(width, height);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Unable to paint a Word page.");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/png").split(",")[1];
  if (!data) throw new Error("Unable to encode a Word page.");
  return { width: canvas.width, height: canvas.height, data };
}

export async function renderWordPages(
  input: WordPageRequest,
  signal?: AbortSignal,
): Promise<WordPageResult> {
  signal?.throwIfAborted();
  const bytes = Result.getOrThrow(Base64.decode(input.bytes));
  const opened = await openFontBackedDocumentForExport(bytes, {
    fonts: packagedFonts(),
    glyphFallbacks: GLYPH_FALLBACK_FACES,
    ...(input.mode === "all-markup"
      ? {}
      : {
          revisionMarkup: {
            insertions: { mark: "none" },
            deletions: { mark: "none" },
            movedTo: { mark: "none" },
            movedFrom: { mark: "none" },
            formatting: { mark: "none" },
          },
        }),
    displayMode: input.mode,
    ...(signal && { signal }),
  });
  if (!opened.ok) throw new Error("Word could not lay out the draft.");
  const { session } = opened;
  try {
    const layout = await session.layout();
    const notices = new Set<string>();
    for (const warning of layout.contentWarnings ?? []) notices.add(warning.code);
    const chosen = choose(input, bytes, layout, notices);
    const sheets = chosen.map((n) => layout.pages[n - 1]!);
    const aliases = new Map<string, string>();
    const rules: string[] = [];
    for (const family of session.fontResolution.families) {
      if (family.coverage !== "complete")
        notices.add(`Incomplete font coverage for ${family.family}`);
      const alias = `WordView${aliases.size}`;
      aliases.set(family.family.toLowerCase(), alias);
      for (const face of family.faces) {
        if (face.via === "substitution") notices.add(`${family.family} → ${face.sourceFamily}`);
        if (input.layoutOnly) continue;
        const font = session.admittedFontFace({
          family: family.family,
          style: face.style,
          weight: face.weight,
        });
        if (font)
          rules.push(
            `@font-face{font-family:${alias};font-style:${face.style};font-weight:${face.weight};src:url(data:font/ttf;base64,${base64(font.bytes)})}`,
          );
      }
    }
    const pages = [],
      images = [];
    const container = document.createElement("div");
    if (!input.layoutOnly) {
      const media = pictures(session, sheets, notices);
      paintSemanticLayout(container, layout, {
        ...(layout.revisionMarkup && { revisionMarkup: layout.revisionMarkup }),
        changeBars: input.mode === "all-markup" ? "all-markup" : "none",
        materialize: new Set(chosen.map((n) => n - 1)),
        fontAlias: (name) => aliases.get(name.toLowerCase()),
        defaultFontFamily: session.fontResolution.defaultFamily,
        imageUrlPort: { create: (handle) => media.get(handle.contentId) ?? "", revoke: () => {} },
      });
    }
    const css = rules.join("\n");
    const painted = container.querySelectorAll<HTMLElement>(".docx-page");
    for (const page of chosen) {
      signal?.throwIfAborted();
      const sheet = layout.pages[page - 1]!;
      const width = Math.ceil((sheet.box.width * 4) / 3),
        height = Math.ceil((sheet.box.height * 4) / 3);
      if (input.layoutOnly) {
        pages.push({ page, ...dimensions(width, height) });
        continue;
      }
      const element = painted[page - 1];
      if (!element) throw new Error("Missing Word page.");
      const shot = await raster(element, width, height, css);
      pages.push({ page, width: shot.width, height: shot.height });
      images.push({ mediaType: "image/png" as const, data: shot.data });
    }
    return { pageCount: layout.pages.length, pages, notices: [...notices], images };
  } finally {
    session.dispose();
  }
}

import { useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useGT } from "gt-react";
import { renderInkBlock } from "@scientfactory/ink";
import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
} from "@scientfactory/scientex";
import { useStableCallback } from "~/hooks/useStableCallback";
import { maskLatexSource } from "../latexSourceSyntax";
import { drawingSketch } from "./drawingSketch";

interface PreviewInput {
  draft: string;
  setup: string;
  wrap?: "inline" | "display" | undefined;
  /** Only the exact, unchanged image selected in the document. */
  artwork?: HTMLElement | undefined;
}

const closers = new Map([
  ["{", "}"],
  ["\\(", "\\)"],
  ["\\[", "\\]"],
]);

// During a partial edit, never project the prefix as though it were the entire formula.
function incomplete(source: string) {
  const pending: string[] = [];
  const live = maskLatexSource(source, { literals: true });
  const tokens = /\\(?:begin|end)\s*\{[^{}]*\}|\\.|\\$|[{}]|\${1,2}/gu;
  for (const [token] of live.matchAll(tokens)) {
    const closer = closers.get(token);
    if (closer) pending.push(closer);
    else if (token.startsWith("\\begin")) pending.push("\\end" + token.slice(token.indexOf("{")));
    else if (token.startsWith("\\end")) {
      if (pending.pop() !== "\\end" + token.slice(token.indexOf("{"))) return true;
    } else if (token.startsWith("$")) {
      if (pending.at(-1) === token) pending.pop();
      else pending.push(token);
    } else if (token === "\\") return true;
    else if (token === "}" || token === "\\)" || token === "\\]") {
      if (pending.pop() !== token) return true;
    }
  }
  return pending.length > 0;
}

// Use decoded pixels only. Never fetch a URL, open a file or run drawing code from a draft.
function loadedImage(artwork: HTMLElement) {
  const image = artwork.querySelector<HTMLImageElement>('img[data-latex-preview-state="ready"]');
  if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return null;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1024 / image.naturalWidth, 480 / image.naturalHeight);
  canvas.width = Math.max(1, Math.round(scale * image.naturalWidth));
  canvas.height = Math.max(1, Math.round(scale * image.naturalHeight));
  canvas.style.cssText =
    "display:block;max-width:100%;max-height:9rem;margin:auto;object-fit:contain";
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function renderPreview(input: PreviewInput, width: number, roots: Root[]) {
  const { draft, setup, wrap, artwork } = input;
  const source =
    wrap === "inline" ? "$" + draft + "$" : wrap === "display" ? "\\[" + draft + "\\]" : draft;
  if (incomplete(source)) return "incomplete";
  if (artwork) return loadedImage(artwork);
  if (/\\includegraphics\b/u.test(source)) return null;

  const snapshot = createLatexEditorSourceSnapshot(source, null, setup);
  const session = createHostedSession(compileScientex(source, 0, setup), snapshot, {
    write: () => ({ accepted: false, reason: "preview" }),
    reveal: () => {},
  });
  if (!session.paper.length || session.paper.length > 12) return null;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < session.paper.length; i++) {
    const block = session.paper.block(i);
    if (
      block.protectedBlock ||
      block.figure ||
      block.table?.cells.some((row) => row.some((cell) => cell.locked))
    )
      return null;
    const row = renderInkBlock(block, width, "", wrap ? 20 : 16);
    if (wrap) row.style.textAlign = "center";
    row.style.width = "100%";
    row.inert = true;
    if (row.querySelector("[data-ink-chip],[data-ink-inspect],[data-ink-figure],merror"))
      return null;
    for (const slot of row.querySelectorAll<HTMLElement>("[data-ink-artwork]")) {
      const art = session.artwork(i, slot.dataset.inkArtwork!);
      const sketch = art?.kind === "tikz" ? drawingSketch(art.code, setup) : null;
      if (!sketch) return null;
      const root = createRoot(slot);
      roots.push(root);
      root.render(sketch);
    }
    fragment.append(row);
  }
  if (wrap && !fragment.querySelector("math")) return null;
  if (!roots.length && !fragment.textContent?.trim() && !fragment.querySelector("table,math"))
    return null;
  return fragment;
}

export function InkLocalPreview({
  draft,
  setup,
  wrap,
  artwork,
  onAvailable,
}: PreviewInput & { onAvailable: (available: boolean) => void }) {
  const gt = useGT();
  const host = useRef<HTMLDivElement>(null);
  const report = useStableCallback(onAvailable);
  const sketches = useRef<Root[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispose independent sketch roots when the preview DOM unmounts
  useLayoutEffect(
    () => () => {
      const previous = sketches.current;
      sketches.current = [];
      if (previous.length) queueMicrotask(() => previous.forEach((root) => root.unmount()));
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce static Ink DOM replacement and cancel stale drafts before painting
  useLayoutEffect(() => {
    const target = host.current;
    if (!target) return;

    target.setAttribute("aria-busy", "true");
    const timer = window.setTimeout(() => {
      const roots: Root[] = [];
      let result: ReturnType<typeof renderPreview> = null;
      try {
        if (draft.length <= 16384 && draft.trim()) {
          const width = target.clientWidth || (target.parentElement?.clientWidth ?? 0) / 2;
          result = renderPreview({ draft, setup, wrap, artwork }, Math.max(180, width - 12), roots);
        }
      } catch {
        // A local rendering failure must never block source editing.
      }
      if (result === "incomplete" && target.hasChildNodes()) {
        target.style.opacity = "0.45";
        return;
      }
      sketches.current.forEach((root) => root.unmount());
      target.replaceChildren();
      const content = result === "incomplete" ? null : result;
      if (content) target.append(content);
      else roots.forEach((root) => root.unmount());
      sketches.current = content ? roots : [];
      target.style.opacity = "";
      target.removeAttribute("aria-busy");
      target.hidden = !content;
      report(content !== null);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [draft, setup, wrap, artwork, report]);

  return (
    <div
      ref={host}
      hidden
      className="scient-ink-local-preview"
      aria-label={gt`Local preview`}
      style={{
        minWidth: 0,
        background: "white",
        color: "#202020",
        padding: 4,
        overflow: "auto",
        maxHeight: "10rem",
      }}
    />
  );
}

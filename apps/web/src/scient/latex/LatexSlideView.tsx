import type { CSSProperties } from "react";
import { Extension, Mark } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { Plugin, Selection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { useGT } from "gt-react";
import { LatexProsePreview } from "./LatexProsePreview";
import {
  LATEX_BEAMER_MARK,
  isLatexSlideLayout,
  latexBeamerAtomParts,
  latexBeamerContents,
  latexTitlePageDeclared,
  type LatexContentsBlock,
} from "./latexBeamer";
import "./latexSlides.css";

/** Slides, their titles, columns, blocks, notes and overlay environments. */
export function LatexSlideView({ node }: Pick<NodeViewProps, "node">) {
  const gt = useGT();
  const layout = node.attrs.layout as Record<string, string | boolean | null | undefined>;
  const kind = String(layout.kind);
  if (kind === "slide")
    return (
      <NodeViewWrapper
        className="scient-latex-slide"
        data-align={layout.align}
        data-plain={layout.plain || undefined}
        data-poster={layout.poster || undefined}
        style={{ "--scient-latex-slide-aspect": layout.aspect } as CSSProperties}
      >
        <NodeViewContent className="scient-latex-slide-body" aria-label={gt`Slide`} />
      </NodeViewWrapper>
    );
  if (kind === "slideTitle") {
    const role = String(layout.role);
    return (
      <NodeViewWrapper
        className="scient-latex-slide-title"
        data-role={role}
        data-empty={node.textContent.trim() === "" || undefined}
      >
        <NodeViewContent
          aria-label={
            role === "subtitle"
              ? gt`Slide subtitle`
              : role === "block"
                ? gt`Block title`
                : gt`Slide title`
          }
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "slideColumns")
    return (
      <NodeViewWrapper className="scient-latex-slide-columns">
        <NodeViewContent className="scient-latex-slide-columns-body" aria-label={gt`Columns`} />
      </NodeViewWrapper>
    );
  if (kind === "slideBlock")
    return (
      <NodeViewWrapper className="scient-latex-slide-block" data-variant={layout.variant}>
        <NodeViewContent className="scient-latex-slide-block-body" aria-label={gt`Block`} />
      </NodeViewWrapper>
    );
  if (kind === "slideNote")
    return (
      <NodeViewWrapper className="scient-latex-slide-note">
        <NodeViewContent className="scient-latex-slide-region-body" aria-label={gt`Speaker note`} />
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper className="scient-latex-slide-region" data-layout={kind}>
      <NodeViewContent
        className="scient-latex-slide-region-body"
        aria-label={kind === "slideColumn" ? gt`Column` : gt`Overlay content`}
      />
    </NodeViewWrapper>
  );
}

/** Title page fields as TeX prints them; `\inst` marks and `\and` separators read as text. */
function titlePageSource(value: unknown): string {
  return String(value ?? "")
    .replace(/\\inst\s*\{[^{}]*\}/gu, "")
    .replace(/\\(?:and|samelineand)(?![A-Za-z@])/gu, ", ");
}

/** Sections and subsections of the deck, as Beamer's contents list shows them; else its source. */
function SlideContents({ editor, raw }: Pick<NodeViewProps, "editor"> & { raw: string }) {
  const entries = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const blocks: LatexContentsBlock[] = [];
      current?.state.doc.forEach((child, at) =>
        blocks.push({ type: child.type.name, attrs: child.attrs, text: child.textContent, at }),
      );
      return latexBeamerContents(raw, blocks);
    },
    // Typing elsewhere moves positions but leaves the list as it reads.
    equalityFn: (a, b) =>
      a === b ||
      (a !== null &&
        b !== null &&
        a.length === b.length &&
        a.every(
          (entry, index) => entry.level === b[index]?.level && entry.text === b[index]?.text,
        )),
  });
  if (!entries)
    return <code className="scient-latex-beamer-source">{raw.trim().split(/\r?\n/u)[0]}</code>;
  return (
    <ol className="scient-latex-slide-contents">
      {entries.map((entry) => (
        <li key={entry.at} data-level={entry.level}>
          {entry.text}
        </li>
      ))}
    </ol>
  );
}

/** The title page fields, or the command's source when the document body sets one. */
function SlideTitlePage({
  editor,
  raw,
  meta,
}: Pick<NodeViewProps, "editor"> & {
  raw: string;
  meta: Record<string, unknown>;
}) {
  const gt = useGT();
  const declared = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      let found = false;
      current?.state.doc.forEach((child) => {
        if (!found && typeof child.attrs.raw === "string")
          found = latexTitlePageDeclared(child.attrs.raw);
      });
      return found;
    },
  });
  if (declared)
    return <code className="scient-latex-beamer-source">{raw.trim().split(/\r?\n/u)[0]}</code>;
  return (
    <div className="scient-latex-slide-titlepage" aria-label={gt`Title page`}>
      {(["title", "subtitle", "author", "institute", "date"] as const).map((field) =>
        meta[field] ? (
          <div key={field} data-field={field}>
            <LatexProsePreview source={titlePageSource(meta[field])} editor={editor} />
          </div>
        ) : null,
      )}
    </div>
  );
}

/** Locked Beamer pieces: pause markers, the title page, contents and set-up commands. */
export function LatexBeamerPieceView({ node, editor, selected }: NodeViewProps) {
  const gt = useGT();
  const meta = (node.attrs.sourceMeta ?? {}) as Record<string, unknown>;
  const role = String(meta.role ?? "setup");
  const raw = String(node.attrs.raw ?? "");
  return (
    <NodeViewWrapper
      className="scient-latex-beamer-piece"
      data-role={role}
      data-selected={selected || undefined}
      contentEditable={false}
      title={raw}
    >
      {role === "titlepage" ? (
        <SlideTitlePage editor={editor} raw={raw} meta={meta} />
      ) : role === "contents" ? (
        <SlideContents editor={editor} raw={raw} />
      ) : role === "pause" ? (
        <span className="scient-latex-beamer-pause" aria-label={gt`Pause`} />
      ) : role === "text" ? (
        <LatexProsePreview source={raw} editor={editor} />
      ) : (
        <code className="scient-latex-beamer-source">{raw.trim().split(/\r?\n/u)[0]}</code>
      )}
    </NodeViewWrapper>
  );
}

/** Inline overlay commands: a small marker in place, or the alternatives `\alt` shows. */
export function LatexBeamerAtomView({ node, editor }: NodeViewProps) {
  const gt = useGT();
  const raw = String(node.attrs.raw ?? "");
  const { kind, parts } = latexBeamerAtomParts(raw);
  return (
    <NodeViewWrapper
      as="span"
      className="scient-latex-beamer-atom"
      data-kind={kind}
      title={raw}
      contentEditable={false}
    >
      {parts.length ? (
        // `\alt` has two alternatives and `\temporal` three, always in this order.
        (["before", "during", "after"] as const).slice(0, parts.length).map((slot, at) => (
          <span key={slot} className="scient-latex-beamer-alternative">
            <LatexProsePreview source={parts[at]!} editor={editor} />
          </span>
        ))
      ) : (
        <span aria-label={kind === "pause" ? gt`Pause` : gt`Overlay`} />
      )}
    </NodeViewWrapper>
  );
}

/** `\alert`, `\structure` and overlay wrappers; the attributes keep the exact source around the text. */
export const LatexBeamerMark = Mark.create({
  name: LATEX_BEAMER_MARK,
  priority: 1100,
  inclusive: false,
  excludes: "",
  addAttributes() {
    return {
      command: { default: "alert" },
      prefix: { default: "\\alert{" },
      suffix: { default: "}" },
      // Parts a wrapper from an equal one right before it; see `latexInlineWrapper`.
      run: { default: null },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-latex-beamer]",
        getAttrs: (element) => ({
          command: element.getAttribute("data-latex-beamer"),
          prefix: element.getAttribute("data-latex-beamer-prefix"),
          suffix: element.getAttribute("data-latex-beamer-suffix") ?? "}",
        }),
      },
    ];
  },
  renderHTML({ mark }) {
    return [
      "span",
      {
        "data-latex-beamer": String(mark.attrs.command),
        "data-latex-beamer-prefix": String(mark.attrs.prefix),
        "data-latex-beamer-suffix": String(mark.attrs.suffix),
        // Read back with the mark: two equal wrappers stay two.
        ...(mark.attrs.run ? { run: String(mark.attrs.run) } : {}),
      },
      0,
    ];
  },
});

/**
 * Inside a slide the caret goes straight from text to text. A gap stop stays
 * only between frames, where a section may be written.
 */
export const LatexSlideCaret = Extension.create({
  name: "latexSlideCaret",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, previous, state) {
          const gap = state.selection;
          if (!(gap instanceof GapCursor) || !transactions.some((item) => item.selectionSet))
            return null;
          if (!isLatexSlideLayout(gap.$from.parent.attrs.layout?.kind)) return null;
          const direction = gap.from >= previous.selection.from ? 1 : -1;
          const next =
            Selection.findFrom(gap.$from, direction, true) ??
            Selection.findFrom(gap.$from, -direction, true);
          if (!next) return null;
          // Leaving the frame, stop between frames first, as moving in does.
          if (next.$from.index(0) !== gap.$from.index(0)) {
            const edge = state.doc.resolve(
              direction > 0 ? gap.$from.after(1) : gap.$from.before(1),
            );
            // The class checks its own positions; its typings omit this helper.
            if ((GapCursor as unknown as { valid(at: typeof edge): boolean }).valid(edge))
              return state.tr.setSelection(new GapCursor(edge));
          }
          return state.tr.setSelection(next);
        },
      }),
    ];
  },
});

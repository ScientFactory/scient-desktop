import { useRef, useState, type CSSProperties } from "react";
import { Node as TiptapNode, type Editor } from "@tiptap/core";
import { splitBlockAs } from "@tiptap/pm/commands";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { algorithmKeywords } from "./latexAlgorithm";
import { LatexObjectToolbar } from "./LatexObjectToolbar";
import { LatexTextField } from "./LatexTextField";
import { latexEquationReferencesKey } from "./latexEquationReferences";
import { LatexAlgorithmControls } from "./LatexAlgorithmControls";
import { openFieldNow } from "../writing/menuCommand";
import { enterLatexObjectBody } from "./latexObjectCaret";
import { deleteEmptyAlgorithmStructure } from "./latexAlgorithmCommands";
import { T, useGT, Var } from "gt-react";

export function LatexAlgorithmView({
  node,
  editor,
  selected,
  getPos,
  updateAttributes,
  editable,
  draftKey,
}: Pick<
  NodeViewProps,
  "node" | "editor" | "selected" | "getPos" | "updateAttributes" | "deleteNode"
> & { editable: boolean; draftKey?: string | undefined }) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const [captionEditing, setCaptionEditing] = useState(false);
  const floating = node.attrs.layout.floating !== false;
  const captioned = node.attrs.layout.captioned === true;
  const caption = (title: string) =>
    updateAttributes({
      title,
      layout: {
        ...node.attrs.layout,
        captioned: title !== "",
        ...(title === "" ? { label: "" } : {}),
      },
    });
  const number = useEditorState({
    editor,
    selector: ({ editor }) => {
      const position = getPos();
      return typeof position === "number"
        ? (latexEquationReferencesKey.getState(editor.state)?.algorithms?.get(position)?.number ??
            null)
        : null;
    },
  });
  return (
    <NodeViewWrapper
      ref={root}
      className="scient-latex-algorithm"
      data-floating={floating || undefined}
      data-dialect={node.attrs.layout.dialect ?? undefined}
    >
      {floating && (captioned || captionEditing) && (
        <div className="scient-latex-algorithm-caption" contentEditable={false}>
          {captioned && (
            <strong>
              {number ? (
                <T>
                  Algorithm <Var>{number}</Var>
                </T>
              ) : (
                <T>Algorithm</T>
              )}
            </strong>
          )}
          <LatexTextField
            aria-label={gt`Algorithm caption`}
            prose
            rows={1}
            value={String(node.attrs.title)}
            draftKey={draftKey && `${draftKey}:caption`}
            disabled={!editable}
            onFocus={() => setCaptionEditing(true)}
            onBlur={() => setCaptionEditing(false)}
            onValueChange={caption}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              const at = getPos();
              if (typeof at === "number") enterLatexObjectBody(editor.view, at);
            }}
            onRemoveEmpty={() => {
              caption("");
              setCaptionEditing(false);
              const at = getPos();
              if (typeof at === "number") enterLatexObjectBody(editor.view, at);
            }}
          />
        </div>
      )}
      <NodeViewContent
        className="scient-latex-algorithm-body"
        aria-label={gt`Pseudocode`}
        data-latex-text-style={node.attrs.layout.fontSize ?? undefined}
      />
      <LatexObjectToolbar
        editor={editor}
        root={root}
        selected={selected}
        label={gt`Algorithm tools`}
        name={gt`Algorithm`}
        inline
      >
        <LatexAlgorithmControls
          node={node}
          editor={editor}
          getPos={getPos}
          updateAttributes={updateAttributes}
          editable={editable}
          draftKey={draftKey}
          onCaption={() => {
            openFieldNow(
              () => setCaptionEditing(true),
              () =>
                root.current?.querySelector<HTMLTextAreaElement>(
                  ".scient-latex-algorithm-caption textarea",
                ),
              { preventScroll: true },
            );
          }}
        />
      </LatexObjectToolbar>
    </NodeViewWrapper>
  );
}

function AlgorithmLineView({ node, editor, getPos }: NodeViewProps) {
  const layout = useEditorState({
    editor,
    selector: ({ editor }) => {
      const position = getPos();
      if (typeof position !== "number") return null;
      return (
        latexEquationReferencesKey.getState(editor.state)?.algorithmLines?.get(position) ?? null
      );
    },
  });
  const keyword = algorithmKeywords[String(node.attrs.command)] ?? algorithmKeywords.State!;
  return (
    <NodeViewWrapper
      className="scient-latex-algorithm-line"
      data-command={String(node.attrs.command)}
      style={{ "--algorithm-indent": layout?.indent ?? 0 } as CSSProperties}
    >
      <span className="scient-latex-algorithm-number" contentEditable={false}>
        {layout?.number}
      </span>
      <div className="scient-latex-algorithm-line-body">
        {keyword.prefix && <strong contentEditable={false}>{keyword.prefix} </strong>}
        <NodeViewContent<"span"> as="span" className="scient-latex-algorithm-line-content" />
        {keyword.suffix === ";" ? (
          <span contentEditable={false}>;</span>
        ) : (
          keyword.suffix && <strong contentEditable={false}> {keyword.suffix}</strong>
        )}
      </div>
    </NodeViewWrapper>
  );
}

/**
 * algorithm2e rows are pieces of brace structure, so Visual edits their text but never
 * splits, joins or adds rows. A key that would do so is consumed.
 */
function fixedAlgorithmRows(editor: Editor, edge: "start" | "end" | null) {
  const { selection } = editor.state;
  const { $from, $to } = selection;
  if ($from.parent.type.name !== "latexAlgorithmLine") return false;
  if ($from.node($from.depth - 1).attrs.layout?.dialect !== "algorithm2e") return false;
  if (edge === null || $from.parent !== $to.parent) return true;
  return (
    selection.empty &&
    (edge === "start" ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size)
  );
}

export const LatexAlgorithmLine = TiptapNode.create({
  name: "latexAlgorithmLine",
  group: "block",
  content: "inline*",
  defining: true,
  addAttributes() {
    return {
      command: { default: "State" },
      // The source row a Steps operation keeps; never copied, split or rendered.
      source: { default: null, rendered: false, keepOnSplit: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-algorithm-line]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-algorithm-line": "" }, 0];
  },
  addNodeView() {
    return ReactNodeViewRenderer(AlgorithmLineView, { contentDOMElementTag: "span" });
  },
  addKeyboardShortcuts() {
    return {
      Backspace: () =>
        fixedAlgorithmRows(this.editor, "start") || deleteEmptyAlgorithmStructure(this.editor),
      Delete: () =>
        fixedAlgorithmRows(this.editor, "end") || deleteEmptyAlgorithmStructure(this.editor),
      Enter: () => {
        if (this.editor.state.selection.$from.parent.type.name !== this.name) return false;
        if (fixedAlgorithmRows(this.editor, null)) return true;
        return splitBlockAs(() => ({ type: this.type, attrs: { command: "State" } }))(
          this.editor.state,
          this.editor.view.dispatch,
        );
      },
    };
  },
});

export const LatexAlgorithmComment = TiptapNode.create({
  name: "latexAlgorithmComment",
  group: "inline",
  inline: true,
  content: "inline*",
  isolating: true,
  addAttributes() {
    return {
      // algorithm2e `\tcc` prints a block comment.
      kind: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-kind"),
        renderHTML: (attributes) => (attributes.kind ? { "data-kind": attributes.kind } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-algorithm-comment]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      { ...HTMLAttributes, "data-algorithm-comment": "", class: "scient-latex-algorithm-comment" },
      0,
    ];
  },
});

import { closeHistory } from "prosemirror-history";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { MathInputController, type MathInputSnapshot } from "./controller";

/** Unhides and focuses an equation node's TeX source field, when it has one. */
function focusMathSource(
  view: EditorView,
  position: number,
): HTMLInputElement | HTMLTextAreaElement | null {
  const dom = view.nodeDOM(position) as HTMLElement | null;
  const field = dom?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    ".scient-markdown-math-source",
  );
  if (!field) return null;
  field.hidden = false;
  field.focus();
  return field;
}

/** Prose insertion uses schema nodes and the document's own history/serializer.
 * Existing equation fields register their own (inner) adapter. */
export function markdownMathController(
  getView: () => EditorView | null,
  retarget?: () => "selected" | "lost" | null,
): MathInputController {
  const read = (): MathInputSnapshot | null => {
    const view = getView();
    if (!view?.editable || view.composing) return null;
    const selection = view.state.selection;
    if (
      !(selection instanceof TextSelection) ||
      selection.$from.parent !== selection.$to.parent ||
      selection.$from.parent.type.spec.code
    )
      return null;
    if (
      selection.$from.marks().some((mark) => mark.type.name === "code" || mark.type.name === "link")
    )
      return null;
    let safe = true;
    view.state.doc.nodesBetween(selection.from, selection.to, (node) => {
      if ((node.isLeaf && !node.isText) || node.marks.some((mark) => mark.type.name === "code"))
        safe = false;
    });
    if (!safe) return null;
    const text = view.state.doc.textBetween(selection.from, selection.to, "", "");
    return {
      source: text,
      selection: { from: 0, to: text.length },
      format: "markdown",
      editable: true,
      identity: view.state.doc,
      location: `${selection.from}:${selection.to}`,
    };
  };
  return new MathInputController({
    read,
    ...(retarget ? { retarget } : {}),
    apply(expected, edit, display) {
      const view = getView();
      const current = read();
      if (
        !view ||
        !current ||
        current.source !== expected.source ||
        current.identity !== expected.identity ||
        current.location !== expected.location
      )
        return false;
      const opening = display ? "\n$$\n" : "\\(";
      const closing = display ? "\n$$\n" : "\\)";
      if (!edit.insert.startsWith(opening) || !edit.insert.endsWith(closing)) return false;
      const tex = edit.insert.slice(opening.length, -closing.length);
      const type = view.state.schema.nodes[display ? "display_math" : "inline_math"];
      if (!type) return false;
      const node = type.create({ tex, delimiter: display ? "$$" : "\\(", display });
      const tr = closeHistory(view.state.tr.replaceSelectionWith(node));
      // replaceSelectionWith may split a paragraph for display math. Locate the
      // inserted object through its identity, never by matching repeated TeX.
      let inserted = -1;
      tr.doc.descendants((child, pos) => {
        if (child === node) inserted = pos;
      });
      if (inserted < 0) return false;
      tr.setSelection(NodeSelection.create(tr.doc, inserted));
      view.dispatch(tr);
      focusMathSource(view, inserted)?.setSelectionRange(
        Math.max(0, edit.selection.from - opening.length),
        Math.max(0, edit.selection.to - opening.length),
      );
      return true;
    },
    focus() {
      const view = getView();
      if (view?.dom.contains(document.activeElement)) return;
      if (
        view?.state.selection instanceof NodeSelection &&
        focusMathSource(view, view.state.selection.from)
      )
        return;
      view?.focus();
    },
  });
}

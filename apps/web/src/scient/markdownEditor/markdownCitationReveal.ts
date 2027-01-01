import { EditorView as CodeMirrorView } from "@codemirror/view";
import type { FileCitation } from "@t3tools/contracts/fileCitations";
import { msg } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";
import { isMarkdownCitationTextRange, resolveMarkdownCitation } from "./markdownCitation";
import { openScientRichFenceSource } from "./nodes/codeBlockNodeView";
import type { ScientMarkdownEditorView } from "./prosemirror/view";

/** Paint a transient range, without selecting text, entering edit mode or writing the file. */
export function revealMarkdownCitation(
  controller: ScientMarkdownEditorView,
  citation: FileCitation,
  m: MessageResolver,
): () => void {
  const view = controller.view;
  const match = resolveMarkdownCitation(controller.session, citation);
  if (
    !view ||
    !match ||
    !isMarkdownCitationTextRange(controller, match, { allowRichFenceSource: true })
  ) {
    toastManager.add({
      type: "warning",
      title: m(msg("The quoted text has changed")),
      description: m(
        msg(
          "Showing the file. The saved quote is unchanged; its exact location could not be verified.",
        ),
      ),
    });
    return () => {};
  }
  const doc = view.state.doc;
  const start = doc.resolve(match.from);
  const codePosition = start.parent.type.name === "code_block" ? start.before() : null;
  const block = codePosition === null ? null : view.nodeDOM(codePosition);
  const richFence =
    block instanceof HTMLElement && block.hasAttribute("data-scient-markdown-rich-fence")
      ? block
      : null;
  if (richFence && !openScientRichFenceSource(richFence)) {
    toastManager.add({
      type: "warning",
      title: m(msg("Open the diagram source to show this quote")),
      description: m(
        msg("The saved quote is unchanged, but its source editor is not available here."),
      ),
    });
    return () => {};
  }
  const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
  let highlight: Highlight | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const frame = requestAnimationFrame(() => {
    if (disposed || view.state.doc !== doc || !view.dom.isConnected) return;
    const currentBlock = codePosition === null ? null : view.nodeDOM(codePosition);
    const currentBlockElement = currentBlock instanceof HTMLElement ? currentBlock : null;
    const codeDom = currentBlockElement?.querySelector<HTMLElement>(".cm-editor") ?? null;
    const code = codeDom ? CodeMirrorView.findFromDOM(codeDom) : null;
    if (code && codePosition !== null && currentBlockElement) {
      currentBlockElement.scrollIntoView({ block: "nearest" });
      code.dispatch({
        effects: CodeMirrorView.scrollIntoView(match.from - codePosition - 1, { y: "center" }),
      });
    } else if (richFence) {
      toastManager.add({
        type: "warning",
        title: m(msg("Could not open the diagram source")),
        description: m(
          msg("The saved quote is unchanged. Try opening the source and selecting it again."),
        ),
      });
      return;
    } else {
      const anchor = view.domAtPos(match.from).node;
      (anchor instanceof HTMLElement ? anchor : anchor.parentElement)?.scrollIntoView({
        block: "center",
      });
    }
    const ranges: Range[] = [];
    const add = (first: { node: Node; offset: number }, last: { node: Node; offset: number }) => {
      const range = view.dom.ownerDocument.createRange();
      range.setStart(first.node, first.offset);
      range.setEnd(last.node, last.offset);
      ranges.push(range);
    };
    if (code && codePosition !== null) {
      for (const visible of code.visibleRanges) {
        const from = Math.max(visible.from, match.from - codePosition - 1);
        const to = Math.min(visible.to, match.to - codePosition - 1);
        if (from < to) add(code.domAtPos(from), code.domAtPos(to));
      }
    } else add(view.domAtPos(match.from), view.domAtPos(match.to));
    if (registry && typeof Highlight !== "undefined") {
      highlight = new Highlight(...ranges);
      registry.set("scient-file-citation", highlight);
    }
    timer = setTimeout(dispose, 3_000);
  });
  const stop = controller.subscribe(() => {
    if (view.state.doc !== doc) dispose();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    stop();
    if (highlight && registry?.get("scient-file-citation") === highlight)
      registry.delete("scient-file-citation");
  };
  return dispose;
}

import type { MarkdownDocumentMode } from "@scientfactory/scient-markdown";
import { useEffect, useRef } from "react";

import { ScientMarkdownWidgetOutlet } from "./editorWidgetRoots";
import type { ScientMarkdownEditorView } from "./prosemirror/view";
import "./scient-markdown-editor.css";

// Panel and file-tree focus land on the scroller. Composer capture leaves its paging keys alone.
const readOnlyScrollProps = {
  tabIndex: -1,
  "aria-keyshortcuts": "Space Shift+Space",
  "data-workspace-focus-default": true,
  "data-file-content-focus": true,
};

export interface ScientMarkdownDocumentProps {
  readonly mode: MarkdownDocumentMode;
  /** The workspace owns the single session, save lane, and controller lifetime. */
  readonly controller: ScientMarkdownEditorView;
}

/**
 * React lifetime adapter for one persistent ProseMirror view. Changing mode
 * only changes EditorView props; it never swaps the rendered document DOM.
 */
export function ScientMarkdownDocument(props: ScientMarkdownDocumentProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the imperative markdown controller into the host DOM node
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    props.controller.mount(host);
  }, [props.controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the mode to the imperative markdown controller when it changes
  useEffect(() => props.controller.setMode(props.mode), [props.controller, props.mode]);

  return (
    <div
      className="scient-markdown-document-shell"
      {...(props.mode === "read" ? readOnlyScrollProps : {})}
      onClick={(event) => {
        if (event.target === event.currentTarget || event.target === hostRef.current) {
          props.controller.focus();
        }
      }}
    >
      <div ref={hostRef} className="scient-markdown-document-host" />
      {/* After the host, so its ref is set when the outlet registers (a layout effect), and before
          the controller mounts into it (an effect) and creates node views. */}
      <ScientMarkdownWidgetOutlet scopeRef={hostRef} />
    </div>
  );
}

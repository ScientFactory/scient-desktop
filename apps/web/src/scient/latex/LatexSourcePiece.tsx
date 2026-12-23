import { NodeSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useGT } from "gt-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { LATEX_SOURCE_PIECE_EDIT_EVENT } from "./latexSourcePieces";

export const LatexSourcePieceContext = createContext<{
  readonly open: (position: number, original: string) => boolean;
} | null>(null);

function useNodePosition(editor: NodeViewProps["editor"], getPos: () => number | undefined) {
  const read = () => {
    try {
      return getPos();
    } catch {
      return undefined;
    }
  };
  const subscribe = (changed: () => void) => {
    editor.on("transaction", changed);
    return () => {
      editor.off("transaction", changed);
    };
  };
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * A call Visual keeps as exact source. It shows that source; Apply or Delete are the only
 * ways to change it. A changed draft stays open until it is applied or cancelled.
 */
export function LatexSourcePieceView({
  node,
  editor,
  getPos,
  selected,
  preview,
}: Pick<NodeViewProps, "node" | "editor" | "getPos" | "selected"> & { preview?: ReactNode }) {
  const gt = useGT();
  const pieces = useContext(LatexSourcePieceContext);
  const raw = String(node.attrs.raw ?? "");
  // An empty wrapper writes nothing itself: it shows its wrapper's source.
  const shown = raw || String(node.attrs.argument ?? "");
  const chip = useRef<HTMLSpanElement>(null);
  const position = useNodePosition(editor, getPos);
  const openSource = () => {
    if (typeof position === "number") pieces?.open(position, raw);
  };
  const openRef = useRef(openSource);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the open callback for the keyboard command to call
  useLayoutEffect(() => {
    openRef.current = openSource;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the keyboard command that opens this chip's source
  useEffect(() => {
    const element = chip.current;
    const edit = () => openRef.current();
    element?.addEventListener(LATEX_SOURCE_PIECE_EDIT_EVENT, edit);
    return () => element?.removeEventListener(LATEX_SOURCE_PIECE_EDIT_EVENT, edit);
  }, []);
  return (
    <NodeViewWrapper
      as="span"
      className={preview ? undefined : "scient-latex-source-piece"}
      data-paged-passive-root={preview ? "macro" : undefined}
      contentEditable={false}
    >
      <span
        ref={chip}
        data-source-piece-chip=""
        data-literal-table={(!preview && node.attrs.linkText === "drawing-table") || undefined}
        role="button"
        aria-label={gt`LaTeX source ${shown}`}
        tabIndex={0}
        aria-pressed={selected}
        onFocus={() => {
          if (!editor.isDestroyed && typeof position === "number" && !selected)
            editor.view.dispatch(
              editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
            );
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          openSource();
        }}
      >
        {preview ?? shown}
      </span>
    </NodeViewWrapper>
  );
}

import { NodeSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { T, useGT } from "gt-react";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { LatexObjectToolbar } from "./LatexObjectToolbar";
import { LATEX_SOURCE_PIECE_EDIT_EVENT } from "./latexSourcePieces";

/** The open source draft of one locked atom, captured from the source it was opened on. */
export interface LatexSourcePieceDraft {
  readonly position: number;
  readonly original: string;
  readonly draft: string;
}

/**
 * The editor owns a piece's draft, so it survives this view being redrawn and is checked
 * against the source it was opened on. Each write is one explicit, undoable source edit.
 */
export const LatexSourcePieceContext = createContext<{
  readonly active: LatexSourcePieceDraft | null;
  readonly open: (position: number, original: string) => boolean;
  readonly change: (draft: string) => void;
  readonly cancel: () => void;
  readonly apply: () => boolean;
  readonly remove: (position: number, original: string) => boolean;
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
}: Pick<NodeViewProps, "node" | "editor" | "getPos" | "selected">) {
  const gt = useGT();
  const pieces = useContext(LatexSourcePieceContext);
  const raw = String(node.attrs.raw ?? "");
  // An empty wrapper writes nothing itself: it shows its wrapper's source.
  const shown = raw || String(node.attrs.argument ?? "");
  const chip = useRef<HTMLSpanElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const selectedOnPress = useRef(false);
  const position = useNodePosition(editor, getPos);
  const active = pieces?.active ?? null;
  const own = active !== null && active.position === position;
  const dirty = own && active.draft !== active.original;
  // A clean draft opened on other bytes belongs to a chip that is no longer here.
  const open = own && (dirty || active.original === raw);
  const draft = open ? active.draft : raw;
  const editable = pieces !== null && editor.isEditable;
  const restoreSelection = () => {
    if (typeof position !== "number" || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
    );
    editor.view.focus();
  };
  const openSource = () => {
    if (editable && typeof position === "number") pieces.open(position, raw);
  };
  const cancel = () => {
    pieces?.cancel();
    restoreSelection();
  };
  const apply = () => {
    if (!dirty) return cancel();
    // A refused draft stays open with its text.
    if (pieces?.apply()) editor.view.focus();
  };
  const remove = () => {
    if (typeof position === "number" && editable) pieces.remove(position, raw);
  };
  // Shows the chip's exact bytes in Source, through the editor's source reveal.
  const revealSource = () => {
    const element = chip.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    element.dispatchEvent(
      new CustomEvent("scient-latex-reveal-source", {
        bubbles: true,
        detail: { left: box.left + box.width / 2, top: box.top + box.height / 2 },
      }),
    );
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
    <NodeViewWrapper as="span" className="scient-latex-source-piece" contentEditable={false}>
      <span
        ref={chip}
        data-source-piece-chip=""
        role="button"
        aria-label={gt`LaTeX source ${shown}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-dirty={dirty || undefined}
        // The press that selects the chip does not also open it.
        onPointerDown={() => {
          selectedOnPress.current = selected;
        }}
        onClick={() => {
          if (selectedOnPress.current) openSource();
        }}
      >
        {shown.trim()}
      </span>
      <LatexObjectToolbar
        editor={editor}
        root={chip}
        selected={selected}
        label={gt`LaTeX source`}
        name="source"
        inline
      >
        <Button size="compact" variant="ghost" disabled={!editable} onClick={openSource}>
          <T>Edit LaTeX</T>
        </Button>
        <Button size="compact" variant="ghost" onClick={revealSource}>
          <T>Open Source</T>
        </Button>
        <Button size="compact" variant="ghost" disabled={!editable} onClick={remove}>
          <T>Delete</T>
        </Button>
      </LatexObjectToolbar>
      <Popover
        modal={false}
        open={open}
        onOpenChange={(next, details) => {
          if (next) return;
          // Only Escape or Cancel discards a changed draft.
          if (details.reason === "escape-key") cancel();
          else if (!dirty) pieces?.cancel();
        }}
      >
        <PopoverPopup
          anchor={chip}
          align="start"
          width="md"
          padding="tight"
          initialFocus={field}
          finalFocus={false}
          data-dock-command-scope="latex"
          data-keybinding-capture=""
        >
          <div className="grid gap-2">
            <textarea
              ref={field}
              className="scient-latex-source-piece-field"
              aria-label={gt`Piece LaTeX source`}
              rows={Math.min(8, Math.max(2, draft.split(/\r?\n/u).length))}
              spellCheck={false}
              value={draft}
              onChange={(event) => pieces?.change(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  apply();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  cancel();
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <Button size="xs" type="button" variant="outline" onClick={cancel}>
                <T>Cancel</T>
              </Button>
              <Button size="xs" type="button" disabled={!dirty} onClick={apply}>
                <T>Apply LaTeX</T>
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </NodeViewWrapper>
  );
}

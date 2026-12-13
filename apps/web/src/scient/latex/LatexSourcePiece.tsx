import { NodeSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { T, useGT } from "gt-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { LatexObjectToolbar } from "./LatexObjectToolbar";
import { LATEX_SOURCE_PIECE_EDIT_EVENT } from "./latexSourcePieces";

/** Writes one locked atom's source as an explicit, undoable source edit. */
export const LatexSourcePieceContext = createContext<{
  readonly apply: (position: number, original: string, draft: string) => boolean;
} | null>(null);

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
  const chip = useRef<HTMLSpanElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const selectedOnPress = useRef(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(raw);
  const dirty = draft !== raw;
  const editable = pieces !== null && editor.isEditable;
  const position = () => {
    try {
      return getPos();
    } catch {
      return undefined;
    }
  };
  const restoreSelection = () => {
    const at = position();
    if (typeof at !== "number" || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
    editor.view.focus();
  };
  const openSource = () => {
    if (!editable) return;
    if (!dirty) setDraft(raw);
    setOpen(true);
  };
  const cancel = () => {
    setDraft(raw);
    setOpen(false);
    restoreSelection();
  };
  const apply = () => {
    const at = position();
    if (!dirty) return cancel();
    // A refused draft stays open with its text.
    if (typeof at === "number" && pieces?.apply(at, raw, draft)) {
      setOpen(false);
      editor.view.focus();
    }
  };
  const remove = () => {
    const at = position();
    if (typeof at === "number" && editable) pieces?.apply(at, raw, "");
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
        aria-label={gt`LaTeX source ${raw}`}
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
        {raw.trim()}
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
          else if (!dirty) setOpen(false);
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
              onChange={(event) => setDraft(event.currentTarget.value)}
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

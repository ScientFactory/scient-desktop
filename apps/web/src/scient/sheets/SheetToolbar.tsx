import { useGT, useMessages } from "gt-react";
import { Redo2Icon, SaveIcon, TypeIcon, Undo2Icon, XIcon } from "lucide-react";
import { use, useSyncExternalStore } from "react";
import { FileSurfaceAction } from "~/components/files/fileSurfaceChrome";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { workspaceAreaProps } from "~/lib/workspaceFocus";

import { FileNotice } from "../fileSurfaces/FileNotice";
import { sheetMessage } from "./sheetMessages";
import type { SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";
import { SheetFormatTools } from "./SheetFormatTools";

/** Undo, the look of the selected cells, the text mark for a column, the selected cell's formula and Save, with whatever stands in the way of saving. */
export function SheetToolbar({ editing }: { readonly editing: SheetDocument }) {
  const state = useSyncExternalStore(editing.subscribe, editing.snapshot);
  const host = use(SheetEditContext);
  const gt = useGT();
  const m = useMessages();
  const { mode, message, grid } = state;
  const ready = state.editable && !state.moving;
  if (mode === "reading" || mode === "elsewhere")
    return (
      <FileNotice
        info
        label={
          mode === "elsewhere"
            ? gt`Open for editing in another window.`
            : gt`Scient can only show this workbook.`
        }
      />
    );
  const keepAsText = () => {
    if (!grid || state.marked) return;
    const { left, right } = grid.range();
    // A whole selected row is no wish to mark every column of the sheet.
    const last = Math.min(right, Math.max(left, grid.used()?.right ?? left));
    for (let col = left; col <= last; col++)
      void editing.press({ kind: "markText", sheet: grid.sheet, col });
  };
  const unsaved = state.dirty || state.typing;
  const unplaced = message?.kind === "unplaced" ? message : undefined;
  const text = message && !unplaced && sheetMessage(message, m, state);
  const download = async () => {
    const bytes = await editing.mine();
    const name = host?.file.relativePath.split("/").at(-1);
    if (!bytes || name === undefined) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes]));
    link.download = name.replace(/(?=\.[^.]*$)/, ` (${gt`my edits`})`);
    link.click();
    editing.tookMine();
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  };
  return (
    <>
      <div
        data-sheet-toolbar=""
        {...workspaceAreaProps("sheet-tools", 6)}
        // Before the tooltip of the button takes the key for itself.
        onKeyDownCapture={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          grid?.root.focus({ preventScroll: true });
        }}
        className="@container/sheet-tools flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-2"
      >
        <FileSurfaceAction
          label={gt`Undo`}
          disabled={!ready || (!state.canUndo && !state.typing)}
          focusableWhenDisabled
          onPress={() => void editing.press({ kind: "undo" })}
        >
          <Undo2Icon />
        </FileSurfaceAction>
        <FileSurfaceAction
          label={gt`Redo`}
          disabled={!ready || !state.canRedo}
          focusableWhenDisabled
          onPress={() => void editing.press({ kind: "redo" })}
        >
          <Redo2Icon />
        </FileSurfaceAction>
        <SheetFormatTools editing={editing} />
        <FileSurfaceAction
          label={gt`Keep this column as text`}
          pressed={state.marked}
          disabled={!ready}
          focusableWhenDisabled
          onPress={keepAsText}
        >
          <TypeIcon />
        </FileSurfaceAction>
        <div ref={editing.placeBar} className="flex min-w-0 flex-1 items-center" />
        <div className="relative">
          <FileSurfaceAction
            label={gt`Save`}
            disabled={!unsaved || state.saving || state.changed || !ready}
            focusableWhenDisabled
            onPress={() => void editing.save()}
          >
            {state.saving ? <Spinner /> : <SaveIcon />}
          </FileSurfaceAction>
          {unsaved && !state.saving ? (
            <span
              role="img"
              aria-label={gt`Unsaved edits`}
              className="pointer-events-none absolute end-1 top-1 size-1.5 rounded-full bg-primary ring-2 ring-background"
            />
          ) : null}
        </div>
      </div>
      {state.changed && host ? (
        <FileNotice
          wrap
          label={
            unplaced
              ? sheetMessage(unplaced, m, state).label
              : state.unsure
                ? gt`Your last edits are not in the file.`
                : gt`The file changed. Your edits are not in it.`
          }
          detail={unplaced && sheetMessage(unplaced, m).detail}
        >
          {unplaced ? (
            <Button size="compact-sm" variant="outline" onClick={() => void download()}>
              {gt`Download my version`}
            </Button>
          ) : (
            <Button size="compact-sm" variant="outline" onClick={() => host.reload("keep")}>
              {gt`Keep my edits`}
            </Button>
          )}
          <Button size="compact-sm" variant="outline" onClick={() => host.reload("discard")}>
            {gt`Discard`}
          </Button>
        </FileNotice>
      ) : null}
      {text ? (
        <FileNotice wrap label={text.label} detail={text.detail}>
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Dismiss`}
            onClick={() => editing.dismiss("message")}
          >
            <XIcon />
          </Button>
        </FileNotice>
      ) : null}
    </>
  );
}

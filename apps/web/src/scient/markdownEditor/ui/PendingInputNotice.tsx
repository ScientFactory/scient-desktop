import { T, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";

import type { ScientMarkdownPendingWriteback } from "../prosemirror/session";

/** Why input the file could not take is still open, here or in another editor of the document. */
export function PendingInputNotice(props: {
  /** This editor's own refused input. */
  readonly pending: ScientMarkdownPendingWriteback | null;
  /** Whether another open editor holds refused input, which makes this one read-only. */
  readonly heldElsewhere: boolean;
  readonly onUndo: () => void;
}) {
  const { pending, heldElsewhere, onUndo } = props;
  if (heldElsewhere)
    return (
      <div role="status" className="px-3 py-2 text-sm">
        <T>
          This document has unfinished input in another open editor. Return there to correct or undo
          it before editing here.
        </T>
      </div>
    );
  if (pending === null) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
      <span>
        <T>
          <Var>{pending.message}</Var> Your input remains open here. Correct it or undo the change.
          It is not saved or protected against an app restart.
        </T>
      </span>
      <Button size="xs" variant="ghost" onClick={onUndo}>
        <T context="button, undoes the last change">Undo</T>
      </Button>
      <Button
        size="xs"
        variant="ghost"
        onClick={() =>
          void writeTextToClipboard(
            JSON.stringify(pending.document.toJSON(), null, 2),
            namedClipboardTarget("pending document input"),
          )
        }
      >
        <T>Copy recovery data</T>
      </Button>
    </div>
  );
}

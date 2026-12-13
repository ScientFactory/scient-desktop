import { msg } from "gt-react";
import { useEffect, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { ScientMarkdownDocument } from "~/scient/markdownEditor/ScientMarkdownDocument";
import { ScientMarkdownEditorView } from "~/scient/markdownEditor/prosemirror/view";

/**
 * A Text cell that is not being edited, drawn read only by the same editor that edits it, so every
 * construct (tables, code, lists, maths, footnotes) keeps its size and place when clicked into.
 */
export default function NotebookTextReading(props: { readonly source: string }) {
  const [view] = useState(
    () =>
      new ScientMarkdownEditorView({
        source: props.source,
        revision: "notebook-cell",
        mode: "read",
        ariaLabel: m(msg("Text cell")),
        // A read-only link would otherwise navigate the window.
        onOpenLink: (target) => {
          if (!/^(?:https?:|mailto:)/iu.test(target)) return;
          void readLocalApi()
            ?.shell.openExternal(target)
            .catch((error: unknown) => {
              toastManager.add({
                type: "error",
                title: m(msg("Unable to open link")),
                description:
                  error instanceof Error ? error.message : m(msg("The link could not open.")),
              });
            });
        },
      }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the read-only view is an imperative editor owned for this mount.
  useEffect(() => () => view.destroy(), [view]);
  return (
    <div className="min-w-0 [&_.ProseMirror]:min-h-0! [&_.ProseMirror]:p-0!">
      <ScientMarkdownDocument mode="read" controller={view} />
    </div>
  );
}

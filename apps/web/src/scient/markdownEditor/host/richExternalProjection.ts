import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { RenderedUpdates, RenderedUpdateWork } from "./renderedUpdates";

/**
 * Shows changes to the file in Rendered. The document asks for each one. While more urgent work
 * goes first, a composition runs or the worker parses, the change is deferred, and the document
 * then asks again with the file as it is by then. On refusal, Source takes the document through
 * `onRefused`.
 */
export function registerRichExternalProjection(
  controller: ScientMarkdownEditorView,
  updates: RenderedUpdates,
  persistence: MarkdownPersistenceLease,
  onShown: (editVersion: number) => void,
  onRefused: (error: Error) => void,
  historyHoldsChanges: () => boolean,
): () => void {
  const { session } = controller;
  /** The change the document asks for, until its round. */
  let asked: MarkdownExternalUpdate | null = null;
  /** The change last prepared, and the editor document it was prepared against. */
  let attempt: { readonly update: MarkdownExternalUpdate; readonly doc: ProseMirrorNode } | null =
    null;
  /** What came of it, kept until the document asks for it again. */
  let result: ScientReadySourceUpdate | Error | null = null;
  /** The document is asking right now: it need not be told to ask again. */
  let asking = false;
  let refused = false;
  let detached = false;

  const work: RenderedUpdateWork = {
    round: () => {
      const update = asked;
      // Prepared in this round or not at all: after a wait the file is read again.
      asked = null;
      const behind = session.session.draftSource !== persistence.getSnapshot().draftSource;
      if (behind || controller.isComposing()) return "wait";
      if (update !== null) attempt = { update, doc: session.state.doc };
      return update;
    },
    show: (ready) => {
      result = ready;
      return "done";
    },
    ended: (error) => {
      if (error !== null) result = error;
      if (!asking) persistence.resumeExternalUpdates();
    },
  };

  /** The result for `update`, if the editor has not changed since. */
  const resultFor = (update: MarkdownExternalUpdate) =>
    attempt !== null &&
    attempt.doc === session.state.doc &&
    attempt.update.editVersion === update.editVersion &&
    attempt.update.previousSource === update.previousSource &&
    attempt.update.source === update.source
      ? result
      : null;

  const refuse = (error: Error) => {
    if (!refused) {
      refused = true;
      // After this round: Source takes the document and asks again with its own projection.
      queueMicrotask(() => {
        if (!detached) onRefused(error);
      });
    }
    return "defer" as const;
  };

  const unregister = persistence.registerExternalProjection((update) => {
    if (detached || session.pendingWriteback !== null) return null;
    // The writer's step goes first: a parse for this change would cancel the step's.
    if (historyHoldsChanges()) return "defer";
    if (resultFor(update) === null) {
      if (updates.has("outside")) return "defer";
      result = null;
      asked = update;
      asking = true;
      try {
        updates.run("outside", work);
      } finally {
        asking = false;
      }
    }
    const ready = resultFor(update);
    if (ready === null) return "defer";
    if (ready instanceof Error) return refuse(ready);
    return () => {
      result = null;
      // Thrown: the coordinator keeps both texts and handles it as an update the view cannot show.
      if (!controller.applyPreparedSourceUpdate(ready, { patches: update.patches }))
        throw new Error("The Rendered view changed before the outside change could be shown.");
      onShown(update.editVersion);
    };
  });

  return () => {
    if (detached) return;
    detached = true;
    updates.stop("outside");
    // Unregistering resumes the document if it was waiting on this view.
    unregister();
  };
}

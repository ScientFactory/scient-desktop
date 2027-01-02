import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { RenderedUpdates, RenderedUpdateWork } from "./renderedUpdates";

/**
 * Shows changes to the file in Rendered. The document asks for each one and shows it in all its
 * editors at once, so a result is kept here until every editor has one. A deferred change is work
 * of the owner, which has the document ask again, with the file as it is by then, once this
 * editor may take it. On refusal, Source takes the document through `onRefused`.
 */
export function registerRichExternalProjection(
  controller: ScientMarkdownEditorView,
  updates: RenderedUpdates,
  persistence: MarkdownPersistenceLease,
  onShown: (editVersion: number) => void,
  onRefused: (error: Error) => void,
): () => void {
  const { session } = controller;
  /** The change the document is asking for right now; prepared then or not at all. */
  let asked: MarkdownExternalUpdate | null = null;
  /** The change last prepared, and the editor document it was prepared against. */
  let attempt: { readonly update: MarkdownExternalUpdate; readonly doc: ProseMirrorNode } | null =
    null;
  /** What came of it, kept until the document asks for it again. */
  let result: ScientReadySourceUpdate | Error | null = null;
  let refused = false;
  let detached = false;

  const work: RenderedUpdateWork = {
    round: () => {
      if (session.session.draftSource !== persistence.getSnapshot().draftSource) return "wait";
      if (asked !== null) {
        attempt = { update: asked, doc: session.state.doc };
        result = null;
      }
      return asked;
    },
    show: (ready) => {
      result = ready;
      return "done";
    },
    ended: (error) => {
      if (error !== null) result = error;
      if (asked === null) persistence.resumeExternalUpdates();
    },
  };

  /** The result for `update`, if the editor may take it now and has not changed since. */
  const resultFor = (update: MarkdownExternalUpdate) =>
    updates.mayShow("outside") &&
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

  const prepare = (update: MarkdownExternalUpdate) => {
    if (detached || session.pendingWriteback !== null) return null;
    if (resultFor(update) === null) {
      asked = update;
      try {
        updates.run("outside", work);
      } finally {
        asked = null;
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
  };

  /**
   * Undo and redo steps go first, also before a change that cannot be merged with the text they
   * pass through: the work's turn comes after them, and has the document ask again.
   */
  const waits = () => {
    if (detached || !updates.has("step")) return false;
    updates.run("outside", work);
    return true;
  };

  const unregister = persistence.registerExternalProjection(prepare, waits);

  return () => {
    if (detached) return;
    detached = true;
    updates.stop("outside");
    // Unregistering resumes the document if it was waiting on this view.
    unregister();
  };
}

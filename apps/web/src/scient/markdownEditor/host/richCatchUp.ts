import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { RenderedUpdates, RenderedUpdateWork } from "./renderedUpdates";
import { viewCatchUpPatches } from "./viewCatchUp";

interface RichCatchUpBindings {
  readonly controller: ScientMarkdownEditorView;
  readonly updates: RenderedUpdates;
  readonly persistence: () => MarkdownPersistenceLease;
  /** The accepted version the view last showed. */
  readonly shownVersion: () => number;
  /** Records the version the view now shows. */
  readonly onShown: (version: number) => void;
  /** Whether the view may still follow the document (it is shown and takes input). */
  readonly isActive: () => boolean;
  /**
   * Rendered cannot show the document's text (`MarkdownLedgerRefusedError`), or could not catch
   * up with it: Source takes the document.
   */
  readonly handOff: (error: unknown) => void;
  /** The view started or stopped waiting for a long parse; it takes no input meanwhile. */
  readonly onBehindChange: (behind: boolean) => void;
}

export interface RichCatchUp {
  /** Brings the view to the accepted document: at once when the text is the same or near. */
  synchronize(): void;
  /**
   * The same for a view without input: true once it shows the accepted document, whatever changes
   * meanwhile; false when aborted or while it holds a refused edit. Throws or rejects when it
   * cannot show the document.
   */
  prepare(signal: AbortSignal): boolean | Promise<boolean>;
  /** The view shows other text than the document and waits for a parse: it must not edit. */
  isBehind(): boolean;
  /** The view went dormant: what it waited for is dropped, and prepared when it is shown again. */
  stop(): void;
}

/**
 * After a restore, conflict choice or refused edit, the document may be ahead of Rendered.
 * Apply small changes immediately. Keep the view read-only during a whole parse in the worker.
 * Hand off to Source if parsing fails or the view keeps falling behind.
 */
export function createRichCatchUp(bindings: RichCatchUpBindings): RichCatchUp {
  const { controller, updates } = bindings;
  let behind = false;
  /** The document's version at the last round: a newer one waits until the document holds still. */
  let seen: number | null = null;
  /** Takes the outcome when the view switch asked, not the shown view. */
  let preparing: ((outcome: boolean | Error) => void) | null = null;

  const setBehind = (next: boolean) => {
    if (behind === next) return;
    behind = next;
    bindings.onBehindChange(next);
  };
  const accepted = () => bindings.persistence().getSnapshot();
  const isShown = () => controller.session.session.draftSource === accepted().draftSource;

  /** The view shows the document's text: its baseline, revision and conflict state follow. */
  const caughtUp = () => {
    const snapshot = accepted();
    controller.synchronizePersistence(snapshot);
    bindings.onShown(snapshot.editVersion);
    if (!behind) return;
    setBehind(false);
    // An outside change waited for this view to show the document.
    bindings.persistence().resumeExternalUpdates();
  };

  const work: RenderedUpdateWork = {
    round: () => {
      const { draftSource: source, editVersion } = accepted();
      // A refused rich edit is held until it is corrected or undone; the document waits for it.
      if (isShown() || controller.session.pendingWriteback !== null) return null;
      // Read-only now would end the composition; its text is refused (an older version) and the
      // view catches up once it has settled.
      if (preparing === null && controller.isComposing()) return "wait";
      const moved = seen !== null && seen !== editVersion;
      seen = editVersion;
      if (moved) return "wait";
      const previousSource = controller.session.session.draftSource;
      const patches = viewCatchUpPatches(
        bindings.persistence(),
        previousSource,
        bindings.shownVersion(),
        { source, editVersion },
      );
      return { previousSource, source, patches, editVersion };
    },
    pending: () => {
      if (preparing === null) setBehind(true);
    },
    show: (ready, change) => {
      const before = accepted().editVersion;
      // Passing the patches keeps a writer in a nested field there, with the caret moved past them.
      if (!controller.applyPreparedSourceUpdate(ready, { patches: change.patches })) return "again";
      bindings.onShown(change.editVersion);
      if (isShown()) return "done";
      // The document moved during the parse; not counted, unless showing it is what moved it.
      return accepted().editVersion === before ? "next" : "again";
    },
    ended: (error) => {
      // Refused, but the document has moved on: its newest text is what counts.
      if (error instanceof MarkdownLedgerRefusedError && seen !== accepted().editVersion)
        return updates.run("document", work);
      seen = null;
      if (error === null && isShown()) caughtUp();
      if (preparing !== null) preparing(error ?? isShown());
      else if (error !== null && bindings.isActive()) bindings.handOff(error);
    },
  };

  const stopWork = () => {
    updates.stop("document");
    seen = null;
  };

  return {
    synchronize: () => {
      if (!bindings.isActive()) return;
      if (!isShown()) return updates.run("document", work);
      stopWork();
      caughtUp();
    },
    prepare: (signal) => {
      preparing?.(false);
      stopWork();
      let outcome = null as boolean | Error | null;
      const { promise, resolve } = Promise.withResolvers<void>();
      const finish = (next: boolean | Error) => {
        outcome = next;
        preparing = null;
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        stopWork();
        finish(false);
      };
      const result = () => {
        if (outcome instanceof Error) throw outcome;
        return outcome === true;
      };
      preparing = finish;
      signal.addEventListener("abort", abort, { once: true });
      updates.run("document", work);
      return outcome === null ? promise.then(result) : result();
    },
    isBehind: () => behind,
    stop: () => {
      if (preparing === null) stopWork();
      setBehind(false);
    },
  };
}

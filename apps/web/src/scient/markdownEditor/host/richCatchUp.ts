import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientSourceUpdateOutcome } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { MarkdownViewTarget } from "./markdownViewSwitch";
import { viewCatchUpPatches, type ViewCatchUpPatch } from "./viewCatchUp";

/**
 * Outdated or cancelled catch-ups in a row before Rendered gives the document to Source. Each
 * waits twice as long as the one before, from `RETRY_DELAY_MS`.
 */
const MAX_ATTEMPTS = 6;
const RETRY_DELAY_MS = 100;
/** While an input method composes, the view is asked again at least this often. */
const COMPOSITION_RECHECK_MS = 1_000;

export interface RichCatchUpBindings {
  readonly controller: ScientMarkdownEditorView;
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
  /** The view shows other text than the document and waits for a parse: it must not edit. */
  isBehind(): boolean;
  /** The view went dormant: what it waited for is dropped, and prepared when it is shown again. */
  stop(): void;
  dispose(): void;
}

/**
 * After a restore, conflict choice or refused edit, the document may be ahead of Rendered.
 * Apply small changes immediately. Keep the view read-only during a whole parse in the worker.
 * Hand off to Source if parsing fails or repeated cancellations prevent progress.
 */
export function createRichCatchUp(bindings: RichCatchUpBindings): RichCatchUp {
  const { controller } = bindings;
  let run: { readonly target: MarkdownViewTarget; readonly cancel: () => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitingForComposition = false;
  let behind = false;
  let attempts = 0;
  let disposed = false;

  const setBehind = (next: boolean) => {
    if (behind === next) return;
    behind = next;
    bindings.onBehindChange(next);
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const stopRun = () => {
    const current = run;
    run = null;
    current?.cancel();
    clearTimer();
    waitingForComposition = false;
  };
  const later = (delay: number) => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      synchronize();
    }, delay);
  };
  const handOff = (error: unknown) => {
    stopRun();
    attempts = 0;
    bindings.handOff(error);
  };

  const settle = (outcome: ScientSourceUpdateOutcome, patches: ViewCatchUpPatch[]): void => {
    if (disposed || !bindings.isActive()) return;
    if (outcome.kind === "failed") return handOff(new MarkdownLedgerRefusedError(outcome.reason));
    // Passing the patches keeps a writer in a nested field there, with the caret moved past them.
    if (outcome.kind === "ready" && controller.applyPreparedSourceUpdate(outcome, { patches })) {
      bindings.onShown(outcome.targetVersion);
      // Takes the document's metadata, or what changed during the parse (a quick update now).
      return synchronize();
    }
    // Outdated by a change of the view during the parse, or cancelled by another preparation:
    // asked again, never taken as a refusal.
    attempts += 1;
    if (attempts > MAX_ATTEMPTS)
      return handOff(new Error("The Rendered view could not catch up with the document."));
    setBehind(true);
    later(RETRY_DELAY_MS * 2 ** (attempts - 1));
  };

  const synchronize = (): void => {
    if (disposed || !bindings.isActive()) return;
    const persistence = bindings.persistence();
    const snapshot = persistence.getSnapshot();
    const shown = controller.session.session.draftSource;
    if (shown === snapshot.draftSource) {
      stopRun();
      attempts = 0;
      // Baseline, revision and conflict state follow; the source is already equal, so no reparse.
      controller.synchronizePersistence(snapshot);
      bindings.onShown(snapshot.editVersion);
      if (behind) {
        setBehind(false);
        // An outside change waited for this view to show the document.
        persistence.resumeExternalUpdates();
      }
      return;
    }
    // A refused rich edit is held until it is corrected or undone; the document waits for it.
    if (controller.session.pendingWriteback !== null) return;
    if (
      run !== null &&
      run.target.source === snapshot.draftSource &&
      run.target.editVersion === snapshot.editVersion
    )
      return;
    stopRun();
    if (controller.isComposing()) {
      // Read-only now would end the composition; its text is refused (an older version) and
      // the view catches up once it has settled.
      waitingForComposition = true;
      later(COMPOSITION_RECHECK_MS);
      return;
    }
    const target: MarkdownViewTarget = {
      source: snapshot.draftSource,
      editVersion: snapshot.editVersion,
    };
    const patches = viewCatchUpPatches(persistence, shown, bindings.shownVersion(), target);
    const result = controller.session.prepareSourceUpdate({
      previousSource: shown,
      source: target.source,
      patches,
      editVersion: target.editVersion,
    });
    if (result.kind !== "pending") return settle(result, patches);
    const current = { target, cancel: result.cancel };
    run = current;
    setBehind(true);
    void result.ready.then((outcome) => {
      if (run !== current) return;
      run = null;
      settle(outcome, patches);
    });
  };

  const unsubscribe = controller.onCompositionSettled(() => {
    if (!waitingForComposition) return;
    waitingForComposition = false;
    clearTimer();
    synchronize();
  });

  const stop = () => {
    stopRun();
    attempts = 0;
    setBehind(false);
  };

  return {
    synchronize,
    isBehind: () => behind,
    stop,
    dispose: () => {
      if (disposed) return;
      stop();
      disposed = true;
      unsubscribe();
    },
  };
}

import type {
  ScientSourcesMoveProgress,
  ScientSourcesMoveStatus,
} from "@t3tools/contracts/scientSources";
import { msg, plural, part, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const PHASE_WORDS: Record<ScientSourcesMoveProgress["phase"], string | Msg> = {
  sources: msg({ context: "a step of moving the Library" })`copying sources`,
  files: msg({ context: "a step of moving the Library" })`copying PDFs`,
  verifying: msg({ context: "a step of moving the Library" })`checking the copies`,
  merging: msg({ context: "a step of moving the Library" })`merging duplicates`,
  switching: msg({ context: "a step of moving the Library" })`switching over`,
  archiving: msg({ context: "a step of moving the Library" })`keeping a copy of the old files`,
  "cleaning-up": msg({ context: "a step of moving the Library" })`removing old files`,
  restoring: msg({ context: "a step of moving the Library" })`copying back`,
};

const UNDO_SENTENCE = msg("Undo history of bulk edits from before the move was not carried over.");
// The server's own wording of the same fact, shown once in the sentence above instead.
const SERVER_UNDO_LINE = "Undo for bulk edits made before the move was not kept.";

/** The move's one line in the Library, and which control it offers. */
interface LibraryMoveLine {
  readonly text: string;
  readonly action: "dismiss" | "retry" | null;
}

const RUNNING = new Set<ScientSourcesMoveStatus["state"]>(["waiting", "moving", "restoring"]);

/** While the move waits or runs, the status is asked again. */
export function libraryMoveRunning(status: ScientSourcesMoveStatus | null): boolean {
  return status !== null && RUNNING.has(status.state);
}

/** Move back is offered only on a project whose Library has moved out. */
export function libraryMoveCanGoBack(status: ScientSourcesMoveStatus | null): boolean {
  return status?.state === "done" || status?.state === "cleanup-pending";
}

const count = (value: number) => value.toLocaleString();

/** The summary after a move; empty once dismissed, or when the move had nothing to tell. */
function summary(lines: ReadonlyArray<string>, resolve: MessageResolver): string | null {
  if (lines.length === 0) return null;
  return [...lines.filter((line) => line !== SERVER_UNDO_LINE), resolve(UNDO_SENTENCE)].join(" ");
}

export function libraryMoveLine(
  status: ScientSourcesMoveStatus | null,
  options: { readonly movingBack: boolean },
  resolve: MessageResolver,
): LibraryMoveLine | null {
  if (status === null) return null;
  switch (status.state) {
    case "nothing-to-move":
      return null;
    case "waiting":
      return {
        text: resolve(msg("The Library is waiting to move out of this project.")),
        action: null,
      };
    case "moving":
      return {
        text: status.progress
          ? resolve(
              msg`Moving the Library out of this project: ${{ phase: resolve(PHASE_WORDS[status.progress.phase]) }} ${{ done: count(status.progress.done) }} of ${{ total: count(status.progress.total) }}.`,
            )
          : resolve(msg("Moving the Library out of this project.")),
        action: null,
      };
    case "done": {
      const text = summary(status.lines, resolve);
      return text ? { text, action: "dismiss" } : null;
    }
    case "cleanup-pending": {
      const files = resolve(
        msg`${plural({ count: status.filesLeft }, { "=1": "1 file is still open and will be removed from the project later.", other: part`${{ shown: count(status.filesLeft) }} files are still open and will be removed from the project later.` })}`,
      );
      const text = summary(status.lines, resolve);
      return text ? { text: `${files} ${text}`, action: "dismiss" } : { text: files, action: null };
    }
    case "restoring":
      return {
        text: status.progress
          ? resolve(
              msg`Moving the Library back into this project: ${{ done: count(status.progress.done) }} of ${{ total: count(status.progress.total) }}.`,
            )
          : options.movingBack
            ? resolve(msg("Moving the Library back into this project."))
            : resolve(
                msg(
                  "Moving back stopped before it finished. It finishes with the next change to the Library.",
                ),
              ),
        action: null,
      };
    case "moved-back":
      return {
        text: resolve(
          msg`The Library is back in this project: ${plural({ sourceCount: status.restoredSources }, { one: part`${{ sources: count(status.restoredSources) }} source`, other: part`${{ sources: count(status.restoredSources) }} sources` })}, ${plural({ pdfCount: status.restoredPdfs }, { one: part`${{ pdfs: count(status.restoredPdfs) }} PDF`, other: part`${{ pdfs: count(status.restoredPdfs) }} PDFs` })}.`,
        ),
        action: null,
      };
    case "failed":
      return {
        text: resolve(msg`Moving the Library failed: ${{ reason: status.reason }}`),
        action: "retry",
      };
  }
}

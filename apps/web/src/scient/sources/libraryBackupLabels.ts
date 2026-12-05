import type {
  ScientSourcesBackupStatus,
  ScientSourcesJoinStatus,
  ScientSourcesRestoreStatus,
} from "@t3tools/contracts";
import { msg, plural, part, select } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { dayLabel } from "./dayLabel";

export const BACKUP_LABELS = {
  menuItem: msg("Back up My Library…"),
  failed: msg("The Library was not backed up"),
  done: msg("Library backed up"),
  stillRunning: msg("An earlier backup is still running"),
} as const;

/** A second request while one runs starts nothing; the running one goes on. */
export const STILL_RUNNING_HELP = msg("Try again when the one running ends.");

const count = (value: number) => value.toLocaleString();

/** The one line shown while a backup runs. */
export function backupRunningLabel(
  status: ScientSourcesBackupStatus,
  resolve: MessageResolver = m,
): string | null {
  if (status.state !== "running") return null;
  return status.total > 0
    ? resolve(
        msg`Backing up the Library: ${{ done: count(status.done) }} of ${{ total: count(status.total) }} files.`,
      )
    : resolve(msg("Backing up the Library."));
}

export function backupDoneLabel(
  status: Extract<ScientSourcesBackupStatus, { state: "done" }>,
  resolve: MessageResolver = m,
): string {
  const megabytes = Math.max(1, Math.round(status.bytes / (1024 * 1024)));
  const notes = [
    status.unfinishedMoves > 0
      ? resolve(
          msg`${plural({ count: status.unfinishedMoves }, { one: "One project has not finished moving into or out of the Library. Keep that project folder too: some of its sources may be only there.", other: part`${{ shown: count(status.unfinishedMoves) }} projects have not finished moving into or out of the Library. Keep those project folders too: some of their sources may be only there.` })}`,
        )
      : "",
    status.skipped > 0
      ? resolve(
          msg`${plural({ count: status.skipped }, { one: "One entry that is not a file was not copied; the backup's README lists it.", other: part`${{ shown: count(status.skipped) }} entries that are not files were not copied; the backup's README lists them.` })}`,
        )
      : "",
  ].filter(Boolean);
  const where = resolve(
    msg`${{ sources: count(status.sources) }} sources and ${{ pdfs: count(status.pdfs) }} PDFs (${{ megabytes: count(megabytes) }} MB) in ${{ path: status.path }}`,
  );
  return notes.length > 0 ? `${where}. ${notes.join(" ")}` : where;
}

export const RESTORE_LABELS = {
  menuItem: msg("Restore from a backup…"),
  failed: msg("The backup was not restored"),
  restored: msg("Library restored from the backup"),
  putBack: msg("The earlier Library is back"),
  cancel: msg("Cancel"),
} as const;

/** The line shown while a backup is checked and copied, and while its copy waits. */
export function restoreLine(
  status: ScientSourcesRestoreStatus,
  resolve: MessageResolver = m,
): string | null {
  if (status.state === "preparing") {
    return status.total > 0
      ? resolve(
          msg`Checking and copying the backup: ${{ done: count(status.done) }} of ${{ total: count(status.total) }} files.`,
        )
      : resolve(msg("Checking and copying the backup."));
  }
  if (status.state !== "ready") return null;
  if (status.begun) {
    return status.putBack
      ? resolve(
          msg`Putting back the Library that was replaced on ${{ day: dayLabel(status.backupCreatedAt) }}. Restart Scient to finish.`,
        )
      : resolve(
          msg`Restoring the backup of ${{ day: dayLabel(status.backupCreatedAt) }}. Restart Scient to finish.`,
        );
  }
  const problem = status.problem
    ? resolve(
        msg`It could not be put in place (${{ problem: status.problem }}); Scient tries again at the next start.`,
      )
    : "";
  const line = status.putBack
    ? resolve(
        msg`The Library that was replaced on ${{ day: dayLabel(status.backupCreatedAt) }} is ready to come back: ${{ sources: count(status.sources) }} sources and ${{ pdfs: count(status.pdfs) }} PDFs. It takes this Library's place when Scient restarts.`,
      )
    : resolve(
        msg`The backup of ${{ day: dayLabel(status.backupCreatedAt) }} is ready: ${{ sources: count(status.sources) }} sources and ${{ pdfs: count(status.pdfs) }} PDFs. It replaces this Library when Scient restarts.`,
      );
  return problem ? `${line} ${problem}` : line;
}

/** A later request failed while an earlier copy still waits: both facts in one message. */
export function restoreRefusedLabel(
  status: Extract<ScientSourcesRestoreStatus, { state: "ready" }>,
  resolve: MessageResolver = m,
): string | null {
  if (!status.refused) return null;
  return status.putBack
    ? resolve(
        msg`${{ reason: status.refused.reason }} The Library that was to be put back is still waiting.`,
      )
    : resolve(
        msg`${{ reason: status.refused.reason }} The backup of ${{ day: dayLabel(status.backupCreatedAt) }} that was ready is still waiting.`,
      );
}

export function restoredLabel(
  status: Extract<ScientSourcesRestoreStatus, { state: "restored" }>,
  resolve: MessageResolver = m,
): string {
  const kept = status.kept
    ? resolve(
        msg`${plural({ count: status.kept.sources }, { one: part`The Library that was here (${{ shown: count(status.kept.sources) }} source) is kept in ${{ path: status.kept.path }}`, other: part`The Library that was here (${{ shown: count(status.kept.sources) }} sources) is kept in ${{ path: status.kept.path }}` })}`,
      )
    : "";
  const line = status.putBack
    ? resolve(
        msg`This is the Library that was replaced on ${{ day: dayLabel(status.backupCreatedAt) }} again: ${{ sources: count(status.sources) }} sources and ${{ pdfs: count(status.pdfs) }} PDFs.`,
      )
    : resolve(
        msg`${{ sources: count(status.sources) }} sources and ${{ pdfs: count(status.pdfs) }} PDFs from the backup of ${{ day: dayLabel(status.backupCreatedAt) }}.`,
      );
  return kept ? `${line} ${kept}` : line;
}

export const JOIN_LABELS = {
  menuItem: msg("Add from another Library…"),
  done: msg("Sources added from the other Library"),
  nothingNew: msg("No sources added from the other Library"),
  failed: msg("Nothing was added from the other Library"),
  stopped: msg("Adding from the other Library stopped part way"),
  stillRunning: msg("Sources are still being added from another Library"),
} as const;

/** The one line shown while sources are added. */
export function joinRunningLabel(
  status: ScientSourcesJoinStatus,
  resolve: MessageResolver = m,
): string | null {
  if (status.state !== "running") return null;
  // Before the first source is added the two Libraries are compared, which can take a while.
  return status.total > 0
    ? resolve(
        msg`Adding sources from the other Library: ${{ done: count(status.done) }} of ${{ total: count(status.total) }} done.`,
      )
    : resolve(msg("Comparing the other Library with this one."));
}

/** What a join did, and what it left alone, in the order a person cares about. */
export function joinDoneLabel(
  status: Extract<ScientSourcesJoinStatus, { state: "done" }>,
  resolve: MessageResolver = m,
): string {
  const unplaced = status.unplacedIn.slice(0, 3).join(", ");
  const lines = [
    status.added > 0
      ? resolve(
          msg`${plural({ count: status.added }, { one: part`Added ${{ shown: count(status.added) }} source with its versions, notes, PDFs and highlights.`, other: part`Added ${{ shown: count(status.added) }} sources with their versions, notes, PDFs and highlights.` })}`,
        )
      : resolve(msg("The other Library has no source that is new here.")),
    status.different > 0
      ? resolve(
          msg`${plural({ count: status.different }, { one: part`${{ shown: count(status.different) }} source that both Libraries hold differs or may be the same paper and was left as it is here.`, other: part`${{ shown: count(status.different) }} sources that both Libraries hold differ or may be the same paper and were left as they are here.` })}`,
        )
      : "",
    status.removedHere > 0
      ? resolve(
          msg`${plural({ count: status.removedHere }, { one: part`${{ shown: count(status.removedHere) }} source in this Library's Trash or deleted here was not brought back.`, other: part`${{ shown: count(status.removedHere) }} sources in this Library's Trash or deleted here were not brought back.` })}`,
        )
      : "",
    status.removedThere > 0
      ? resolve(
          msg`${plural({ count: status.removedThere }, { one: part`${{ shown: count(status.removedThere) }} source removed in the other Library stays here.`, other: part`${{ shown: count(status.removedThere) }} sources removed in the other Library stay here.` })}`,
        )
      : "",
    status.skipped > 0
      ? resolve(
          msg`${plural({ count: status.skipped }, { one: part`${{ shown: count(status.skipped) }} source could not be added; adding again tries it once more.`, other: part`${{ shown: count(status.skipped) }} sources could not be added; adding again tries them once more.` })}`,
        )
      : "",
    status.missingPdfs > 0
      ? resolve(
          msg`${plural({ count: status.missingPdfs }, { one: "One PDF was not in the other Library's folder and did not come.", other: part`${{ shown: count(status.missingPdfs) }} PDFs were not in the other Library's folder and did not come.` })}`,
        )
      : "",
    status.unplacedIn.length > 0
      ? resolve(
          msg`${plural({ count: status.unplacedIn.length }, { one: part`Some of them could not be put in the collection ${{ names: unplaced }}${select({ more: status.unplacedIn.length > 3 ? "yes" : "no" }, { yes: " and others", other: "" })}; you can file them there by hand.`, other: part`Some of them could not be put in the collections ${{ names: unplaced }}${select({ more: status.unplacedIn.length > 3 ? "yes" : "no" }, { yes: " and others", other: "" })}; you can file them there by hand.` })}`,
        )
      : "",
    status.added > 0 ? resolve(msg("Recent changes lists this, with Undo.")) : "",
  ];
  return lines.filter(Boolean).join(" ");
}

/** What to say when adding stopped with an error after some sources had arrived. */
export function joinStoppedLabel(
  status: Extract<ScientSourcesJoinStatus, { state: "failed" }>,
  resolve: MessageResolver = m,
): string {
  return resolve(
    msg`${plural({ count: status.added }, { one: part`${{ shown: count(status.added) }} source was added before it stopped: ${{ reason: status.reason }} Recent changes lists what was added, with Undo; adding again brings the rest.`, other: part`${{ shown: count(status.added) }} sources were added before it stopped: ${{ reason: status.reason }} Recent changes lists what was added, with Undo; adding again brings the rest.` })}`,
  );
}

import type { ScientSourcesRecentChange } from "@t3tools/contracts";
import { msg, plural, part } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import { mergeStateLabel } from "./libraryDuplicateLabels";
import { byLine, dayLabel } from "./dayLabel";

export const RECENT_CHANGES_LABELS = {
  menuItem: msg("Recent changes"),
  title: msg("Recent changes"),
  none: msg("No recorded changes yet."),
  loading: msg("Reading changes…"),
  loadFailed: msg("The changes could not be read. Close and open this again."),
  reloadFailed: msg("The list could not be read again, so it may be out of date."),
  tryAgain: msg("Try again"),
  noOlder: msg("Showing the newest 400."),
  undo: msg({ context: "verb, button that undoes a change" })`Undo`,
  restore: msg({ context: "verb, button" })`Restore`,
  showSources: msg("Show sources"),
  showOlder: msg("Show older changes"),
  undone: msg({ context: "state of a change that was undone" })`Undone`,
  restored: msg("No earlier Library is kept"),
  nothingAdded: msg("Nothing was new"),
  addKept: msg("Add its sources"),
  putBack: msg("Put it back"),
  importRest: msg("Import the rest"),
  importedSources: msg("Sources from this import"),
  notBrought: msg({ context: "items not imported" })`Not brought`,
  notBroughtNone: msg("The record of what was not brought is no longer there."),
  showThese: msg({ context: "verb, shows the sources a line lists" })`Show`,
  packageImports: msg("Package imports"),
  openPackageImports: msg("Show package imports"),
} as const;

const count = (value: number) => value.toLocaleString();
const quoted = (title: string | null, resolve: MessageResolver) =>
  resolve(msg`“${{ title: title?.trim() || resolve(msg("Untitled source")) }}”`);

const INTAKE_WORDS: Record<
  Extract<ScientSourcesRecentChange, { kind: "import" }>["intake"],
  string
> = {
  zotero: "Zotero",
  "local-pdf": msg("PDF files"),
  identifier: msg("identifiers"),
  file: msg("a reference file"),
};

/**
 * Who made the change and when: the person's own changes show only the time, an agent's say so,
 * and an automatic merge keeps the word.
 */
export function recentChangeBy(
  change: ScientSourcesRecentChange,
  resolve: MessageResolver = m,
  now = new Date(),
): string {
  const when = byLine(change.by, change.at, resolve, now);
  return change.kind === "merge" && change.automatic
    ? resolve(msg`Automatic merge · ${{ when }}`)
    : when;
}

function bulkEditSentence(
  change: Extract<ScientSourcesRecentChange, { kind: "bulk-edit" }>,
  resolve: MessageResolver,
) {
  const collection = (name: string | null) =>
    name ? resolve(msg`the collection ${{ name }}`) : resolve(msg("a deleted collection"));
  const parts = [
    ...(change.tagsAdded.length === 0
      ? []
      : [
          change.tagsAdded.length === 1
            ? resolve(msg`added the tag ${{ name: change.tagsAdded[0]! }}`)
            : resolve(msg`added ${{ count: change.tagsAdded.length }} tags`),
        ]),
    ...(change.tagsRemoved.length === 0
      ? []
      : [
          change.tagsRemoved.length === 1
            ? resolve(msg`removed the tag ${{ name: change.tagsRemoved[0]! }}`)
            : resolve(msg`removed ${{ count: change.tagsRemoved.length }} tags`),
        ]),
    ...(change.typeChanged > 0 ? [resolve(msg("changed the type"))] : []),
    ...change.collections.flatMap((entry) => [
      ...(entry.added > 0
        ? [resolve(msg`added to ${{ collection: collection(entry.name) }}`)]
        : []),
      ...(entry.removed > 0
        ? [resolve(msg`removed from ${{ collection: collection(entry.name) }}`)]
        : []),
    ]),
  ];
  const what =
    parts.length > 0
      ? parts.join(", ")
      : resolve(msg({ context: "what a bulk edit did to sources" })`edited`);
  const sentence = resolve(
    msg`${{ what: `${what[0]!.toUpperCase()}${what.slice(1)}` }}: ${plural({ count: change.sourceCount }, { one: part`${{ shown: count(change.sourceCount) }} source`, other: part`${{ shown: count(change.sourceCount) }} sources` })}`,
  );
  // Only the latest 250 requests are kept, so an old, large edit can have lost its first ones.
  return change.partsMissing
    ? resolve(
        msg`${{ sentence }} (the rest of a larger edit; its earlier part is no longer on record)`,
      )
    : sentence;
}

/** One sentence for the change. */
export function recentChangeSentence(
  change: ScientSourcesRecentChange,
  resolve: MessageResolver = m,
): string {
  switch (change.kind) {
    case "bulk-edit":
      return bulkEditSentence(change, resolve);
    case "merge":
      return resolve(
        msg`Merged ${{ merged: quoted(change.mergedTitle, resolve) }} into ${{ kept: quoted(change.keptTitle, resolve) }}`,
      );
    case "import": {
      const here = change.available;
      const from = resolve(INTAKE_WORDS[change.intake]);
      return [
        change.outcome === "cancelled"
          ? resolve(
              msg`${plural({ count: change.imported }, { one: part`Import stopped: imported ${{ shown: count(change.imported) }} source from ${{ from }}`, other: part`Import stopped: imported ${{ shown: count(change.imported) }} sources from ${{ from }}` })}`,
            )
          : resolve(
              msg`${plural({ count: change.imported }, { one: part`Imported ${{ shown: count(change.imported) }} source from ${{ from }}`, other: part`Imported ${{ shown: count(change.imported) }} sources from ${{ from }}` })}`,
            ),
        ...(change.failed > 0 ? [resolve(msg`${{ count: count(change.failed) }} failed`)] : []),
        ...(change.remaining
          ? [resolve(msg`${{ count: count(change.remaining) }} still to import`)]
          : []),
        // Merged or removed since: the count a person sees after Show would otherwise look wrong.
        ...(here < change.imported
          ? [resolve(msg`${{ count: count(here) }} in the Library now`)]
          : []),
      ].join(" · ");
    }
    case "trash":
      return resolve(msg`Moved ${{ title: quoted(change.title, resolve) }} to the Trash`);
    case "restore":
      return change.putBack
        ? resolve(
            msg`${plural({ count: change.sources }, { one: part`Put back the Library that was replaced on ${{ day: dayLabel(change.backupCreatedAt) }}: ${{ shown: count(change.sources) }} source`, other: part`Put back the Library that was replaced on ${{ day: dayLabel(change.backupCreatedAt) }}: ${{ shown: count(change.sources) }} sources` })}`,
          )
        : resolve(
            msg`${plural({ count: change.sources }, { one: part`Restored the Library from the backup of ${{ day: dayLabel(change.backupCreatedAt) }}: ${{ shown: count(change.sources) }} source`, other: part`Restored the Library from the backup of ${{ day: dayLabel(change.backupCreatedAt) }}: ${{ shown: count(change.sources) }} sources` })}`,
          );
    case "join": {
      const from =
        change.from === "backup" && change.backupCreatedAt
          ? resolve(msg`the backup of ${{ day: dayLabel(change.backupCreatedAt) }}`)
          : change.from === "backup"
            ? resolve(msg("a backup"))
            : resolve(msg("the Library a restore replaced"));
      return [
        change.state === "stopped"
          ? resolve(
              msg`${plural({ count: change.added }, { one: part`Stopped part way: added ${{ shown: count(change.added) }} source from ${{ from }}`, other: part`Stopped part way: added ${{ shown: count(change.added) }} sources from ${{ from }}` })}`,
            )
          : resolve(
              msg`${plural({ count: change.added }, { one: part`Added ${{ shown: count(change.added) }} source from ${{ from }}`, other: part`Added ${{ shown: count(change.added) }} sources from ${{ from }}` })}`,
            ),
        ...(change.different > 0
          ? [resolve(msg`${{ count: count(change.different) }} that both hold left as here`)]
          : []),
        ...(change.removedHere > 0
          ? [resolve(msg`${{ count: count(change.removedHere) }} removed here not brought back`)]
          : []),
      ].join(" · ");
    }
  }
}

const undoneLeft = (left: number, resolve: MessageResolver) =>
  resolve(
    msg`${plural({ count: left }, { one: part`Undone; ${{ shown: count(left) }} changed since and was left`, other: part`Undone; ${{ shown: count(left) }} changed since and were left` })}`,
  );

/** What stands instead of an action, when the change has none to offer now. */
export function recentChangeState(
  change: ScientSourcesRecentChange,
  resolve: MessageResolver = m,
): string | null {
  switch (change.kind) {
    case "bulk-edit":
      if (!change.undone) return null;
      return change.left > 0
        ? undoneLeft(change.left, resolve)
        : resolve(RECENT_CHANGES_LABELS.undone);
    case "merge":
      return mergeStateLabel(change.undo, resolve);
    // An import or a Trash entry always has its action.
    case "import":
    case "trash":
      return null;
    // A restore has no Undo. While the Library it replaced is kept, its sources can be added.
    case "restore":
      return change.kept ? null : resolve(RECENT_CHANGES_LABELS.restored);
    case "join":
      if (change.state !== "undone")
        return change.added > 0 ? null : resolve(RECENT_CHANGES_LABELS.nothingAdded);
      return change.left > 0
        ? undoneLeft(change.left, resolve)
        : resolve(RECENT_CHANGES_LABELS.undone);
  }
}

/** Under a restore's line while the Library it replaced is kept: where that is. */
export function recentChangeDetail(
  change: ScientSourcesRecentChange,
  resolve: MessageResolver = m,
): string | null {
  return change.kind === "restore" && change.kept
    ? resolve(
        msg`${plural({ count: change.kept.sources }, { one: part`The Library that was here (${{ shown: count(change.kept.sources) }} source) is kept in ${{ path: change.kept.path }}`, other: part`The Library that was here (${{ shown: count(change.kept.sources) }} sources) is kept in ${{ path: change.kept.path }}` })}`,
      )
    : null;
}

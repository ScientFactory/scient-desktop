import type {
  ScientSourceIdentityProblem,
  ScientSourceReadingStatus,
  ScientSourcesReadingStateResult,
  ScientSourcesScope,
} from "@t3tools/contracts";
import { msg, plural, part } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/**
 * Words the panel shows only on a personal Library. A source is "in this project", never pinned:
 * `libraryLabels.test.ts` keeps "pin" out of every one of them.
 */
export const LIBRARY_LABELS = {
  scopes: { project: msg("This project"), library: msg("My Library") } satisfies Record<
    ScientSourcesScope,
    string
  >,
  inThisProject: msg("In this project"),
  notInThisLibrary: msg("Not in this Library"),
  addToProject: msg("Add to project"),
  removeFromProject: msg("Remove from this project"),
  projectNote: msg("Note for this project"),
  myNote: msg("My note"),
  unread: msg({ context: "reading status of a source" })`Unread`,
  starred: msg({ context: "a source marked with a star" })`Starred`,
  markRead: msg("Mark read"),
  markUnread: msg("Mark unread"),
  star: msg({ context: "verb, marks a source with a star" })`Star`,
  removeStar: msg("Remove star"),
  readingMenu: msg({ context: "menu that marks sources read or unread" })`Mark`,
  citedAs: msg("Cited as"),
  alsoCitedAs: msg("Also cited as"),
  noteForKey: msg("Note for"),
  addFailed: msg("Not added to this project"),
  removeFailed: msg("Not removed from this project"),
  readingFailed: msg("Reading status was not changed"),
  stayInLibrary: msg("They stay in your Library."),
  staysInLibrary: msg("It stays in your Library."),
  removeSnapshot: msg("Remove a source this Library does not have?"),
  removeSnapshotHelp: msg("It cannot be added back from this computer."),
  libraryCopy: msg("Library copy"),
  linkToCopy: msg("Link to this Library copy"),
  keepSeparate: msg("Keep separate"),
  askAgain: msg("Ask again"),
  keptSeparate: msg("Kept separate."),
  linked: msg("Linked to the Library copy"),
  linkedHelp: msg("Its citation key, project note and reviews stay as they were."),
  unlinked: msg("Link undone"),
  linkFailed: msg("Not linked"),
  separateFailed: msg("Not changed"),
  keptSeparateToast: msg("Kept separate"),
} as const;

const COPY_PROBLEM_WORDS: Readonly<Record<ScientSourceIdentityProblem, string>> = {
  "merge-undone": msg("A merge of the two was undone."),
  "merge-record-unreadable": msg("The details of an earlier merge could not be read."),
  "title-missing": msg("One of them has no title."),
  "titles-differ": msg("The titles differ."),
  "type-unknown": msg("The type of one is unknown."),
  "preprint-and-published": msg("One is a preprint and the other is not."),
  "types-differ": msg("The types differ."),
  "arxiv-versions-differ": msg("They name different arXiv versions."),
  "identifiers-conflict": msg("Other identifiers differ."),
};

/** Why this project's source uses its own details although the Library has similar ones. */
export function libraryCopyLabel(
  match: {
    readonly reason: "contradicted" | "ambiguous";
    readonly candidates: ReadonlyArray<unknown>;
  },
  resolve: MessageResolver = m,
): string {
  if (match.reason === "ambiguous") {
    return resolve(msg("Several copies in your Library match."));
  }
  return match.candidates.length === 1
    ? resolve(msg("Your Library's copy differs from this project's details."))
    : resolve(msg("Your Library's copies differ from this project's details."));
}

export function libraryCopyProblemLabel(
  problem: ScientSourceIdentityProblem | undefined,
  resolve: MessageResolver = m,
): string {
  return problem
    ? resolve(COPY_PROBLEM_WORDS[problem])
    : resolve(msg("It matches this project's details."));
}

/** The empty list's title. `listed` is absent on a server without a personal Library. */
export function emptySourcesLabel(
  listed: ScientSourcesScope | undefined,
  resolve: MessageResolver = m,
): string {
  if (listed === "library") return resolve(msg("No sources in My Library"));
  return listed === "project"
    ? resolve(msg("No sources in this project"))
    : resolve(msg("No sources yet"));
}

/** Under the panel's title when the Library shown is another computer's, named as the app names it. */
export function libraryElsewhereLabel(computer: string, resolve: MessageResolver = m): string {
  return resolve(msg({ context: "the computer a Library is on" })`On ${{ computer }}`);
}

/** An import or add started from My Library brings sources into the Library only. */
export function inLibraryNotProjectLabel(count: number, resolve: MessageResolver = m): string {
  return count === 1
    ? resolve(msg("It is in your Library, not in this project."))
    : resolve(msg("They are in your Library, not in this project."));
}

export function addedToProjectLabel(count: number, resolve: MessageResolver = m): string {
  return resolve(
    msg`${plural({ count }, { one: part`Added ${{ count }} source to this project`, other: part`Added ${{ count }} sources to this project` })}`,
  );
}

export function removedFromProjectLabel(count: number, resolve: MessageResolver = m): string {
  return resolve(
    msg`${plural({ count }, { one: part`Removed ${{ count }} source from this project`, other: part`Removed ${{ count }} sources from this project` })}`,
  );
}

export function removeSnapshotsLabel(count: number, resolve: MessageResolver = m): string {
  return count === 1
    ? resolve(LIBRARY_LABELS.removeSnapshot)
    : resolve(msg`Remove ${{ count }} sources this Library does not have?`);
}

export function removeSnapshotsHelp(count: number, resolve: MessageResolver = m): string {
  return count === 1
    ? resolve(LIBRARY_LABELS.removeSnapshotHelp)
    : resolve(msg("They cannot be added back from this computer."));
}

/** Toast line when removed sources were only kept for this project; any others stay in the Library. */
export function goneFromComputerLabel(count: number, resolve: MessageResolver = m): string {
  return count === 1
    ? resolve(msg("It is gone from this computer: this Library does not have it."))
    : resolve(
        msg`${{ count }} of them are gone from this computer: this Library does not have them.`,
      );
}

/** After a move to Trash: the Trash is the Library's, so other projects lose the source too. */
export function alsoInOtherProjectsLabel(
  projects: number | undefined,
  resolve: MessageResolver = m,
): string | null {
  if (!projects) return null;
  return resolve(
    msg`${plural({ count: projects }, { "=1": "Also in 1 other project.", other: part`Also in ${{ count: projects }} other projects.` })}`,
  );
}

export function someAlsoInOtherProjectsLabel(
  sourceCount: number,
  resolve: MessageResolver = m,
): string {
  return resolve(
    msg`${plural({ count: sourceCount }, { "=1": "1 of them is also in other projects.", other: part`${{ count: sourceCount }} of them are also in other projects.` })}`,
  );
}

export interface ReadingStateChange {
  readonly readingStatus?: ScientSourceReadingStatus;
  readonly starred?: boolean;
}

export interface ReadingStateFilter {
  readonly unread?: true | undefined;
  readonly starred?: true | undefined;
}

/** A source with no reading state (a pin's snapshot, or any source on a project server) never matches. */
export function matchesReadingFilter(
  record: { readonly readingStatus?: ScientSourceReadingStatus; readonly starred?: boolean },
  filter: ReadingStateFilter,
): boolean {
  if (filter.unread && record.readingStatus !== "unread") return false;
  if (filter.starred && record.starred !== true) return false;
  return true;
}

/** The toast after a bulk reading change; sources no longer in the Library are counted, not failed. */
export function readingResultLabel(
  change: ReadingStateChange,
  result: ScientSourcesReadingStateResult,
): { readonly title: string; readonly description?: string } {
  const missing = result.sources.filter((entry) => entry.outcome === "not-found").length;
  const changed = result.sources.length - missing;
  const title =
    change.starred !== undefined
      ? change.starred
        ? m(
            msg`${plural({ count: changed }, { one: part`Starred ${{ count: changed }} source`, other: part`Starred ${{ count: changed }} sources` })}`,
          )
        : m(
            msg`${plural({ count: changed }, { one: part`Removed the star from ${{ count: changed }} source`, other: part`Removed the star from ${{ count: changed }} sources` })}`,
          )
      : change.readingStatus === "read"
        ? m(
            msg`${plural({ count: changed }, { one: part`Marked ${{ count: changed }} source read`, other: part`Marked ${{ count: changed }} sources read` })}`,
          )
        : m(
            msg`${plural({ count: changed }, { one: part`Marked ${{ count: changed }} source unread`, other: part`Marked ${{ count: changed }} sources unread` })}`,
          );
  return {
    title,
    ...(missing > 0
      ? {
          description: m(
            msg`${plural({ count: missing }, { "=1": "1 source is no longer in the Library.", other: part`${{ count: missing }} sources are no longer in the Library.` })}`,
          ),
        }
      : {}),
  };
}

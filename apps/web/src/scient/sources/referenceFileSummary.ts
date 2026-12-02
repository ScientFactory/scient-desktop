import type {
  ScientSourceImportOperation,
  ScientSourcesFileImportResult,
} from "@t3tools/contracts";
import { msg, part, plural } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

type Report = ScientSourcesFileImportResult["report"];
type Item = ScientSourceImportOperation["items"][number];

/** How many of one item each kind of note names before it counts them instead. */
const NAMED_IN_NOTES = 2;
const FIELDS_SHOWN = 4;
const TITLE_LENGTH = 60;

/** A count for a plural message: `count` picks the form, `shown` is what it prints. */
const amount = (count: number) => ({ count, shown: count.toLocaleString() });

type Shown = { count: number; shown: string };

const NOTES = {
  twice: ({ key }: { key: string }) => msg`${{ key }} appears twice in the file`,
  samePaper: ({ key, sameAs }: { key: string; sameAs: string }) =>
    msg`${{ key }} cites the same paper as ${{ sameAs }}`,
  sameWork: ({
    entries,
    entriesShown,
    works,
    worksShown,
    detail,
  }: {
    entries: number;
    entriesShown: string;
    works: number;
    worksShown: string;
    detail: string;
  }) =>
    msg`${plural({ count: entries }, { one: part`${{ entriesShown }} entry`, other: part`${{ entriesShown }} entries` })} describe ${plural({ count: works }, { one: part`${{ worksShown }} work`, other: part`${{ worksShown }} works` })}; ${{ detail }}`,
  eachRepeated: msg("each repeated entry's key cites the work it repeats"),
  taken: ({ key }: { key: string }) =>
    msg`${{ key }} already cites another source in this project, which keeps it`,
  takenAs: ({ key, work, projectKey }: { key: string; work: string; projectKey: string }) =>
    msg`${{ key }} already cites another source in this project, which keeps it; this project cites ${{ work }} as ${{ projectKey }}`,
  takenAsWork: ({ key, projectKey }: { key: string; projectKey: string }) =>
    msg`${{ key }} already cites another source in this project, which keeps it; this project cites the work as ${{ projectKey }}`,
  takenCount: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} key already cite other sources in this project, which keep them`, other: part`${{ shown }} keys already cite other sources in this project, which keep them` })}`,
  conflict: ({ key }: { key: string }) =>
    msg`${{ key }} names two different works; the second came in under another key`,
  conflictLines: ({ key, firstLine, line }: { key: string; firstLine: string; line: string }) =>
    msg`${{ key }} names two different works (lines ${{ firstLine }} and ${{ line }}); the second came in under another key`,
  conflictCount: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} key names two different works`, other: part`${{ shown }} keys name two different works` })}`,
  authorsCompleted: ({ name }: { name: string }) =>
    msg`${{ name }}: full author list taken from its DOI`,
  authorsShort: ({ name, count, shown }: Shown & { name: string }) =>
    msg`${{ name }} lists ${plural({ count }, { one: part`${{ shown }} author`, other: part`${{ shown }} authors` })} and others; the full list was unavailable`,
  authorsCount: ({ count, shown, completed, kept }: Shown & { completed: string; kept: string }) =>
    msg`${plural({ count }, { one: part`${{ shown }} author list ends with “and others”: ${{ completed }} filled in from DOIs, ${{ kept }} kept as they are`, other: part`${{ shown }} author lists end with “and others”: ${{ completed }} filled in from DOIs, ${{ kept }} kept as they are` })}`,
  unreadable: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} entry could not be read`, other: part`${{ shown }} entries could not be read` })}`,
  unlisted: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`and ${{ shown }} more entry`, other: part`and ${{ shown }} more entries` })}`,
  unattached: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} linked PDF was not attached`, other: part`${{ shown }} linked PDFs were not attached` })}`,
  pdfNotAttached: ({ reason, keys }: { reason: string; keys: string }) =>
    msg`PDF not attached (${{ reason }}): ${{ keys }}`,
  fieldsNotKept: ({ fields }: { fields: string }) => msg`Fields not kept: ${{ fields }}`,
  fieldsNotKeptMore: ({ fields, more }: { fields: string; more: string }) =>
    msg`Fields not kept: ${{ fields }}, and ${{ more }} more`,
  fieldNotKept: ({ field, keys }: { field: string; keys: string }) =>
    msg`${{ field }} not kept: ${{ keys }}`,
  alreadyInLibrary: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} entry was left out as probably already in My Library`, other: part`${{ shown }} entries were left out as probably already in My Library` })}`,
  remaining: ({ count, shown }: Shown) =>
    msg`${plural({ count }, { one: part`${{ shown }} more new reference in the file is not imported yet`, other: part`${{ shown }} more new references in the file are not imported yet` })}`,
  keysAndMore: ({ keys, more }: { keys: string; more: string }) =>
    msg`${{ keys }} and ${{ more }} more`,
  line: ({ line, reason }: { line: string; reason: string }) =>
    msg`Line ${{ line }}: ${{ reason }}`,
  lineAndKey: ({ line, key, reason }: { line: string; key: string; reason: string }) =>
    msg`Line ${{ line }} · ${{ key }}: ${{ reason }}`,
} as const;

export interface ReferenceFileNotes {
  /** Short sentences about what did not go as the file says, most important first. */
  readonly notes: ReadonlyArray<string>;
  /** Each entry those notes count, one line each, for the full receipt. */
  readonly details: ReadonlyArray<string>;
}

/**
 * The exceptions of one reference file import, from its report and the finished items: the
 * same work given twice, keys this project already uses, short author lists, entries that
 * could not be read, PDFs not attached and fields not kept.
 */
export function referenceFileNotes(
  input: {
    readonly report: Report;
    readonly items: ReadonlyArray<Item>;
    readonly sourceTitle?: ((sourceId: string) => string | null) | undefined;
  },
  resolve: MessageResolver = m,
): ReferenceFileNotes {
  const { report, items } = input;
  const notes: string[] = [];
  const details: string[] = [];
  const titleOf = (item: Item | undefined): string | null => {
    const title = item?.sourceId ? input.sourceTitle?.(item.sourceId) : null;
    if (!title) return null;
    return title.length > TITLE_LENGTH ? `${title.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : title;
  };

  const sameWork = report.sameWork ?? [];
  if (sameWork.length > 0) {
    const said = sameWork.map((entry) =>
      entry.identifier === null && entry.citationKey === entry.sameAs
        ? resolve(NOTES.twice({ key: entry.citationKey }))
        : resolve(NOTES.samePaper({ key: entry.citationKey, sameAs: entry.sameAs })),
    );
    const readable = report.entryCount - report.unreadableCount;
    const works = readable - sameWork.length;
    notes.push(
      resolve(
        NOTES.sameWork({
          entries: readable,
          entriesShown: readable.toLocaleString(),
          works,
          worksShown: works.toLocaleString(),
          detail: sameWork.length === 1 ? said[0]! : resolve(NOTES.eachRepeated),
        }),
      ),
    );
    if (sameWork.length > 1) details.push(...said);
  }

  const taken = items.flatMap((item) =>
    (item.citationKeys ?? []).flatMap((key) => {
      if (key.outcome !== "taken") return [];
      if (!item.projectKey) return [resolve(NOTES.taken({ key: key.citationKey }))];
      const work = titleOf(item);
      return [
        work === null
          ? resolve(NOTES.takenAsWork({ key: key.citationKey, projectKey: item.projectKey }))
          : resolve(NOTES.takenAs({ key: key.citationKey, work, projectKey: item.projectKey })),
      ];
    }),
  );
  if (taken.length > NAMED_IN_NOTES) {
    notes.push(resolve(NOTES.takenCount(amount(taken.length))));
    details.push(...taken);
  } else {
    notes.push(...taken);
  }

  const conflicts = (report.keyConflicts ?? []).map(({ citationKey, line, firstLine }) =>
    firstLine !== null && line !== null
      ? resolve(
          NOTES.conflictLines({
            key: citationKey,
            firstLine: String(firstLine),
            line: String(line),
          }),
        )
      : resolve(NOTES.conflict({ key: citationKey })),
  );
  if (conflicts.length > NAMED_IN_NOTES) {
    notes.push(resolve(NOTES.conflictCount(amount(conflicts.length))));
    details.push(...conflicts);
  } else {
    notes.push(...conflicts);
  }

  // Only works this import brought: a source already present kept its own author list.
  const authors = (report.incompleteAuthors ?? []).flatMap((entry) => {
    const item = items.find((candidate) => candidate.itemKey === entry.sourceKey);
    if (item?.state !== "imported") return [];
    const name = titleOf(item) ?? entry.label;
    return [
      item.authorList === "completed"
        ? { completed: true, line: resolve(NOTES.authorsCompleted({ name })) }
        : {
            completed: false,
            line: resolve(NOTES.authorsShort({ name, ...amount(entry.named) })),
          },
    ];
  });
  if (authors.length > NAMED_IN_NOTES) {
    const completed = authors.filter((entry) => entry.completed).length;
    notes.push(
      resolve(
        NOTES.authorsCount({
          ...amount(authors.length),
          completed: completed.toLocaleString(),
          kept: (authors.length - completed).toLocaleString(),
        }),
      ),
    );
    details.push(...authors.map((entry) => entry.line));
  } else {
    notes.push(...authors.map((entry) => entry.line));
  }

  if (report.unreadableCount > 0) {
    notes.push(resolve(NOTES.unreadable(amount(report.unreadableCount))));
    details.push(
      ...new Set(report.unreadable.map((entry) => unreadableEntryLabel(entry, resolve))),
    );
    const unlisted = report.unreadableCount - report.unreadable.length;
    if (unlisted > 0) details.push(resolve(NOTES.unlisted(amount(unlisted))));
  }

  // A loss with a reason is a linked PDF that will not be attached; the rest are fields.
  const pdfLosses = report.notKept.filter((loss) => loss.reason);
  const unattached = pdfLosses.reduce((sum, loss) => sum + loss.entryCount, 0);
  if (unattached > 0) {
    notes.push(resolve(NOTES.unattached(amount(unattached))));
    details.push(
      ...pdfLosses.map((loss) =>
        resolve(
          NOTES.pdfNotAttached({
            reason: loss.reason ?? "",
            keys: keysOf(loss.citationKeys, loss.entryCount, resolve),
          }),
        ),
      ),
    );
  }
  const fieldLosses = report.notKept.filter((loss) => !loss.reason);
  if (fieldLosses.length > 0) {
    const fields = fieldLosses
      .slice(0, FIELDS_SHOWN)
      .map((loss) => `${loss.field} (${loss.entryCount.toLocaleString()})`);
    const more = fieldLosses.length - fields.length;
    notes.push(
      more > 0
        ? resolve(NOTES.fieldsNotKeptMore({ fields: fields.join(", "), more: String(more) }))
        : resolve(NOTES.fieldsNotKept({ fields: fields.join(", ") })),
    );
    details.push(
      ...fieldLosses.map((loss) =>
        resolve(
          NOTES.fieldNotKept({
            field: loss.field,
            keys: keysOf(loss.citationKeys, loss.entryCount, resolve),
          }),
        ),
      ),
    );
  }

  if (report.alreadyInLibrary > 0) {
    notes.push(resolve(NOTES.alreadyInLibrary(amount(report.alreadyInLibrary))));
  }
  if (report.remaining > 0) {
    notes.push(resolve(NOTES.remaining(amount(report.remaining))));
  }
  return { notes, details };
}

function keysOf(keys: ReadonlyArray<string>, entryCount: number, resolve: MessageResolver): string {
  const more = entryCount - keys.length;
  return more > 0
    ? resolve(NOTES.keysAndMore({ keys: keys.join(", "), more: more.toLocaleString() }))
    : keys.join(", ");
}

function unreadableEntryLabel(
  entry: Report["unreadable"][number],
  resolve: MessageResolver,
): string {
  if (entry.line && entry.citationKey) {
    return resolve(
      NOTES.lineAndKey({
        line: String(entry.line),
        key: entry.citationKey,
        reason: entry.reason,
      }),
    );
  }
  if (entry.line) return resolve(NOTES.line({ line: String(entry.line), reason: entry.reason }));
  return entry.citationKey ? `${entry.citationKey}: ${entry.reason}` : entry.reason;
}

// `.txt` too: the file picker takes it, and the server reads what the text is, not its name.
const REFERENCE_FILE_EXTENSIONS = /\.(?:bib|bibtex|biblatex|ris|json|xml|txt)$/iu;

export function isReferenceFileName(fileName: string): boolean {
  return REFERENCE_FILE_EXTENSIONS.test(fileName.trim());
}

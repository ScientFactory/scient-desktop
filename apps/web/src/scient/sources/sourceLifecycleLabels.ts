import type {
  ScientSourceDetailResult,
  ScientSourceRestoreResult,
  ScientSourcesOverviewResult,
} from "@t3tools/contracts";
import { msg, part, plural, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

type EditorialStatus = NonNullable<ScientSourceDetailResult["editorialStatus"]>;
type NoticeChange = NonNullable<ScientSourcesOverviewResult["noticeChanges"]>[number];
type Verification = NonNullable<ScientSourceDetailResult["verification"]>;

const FIELD_LABELS: Readonly<Record<string, string | Msg>> = {
  type: msg({ context: "a source field named in a sentence" })`type`,
  customType: msg({ context: "a source field named in a sentence" })`type`,
  title: msg({ context: "a source field named in a sentence" })`title`,
  creators: msg({ context: "a source field named in a sentence" })`authors`,
  issuedRaw: msg({ context: "a source field named in a sentence" })`date`,
  issuedYear: msg({ context: "a source field named in a sentence" })`date`,
  identifiers: msg({ context: "a source field named in a sentence" })`identifiers`,
  abstract: msg({ context: "a source field named in a sentence" })`abstract`,
  abstractSections: msg({ context: "a source field named in a sentence" })`abstract`,
  note: msg({ context: "a source field named in a sentence" })`note`,
  containerTitle: msg({ context: "a source field named in a sentence" })`journal`,
  publisher: msg({ context: "a source field named in a sentence" })`publisher`,
  volume: msg({ context: "a source field named in a sentence" })`volume`,
  issue: msg({ context: "a source field named in a sentence" })`issue`,
  pages: msg({ context: "a source field named in a sentence" })`pages`,
  language: msg({ context: "a source field named in a sentence" })`language`,
  url: msg({ context: "a source field named in a sentence" })`link`,
  tags: msg({ context: "a source field named in a sentence" })`tags`,
  more: msg({ context: "a source field named in a sentence" })`more details`,
  attachments: msg({ context: "a source field named in a sentence" })`PDFs`,
  verification: msg({ context: "a source field named in a sentence" })`identifier check`,
  editorialStatus: msg({ context: "a source field named in a sentence" })`retraction status`,
  externalReferences: msg({ context: "a source field named in a sentence" })`Zotero link`,
};

/** What a source's details lack, in plain words ("Not found: date, identifiers"). */
export function missingDetailsLabel(
  fields: ReadonlyArray<string>,
  resolve: MessageResolver = m,
): string {
  const labels = [
    ...new Set(
      fields.flatMap((field) => {
        const label = FIELD_LABELS[field];
        return label ? [resolve(label)] : [];
      }),
    ),
  ];
  return labels.length > 0 ? resolve(msg`Not found: ${{ fields: labels.join(", ") }}`) : "";
}

/** Plain names for what a revision changed, without repeats or bookkeeping fields. */
export function changedFieldsLabel(
  changes: ReadonlyArray<string>,
  resolve: MessageResolver = m,
): string {
  const labels = [
    ...new Set(
      changes.map((field) => {
        const label = FIELD_LABELS[field];
        return label ? resolve(label) : field;
      }),
    ),
  ];
  if (labels.length === 0) return "";
  const text = labels.join(", ");
  return resolve(msg`Changed ${{ fields: text }}`);
}

export function restoreProblem(
  result: ScientSourceRestoreResult,
  resolve: MessageResolver = m,
): string | null {
  switch (result.outcome) {
    case "restored":
      return null;
    case "not-found":
      return resolve(msg("This source is no longer in the trash."));
    case "exists":
      return resolve(msg("This source is already in the Library."));
    case "duplicate":
      return resolve(
        msg(
          "Another source in the Library has the same identifier. Remove it first to restore this one.",
        ),
      );
  }
}

const EDITORIAL_STATE_WORDS: Readonly<
  Record<Exclude<EditorialStatus["state"], "none">, string | Msg>
> = {
  retracted: msg({ context: "editorial status of a paper" })`Retracted`,
  withdrawn: msg({ context: "editorial status of a paper" })`Withdrawn`,
  "expression-of-concern": msg({ context: "editorial status of a paper" })`Expression of concern`,
  corrected: msg({ context: "editorial status of a paper" })`Corrected`,
};

const NOTICE_FOR_STATE = {
  retracted: "retraction",
  withdrawn: "withdrawal",
  "expression-of-concern": "expression-of-concern",
  corrected: "correction",
} as const;

function noticeDate(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(`${value.length === 4 ? `${value}-01-01` : value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    ...(value.length === 4 ? { year: "numeric" } : { dateStyle: "medium" }),
    timeZone: "UTC",
  }).format(date);
}

/** Evidence a project package brought: another computer's check, never one made here. */
const carried = (label: string, resolve: MessageResolver) =>
  resolve(msg`${{ label }} (from another computer's check)`);

/** The line shown on a source, or null when the registry reported nothing to warn about. */
export function editorialStatusLine(
  status: EditorialStatus,
  resolve: MessageResolver = m,
): {
  readonly text: string;
  readonly serious: boolean;
  readonly noticeDoi: string | null;
} | null {
  const state = status.state;
  if (state === "none") return null;
  const notice = status.notices.find((entry) => entry.kind === NOTICE_FOR_STATE[state]);
  const date = noticeDate(notice?.date);
  const word = resolve(EDITORIAL_STATE_WORDS[state]);
  const dated = !date
    ? word
    : notice?.date?.length === 4
      ? resolve(msg`${{ state: word }} in ${{ year: date }}`)
      : resolve(msg`${{ state: word }} on ${{ date }}`);
  return {
    text: status.carriedAt ? carried(dated, resolve) : dated,
    serious: state === "retracted" || state === "withdrawn",
    noticeDoi: notice?.doi ?? null,
  };
}

/** A short row label for what the registry said about a source, or "" when nothing is wrong. */
export function sourceTrustLabel(
  record: {
    readonly editorialStatus?: EditorialStatus | undefined;
    readonly verification?: Verification | undefined;
  },
  resolve: MessageResolver = m,
): string {
  const editorial = record.editorialStatus?.state;
  if (editorial && editorial !== "none") return ` · ${resolve(EDITORIAL_STATE_WORDS[editorial])}`;
  return verificationProblemLabel(record.verification, resolve);
}

export function verificationProblemLabel(
  verification: Verification | undefined,
  resolve: MessageResolver = m,
): string {
  const problem =
    verification?.problem === "not-found"
      ? resolve(msg("Not found in registry"))
      : verification?.problem === "mismatch"
        ? resolve(msg("Identifier names another work"))
        : null;
  if (problem === null) return "";
  return ` · ${verification?.carriedAt ? carried(problem, resolve) : problem}`;
}

/** Above the list narrowed to the papers of the weekly check's line. */
export const NOTICE_CHANGES_SHOWN = msg("Found by the weekly check");

const NOTICE_CHANGE_WORDS = [
  [
    "retraction",
    (count: number) =>
      msg`${plural({ count }, { one: part`${{ count }} paper was retracted`, other: part`${{ count }} papers were retracted` })}`,
  ],
  [
    "expression-of-concern",
    (count: number) =>
      msg`${plural({ count }, { one: part`${{ count }} paper was flagged with an expression of concern`, other: part`${{ count }} papers were flagged with an expression of concern` })}`,
  ],
  [
    "correction",
    (count: number) =>
      msg`${plural({ count }, { one: part`${{ count }} paper was corrected`, other: part`${{ count }} papers were corrected` })}`,
  ],
  [
    "withdrawn",
    (count: number) =>
      msg`${plural({ count }, { one: part`${{ count }} paper was reinstated`, other: part`${{ count }} papers were reinstated` })}`,
  ],
] as const;

/** What the weekly check found, each paper counted once under its most serious new notice. */
export function noticeChangesLine(
  changes: ReadonlyArray<NoticeChange>,
  resolve: MessageResolver = m,
): string | null {
  const found = new Map<string, Set<string>>();
  for (const change of changes) {
    const kinds = found.get(change.sourceId) ?? new Set();
    kinds.add(change.change === "added" ? change.kind : "withdrawn");
    found.set(change.sourceId, kinds);
  }
  const counted = new Map<string, number>();
  for (const kinds of found.values()) {
    const first = NOTICE_CHANGE_WORDS.find(([kind]) => kinds.has(kind))?.[0];
    if (first) counted.set(first, (counted.get(first) ?? 0) + 1);
  }
  const parts = NOTICE_CHANGE_WORDS.flatMap(([kind, words]) => {
    const count = counted.get(kind) ?? 0;
    return count === 0 ? [] : [resolve(words(count))];
  });
  return parts.length > 0
    ? resolve(msg`The weekly check found: ${{ findings: parts.join(", ") }}.`)
    : null;
}

import type {
  ScientSystematicReviewCombineReport,
  ScientSystematicReviewConflictsResult,
} from "@t3tools/contracts/scientSources";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { sourcesErrorMessage } from "./errorMessage";
import {
  REVIEW_VERSION_LABELS,
  STAGE_WORDS,
  decisionText,
  differenceCounts,
  reviewDate,
  rowHeading,
  searchText,
  type ReviewVersionDifferences,
} from "./reviewVersionLabels";
import { Sides } from "./Sides";
import type { SystematicReviews } from "./useSystematicReviews";

type Version = ScientSystematicReviewConflictsResult["versions"][number];
type Pick = "keep" | "use-other" | "combine";

function VersionSummary(props: { readonly heading: string; readonly version: Version | null }) {
  const { version } = props;
  const gt = useGT();
  return (
    <div className="min-w-0 space-y-1 rounded-md bg-muted/40 p-3 text-sm">
      <p className="text-xs text-muted-foreground">{props.heading}</p>
      {version ? (
        <>
          <p className="break-words font-medium">{version.title}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {version.updatedBy === "agent"
              ? gt`Changed ${{ date: reviewDate(version.updatedAt) }} by an agent`
              : gt`Changed ${{ date: reviewDate(version.updatedAt) }} by you`}
          </p>
          {version.deletedAt ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {gt`Deleted ${{ date: reviewDate(version.deletedAt) }}`}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground tabular-nums">
            {gt`${plural({ searches: version.searches }, { one: part`${{ searchesShown: version.searches.toLocaleString() }} search`, other: part`${{ searchesShown: version.searches.toLocaleString() }} searches` })} · ${plural({ records: version.records }, { one: part`${{ recordsShown: version.records.toLocaleString() }} record`, other: part`${{ recordsShown: version.records.toLocaleString() }} records` })} · ${plural({ decisions: version.decisions }, { one: part`${{ decisionsShown: version.decisions.toLocaleString() }} decision`, other: part`${{ decisionsShown: version.decisions.toLocaleString() }} decisions` })}`}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {version.lastDecidedAt
              ? gt`Last decision ${{ date: reviewDate(version.lastDecidedAt) }}`
              : gt`No decisions yet`}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>This version could not be read.</T>
        </p>
      )}
    </div>
  );
}

/** What the two versions do not share, both sides of each, a page at a time. */
function DifferenceRows(props: {
  readonly differences: ReviewVersionDifferences;
  readonly disabled: boolean;
  readonly onMore: () => void;
}) {
  const { rows, nextOffset } = props.differences;
  const gt = useGT();
  const m = useMessages();
  const names = {
    hereName: m(REVIEW_VERSION_LABELS.here),
    otherName: m(REVIEW_VERSION_LABELS.other),
  };
  return (
    <>
      {rows.length > 0 ? (
        <ul className="divide-y divide-border text-sm">
          {rows.map((row) => {
            const heading = rowHeading(row, m);
            return (
              <li key={heading.key} className="py-3">
                <p className="font-medium break-words">{heading.title}</p>
                <p className="text-xs text-muted-foreground">{heading.standing}</p>
                {row.kind === "decision" ? (
                  <Sides
                    label={gt({ context: "screening decision on a record" })`Decision`}
                    here={decisionText(row.here, m)}
                    other={decisionText(row.other, m)}
                    {...names}
                  />
                ) : row.kind === "search" ? (
                  <Sides
                    label={gt({ context: "a logged literature search" })`Search`}
                    here={searchText(row.here, row.other ? "here" : null, m)}
                    other={searchText(row.other, row.here ? "other" : null, m)}
                    {...names}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {nextOffset !== null ? (
        <Button size="xs" variant="ghost" disabled={props.disabled} onClick={props.onMore}>
          {m(REVIEW_VERSION_LABELS.more)}
        </Button>
      ) : null}
    </>
  );
}

/** Both versions of a review side by side, what differs between them, and the choice. */
function ReviewVersionsDialog(props: {
  readonly versions: ScientSystematicReviewConflictsResult | null;
  /** By other version: what differs from it, null when that could not be read. */
  readonly differences: ReadonlyMap<string, ReviewVersionDifferences | null>;
  readonly error: string | null;
  readonly disabled: boolean;
  /** A read is under way: no further rows are asked for. */
  readonly reading: boolean;
  readonly onChoose: (conflictId: string, pick: Pick) => void;
  readonly onMore: (conflictId: string, shown: ReviewVersionDifferences) => void;
  readonly onClose: () => void;
}) {
  const { disabled, onChoose: choose } = props;
  const m = useMessages();
  return (
    <Dialog open onOpenChange={(open) => (!open ? props.onClose() : undefined)}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Versions of this review</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              A copy of this project brought another version. The version not kept is stored aside,
              not deleted.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.error ? (
            <p className="text-sm text-destructive-foreground">{props.error}</p>
          ) : props.versions === null ? null : (
            <div className="space-y-5">
              {props.versions.versions.map((version) => {
                const differences = props.differences.get(version.conflictId!);
                return (
                  <section key={version.conflictId} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <VersionSummary
                        heading={m(REVIEW_VERSION_LABELS.here)}
                        version={props.versions!.current}
                      />
                      <VersionSummary heading={m(REVIEW_VERSION_LABELS.other)} version={version} />
                    </div>
                    {differences === undefined ? null : (
                      <p className="text-sm tabular-nums">
                        {differences
                          ? differenceCounts(differences, m)
                          : m(REVIEW_VERSION_LABELS.unreadable)}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="compact"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => choose(version.conflictId!, "keep")}
                      >
                        <T>Keep this version</T>
                      </Button>
                      <Button
                        size="compact"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => choose(version.conflictId!, "use-other")}
                      >
                        <T>Use the other</T>
                      </Button>
                      <Button
                        size="compact"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => choose(version.conflictId!, "combine")}
                      >
                        <T context="verb, combines two versions">Combine</T>
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Combine keeps the searches and records of both versions, and reopens any
                        record the two decided differently.
                      </T>
                    </p>
                    {differences ? (
                      <DifferenceRows
                        differences={differences}
                        disabled={props.reading}
                        onMore={() => props.onMore(version.conflictId!, differences)}
                      />
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** "This review has another version": opens the picker, read fresh from the server. */
export function ReviewVersionsLine(props: {
  readonly reviews: SystematicReviews;
  readonly reviewId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<ScientSystematicReviewConflictsResult | null>(null);
  const [differences, setDifferences] = useState<
    ReadonlyMap<string, ReviewVersionDifferences | null>
  >(new Map());
  const [error, setError] = useState<string | null>(null);
  // A choice is offered only on versions, and their differences, read after the last opening
  // and the last choice.
  const [reading, setReading] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const latestRead = useRef(0);
  const load = async () => {
    latestRead.current += 1;
    const read = latestRead.current;
    setReading(true);
    setDifferences(new Map());
    const next = await props.reviews.readConflicts(props.reviewId).catch((cause: unknown) => {
      if (read === latestRead.current) {
        setError(sourcesErrorMessage(cause, m));
      }
      return null;
    });
    if (read !== latestRead.current) return;
    if (!next) {
      setReading(false);
      return;
    }
    setError(null);
    setVersions(next);
    if (next.versions.length === 0) setOpen(false);
    const pages = new Map<string, ReviewVersionDifferences | null>();
    for (const version of next.versions) {
      const page = await props.reviews
        .readConflicts(props.reviewId, { conflictId: version.conflictId!, offset: 0 })
        .catch(() => null);
      if (read !== latestRead.current) return;
      // Read against another version in force than the one the choices would name: read again.
      if (page && page.currentRevision !== next.currentRevision) return load();
      pages.set(version.conflictId!, page?.differences ?? null);
    }
    setDifferences(pages);
    setReading(false);
  };
  const showMore = async (conflictId: string, shown: ReviewVersionDifferences) => {
    const read = latestRead.current;
    setReading(true);
    const next = await props.reviews
      .readConflicts(props.reviewId, { conflictId, offset: shown.nextOffset ?? 0 })
      .catch(() => null);
    if (read !== latestRead.current) return;
    const page = next?.differences;
    // Another version in force, or this one settled elsewhere: the rows shown are of a pair
    // that no longer stands, so everything is read again.
    if (!page || next.currentRevision !== versions?.currentRevision) return load();
    setDifferences(
      new Map(differences).set(conflictId, { ...page, rows: [...shown.rows, ...page.rows] }),
    );
    setReading(false);
  };
  const choose = async (conflictId: string, pick: Pick) => {
    setChoosing(true);
    const currentRevision = versions?.currentRevision;
    const changed = await props.reviews.changeConflict(
      props.reviewId,
      {
        action: "resolve",
        conflictId,
        pick,
        ...(currentRevision ? { currentRevision } : {}),
      },
      gt`The version was not chosen`,
    );
    if (changed && changed.outcome !== "resolved") {
      toastManager.add({
        type: "warning",
        title: gt`The version was not chosen`,
        description: gt`This review changed somewhere else after these versions were read. Look at them again.`,
      });
    }
    await load();
    setChoosing(false);
  };
  return (
    <>
      <button
        type="button"
        className="group block w-full cursor-pointer text-start text-sm text-muted-foreground outline-none"
        onClick={() => {
          setOpen(true);
          setVersions(null);
          setError(null);
          void load();
        }}
      >
        <T>
          This review has another version from a copy of this project.{" "}
          <span className="text-foreground underline underline-offset-2 group-hover:decoration-2 group-focus-visible:decoration-2">
            Show versions
          </span>
        </T>
      </button>
      {open ? (
        <ReviewVersionsDialog
          versions={versions}
          differences={differences}
          error={error}
          disabled={props.reviews.conflictsDisabled || reading || choosing}
          reading={reading || choosing}
          onChoose={(conflictId, pick) => void choose(conflictId, pick)}
          onMore={(conflictId, shown) => void showMore(conflictId, shown)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** What Combine left for a person, kept on the review until dismissed. */
export function CombineReportNotice(props: {
  readonly reviews: SystematicReviews;
  readonly reviewId: string;
  readonly report: ScientSystematicReviewCombineReport;
  readonly title: (sourceId: string) => string;
  readonly searchName: (searchId: string) => string;
}) {
  const { report } = props;
  const gt = useGT();
  const m = useMessages();
  const undecided = report.undecidedPairs.length;
  const differing = report.differingSearches.length;
  const reopened = report.reopened.length;
  const counts = [
    undecided > 0
      ? gt`${plural({ count: undecided }, { one: part`${{ shown: undecided.toLocaleString() }} duplicate pair left undecided`, other: part`${{ shown: undecided.toLocaleString() }} duplicate pairs left undecided` })}`
      : null,
    differing > 0
      ? gt`${plural({ count: differing }, { one: part`${{ shown: differing.toLocaleString() }} search with different details`, other: part`${{ shown: differing.toLocaleString() }} searches with different details` })}`
      : null,
    reopened > 0
      ? gt`${plural({ count: reopened }, { one: part`${{ shown: reopened.toLocaleString() }} record reopened`, other: part`${{ shown: reopened.toLocaleString() }} records reopened` })}`
      : null,
  ].filter((text): text is string => text !== null);
  return (
    <div className="space-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 tabular-nums">
          {counts.length > 0
            ? gt`Combined with the other version: ${{ counts: counts.join(", ") }}.`
            : gt`Combined with the other version. Nothing was left to decide.`}
        </span>
        {props.reviews.canResolve ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={props.reviews.conflictsDisabled}
            onClick={() =>
              void props.reviews.changeConflict(
                props.reviewId,
                { action: "dismiss-report" },
                gt`The report was not dismissed`,
              )
            }
          >
            <T>Dismiss</T>
          </Button>
        ) : null}
      </div>
      {counts.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="outline-none hover:underline focus-visible:underline">
            <T context="noun, more information">Details</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <ul className="mt-1 space-y-0.5">
              {report.undecidedPairs.map(([first, second]) => (
                <li key={`${first}:${second}`} className="break-words">
                  {gt`Undecided: ${{ first: props.title(first) }} and ${{ second: props.title(second) }}`}
                </li>
              ))}
              {report.differingSearches.map((search) => (
                <li key={search.searchId} className="break-words">
                  {gt`Search ${{ name: props.searchName(search.searchId) }}: the other version has ${{ database: search.incoming.database }}, ${{ searchedOn: search.incoming.searchedOn }}`}
                </li>
              ))}
              {report.reopened.map((entry) => (
                <li key={`${entry.sourceId}:${entry.stage}`} className="break-words">
                  {gt`Reopened: ${{ title: props.title(entry.sourceId) }} (${{ stage: m(STAGE_WORDS[entry.stage]) }})`}
                </li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

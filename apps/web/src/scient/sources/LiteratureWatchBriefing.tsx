import {
  LITERATURE_WATCH_FEATURED_ITEMS,
  literatureWatchItemUrl,
  literatureWatchSpanDays,
  parseSummaryCitationGroups,
  type LiteratureWatchBriefing,
  type LiteratureWatchDaySpan,
  type LiteratureWatchItem,
  type LiteratureWatchService,
  type LiteratureWatchServiceRun,
} from "@scientfactory/scient-sources";
import { T, useGT } from "gt-react";
import {
  ArrowUpRight,
  BookmarkCheck,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FolderPlus,
  Library,
  Play,
  SlidersHorizontal,
  StickyNote,
  X,
} from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button, InlineButton } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { readLocalApi } from "../../localApi";
import { LiteratureWatchInstructionsUsed } from "./LiteratureWatchDialog";
import type { useLiteratureWatch } from "./useLiteratureWatches";

const SERVICE_NAMES: Record<LiteratureWatchService, string> = {
  pubmed: "PubMed",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

/** Formats YYYY, YYYY-MM, YYYY-MM-DD, or full ISO timestamps without inventing missing precision. */
export function watchDay(iso: string): string {
  if (/^\d{4}$/u.test(iso)) return iso;
  if (/^\d{4}-\d{2}$/u.test(iso)) {
    return new Date(`${iso}-01T00:00:00Z`).toLocaleDateString(undefined, {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  }
  return new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: iso.length === 10 ? "UTC" : undefined,
  });
}

function byline(item: LiteratureWatchItem): string {
  const { authors, authorCount, venue, published } = item.candidate;
  const first = authors[0];
  const who = first ? (authorCount > 1 ? `${first} et al.` : first) : null;
  return [who, venue, published ? watchDay(published) : null].filter(Boolean).join(" · ");
}

function publicationTag(
  kinds: ReadonlyArray<string> | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!kinds?.length) return null;
  const lower = kinds.map((k) => k.toLowerCase());
  if (lower.some((k) => k.includes("meta-analysis"))) return gt`Meta-analysis`;
  if (lower.some((k) => k.includes("systematic review"))) return gt`Systematic review`;
  if (lower.some((k) => k.includes("guideline"))) return gt`Guideline`;
  if (lower.some((k) => k.includes("randomized controlled trial"))) return gt`RCT`;
  if (lower.some((k) => k.includes("review"))) return gt`Review`;
  if (lower.some((k) => k.includes("preprint"))) return gt`Preprint`;
  if (lower.some((k) => k.includes("erratum") || k.includes("retract"))) return gt`Notice`;
  return null;
}

type Change = ReturnType<typeof useLiteratureWatch>["change"];

function PaperInspector(props: {
  readonly briefingId: string;
  readonly item: LiteratureWatchItem;
  readonly index: number;
  readonly total: number;
  readonly change: Change;
  readonly busy: boolean;
  readonly canChange: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onOpenSource: (sourceId: string) => void;
  readonly onAddToProject?: (sourceId: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { item } = props;
  const target = { briefingId: props.briefingId, candidateId: item.candidate.candidateId };
  const url = literatureWatchItemUrl(item.candidate);
  const triage = item.triage;
  const librarySourceId = triage?.sourceId ?? item.candidate.existingSourceId;
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(item.note ?? "");
  const [addingProject, setAddingProject] = useState(false);
  const evidence =
    item.evidence === "title"
      ? gt`Title only`
      : item.evidence === "full-text"
        ? gt`Full text`
        : gt({ context: "what a paper summary was based on" })`Abstract`;
  const tag = publicationTag(item.candidate.kinds, gt);

  const keep = async () => {
    const result = await props.change(
      `keep:${target.candidateId}`,
      { action: "keep", ...target },
      gt`Not kept`,
    );
    const kept = result?.kept;
    if (result?.itemConflict) {
      toastManager.add({
        type: "error",
        title: gt`The paper’s decision changed`,
        description: gt`The paper is in the Library. Review its current decision in this briefing.`,
      });
    } else if (kept && kept.outcome !== "imported" && kept.outcome !== "duplicate") {
      toastManager.add({
        type: "error",
        title: gt`Not kept`,
        description:
          kept.outcome === "not-found"
            ? gt`Its identifier was not found.`
            : kept.outcome === "ambiguous"
              ? gt`The Library has a possible match. Check the paper’s identifier before keeping it.`
              : gt`The registry did not answer. Try again.`,
      });
    }
  };

  const saveNote = async () => {
    const result = await props.change(
      `note:${target.candidateId}`,
      { action: "note", ...target, note: noteDraft.trim() },
      gt`Note not saved`,
    );
    if (result) setEditingNote(false);
  };

  const closeButton = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus inspector on mount for keyboard users
  useEffect(() => closeButton.current?.focus({ preventScroll: true }), []);

  return (
    <aside
      aria-label={gt`Paper details`}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/20 @min-[64rem]:max-w-[42%] @min-[64rem]:basis-[27rem] @min-[64rem]:shrink-0 @min-[64rem]:grow-0 @min-[64rem]:border-s @min-[64rem]:border-border"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-1.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {gt`Paper ${{ current: props.index + 1 }} of ${{ total: props.total }}`}
          </span>
          <div className="flex items-center">
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={props.index <= 0}
              onClick={props.onPrev}
              aria-label={gt`Previous paper`}
            >
              <ChevronUp />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={props.index >= props.total - 1}
              onClick={props.onNext}
              aria-label={gt`Next paper`}
            >
              <ChevronDown />
            </Button>
          </div>
        </div>
        <Button
          ref={closeButton}
          size="icon-sm"
          variant="ghost"
          focus="edge"
          onClick={props.onClose}
          aria-label={gt`Close paper`}
        >
          <X />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1" viewportTabIndex={0}>
        <div className="space-y-5 px-5 pt-4 pb-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" size="sm">
                {gt`Evidence: ${{ evidence }}`}
              </Badge>
              {tag ? (
                <Badge variant="secondary" size="sm">
                  {tag}
                </Badge>
              ) : null}
              {librarySourceId ? (
                <Badge variant="secondary" size="sm">
                  <Library className="size-3" />
                  <T>In Library</T>
                </Badge>
              ) : null}
            </div>
            <h4 className="text-xl leading-snug font-semibold tracking-tight wrap-break-word">
              {item.candidate.title}
            </h4>
            {byline(item) ? (
              <p className="text-sm leading-relaxed text-muted-foreground">{byline(item)}</p>
            ) : null}
          </div>

          <section className="space-y-1.5 border-t border-border pt-4">
            <h5 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <T>Why it matters</T>
            </h5>
            <p className="text-sm leading-relaxed wrap-break-word">{item.why}</p>
          </section>

          {item.details.length > 0 ? (
            <section className="space-y-1.5">
              <h5 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>Study details</T>
              </h5>
              <ul className="space-y-1.5 text-sm leading-relaxed wrap-break-word">
                {[...new Set(item.details)].map((line) => (
                  <li key={line} className="rounded-md bg-background/70 px-2.5 py-1.5">
                    {line}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="space-y-2 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <h5 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {item.noteBy === "agent" ? gt`Agent note` : gt`Watch note`}
              </h5>
              {props.canChange && !editingNote ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={props.busy}
                  onClick={() => {
                    setNoteDraft(item.note ?? "");
                    setEditingNote(true);
                  }}
                >
                  {item.note ? gt`Edit note` : gt`Add note`}
                </Button>
              ) : null}
            </div>
            {editingNote ? (
              <div className="space-y-2">
                <Textarea
                  rows={3}
                  maxLength={4_000}
                  disabled={props.busy}
                  placeholder={gt`Write a note about this paper or a preference for future runs…`}
                  value={noteDraft}
                  onChange={(event) => setNoteDraft(event.target.value)}
                />
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={props.busy}
                    onClick={() => setEditingNote(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button size="xs" disabled={props.busy} onClick={() => void saveNote()}>
                    <T>Save note</T>
                  </Button>
                </div>
              </div>
            ) : item.note ? (
              <p className="rounded-md border border-border/70 bg-background/60 px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word">
                {item.note}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>No note yet.</T>
              </p>
            )}
          </section>

          {item.abstractExcerpt ? (
            <section className="space-y-1.5 border-t border-border pt-4">
              <h5 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>Abstract excerpt</T>
              </h5>
              <p className="text-sm leading-relaxed text-muted-foreground wrap-break-word">
                {item.abstractExcerpt}
              </p>
            </section>
          ) : null}
        </div>
      </ScrollArea>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-background/60 px-4 py-3">
        {librarySourceId ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              focus="edge"
              onClick={() => props.onOpenSource(librarySourceId)}
            >
              <Library />
              <T>Open in Library</T>
            </Button>
            {props.onAddToProject && props.canChange ? (
              <Button
                size="sm"
                variant="outline"
                focus="edge"
                disabled={addingProject || props.busy}
                onClick={() => {
                  setAddingProject(true);
                  void props
                    .onAddToProject?.(librarySourceId)
                    .finally(() => setAddingProject(false));
                }}
              >
                <FolderPlus />
                <T>Add to project</T>
              </Button>
            ) : null}
          </>
        ) : triage?.action === "dismissed" ? (
          <>
            <span className="text-sm text-muted-foreground">
              <T>Dismissed</T>
            </span>
            {props.canChange ? (
              <Button
                size="sm"
                variant="outline"
                focus="edge"
                disabled={props.busy}
                onClick={() =>
                  void props.change(
                    `clear:${target.candidateId}`,
                    { action: "clear", ...target },
                    gt`Not restored`,
                  )
                }
              >
                {gt({ context: "verb, button that undoes a change" })`Undo`}
              </Button>
            ) : null}
          </>
        ) : props.canChange ? (
          <>
            <Button
              size="sm"
              focus="edge"
              disabled={props.busy || !url}
              onClick={() => void keep()}
            >
              <BookmarkPlus />
              <T>Keep in Library</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              focus="edge"
              disabled={props.busy}
              onClick={() =>
                void props.change(
                  `dismiss:${target.candidateId}`,
                  { action: "dismiss", ...target },
                  gt`Not dismissed`,
                )
              }
            >
              {gt({ context: "verb, hide a suggested paper" })`Dismiss`}
            </Button>
          </>
        ) : null}
        {url ? (
          <Button
            size="sm"
            variant="ghost"
            focus="edge"
            className="ms-auto"
            render={<a href={url} target="_blank" rel="noreferrer" />}
            onClick={(event) => {
              const shell = readLocalApi()?.shell;
              if (shell) {
                event.preventDefault();
                void shell.openExternal(url);
              }
            }}
          >
            <T>Article</T>
            <ArrowUpRight />
          </Button>
        ) : null}
      </div>
    </aside>
  );
}

function BriefingCoverage(props: {
  readonly briefing: LiteratureWatchBriefing;
  readonly canChange: boolean;
  readonly onRunNow: () => void;
  readonly onEditSettings: () => void;
}) {
  const gt = useGT();
  const { briefing } = props;
  const unscreened = briefing.unscreened ?? 0;
  const owes = (service: LiteratureWatchServiceRun) =>
    (service.waiting?.length ?? 0) > 0 || (service.blocked?.length ?? 0) > 0;
  const incomplete = briefing.services.filter(
    (service) => service.status !== "complete" || owes(service),
  );
  const searched = briefing.services.length > 0;
  const hasBlocked = briefing.services.some((service) => (service.blocked?.length ?? 0) > 0);

  const spans = (list: ReadonlyArray<LiteratureWatchDaySpan>) =>
    [
      ...list
        .slice(0, 3)
        .map((span) =>
          span.from === span.to
            ? watchDay(span.from)
            : `${watchDay(span.from)}–${watchDay(span.to)}`,
        ),
      ...(list.length > 3 ? ["…"] : []),
    ].join(", ");

  const problems = (service: LiteratureWatchServiceRun) => {
    const name = SERVICE_NAMES[service.service];
    const lines: string[] = [];
    if (service.status === "failed") {
      lines.push(
        service.error
          ? gt`Couldn't check ${{ service: name }}: ${{ error: service.error }}`
          : gt`Couldn't check ${{ service: name }}.`,
      );
    }
    if (service.waiting?.length) {
      const waitingDays = literatureWatchSpanDays(service.waiting);
      const waitingSpans = spans(service.waiting);
      lines.push(
        waitingDays === 1
          ? gt`${{ service: name }}: 1 day not read yet (${{ days: waitingSpans }}). Later runs will retry.`
          : gt`${{ service: name }}: ${{ count: waitingDays }} days not read yet (${{ days: waitingSpans }}). Later runs will retry.`,
      );
    } else if (service.status === "partial" && !service.planned) {
      lines.push(gt`${{ service: name }}: not every day was read.`);
    }
    if (service.blocked?.length) {
      lines.push(
        gt`${{ service: name }}: too many papers on ${{ days: spans(service.blocked) }} to read in one run. Narrow the ${{ service: name }} query to read them.`,
      );
    }
    return lines;
  };

  const coverage = (service: LiteratureWatchServiceRun) => {
    const name = SERVICE_NAMES[service.service];
    const read =
      service.read ??
      (!service.planned && service.status === "complete"
        ? [{ from: service.from, to: service.to }]
        : []);
    return read.length > 0
      ? gt`${{ service: name }} ${{ days: spans(read) }}`
      : gt`${{ service: name }} planned ${{ from: watchDay(service.from) }}–${{ to: watchDay(service.to) }}`;
  };

  if (!searched) return null;
  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-muted-foreground tabular-nums">
        {gt`${{ services: briefing.services.map(coverage).join(" · ") }} · ${{ count: briefing.screened }} screened`}
      </p>
      {incomplete.length === 0 && unscreened === 0 ? null : (
        <div className="space-y-2 rounded-lg border border-warning/30 bg-warning-surface px-3.5 py-3 text-sm text-warning-foreground">
          <div className="space-y-1">
            {incomplete.flatMap((service) =>
              problems(service).map((line) => <p key={`${service.service}:${line}`}>{line}</p>),
            )}
            {unscreened > 0 ? (
              <p>
                {unscreened === 1
                  ? gt`Search incomplete: 1 title was not read. Later runs will retry.`
                  : gt`Search incomplete: ${{ count: unscreened }} titles were not read. Later runs will retry.`}
              </p>
            ) : null}
          </div>
          {props.canChange ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button size="xs" variant="outline" onClick={props.onRunNow}>
                <Play />
                <T>Run now</T>
              </Button>
              {hasBlocked ? (
                <Button size="xs" variant="outline" onClick={props.onEditSettings}>
                  <SlidersHorizontal />
                  <T>Narrow queries</T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function LiteratureWatchBriefingView(props: {
  readonly briefing: LiteratureWatchBriefing;
  readonly change: Change;
  readonly pending: string | null;
  readonly canChange: boolean;
  readonly initialCandidateId?: string | undefined;
  readonly onRunNow: () => void;
  readonly onEditSettings: () => void;
  readonly onOpenSource: (sourceId: string, candidateId: string) => void;
  readonly onAddToProject?: (sourceId: string) => Promise<void>;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState<string | null>(props.initialCandidateId ?? null);
  const [showMore, setShowMore] = useState(
    () =>
      props.briefing.items.findIndex(
        (item) => item.candidate.candidateId === props.initialCandidateId,
      ) >= LITERATURE_WATCH_FEATURED_ITEMS,
  );
  const [showReport, setShowReport] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const returnedPaper = useRef<HTMLButtonElement>(null);
  const { briefing } = props;
  const visibleItems = showMore
    ? briefing.items
    : briefing.items.slice(0, LITERATURE_WATCH_FEATURED_ITEMS);
  const chosenIndex = briefing.items.findIndex(
    (entry) => entry.candidate.candidateId === selectedId,
  );
  const chosen = chosenIndex >= 0 ? briefing.items[chosenIndex]! : null;
  const paragraphs = [...(briefing.summary ?? "").matchAll(/[^\r\n]+/gu)].filter(([text]) =>
    text.trim(),
  );
  const count = briefing.items.length;
  const searched = briefing.services.length > 0;
  const complete =
    searched &&
    !briefing.unscreened &&
    briefing.services.every(
      (service) =>
        service.status === "complete" && !service.waiting?.length && !service.blocked?.length,
    );
  const hasFindings = !(complete && briefing.screened === 0 && count === 0);

  const unkeptFeaturedIds = briefing.items
    .slice(0, LITERATURE_WATCH_FEATURED_ITEMS)
    .filter(
      (item) =>
        item.triage?.action !== "kept" &&
        item.triage?.action !== "dismissed" &&
        !item.candidate.existingSourceId &&
        literatureWatchItemUrl(item.candidate) !== null,
    )
    .map((item) => item.candidate.candidateId);

  const keepFeatured = async () => {
    if (unkeptFeaturedIds.length === 0) return;
    const result = await props.change(
      "keep-many",
      { action: "keep-many", briefingId: briefing.briefingId, candidateIds: unkeptFeaturedIds },
      gt`Could not keep featured papers`,
    );
    if (!result?.keptMany) return;
    const added = result.keptMany.filter((r) => r.outcome === "imported").length;
    const existing = result.keptMany.filter((r) => r.outcome === "duplicate").length;
    const failed = result.keptMany.length - added - existing;
    toastManager.add({
      type: failed > 0 ? "info" : "success",
      title: gt`${{ added }} added to Library`,
      ...(existing > 0 || failed > 0
        ? {
            description: [
              existing > 0 ? gt`${{ count: existing }} already in Library` : null,
              failed > 0 ? gt`${{ count: failed }} could not be added` : null,
            ]
              .filter(Boolean)
              .join(" · "),
          }
        : {}),
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore focus when inspector closes
  useEffect(() => {
    if (!selectedId && opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [selectedId]);

  const selectPaper = (id: string, event?: MouseEvent<HTMLButtonElement>) => {
    if (event) opener.current = event.currentTarget;
    setSelectedId(id);
  };

  return (
    <div
      className="flex min-h-0 flex-1"
      onKeyDown={(event) => {
        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          briefing.items.length === 0
        ) {
          return;
        }
        if (event.key === "j" || (selectedId && event.key === "ArrowDown")) {
          event.preventDefault();
          const next = Math.min(briefing.items.length - 1, chosenIndex + 1);
          if (next >= LITERATURE_WATCH_FEATURED_ITEMS) setShowMore(true);
          setSelectedId(briefing.items[next]!.candidate.candidateId);
        } else if (event.key === "k" || (selectedId && event.key === "ArrowUp")) {
          event.preventDefault();
          const prev = Math.max(0, chosenIndex <= 0 ? 0 : chosenIndex - 1);
          setSelectedId(briefing.items[prev]!.candidate.candidateId);
        }
      }}
    >
      <ScrollArea
        className={chosen ? "hidden min-w-0 flex-1 @min-[64rem]:block" : "min-w-0 flex-1"}
        viewportTabIndex={0}
      >
        <article className="max-w-[54rem] space-y-6 px-5 py-5 @min-[38rem]:px-7 @min-[64rem]:px-9">
          <BriefingCoverage
            briefing={briefing}
            canChange={props.canChange}
            onRunNow={props.onRunNow}
            onEditSettings={props.onEditSettings}
          />

          {hasFindings && paragraphs.length > 0 ? (
            <section className="space-y-3 border-t border-border pt-5">
              <h3 className="text-xl font-semibold tracking-tight @min-[38rem]:text-2xl">
                <T>What we learned</T>
              </h3>
              <div className="max-w-prose space-y-3 text-[15px] leading-relaxed wrap-break-word">
                {(showReport ? paragraphs : paragraphs.slice(0, 1)).map((paragraph) => (
                  <p key={paragraph.index}>
                    {parseSummaryCitationGroups(paragraph[0]).map((part) => {
                      if (!part.ids) return part.raw;
                      const resolved = part.ids
                        .map((id) => {
                          const at = briefing.items.findIndex(
                            (entry) => entry.candidate.candidateId === id,
                          );
                          return at >= 0 ? { id, at, item: briefing.items[at]! } : null;
                        })
                        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
                      if (resolved.length === 0) return part.raw;
                      return (
                        <span key={part.at} className="inline-flex items-baseline gap-0.5">
                          {resolved.map(({ id, at, item }) => (
                            <InlineButton
                              key={`${part.at}:${id}`}
                              aria-label={gt`Inspect ${{ title: item.candidate.title }}`}
                              aria-pressed={selectedId === id}
                              onClick={(event) => {
                                if (at >= LITERATURE_WATCH_FEATURED_ITEMS) setShowMore(true);
                                selectPaper(id, event);
                              }}
                            >
                              <span
                                className={
                                  selectedId === id
                                    ? "rounded bg-primary/15 px-1 font-semibold text-primary"
                                    : "rounded bg-muted px-1 font-medium text-foreground hover:bg-primary/10"
                                }
                              >
                                {`[${at + 1}]`}
                              </span>
                            </InlineButton>
                          ))}
                        </span>
                      );
                    })}
                  </p>
                ))}
              </div>
              {paragraphs.length > 1 ? (
                <InlineButton
                  aria-expanded={showReport}
                  onClick={() => setShowReport((value) => !value)}
                >
                  {showReport ? gt`Show summary` : gt`Read more`}
                </InlineButton>
              ) : null}
            </section>
          ) : null}

          {count === 0 ? (
            <p className="border-t border-border pt-5 text-sm text-muted-foreground">
              {!searched ? (
                <T>Nothing was searched.</T>
              ) : complete ? (
                <T>Nothing new this time.</T>
              ) : (
                <T>No matches in what was searched.</T>
              )}
            </p>
          ) : (
            <section className="space-y-2.5 border-t border-border pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold tracking-tight">
                  <T>Papers in this briefing</T>
                  <span className="ms-2 text-xs font-normal text-muted-foreground tabular-nums">
                    {count}
                  </span>
                </h3>
                {props.canChange && unkeptFeaturedIds.length > 1 ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={props.pending !== null}
                    onClick={() => void keepFeatured()}
                  >
                    <BookmarkCheck />
                    {gt`Keep top ${{ count: unkeptFeaturedIds.length }}`}
                  </Button>
                ) : null}
              </div>
              <ol className="divide-y divide-border">
                {visibleItems.map((entry, idx) => {
                  const id = entry.candidate.candidateId;
                  const isDismissed = entry.triage?.action === "dismissed";
                  const inLibrary = Boolean(
                    entry.triage?.sourceId ?? entry.candidate.existingSourceId,
                  );
                  const tag = publicationTag(entry.candidate.kinds, gt);
                  const canQuickKeep =
                    props.canChange &&
                    !inLibrary &&
                    !isDismissed &&
                    literatureWatchItemUrl(entry.candidate) !== null;
                  return (
                    <li
                      key={id}
                      className={`group/row flex items-center gap-1 py-1 ${isDismissed ? "opacity-60" : ""}`}
                    >
                      <Button
                        ref={id === props.initialCandidateId ? returnedPaper : undefined}
                        size="row"
                        focus="edge"
                        className="min-w-0 flex-1"
                        variant={selectedId === id ? "selected" : "ghost"}
                        aria-pressed={selectedId === id}
                        onClick={(event) => selectPaper(id, event)}
                      >
                        <span className="mt-1.5 flex size-5 shrink-0 items-center justify-center rounded text-xs font-medium text-muted-foreground tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="min-w-0 flex-1 py-1.5 text-start">
                          <span className="block font-medium wrap-break-word">
                            {entry.candidate.title}
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            {byline(entry) ? <span>{byline(entry)}</span> : null}
                            {tag ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
                                {tag}
                              </span>
                            ) : null}
                            {entry.note ? (
                              <span className="inline-flex items-center gap-0.5 text-foreground/70">
                                <StickyNote className="size-3" />
                                <T>Note</T>
                              </span>
                            ) : null}
                          </span>
                        </span>
                        {entry.triage ? (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {entry.triage.action === "kept"
                              ? entry.triage.by === "agent"
                                ? gt`Kept by agent`
                                : gt`Kept`
                              : entry.triage.by === "agent"
                                ? gt`Dismissed by agent`
                                : gt`Dismissed`}
                          </span>
                        ) : inLibrary ? (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            <T>In Library</T>
                          </span>
                        ) : null}
                        <ChevronRight className="shrink-0 text-muted-foreground rtl:rotate-180" />
                      </Button>
                      {canQuickKeep ? (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={props.pending !== null}
                            aria-label={gt`Keep ${{ title: entry.candidate.title }}`}
                            onClick={() =>
                              void props.change(
                                `keep:${id}`,
                                {
                                  action: "keep",
                                  briefingId: briefing.briefingId,
                                  candidateId: id,
                                },
                                gt`Not kept`,
                              )
                            }
                          >
                            <BookmarkPlus />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={props.pending !== null}
                            aria-label={gt`Dismiss ${{ title: entry.candidate.title }}`}
                            onClick={() =>
                              void props.change(
                                `dismiss:${id}`,
                                {
                                  action: "dismiss",
                                  briefingId: briefing.briefingId,
                                  candidateId: id,
                                },
                                gt`Not dismissed`,
                              )
                            }
                          >
                            <X />
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
              {count > LITERATURE_WATCH_FEATURED_ITEMS ? (
                <Button
                  size="sm"
                  variant="ghost"
                  focus="edge"
                  aria-expanded={showMore}
                  onClick={() => setShowMore((value) => !value)}
                >
                  {showMore
                    ? gt`Show fewer papers`
                    : count - LITERATURE_WATCH_FEATURED_ITEMS === 1
                      ? gt`1 more match`
                      : gt`${{ count: count - LITERATURE_WATCH_FEATURED_ITEMS }} more matches`}
                </Button>
              ) : null}
            </section>
          )}

          {briefing.instructions ? (
            <div className="border-t border-border pt-3">
              <LiteratureWatchInstructionsUsed
                instructions={briefing.instructions}
                {...(briefing.queries ? { queries: briefing.queries } : {})}
              />
            </div>
          ) : null}
        </article>
      </ScrollArea>

      {chosen ? (
        <PaperInspector
          key={chosen.candidate.candidateId}
          briefingId={briefing.briefingId}
          item={chosen}
          index={chosenIndex}
          total={briefing.items.length}
          change={props.change}
          busy={props.pending !== null}
          canChange={props.canChange}
          onPrev={() => {
            if (chosenIndex > 0)
              setSelectedId(briefing.items[chosenIndex - 1]!.candidate.candidateId);
          }}
          onNext={() => {
            if (chosenIndex < briefing.items.length - 1) {
              const next = chosenIndex + 1;
              if (next >= LITERATURE_WATCH_FEATURED_ITEMS) setShowMore(true);
              setSelectedId(briefing.items[next]!.candidate.candidateId);
            }
          }}
          onOpenSource={(sourceId) => props.onOpenSource(sourceId, chosen.candidate.candidateId)}
          {...(props.onAddToProject ? { onAddToProject: props.onAddToProject } : {})}
          onClose={() => {
            if (opener.current === null) opener.current = returnedPaper.current;
            setSelectedId(null);
          }}
        />
      ) : null}
    </div>
  );
}

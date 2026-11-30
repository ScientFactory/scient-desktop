import { T, useGT } from "gt-react";
import {
  type LiteratureWatchBriefing,
  type LiteratureWatchDaySpan,
  type LiteratureWatchItem,
  type LiteratureWatchService,
  type LiteratureWatchServiceRun,
  literatureWatchSpanDays,
} from "@scientfactory/scient-sources";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, LoaderCircle, MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { ContextualConfirmation } from "../../components/ui/contextual-confirmation";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { toastManager } from "../../components/ui/toast";
import { useStableCallback } from "../../hooks/useStableCallback";
import { readLocalApi } from "../../localApi";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useLiteratureWatch, type LiteratureWatchList } from "./useLiteratureWatches";

const FEATURED = 8;

const SERVICE_NAMES: Record<LiteratureWatchService, string> = {
  pubmed: "PubMed",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

const day = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: iso.length === 10 ? "UTC" : undefined,
  });

function itemUrl(item: LiteratureWatchItem): string | null {
  const { ids } = item.candidate;
  if (ids.doi) return `https://doi.org/${ids.doi}`;
  if (ids.arxiv) return `https://arxiv.org/abs/${ids.arxiv}`;
  if (ids.pmid) return `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/`;
  if (ids.openalex) return `https://openalex.org/${ids.openalex}`;
  return null;
}

function byline(item: LiteratureWatchItem): string {
  const { authors, authorCount, venue, published } = item.candidate;
  const first = authors[0];
  const who = first ? (authorCount > 1 ? `${first} et al.` : first) : null;
  return [who, venue, published ? day(published) : null].filter(Boolean).join(" · ");
}

type Change = ReturnType<typeof useLiteratureWatch>["change"];

function BriefingItem(props: {
  readonly briefingId: string;
  readonly item: LiteratureWatchItem;
  readonly change: Change;
  readonly busy: boolean;
  readonly canChange: boolean;
  readonly onOpenSource: (sourceId: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const target = { briefingId: props.briefingId, candidateId: item.candidate.candidateId };
  const url = itemUrl(item);
  const triage = item.triage;
  const evidence =
    item.evidence === "title"
      ? gt("Title only")
      : item.evidence === "full-text"
        ? gt("Full text")
        : gt("Abstract", { $context: "what a paper summary was based on" });
  const keep = async () => {
    const result = await props.change(
      `keep:${target.candidateId}`,
      { action: "keep", ...target },
      gt("Not kept"),
    );
    const kept = result?.kept;
    if (kept && kept.outcome !== "imported" && kept.outcome !== "duplicate") {
      toastManager.add({
        type: "error",
        title: gt("Not kept"),
        description:
          kept.outcome === "not-found"
            ? gt("Its identifier was not found.")
            : gt("The registry did not answer. Try again."),
      });
    }
  };
  return (
    <li className={`py-3 ${triage?.action === "dismissed" ? "opacity-55" : ""}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {url ? (
            <button
              type="button"
              className="cursor-pointer text-left text-sm font-medium hover:underline"
              onClick={() => void readLocalApi()?.shell.openExternal(url)}
            >
              {item.candidate.title}
            </button>
          ) : (
            <span className="text-sm font-medium">{item.candidate.title}</span>
          )}
          <p className="mt-0.5 text-xs text-muted-foreground">
            {byline(item)}
            {" · "}
            {evidence}
          </p>
          <p className="mt-1.5 text-sm">{item.why}</p>
          {item.details.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {item.details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
        {props.canChange ? (
          <div className="flex shrink-0 items-center gap-1">
            {triage?.action === "kept" ? (
              <>
                {triage.sourceId ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => props.onOpenSource(triage.sourceId!)}
                  >
                    <T>Kept</T>
                  </Button>
                ) : null}
              </>
            ) : triage?.action === "dismissed" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={props.busy}
                onClick={() =>
                  void props.change(
                    `clear:${target.candidateId}`,
                    { action: "clear", ...target },
                    gt("Not restored"),
                  )
                }
              >
                {gt("Undo", { $context: "verb, button that undoes a change" })}
              </Button>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={props.busy}
                  onClick={() => void keep()}
                >
                  {gt("Keep", { $context: "verb, add a paper to the Library" })}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={props.busy}
                  onClick={() =>
                    void props.change(
                      `dismiss:${target.candidateId}`,
                      { action: "dismiss", ...target },
                      gt("Not dismissed"),
                    )
                  }
                >
                  {gt("Dismiss", { $context: "verb, hide a suggested paper" })}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function Briefing(props: {
  readonly briefing: LiteratureWatchBriefing;
  readonly change: Change;
  readonly pending: string | null;
  readonly canChange: boolean;
  readonly onOpenSource: (sourceId: string) => void;
  /** Present on the newest briefing when a new run can start. */
  readonly onRunNow?: () => void;
}) {
  const gt = useGT();
  const [showMore, setShowMore] = useState(false);
  const { briefing } = props;
  const featured = briefing.items.slice(0, FEATURED);
  const more = briefing.items.slice(FEATURED);
  const unscreened = briefing.unscreened ?? 0;
  const owes = (service: LiteratureWatchServiceRun) =>
    (service.waiting?.length ?? 0) > 0 || (service.blocked?.length ?? 0) > 0;
  const incomplete = briefing.services.filter(
    (service) => service.status !== "complete" || owes(service),
  );
  // A briefing from an older watch can list no services: nothing was searched.
  const searched = briefing.services.length > 0;
  // "Nothing new" only after every service read every day it set out to and every title was read.
  const complete = searched && incomplete.length === 0 && unscreened === 0;
  const spans = (list: ReadonlyArray<LiteratureWatchDaySpan>) =>
    [
      ...list
        .slice(0, 3)
        .map((span) =>
          span.from === span.to ? day(span.from) : `${day(span.from)}–${day(span.to)}`,
        ),
      ...(list.length > 3 ? ["…"] : []),
    ].join(", ");
  const problems = (service: LiteratureWatchServiceRun) => {
    const name = SERVICE_NAMES[service.service];
    const lines: string[] = [];
    if (service.status === "failed") lines.push(gt("Couldn't check {service}.", { service: name }));
    if (service.waiting?.length) {
      lines.push(
        gt(
          "{count, plural, =1 {{service}: 1 day not read yet ({days}). Later runs will retry.} other {{service}: {count} days not read yet ({days}). Later runs will retry.}}",
          {
            service: name,
            count: literatureWatchSpanDays(service.waiting),
            days: spans(service.waiting),
          },
        ),
      );
    } else if (service.status === "partial" && !service.planned) {
      // A briefing from before owed days were kept knows only that some were not read.
      lines.push(gt("{service}: not every day was read.", { service: name }));
    }
    if (service.blocked?.length) {
      lines.push(
        gt(
          "{service}: too many papers on {days} to read in one run. Narrow the {service} query to read them.",
          {
            service: name,
            days: spans(service.blocked),
          },
        ),
      );
    }
    return lines;
  };
  // The days each service read; the lines above name the days it still owes.
  const coverage = (service: LiteratureWatchServiceRun) => {
    const name = SERVICE_NAMES[service.service];
    const read =
      service.read ??
      (!service.planned && service.status === "complete"
        ? [{ from: service.from, to: service.to }]
        : []);
    return read.length > 0
      ? gt("{service} {days}", { service: name, days: spans(read) })
      : gt("{service} planned {from}–{to}", {
          service: name,
          from: day(service.from),
          to: day(service.to),
        });
  };
  const item = (entry: LiteratureWatchItem) => (
    <BriefingItem
      key={entry.candidate.candidateId}
      briefingId={briefing.briefingId}
      item={entry}
      change={props.change}
      busy={props.pending !== null}
      canChange={props.canChange}
      onOpenSource={props.onOpenSource}
    />
  );
  return (
    <section className="space-y-2">
      {complete || !searched ? null : (
        <div className="space-y-1 text-sm text-warning-foreground">
          {incomplete.flatMap((service) =>
            problems(service).map((line) => <p key={`${service.service}:${line}`}>{line}</p>),
          )}
          {unscreened > 0 ? (
            <p>
              {gt(
                "{count, plural, =1 {Search incomplete: 1 title was not read. Later runs will retry.} other {Search incomplete: {count} titles were not read. Later runs will retry.}}",
                { count: unscreened },
              )}
            </p>
          ) : null}
          {props.onRunNow &&
          incomplete.some((service) => service.status === "failed" || service.waiting?.length) ? (
            <Button size="xs" variant="outline" onClick={props.onRunNow}>
              <T>Run now</T>
            </Button>
          ) : null}
        </div>
      )}
      {featured.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {!searched ? (
            <T>Nothing was searched.</T>
          ) : complete ? (
            <T>Nothing new this time.</T>
          ) : (
            <T>No matches in what was searched.</T>
          )}
        </p>
      ) : (
        <ul className="divide-y divide-border">{featured.map(item)}</ul>
      )}
      {more.length > 0 ? (
        <div>
          <Button size="xs" variant="ghost" onClick={() => setShowMore((open) => !open)}>
            {gt("{count, plural, =1 {1 more match} other {{count} more matches}}", {
              count: more.length,
            })}
          </Button>
          {showMore ? <ul className="divide-y divide-border">{more.map(item)}</ul> : null}
        </div>
      ) : null}
      {searched ? (
        <p className="pt-2 text-xs text-muted-foreground tabular-nums">
          {gt("{services} · {count} screened", {
            services: briefing.services.map(coverage).join(", "),
            count: briefing.screened,
          })}
        </p>
      ) : null}
    </section>
  );
}

export function LiteratureWatchesView(props: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly list: LiteratureWatchList;
  /** The watch to show first, such as one opened from Scheduled tasks. */
  readonly initialWatchId?: string | null;
  readonly onOpenSource: (sourceId: string) => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [watchId, setWatchId] = useState<string | null>(props.initialWatchId ?? null);
  const [briefingId, setBriefingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const opened = useLiteratureWatch({
    environmentId: props.environmentId,
    root: props.root,
    watchId,
    onListChanged: () => void props.list.reload(),
  });
  const watch = opened.watch;
  const runNow = () => void opened.change("run-now", { action: "run-now" }, gt("Did not start"));
  const briefing =
    watch?.briefings.find((entry) => entry.briefingId === briefingId) ??
    watch?.briefings[0] ??
    null;
  const summaries = props.list.list?.watches ?? [];

  const unreadShown =
    briefing && !briefing.openedAt && opened.canChange ? briefing.briefingId : null;
  const markOpened = useStableCallback((id: string) => {
    void opened.change("opened", { action: "opened", briefingId: id }, gt("Not saved"));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the environment server that the briefing on screen has been read
  useEffect(() => {
    if (unreadShown) markOpened(unreadShown);
  }, [unreadShown, markOpened]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border p-3">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            if (watchId) {
              setWatchId(null);
              setBriefingId(null);
            } else props.onBack();
          }}
        >
          <ChevronLeft />
          {watchId ? gt("Watches") : gt("Library", { $context: "the personal Library of sources" })}
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
          {watchId ? (watch?.title ?? "") : gt("Watches")}
        </h2>
        {watch?.running ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            <T>Running</T>
          </span>
        ) : null}
        {watch && opened.canChange ? (
          <>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    ref={menuTrigger}
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt("Watch actions")}
                  />
                }
              >
                <MoreHorizontal />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem disabled={opened.pending !== null || watch.running} onClick={runNow}>
                  <T>Run now</T>
                </MenuItem>
                <MenuItem
                  disabled={opened.pending !== null}
                  onClick={() =>
                    void opened.change(
                      "pause",
                      { action: watch.paused ? "resume" : "pause" },
                      gt("Not changed"),
                    )
                  }
                >
                  {watch.paused
                    ? gt("Resume", { $context: "verb, restart a paused watch" })
                    : gt("Pause")}
                </MenuItem>
                {watch.threadId ? (
                  <MenuItem
                    onClick={() =>
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(props.environmentId, ThreadId.make(watch.threadId!)),
                        ),
                      })
                    }
                  >
                    <T>Open run thread</T>
                  </MenuItem>
                ) : null}
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                  <T>Delete watch</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
            <ContextualConfirmation
              open={confirmingDelete}
              onOpenChange={setConfirmingDelete}
              anchor={menuTrigger}
              title={gt("Delete “{title}”?", { title: watch.title })}
              description={gt(
                "Its schedule and briefings are deleted with it. Kept papers stay in the Library.",
              )}
              confirmLabel={gt("Delete")}
              destructive
              onConfirm={() => {
                const deleted = watch.watchId;
                void opened
                  .change("delete", { action: "delete" }, gt("Watch was not deleted"))
                  .then((result) => {
                    if (result) setWatchId((current) => (current === deleted ? null : current));
                  });
              }}
            />
          </>
        ) : null}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4">
          {opened.error && watchId ? (
            <p className="text-sm text-destructive-foreground">{opened.error}</p>
          ) : null}
          {!watchId && props.list.error ? (
            <div className="flex items-center gap-2 text-sm text-destructive-foreground">
              <span className="min-w-0 flex-1">
                <T>Watches could not be read.</T> {props.list.error}
              </span>
              <Button size="xs" variant="outline" onClick={() => void props.list.reload()}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null}
          {!watchId ? (
            props.list.list === null ? (
              props.list.error ? null : (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  <T>Loading watches…</T>
                </p>
              )
            ) : (
              <>
                {props.list.list.unreadable ? (
                  <p className="text-sm text-warning-foreground">
                    {gt(
                      "{count, plural, =1 {One watch couldn't be read.} other {{count} watches couldn't be read.}}",
                      { count: props.list.list.unreadable },
                    )}
                  </p>
                ) : null}
                {summaries.length === 0 ? (
                  props.list.list.unreadable || props.list.error ? null : (
                    <p className="text-sm text-muted-foreground">
                      <T>No watches yet. Ask in a chat to watch a topic.</T>
                    </p>
                  )
                ) : (
                  <ul className="divide-y divide-border">
                    {summaries.map((entry) => (
                      <li key={entry.watchId}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          onClick={() => {
                            setBriefingId(null);
                            setWatchId(entry.watchId);
                          }}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {entry.title}
                            </span>
                            <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                              {entry.paused
                                ? gt("Paused")
                                : entry.everyDays === 7
                                  ? gt("Weekly")
                                  : entry.everyDays === 1
                                    ? gt("Daily")
                                    : gt("Every {count} days", { count: entry.everyDays })}
                              {entry.lastBriefingAt
                                ? gt(" · {date}", { date: day(entry.lastBriefingAt) })
                                : null}
                              {entry.unfinished ? gt(" · Last run did not finish") : null}
                            </span>
                          </span>
                          {entry.unread > 0 ? (
                            <span className="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums">
                              {entry.unread}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          ) : watch ? (
            <>
              {watch.unfinished && !watch.running ? (
                <div className="flex items-center gap-2 text-sm text-warning-foreground">
                  <span className="min-w-0 flex-1">
                    <T>The last run did not finish.</T>
                  </span>
                  {opened.canChange ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={opened.pending !== null}
                      onClick={runNow}
                    >
                      <T>Run now</T>
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {briefing ? (
                <Briefing
                  key={briefing.briefingId}
                  briefing={briefing}
                  change={opened.change}
                  pending={opened.pending}
                  canChange={opened.canChange}
                  onOpenSource={props.onOpenSource}
                  {...(briefing === watch.briefings[0] &&
                  opened.canChange &&
                  opened.pending === null &&
                  !watch.running &&
                  !watch.unfinished
                    ? { onRunNow: runNow }
                    : {})}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {watch.running ? (
                    <T>The first briefing is on its way.</T>
                  ) : (
                    <T>No briefings yet.</T>
                  )}
                </p>
              )}
              {watch.briefings.length > 1 ? (
                <section className="border-t border-border pt-3">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    <T>Earlier</T>
                  </h3>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {watch.briefings.map((entry) => (
                      <Button
                        key={entry.briefingId}
                        size="xs"
                        variant={entry.briefingId === briefing?.briefingId ? "secondary" : "ghost"}
                        onClick={() => setBriefingId(entry.briefingId)}
                      >
                        {entry.openedAt ? null : (
                          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                        )}
                        {gt("{date} · {count}", {
                          date: day(entry.publishedAt),
                          count: entry.items.length,
                        })}
                      </Button>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}

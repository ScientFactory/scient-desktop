import {
  LITERATURE_WATCH_SERVICES,
  formatLiteratureWatchBriefingMarkdown,
  type LiteratureWatchDefinition,
} from "@scientfactory/scient-sources";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  Copy,
  Download,
  LoaderCircle,
  MessageCircleQuestion,
  MessageSquarePlus,
  MoreHorizontal,
  Play,
  Plus,
  Radar,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { ContextualConfirmation } from "../../components/ui/contextual-confirmation";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { toastManager } from "../../components/ui/toast";
import { useComposerHandleContext } from "../../composerHandleContext";
import { useStableCallback } from "../../hooks/useStableCallback";
import { buildThreadRouteParams } from "../../threadRoutes";
import { LiteratureWatchBriefingView, watchDay } from "./LiteratureWatchBriefing";
import { LiteratureWatchDialog } from "./LiteratureWatchDialog";
import { CenteredState } from "./PanelChrome";
import { useCanChangeLibrary } from "./sourcesCommands";
import { useLiteratureWatch, type LiteratureWatchList } from "./useLiteratureWatches";

const WATCH_SETUP_CHAT_PROMPT =
  "Use the literature-watch skill to set up a new literature watch (probe the queries first). Topic: ";

function insertComposerPrompt(
  composer: ReturnType<typeof useComposerHandleContext>,
  text: string,
  gt: ReturnType<typeof useGT>,
) {
  const handle = composer?.current;
  const draft = handle?.getSendContext();
  if (handle && draft && !draft.answeringPendingUserInput) {
    if (handle.insertTextAtStart?.(text)) {
      handle.focusAtEnd();
      return true;
    }
  }
  toastManager.add({
    type: "error",
    title: gt`Couldn't add to the chat`,
    description: gt`Open a chat alongside the Library, then try again.`,
  });
  return false;
}

function watchDraftPrompt(draft: LiteratureWatchDefinition, runNow?: boolean) {
  return [
    draft.title && `Title: ${draft.title}`,
    draft.request && `Topic: ${draft.request}`,
    draft.details
      ? `Extract per paper: ${draft.details}`
      : runNow === undefined && "Clear the per-paper instructions.",
    draft.everyDays === 1 ? "Run daily." : `Run every ${draft.everyDays} days.`,
    ...LITERATURE_WATCH_SERVICES.map((service) => {
      const query = draft.queries[service];
      return query ? `${service}: ${query}` : runNow === undefined && `${service}: remove query`;
    }),
    runNow === undefined
      ? ""
      : runNow
        ? "Run the first briefing now."
        : "Wait for the scheduled run.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The Watches tab's actions in the Library header; labels give way as the Library's do. */
export function LiteratureWatchHeaderActions(props: {
  readonly canChange: boolean;
  readonly onCreate: () => void;
}) {
  const gt = useGT();
  const composer = useComposerHandleContext();
  if (!props.canChange) return null;
  return (
    <>
      {composer ? (
        <Button
          size="xs"
          variant="ghost"
          aria-label={gt`Set up in chat`}
          onClick={() => insertComposerPrompt(composer, WATCH_SETUP_CHAT_PROMPT, gt)}
        >
          <MessageSquarePlus />
          <span className="@max-[17rem]:hidden">
            <T>Set up in chat</T>
          </span>
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" aria-label={gt`New watch`} onClick={props.onCreate}>
        <Plus />
        <span className="@max-[12rem]:hidden">
          <T>New watch</T>
        </span>
      </Button>
    </>
  );
}

export interface WatchPaperLocation {
  readonly watchId: string;
  readonly briefingId: string;
  readonly candidateId: string;
}

export function LiteratureWatchesView(props: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly list: LiteratureWatchList;
  /** The New watch dialog; the Library header's New watch opens it too. */
  readonly creatingWatch: boolean;
  readonly onCreatingWatchChange: (open: boolean) => void;
  readonly initialWatchId?: string | null;
  readonly initialPaper?: WatchPaperLocation;
  readonly onOpenSource: (sourceId: string, location: WatchPaperLocation) => void;
  readonly onAddToProject?: (sourceId: string) => Promise<void>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const composer = useComposerHandleContext();
  const canChangeLibrary = useCanChangeLibrary(props.environmentId);
  const [watchId, setWatchId] = useState<string | null>(
    props.initialPaper?.watchId ?? props.initialWatchId ?? null,
  );
  const [browsingList, setBrowsingList] = useState(false);
  const [briefingId, setBriefingId] = useState<string | null>(
    props.initialPaper?.briefingId ?? null,
  );
  const [returningPaper, setReturningPaper] = useState(props.initialPaper);
  const [editingSettings, setEditingSettings] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);

  const selectBriefing = (id: string | null) => {
    setReturningPaper(undefined);
    setBriefingId(id);
  };

  const summaries = props.list.list?.watches ?? [];
  // Auto-select the first watch unless the user explicitly stepped back to the narrow list.
  const effectiveWatchId = browsingList
    ? null
    : (watchId ?? (summaries.length > 0 ? summaries[0]!.watchId : null));

  const opened = useLiteratureWatch({
    environmentId: props.environmentId,
    root: props.root,
    watchId: effectiveWatchId,
    briefingId,
    onListChanged: () => void props.list.reload(),
  });
  const watch = opened.watch;
  const briefing = watch?.briefing ?? null;

  const [seenSelection, setSeenSelection] = useState<string | null>(null);
  if (watchId && summaries.some((entry) => entry.watchId === watchId)) {
    if (seenSelection !== watchId) setSeenSelection(watchId);
  } else if (
    watchId &&
    seenSelection === watchId &&
    props.list.list &&
    !props.list.error &&
    !props.list.list.unreadable
  ) {
    setWatchId(null);
    setSeenSelection(null);
  }

  const unreadShown =
    briefing && !briefing.openedAt && opened.canChange ? briefing.briefingId : null;
  const markOpened = useStableCallback((id: string) => {
    void opened.change("opened", { action: "opened", briefingId: id }, gt`Not saved`);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the displayed briefing opened on the server
  useEffect(() => {
    if (unreadShown) markOpened(unreadShown);
  }, [unreadShown, markOpened]);

  const insertChatPrompt = (text: string) => insertComposerPrompt(composer, text, gt);

  const setupInChat = (draft?: LiteratureWatchDefinition, runNow?: boolean) =>
    insertChatPrompt(
      draft
        ? `Use the literature-watch skill to finish setting up this watch. Test the queries first.\n${watchDraftPrompt(draft, runNow)}\n`
        : WATCH_SETUP_CHAT_PROMPT,
    );

  const refineInChat = (current: NonNullable<typeof watch>, draft?: LiteratureWatchDefinition) =>
    insertChatPrompt(
      `Use the literature-watch skill to update my literature watch "${current.title}" (${current.watchId}): ${draft ? `\n${watchDraftPrompt(draft)}\n` : ""}`,
    );

  const askAboutBriefing = (
    current: NonNullable<typeof watch>,
    currentBriefing: NonNullable<typeof briefing>,
  ) =>
    insertChatPrompt(
      `Read briefing ${currentBriefing.briefingId} from my literature watch "${current.title}" (${current.watchId}) with scient_watches, and help me with: `,
    );

  const copyMarkdown = async (
    current: NonNullable<typeof watch>,
    currentBriefing: NonNullable<typeof briefing>,
  ) => {
    const md = formatLiteratureWatchBriefingMarkdown(current, currentBriefing);
    try {
      await navigator.clipboard.writeText(md);
      toastManager.add({ type: "success", title: gt`Briefing copied as Markdown` });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not copy to clipboard` });
    }
  };

  const downloadMarkdown = (
    current: NonNullable<typeof watch>,
    currentBriefing: NonNullable<typeof briefing>,
  ) => {
    const md = formatLiteratureWatchBriefingMarkdown(current, currentBriefing);
    const slug = current.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "")
      .slice(0, 48);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${slug || "briefing"}-${currentBriefing.publishedAt.slice(0, 10)}.md`;
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  };

  const runNow = () => void opened.change("run-now", { action: "run-now" }, gt`Did not start`);

  const cadenceLabel = (paused: boolean, everyDays: number) =>
    paused
      ? gt`Paused`
      : everyDays === 7
        ? gt`Weekly`
        : everyDays === 1
          ? gt`Daily`
          : gt`Every ${{ count: everyDays }} days`;

  const dateTime = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

  const isLoadingList = props.list.list === null && !props.list.error;
  const isErrorList = Boolean(props.list.error) && summaries.length === 0;
  const isEmptyList =
    props.list.list !== null &&
    summaries.length === 0 &&
    !props.list.list.unreadable &&
    !props.list.error;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      {isLoadingList ? (
        <CenteredState
          icon={<LoaderCircle className="animate-spin" />}
          title={gt`Loading watches…`}
        />
      ) : isErrorList ? (
        <CenteredState
          icon={<AlertCircle />}
          title={gt`Watches could not be read`}
          {...(props.list.error ? { description: props.list.error } : {})}
          action={
            <Button size="sm" variant="outline" onClick={() => void props.list.reload()}>
              <RefreshCw />
              <T>Try again</T>
            </Button>
          }
        />
      ) : isEmptyList ? (
        <CenteredState
          icon={<Radar />}
          title={gt`No watches yet`}
          description={gt`Follow a topic across PubMed, OpenAlex, and arXiv on a schedule and get concise briefings inside your Library.`}
          {...(canChangeLibrary
            ? {
                action: (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => props.onCreatingWatchChange(true)}
                    >
                      <Plus />
                      <T>New watch</T>
                    </Button>
                    {composer ? (
                      <Button size="sm" variant="ghost" onClick={() => setupInChat()}>
                        <MessageSquarePlus />
                        <T>Set up in chat</T>
                      </Button>
                    ) : null}
                  </div>
                ),
              }
            : {})}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <nav
            aria-label={gt`Watches`}
            className={
              effectiveWatchId
                ? "hidden min-h-0 w-60 shrink-0 border-e border-border bg-muted/20 @min-[54rem]:flex @min-[54rem]:flex-col"
                : "flex min-h-0 min-w-0 flex-1 flex-col @min-[54rem]:w-60 @min-[54rem]:flex-none @min-[54rem]:border-e @min-[54rem]:border-border @min-[54rem]:bg-muted/20"
            }
          >
            <ScrollArea className="min-h-0 flex-1" viewportTabIndex={0}>
              <div className="space-y-3 p-3">
                {props.list.error ? (
                  <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
                    <span className="min-w-0 flex-1 text-start">
                      <T>Watches could not be read.</T> {props.list.error}
                    </span>
                    <Button size="xs" variant="outline" onClick={() => void props.list.reload()}>
                      <T>Retry</T>
                    </Button>
                  </div>
                ) : null}

                {props.list.list?.unreadable ? (
                  <p className="rounded-md bg-warning-surface px-2.5 py-2 text-xs text-warning-foreground">
                    {props.list.list.unreadable === 1
                      ? gt`One watch couldn't be read.`
                      : gt`${{ count: props.list.list.unreadable }} watches couldn't be read.`}
                  </p>
                ) : null}

                <ul className="space-y-1">
                  {summaries.map((entry) => {
                    const selected = effectiveWatchId === entry.watchId;
                    return (
                      <li key={entry.watchId}>
                        <Button
                          size="row"
                          focus="edge"
                          variant={selected ? "selected" : "ghost"}
                          aria-current={selected ? "true" : undefined}
                          onClick={() => {
                            setConfirmingDelete(false);
                            setBrowsingList(false);
                            selectBriefing(null);
                            setWatchId(entry.watchId);
                          }}
                        >
                          <span className="min-w-0 flex-1 py-1 text-start">
                            <span className="line-clamp-2 text-sm leading-snug font-medium wrap-break-word">
                              {entry.title}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums">
                              {entry.running ? (
                                <LoaderCircle className="size-3 motion-safe:animate-spin" />
                              ) : null}
                              <span>{cadenceLabel(entry.paused, entry.everyDays)}</span>
                              {entry.lastBriefingAt ? (
                                <span>· {watchDay(entry.lastBriefingAt)}</span>
                              ) : null}
                              {entry.unfinished ? (
                                <span className="text-warning-foreground">· {gt`Unfinished`}</span>
                              ) : null}
                            </span>
                          </span>
                          {entry.unread > 0 ? (
                            <span
                              aria-label={gt`${{ count: entry.unread }} unread briefings`}
                              className="rounded-full bg-primary px-1.5 py-0.5 text-[11px] leading-none font-medium text-primary-foreground tabular-nums"
                            >
                              {entry.unread}
                            </span>
                          ) : null}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </ScrollArea>
          </nav>

          {!effectiveWatchId ? (
            <div className="hidden min-w-0 flex-1 @min-[54rem]:flex">
              <CenteredState
                icon={<Radar />}
                title={gt`Select a watch`}
                description={gt`Choose a watch from the list to read its latest briefing.`}
              />
            </div>
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {opened.error ? (
                <p role="alert" className="p-4 text-sm text-destructive-foreground">
                  {opened.error}
                </p>
              ) : null}

              {watch ? (
                <>
                  <header className="shrink-0 border-b border-border bg-background px-5 py-4 @min-[38rem]:px-7 @min-[64rem]:px-9">
                    {summaries.length > 1 ? (
                      <div className="mb-2 @min-[54rem]:hidden">
                        <Button
                          variant="ghost"
                          focus="edge"
                          size="xs"
                          className="-ms-2"
                          onClick={() => {
                            setBrowsingList(true);
                            selectBriefing(null);
                          }}
                        >
                          <ChevronLeft />
                          <T>All watches</T>
                        </Button>
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-start justify-between gap-x-5 gap-y-3">
                      <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
                        <h2 className="text-xl leading-tight font-semibold tracking-tight wrap-break-word @min-[38rem]:text-2xl">
                          {watch.title}
                        </h2>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                          {watch.briefings.length > 1 && briefing ? (
                            <Menu>
                              <MenuTrigger
                                render={<Button size="xs" variant="ghost" className="-ms-1.5" />}
                              >
                                <time dateTime={briefing.publishedAt}>
                                  {dateTime(briefing.publishedAt)}
                                </time>
                                <ChevronDown className="size-3.5" />
                              </MenuTrigger>
                              <MenuPopup align="start" className="min-w-60">
                                {watch.briefings.map((entry) => (
                                  <MenuItem
                                    key={entry.briefingId}
                                    onClick={() => selectBriefing(entry.briefingId)}
                                  >
                                    <span className="flex w-full items-center justify-between gap-3 tabular-nums">
                                      <span
                                        className={
                                          entry.briefingId === briefing.briefingId
                                            ? "font-semibold"
                                            : undefined
                                        }
                                      >
                                        {dateTime(entry.publishedAt)}
                                      </span>
                                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                        <span>{gt`${{ count: entry.itemCount }} papers`}</span>
                                        {!entry.openedAt ? (
                                          <span className="size-1.5 rounded-full bg-primary" />
                                        ) : null}
                                      </span>
                                    </span>
                                  </MenuItem>
                                ))}
                              </MenuPopup>
                            </Menu>
                          ) : briefing ? (
                            <time dateTime={briefing.publishedAt}>
                              {dateTime(briefing.publishedAt)}
                            </time>
                          ) : null}
                          {briefing ? <span aria-hidden="true">·</span> : null}
                          <span>{cadenceLabel(watch.paused, watch.everyDays)}</span>
                          {watch.nextRunAt && !watch.paused ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{gt`Next ${{ date: watchDay(watch.nextRunAt) }}`}</span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {watch.running ? (
                          <span
                            role="status"
                            className="flex items-center gap-1.5 rounded-md bg-muted/60 px-2.5 py-1 text-xs font-medium text-muted-foreground"
                          >
                            <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
                            <T>Running</T>
                          </span>
                        ) : opened.canChange ? (
                          <Button
                            size="sm"
                            variant="outline"
                            focus="edge"
                            disabled={opened.pending !== null}
                            onClick={runNow}
                          >
                            <Play />
                            <T>Run now</T>
                          </Button>
                        ) : null}

                        {opened.canChange ? (
                          <Button
                            ref={settingsButton}
                            size="sm"
                            variant="ghost"
                            focus="edge"
                            disabled={opened.pending !== null || watch.running}
                            onClick={() => setEditingSettings(true)}
                          >
                            <SlidersHorizontal />
                            <span className="@max-[42rem]:hidden">
                              <T>Settings</T>
                            </span>
                          </Button>
                        ) : null}

                        {briefing && composer ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            focus="edge"
                            onClick={() => askAboutBriefing(watch, briefing)}
                          >
                            <MessageCircleQuestion />
                            <span className="@max-[48rem]:hidden">
                              <T>Ask</T>
                            </span>
                          </Button>
                        ) : null}

                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                ref={menuTrigger}
                                type="button"
                                size="icon-sm"
                                focus="edge"
                                variant="ghost"
                                aria-label={gt`Watch actions`}
                              />
                            }
                          >
                            <MoreHorizontal />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            {composer && opened.canChange ? (
                              <MenuItem onClick={() => refineInChat(watch)}>
                                <MessageSquarePlus />
                                <T>Refine in chat</T>
                              </MenuItem>
                            ) : null}
                            {briefing ? (
                              <>
                                <MenuItem onClick={() => void copyMarkdown(watch, briefing)}>
                                  <Copy />
                                  <T>Copy briefing as Markdown</T>
                                </MenuItem>
                                <MenuItem onClick={() => downloadMarkdown(watch, briefing)}>
                                  <Download />
                                  <T>Export Markdown (.md)</T>
                                </MenuItem>
                              </>
                            ) : null}
                            {opened.canChange ? (
                              <>
                                <MenuSeparator />
                                <MenuItem
                                  disabled={opened.pending !== null}
                                  onClick={() =>
                                    void opened.change(
                                      "pause",
                                      { action: watch.paused ? "resume" : "pause" },
                                      gt`Not changed`,
                                    )
                                  }
                                >
                                  {watch.paused
                                    ? gt({ context: "verb, restart a paused watch" })`Resume`
                                    : gt`Pause`}
                                </MenuItem>
                              </>
                            ) : null}
                            {watch.threadId ? (
                              <MenuItem
                                onClick={() =>
                                  void navigate({
                                    to: "/$environmentId/$threadId",
                                    params: buildThreadRouteParams(
                                      scopeThreadRef(
                                        props.environmentId,
                                        ThreadId.make(watch.threadId!),
                                      ),
                                    ),
                                  })
                                }
                              >
                                <T>Open run thread</T>
                              </MenuItem>
                            ) : null}
                            {opened.canChange ? (
                              <>
                                <MenuSeparator />
                                <MenuItem
                                  variant="destructive"
                                  onClick={() => setConfirmingDelete(true)}
                                >
                                  <T>Delete watch</T>
                                </MenuItem>
                              </>
                            ) : null}
                          </MenuPopup>
                        </Menu>

                        {opened.canChange ? (
                          <ContextualConfirmation
                            open={confirmingDelete}
                            onOpenChange={setConfirmingDelete}
                            anchor={menuTrigger}
                            title={gt`Delete “${{ title: watch.title }}”?`}
                            description={gt`Its schedule and briefings are deleted with it. Kept papers stay in the Library.`}
                            confirmLabel={gt`Delete`}
                            destructive
                            onConfirm={() => {
                              const deleted = watch.watchId;
                              void opened
                                .change("delete", { action: "delete" }, gt`Watch was not deleted`)
                                .then((result) => {
                                  if (result?.scheduleCleanupPending) {
                                    toastManager.add({
                                      type: "error",
                                      title: gt`Watch deleted. Scheduled task cleanup is pending.`,
                                    });
                                  }
                                  if (result) {
                                    setWatchId((current) => (current === deleted ? null : current));
                                    selectBriefing(null);
                                  }
                                });
                            }}
                          />
                        ) : null}
                      </div>
                    </div>

                    {watch.unfinished && !watch.running ? (
                      <p className="mt-2 text-xs text-warning-foreground">
                        {watch.lastRunError
                          ? gt`The last run did not finish: ${{ error: watch.lastRunError }}`
                          : gt`The last run did not finish.`}
                      </p>
                    ) : null}
                  </header>

                  {briefing ? (
                    <LiteratureWatchBriefingView
                      key={briefing.briefingId}
                      briefing={briefing}
                      change={opened.change}
                      pending={opened.pending}
                      canChange={opened.canChange}
                      initialCandidateId={
                        returningPaper?.watchId === watch.watchId &&
                        returningPaper.briefingId === briefing.briefingId
                          ? returningPaper.candidateId
                          : undefined
                      }
                      onRunNow={runNow}
                      onEditSettings={() => setEditingSettings(true)}
                      onOpenSource={(sourceId, candidateId) =>
                        props.onOpenSource(sourceId, {
                          watchId: watch.watchId,
                          briefingId: briefing.briefingId,
                          candidateId,
                        })
                      }
                      {...(props.onAddToProject ? { onAddToProject: props.onAddToProject } : {})}
                    />
                  ) : (
                    <div className="flex flex-1 items-center justify-center p-8 text-center">
                      <div className="max-w-sm space-y-3">
                        {watch.running ? (
                          <>
                            <LoaderCircle className="mx-auto size-6 text-muted-foreground motion-safe:animate-spin" />
                            <p className="text-sm font-medium">
                              <T>The first briefing is on its way</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>
                                Scient is scanning the last 30 days across your configured databases
                                and screening candidates.
                              </T>
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="text-sm text-muted-foreground">
                              <T>No briefings yet.</T>
                            </p>
                            {opened.canChange ? (
                              <Button size="sm" variant="outline" onClick={runNow}>
                                <Play />
                                <T>Run first briefing</T>
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {editingSettings ? (
                    <LiteratureWatchDialog
                      key={`edit:${watch.watchId}:${watch.settingsVersion}`}
                      environmentId={props.environmentId}
                      root={props.root}
                      mode={{
                        kind: "edit",
                        settingsVersion: watch.settingsVersion,
                        initial: {
                          title: watch.title,
                          request: watch.request,
                          ...(watch.details ? { details: watch.details } : {}),
                          queries: watch.queries,
                          everyDays: watch.everyDays,
                        },
                        onSave: (ifMatch, patch) =>
                          opened.change(
                            "update",
                            { action: "update", ifMatch, patch },
                            gt`Watch settings could not be saved`,
                          ),
                      }}
                      returnFocus={settingsButton}
                      {...(composer
                        ? {
                            onOpenInChat: (draft: LiteratureWatchDefinition) =>
                              refineInChat(watch, draft),
                          }
                        : {})}
                      onClose={() => setEditingSettings(false)}
                    />
                  ) : null}
                </>
              ) : !opened.error ? (
                <p
                  role="status"
                  className="flex items-center gap-2 p-5 text-sm text-muted-foreground"
                >
                  <LoaderCircle className="size-4 motion-safe:animate-spin" />
                  <T>Loading watch…</T>
                </p>
              ) : null}
            </div>
          )}
        </div>
      )}

      {props.creatingWatch ? (
        <LiteratureWatchDialog
          environmentId={props.environmentId}
          root={props.root}
          mode={{
            kind: "create",
            onCreate: async ({ definition, runNow: startNow }) => {
              const created = await props.list.create(
                { ...definition, runNow: startNow },
                gt`Watch could not be created`,
              );
              if (created) {
                setBrowsingList(false);
                selectBriefing(null);
                setWatchId(created.watchId);
                toastManager.add({
                  type: "success",
                  title: created.firstRunStarted
                    ? gt`Watch created. First briefing started.`
                    : gt`Watch created`,
                });
              }
              return created;
            },
          }}
          {...(composer ? { onOpenInChat: setupInChat } : {})}
          onClose={() => props.onCreatingWatchChange(false)}
        />
      ) : null}
    </div>
  );
}

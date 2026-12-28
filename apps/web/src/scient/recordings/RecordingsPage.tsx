import { ImportTranscriptDialog, type TranscriptMedia } from "./ImportTranscriptDialog";
import { openRecordingCapture } from "./recordingCaptureStore";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { recordingTime, unnamedSpeaker } from "./recordingPresentation";
import { readLocalApi } from "../../localApi";
import { AudioPreviewUnmountContext } from "../../components/files/AudioPreview";
import { WorkspaceAudioPreview } from "../../components/files/FilePreviewPanel";
import { CollectionSelectionBar } from "../sources/CollectionSelectionBar";
import {
  CenteredState,
  COLLECTION_ROW,
  COLLECTION_ROW_BUTTON,
  CollectionListRow,
  CollectionSearchBar,
} from "../sources/PanelChrome";
import { SourcesSectionHeading } from "../sources/SourcesList";
import { collectionDateHeading } from "../sources/sourceSections";
import { useRouter } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useRightPanelStore } from "../../rightPanelStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { scientRecordingSurface } from "../rightPanel/surfaces";
import { RecordingBadge } from "./RecordingBadge";
import { capturedAt, fileName, type Recording, type Project } from "./recordingTypes";
import { formatBytes } from "../../lib/formatBytes";
import { useRecordingTitle } from "./recordingTitle";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogPanel,
} from "../../components/ui/dialog";
import { LegendList } from "@legendapp/list/react";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import { type RecordingSession } from "@t3tools/contracts/recordingSession";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useGT, useLocale, useMessages, select, part } from "gt-react";
import {
  ArchiveIcon,
  ArrowDownUp,
  AudioLinesIcon,
  ChevronDownIcon,
  ClapperboardIcon,
  CombineIcon,
  FileAudioIcon,
  FileTextIcon,
  FolderSearchIcon,
  LayersIcon,
  LayoutGridIcon,
  ListFilterIcon,
  ListIcon,
  MoreVertical,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useDeferredValue, useEffect, useEffectEvent, useRef, useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { RecordingSelect } from "./RecordingSelect";
import { copyRecording } from "./copyRecording";
import { startTranscription } from "./startTranscription";
import { toastManager } from "../../components/ui/toast";
import {
  RecordingInfo,
  RecordingNameInput,
  type RecordingDetails,
  trashRecording,
  type ManagedRecording,
  type RecordingAction,
} from "./RecordingManage";
import { useRecycleBin } from "./serverPlatform";
import { ProjectMediaFinder } from "./ProjectMediaFinder";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { MiddleTruncate } from "../../components/ui/middle-truncate";
import {
  linkRecordingThread,
  listRecordingThreads,
  isTranscriptionRequestError,
  transcriptionCommand,
} from "../../rpc/transcription";
import { readThreadShell, useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useRecordingRead } from "./useRecordingRead";
import { andFinally, fail } from "../../lib/compilerSafe";

const TRANSCRIPT_FILE = /\.(srt|vtt|ass|ssa|docx)$/i;

/** Starts each project's recordings, 20 at a time; stops when no engine is ready. */
async function startGroups(
  groups: readonly { project: Project; sources: readonly string[] }[],
  previousId?: string,
) {
  for (const { project, sources } of groups)
    for (let offset = 0; offset < sources.length; offset += 20) {
      const outcome = await startTranscription(
        project.workspaceRoot,
        sources.slice(offset, offset + 20),
        previousId ? { previousId } : {},
      );
      if (outcome === "no-engine") return outcome;
    }
  return undefined;
}

export function RecordingsPage({
  lockedProject,
  openSource,
  fromThread,
}: { lockedProject?: string; openSource?: string; fromThread?: string } = {}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const environmentId = usePrimaryEnvironmentId();
  const read = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const write = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const available = read && write && operate;
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.isScratch &&
      (lockedProject === undefined || project.id === lockedProject),
  );
  const [projectFilter, setProjectFilter] = useState("");
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim().slice(0, 256));
  const [statusFilter, setStatusFilter] = useState("");
  const clearFilters = () => {
    setSearch("");
    setProjectFilter("");
    setStatusFilter("");
  };
  const [sort, setSort] = useState("newest");
  const sorts = [
    { value: "newest", label: gt`Newest` },
    { value: "oldest", label: gt`Oldest` },
    { value: "longest", label: gt`Longest` },
    { value: "name", label: gt`Title` },
  ];
  const [view, setView] = useState<"list" | "cards">("list");
  // Date sections are placed from when the page opened.
  const [now] = useState(() => Date.now());
  // The row whose recording plays under it, as in Podcasts.
  const [playingKey, setPlayingKey] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const rowAudio = useRef<HTMLAudioElement | null>(null);
  const playRequest = useRef<string | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const recordingTitle = useRecordingTitle();
  // The row whose name is being edited.
  const [renaming, setRenaming] = useState<string>();
  const [info, setInfo] = useState<{
    details: RecordingDetails;
    anchor: Element | { getBoundingClientRect: () => DOMRect };
  }>();
  const windows = useRecycleBin(environmentId);
  const router = useRouter();
  const newThread = useNewThreadHandler();
  const opening = useRef(false);
  const [openError, setOpenError] = useState(false);
  const [jobActionPending, setJobActionPending] = useState(false);
  const [jobActionError, setJobActionError] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [combining, setCombining] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  // Audio and video already in the projects are browsed apart from the recordings.
  const [finding, setFinding] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState(false);
  const [transcriptFile, setTranscriptFile] = useState<File>();
  const transcriptPicker = useRef<HTMLInputElement>(null);
  const [transcriptMatch, setTranscriptMatch] = useState<TranscriptMedia>();
  const chooseTranscript = (matched?: TranscriptMedia) => {
    setTranscriptMatch(matched);
    transcriptPicker.current?.click();
  };
  const picker = useRef<HTMLInputElement>(null);
  const importFile = useAtomCommand(copyRecording, { reportFailure: false });
  const bridge = window.desktopBridge;
  const [destinationId, setDestinationId] = useState("");
  const [pendingImport, setPendingImport] = useState<readonly File[]>();
  const destination = projects.find(({ id }) => id === (lockedProject ?? projectFilter));
  const chosenDestination = projects.find(({ id }) => id === destinationId);
  const canAdd =
    available &&
    !!bridge &&
    projects.length > 0 &&
    !bridge
      .getLocalEnvironmentBootstraps()
      .some(
        (bootstrap) =>
          bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
          typeof bootstrap.runningDistro === "string",
      );
  const manageActions = (
    key: string,
    managed: ManagedRecording,
    busy: boolean,
    details: RecordingDetails,
  ): RecordingAction[] => {
    const os = windows ? "windows" : "other";
    return [
      {
        id: "info",
        label: gt`Info`,
        run: (at) => {
          const row = document.querySelector(`[data-recording="${CSS.escape(key)}"]`);
          setInfo({
            details,
            anchor:
              at || !row
                ? {
                    getBoundingClientRect: () =>
                      DOMRect.fromRect({ x: at?.x ?? 0, y: at?.y ?? 0, width: 0, height: 0 }),
                  }
                : row,
          });
        },
      },
      { id: "rename", label: gt`Rename`, run: () => setRenaming(key) },
      {
        id: "trash",
        label: gt`${select({ os }, { windows: "Move to Recycle Bin", other: "Move to Trash" })}`,
        destructive: true,
        separatorBefore: true,
        disabled: busy,
        run: () => {
          const project = projects.find(
            ({ workspaceRoot }) => workspaceRoot === managed.workspaceRoot,
          );
          if (project && sessionProjects.has(project.id)) {
            void (async () => {
              try {
                const session =
                  sessionsBySource.get(key) ??
                  (
                    await transcriptionCommand("session", managed.workspaceRoot, {
                      command: { kind: "ensure", source: managed.source },
                    })
                  ).session;
                if (!session) fail("Session unavailable.");
                await transcriptionCommand("session", managed.workspaceRoot, {
                  command: { kind: "trash", id: session.id, version: session.version },
                });
                setSelection(new Set());
              } catch {
                setSessionError(true);
              }
              refreshList();
            })();
            return;
          }
          void trashRecording(managed, {
            done: gt`${select({ os }, { windows: part`Moved ${{ name: managed.title }} to the Recycle Bin`, other: part`Moved ${{ name: managed.title }} to the Trash` })}`,
            failed: gt`Could not move the recording`,
          }).then((trashed) => {
            if (!trashed) return;
            setSelection(new Set());
            refreshList();
          });
        },
      },
    ];
  };
  const copyTranscript = async (file: File, project: Project) => {
    const source = bridge?.getPathForFile(file);
    if (!source) fail("Transcript file is unavailable");
    const result = await importFile({
      environmentId: project.environmentId,
      input: {
        cwd: project.workspaceRoot,
        change: { _tag: "import", sources: [source], folder: "", collision: "keep-both" },
      },
    });
    const path = result._tag === "Success" ? result.value.entries[0]?.to : undefined;
    if (!path) fail("Transcript file could not be copied");
    return resolveWorkspaceFilePath(path, project.workspaceRoot);
  };
  /** One picker for everything: transcripts are imported, audio and video transcribed. */
  const addFiles = (files: readonly File[]) => {
    const transcript = files.find((file) => TRANSCRIPT_FILE.test(file.name));
    if (transcript) {
      setTranscriptMatch(undefined);
      setTranscriptFile(transcript);
    }
    void add(files.filter((file) => !TRANSCRIPT_FILE.test(file.name)));
  };
  const add = async (files: readonly File[], target = destination) => {
    if (!canAdd || !files.length || adding) return;
    if (!target) {
      setPendingImport(files);
      return;
    }
    const sources = files.flatMap((file) => {
      const path = bridge.getPathForFile(file);
      return path ? [path] : [];
    });
    if (!sources.length) return;
    setAdding(true);
    setAddError(false);
    await andFinally(
      async () => {
        try {
          // A file already in the project is used where it is; others are copied into it.
          const inPlace = await Promise.all(
            sources.map((source) =>
              transcriptionCommand("media-register", target.workspaceRoot, {
                source,
                onlyInProject: true,
              }),
            ),
          );
          const outside = sources.filter((_, index) => !inPlace[index]!.media.length);
          const copied = outside.length
            ? await importFile({
                environmentId: target.environmentId,
                input: {
                  cwd: target.workspaceRoot,
                  change: { _tag: "import", sources: outside, folder: "", collision: "keep-both" },
                },
              })
            : undefined;
          if (copied && copied._tag !== "Success") fail("Recording import failed");
          const registered = [
            ...inPlace,
            ...(await Promise.all(
              (copied?.value.entries ?? []).flatMap(({ to }) =>
                to
                  ? [
                      transcriptionCommand("media-register", target.workspaceRoot, {
                        source: resolveWorkspaceFilePath(to, target.workspaceRoot),
                      }),
                    ]
                  : [],
              ),
            )),
          ];
          const added = registered.flatMap(({ media }) => media.map(({ source }) => source));
          if (!added.length) fail("Recording registration failed");
          void transcribeAll([{ project: target, sources: added }]);
        } catch {
          setAddError(true);
        }
      },
      () => {
        setAdding(false);
        refreshList();
      },
    );
  };
  const [refresh, setRefresh] = useState(0);
  const refreshList = () => setRefresh((current) => current + 1);
  /** Transcribes with the saved settings; several recordings wait their turn. */
  const transcribeAll = async (
    groups: readonly { project: Project; sources: readonly string[] }[],
    previousId?: string,
  ) => {
    try {
      if ((await startGroups(groups, previousId)) === "no-engine")
        toastManager.add({
          type: "info",
          title: gt`Open a recording to choose how to transcribe`,
        });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title:
          isTranscriptionRequestError(cause) && cause.code === "io"
            ? gt`Could not read this recording`
            : gt`Could not start the transcription`,
      });
    }
    setSelection(new Set());
    refreshList();
  };
  const transcribeOne = (project: Project, source: string, previousId?: string) =>
    void transcribeAll([{ project, sources: [source] }], previousId);
  const runJobAction = async (recording: Recording, mode: "pause" | "resume") => {
    const current = recording.revisions[0]!;
    setJobActionPending(true);
    setJobActionError(false);
    await andFinally(
      async () => {
        try {
          if (mode === "pause") {
            await transcriptionCommand("pause", recording.project.workspaceRoot, {
              id: current.job.id,
            });
          } else {
            const { settings, correction } = current.job;
            await transcriptionCommand("start", recording.project.workspaceRoot, {
              source: current.job.source,
              language: settings.language,
              model: settings.model,
              engine: settings.engine === "chatgpt" ? "chatgpt" : "local",
              ...(settings.providerInstanceId
                ? { providerInstanceId: settings.providerInstanceId }
                : {}),
              resume: current.job.id,
              revisionMode: "resume",
              // The server picks long windows itself for a model that names speakers.
              ...(settings.rule && settings.rule !== "long" ? { rule: settings.rule } : {}),
              ...(settings.rangeStart !== undefined && settings.rangeEnd !== undefined
                ? { range: { start: settings.rangeStart, end: settings.rangeEnd } }
                : {}),
              ...(correction?.mode !== "thorough" && correction?.mode
                ? { mode: correction.mode }
                : {}),
              ...(correction?.notes ? { notes: correction.notes } : {}),
              ...(correction?.modelSelection ? { correctionModel: correction.modelSelection } : {}),
            });
          }
          refreshList();
        } catch {
          setJobActionError(true);
        }
      },
      () => {
        setJobActionPending(false);
      },
    );
  };
  const list = useRecordingRead(
    available
      ? JSON.stringify([
          environmentId,
          query,
          projects.map(({ id, workspaceRoot }) => [id, workspaceRoot]),
        ])
      : "",
    async (signal) =>
      Promise.allSettled(
        projects.map(async (project) => {
          const [revisions, files, sessions] = await Promise.all([
            transcriptionCommand(
              "list",
              project.workspaceRoot,
              { includeCreated: true, ...(query ? { query } : {}) },
              signal,
            ),
            transcriptionCommand("media-list", project.workspaceRoot, {}, signal),
            transcriptionCommand(
              "session",
              project.workspaceRoot,
              { command: { kind: "list" } },
              signal,
            )
              .then((result) => result.sessions)
              .catch(() => undefined),
          ]);
          return { revisions, media: files.media, sessions };
        }),
      ),
    3000,
    refresh,
  );
  const grouped = new Map<string, Recording>();
  const durations = new Map<string, number>();
  const queuedRecordings = new Set<string>();
  const titles = new Map<string, string>();
  const sessionsBySource = new Map<string, RecordingSession>();
  const activeSessions: { project: Project; session: RecordingSession }[] = [];
  const trash: { project: Project; session: RecordingSession }[] = [];
  const archive: { project: Project; session: RecordingSession }[] = [];
  const sessionProjects = new Set<string>();
  const added: {
    key: string;
    project: Project;
    source: string;
    size: number;
    created: number;
    queued?: boolean;
    duration?: number;
    title?: string;
  }[] = [];
  projects.forEach((project, index) => {
    const result = list.data?.[index];
    if (result?.status !== "fulfilled") return;
    const { revisions, media, sessions } = result.value;
    if (sessions) sessionProjects.add(project.id);
    for (const session of sessions ?? []) {
      if (session.archived) {
        if (session.parts.length > 1) archive.push({ project, session });
        continue;
      }
      if (session.trashed) trash.push({ project, session });
      else activeSessions.push({ project, session });
      for (const part of session.parts)
        sessionsBySource.set(`${project.id}/${part.source}`, session);
    }
    const transcribed = new Set(revisions.map(({ job }) => job.source));
    for (const file of media) {
      const key = `${project.id}/${file.source}`;
      if (file.duration !== undefined) durations.set(key, file.duration);
      if (file.queued) queuedRecordings.add(key);
      if (file.title) titles.set(key, file.title);
      if (!transcribed.has(file.source)) added.push({ key, project, ...file });
    }
    for (const revision of revisions) {
      const key = `${project.id}/${revision.job.source}`;
      const recording = grouped.get(key) ?? { project, revisions: [] };
      recording.revisions.push(revision);
      grouped.set(key, recording);
    }
  });
  // A recording opens before it has a transcript too; its page offers to transcribe it.
  const openRecording = async (
    recording: Recording & { source: string },
    match?: { version: string; time: number; query: string },
    replace = false,
    explicit?: RecordingSession,
  ) => {
    if (opening.current) return;
    opening.current = true;
    setOpenError(false);
    const {
      project,
      source,
      revisions: [latest],
    } = recording;
    const panel = useRightPanelStore.getState();
    let session = explicit ?? sessionsBySource.get(`${project.id}/${source}`);
    const open = (threadRef: ReturnType<typeof scopeThreadRef>) => {
      panel.openScient(
        threadRef,
        scientRecordingSurface(
          project.id,
          source,
          match,
          session?.title ?? recordingTitle(source, titles.get(`${project.id}/${source}`)),
          match ? undefined : session?.id,
        ),
      );
      panel.requestMaximize(threadRef);
      panel.setMaximized(threadRef, true);
    };
    await andFinally(
      async () => {
        try {
          if (!session && !match && sessionProjects.has(project.id)) {
            const result = await transcriptionCommand("session", project.workspaceRoot, {
              command: {
                kind: "ensure",
                source,
                title: recordingTitle(source, titles.get(`${project.id}/${source}`)),
              },
            });
            session = result.session;
            refreshList();
          }
          const recordingIds = new Set(
            recording.revisions.map(({ job }) => job.recording ?? job.id),
          );
          const openInThread = async (threadId: ThreadId) => {
            const ref = scopeThreadRef(project.environmentId, threadId);
            const drafts = useComposerDraftStore.getState();
            const draft = drafts.getDraftThreadByRef(ref);
            const draftId = drafts.getDraftIdByRef(ref);
            if (draftId && draft?.projectId === project.id && !draft.promotedTo) {
              open(ref);
              await router.navigate({ to: "/draft/$draftId", params: { draftId }, replace });
              return true;
            }
            if (readThreadShell(ref)?.projectId === project.id) {
              open(ref);
              await router.navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
                replace,
              });
              return true;
            }
            return false;
          };
          const currentThreadId = fromThread ? ThreadId.make(fromThread) : null;
          if (currentThreadId && (await openInThread(currentThreadId))) {
            if (latest)
              await settlePromise(() =>
                linkRecordingThread(project.workspaceRoot, latest.job.id, currentThreadId),
              );
            return;
          }
          const links = (
            await Promise.all(
              [...recordingIds].map((id) => listRecordingThreads(project.workspaceRoot, id)),
            )
          ).flat();
          for (const threadId of links) {
            if (await openInThread(threadId)) return;
          }
          const target = await newThread(scopeProjectRef(project.environmentId, project.id), {
            replace,
          });
          if (!target) return;
          open(scopeThreadRef(project.environmentId, target.threadId));
          if (latest)
            await linkRecordingThread(project.workspaceRoot, latest.job.id, target.threadId);
        } catch {
          setOpenError(true);
        }
      },
      () => {
        opening.current = false;
      },
    );
  };

  // A recording just saved may have no transcript yet; its page opens all the same.
  const sourceRecording =
    lockedProject && openSource
      ? (grouped.get(`${lockedProject}/${openSource}`) ??
        (() => {
          const file = added.find(({ key }) => key === `${lockedProject}/${openSource}`);
          return file ? { project: file.project, revisions: [] } : undefined;
        })())
      : undefined;
  const openRedirect = useEffectEvent((recording: Recording & { source: string }) =>
    openRecording(recording, undefined, true),
  );
  const redirectAttempted = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the standalone URL once its project listing is ready, then navigates into the recording tab.
  useEffect(() => {
    if (!sourceRecording || !openSource || !lockedProject) return;
    const key = JSON.stringify([lockedProject, openSource]);
    if (redirectAttempted.current === key) return;
    redirectAttempted.current = key;
    void openRedirect({ ...sourceRecording, source: openSource });
  }, [lockedProject, openSource, sourceRecording, redirectAttempted]);

  const unfilteredRows = [
    ...[...grouped.entries()].map(([key, recording]) => {
      const { job, created, state, reviewCount, duration } = recording.revisions[0]!;
      const matchedRevision = query
        ? recording.revisions.find((revision) => revision.snippet)
        : undefined;
      const queued = queuedRecordings.has(key);
      return {
        key,
        project: recording.project,
        source: job.source,
        title: recordingTitle(job.source, titles.get(key)),
        size: job.input.size,
        duration: durations.get(key) ?? duration,
        created: created ?? 0,
        recording,
        snippet: matchedRevision?.snippet,
        matchedRevision,
        queued,
        status: queued
          ? "queued"
          : reviewCount
            ? "review"
            : state.stage === "interrupted"
              ? "paused"
              : state.stage === "decoding" || state.stage === "writing"
                ? "transcribing"
                : state.stage,
      };
    }),
    ...added.map((file) => ({
      ...file,
      title: recordingTitle(file.source, file.title),
      recording: undefined,
      snippet: undefined,
      matchedRevision: undefined,
      status: file.queued ? "queued" : "untranscribed",
    })),
  ];
  const sessionRows = unfilteredRows.flatMap((row) => {
    const session = sessionsBySource.get(row.key);
    if (session?.trashed || (session && session.parts[0]?.source !== row.source)) return [];
    return [
      {
        ...row,
        ...(session
          ? {
              title: session.title,
              duration: session.parts.reduce((sum, part) => sum + part.duration, 0) || row.duration,
            }
          : {}),
        session,
      },
    ];
  });
  const listed = new Set(sessionRows.map(({ key }) => key));
  for (const { project, session } of activeSessions) {
    const first = session.parts[0];
    if (!first) continue;
    const key = `${project.id}/${first.source}`;
    if (listed.has(key)) continue;
    sessionRows.push({
      key,
      project,
      source: first.source,
      title: session.title,
      size: 0,
      created: session.created,
      duration: session.parts.reduce((sum, part) => sum + part.duration, 0),
      recording: undefined,
      snippet: undefined,
      matchedRevision: undefined,
      status: "untranscribed",
      queued: false,
      session,
    });
  }
  const rows = sessionRows
    .filter(
      (row) =>
        (!projectFilter || projectFilter === row.project.id) &&
        (!statusFilter || statusFilter === row.status) &&
        ([row.title, fileName(row.source)].some((name) =>
          name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
        ) ||
          row.snippet),
    )
    .sort((left, right) =>
      sort === "oldest"
        ? left.created - right.created
        : sort === "longest"
          ? (right.duration ?? 0) - (left.duration ?? 0)
          : sort === "name"
            ? left.title.localeCompare(right.title, locale)
            : right.created - left.created,
    );
  const statusOptions = [
    { value: "", label: gt`All sessions` },
    { value: "completed", label: gt`Transcribed` },
    { value: "queued", label: gt`Queued` },
    { value: "transcribing", label: gt`Transcribing` },
    { value: "paused", label: gt`Paused` },
    { value: "review", label: gt`Needs review` },
    { value: "failed", label: gt`Couldn’t finish` },
    { value: "untranscribed", label: gt`No transcript` },
  ];
  const statusLabels = new Map(statusOptions.map(({ value, label }) => [value, label]));
  const formatWhen = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const recordingDetails = (row: {
    title: string;
    project: Project;
    source: string;
    size: number;
    created: number;
    duration?: number | undefined;
    status: string;
    language?: string | undefined;
    versions?: number | undefined;
  }): RecordingDetails => {
    const recorded = capturedAt(row.source);
    const status = statusLabels.get(row.status);
    return {
      title: row.title,
      rows: [
        recorded
          ? [gt`Recorded`, formatWhen.format(recorded)]
          : [gt`Added`, row.created > 0 ? formatWhen.format(row.created) : undefined],
        [gt`Length`, row.duration ? recordingTime(row.duration) : undefined],
        [gt`Size`, row.size > 0 ? formatBytes(row.size) : undefined],
        [gt`Format`, /\.([^.]{1,5})$/.exec(row.source)?.[1]?.toUpperCase()],
        [gt`Language`, row.language],
        [
          gt`Transcript`,
          status && row.versions && row.versions > 1
            ? gt`${{ status }} · ${{ count: row.versions }} versions`
            : status,
        ],
        [gt`Project`, row.project.title],
      ],
    };
  };
  const selectedFiles = added.filter((file) => !file.queued && selection.has(file.key));
  const selectedRows = sessionRows.filter(({ key }) => selection.has(key));
  const batchProject = selectedRows[0]?.project;
  const canCombine =
    selectedRows.length >= 2 &&
    selectedRows.length <= 20 &&
    selectedRows.every(
      ({ project, duration, queued, recording }) =>
        project.id === batchProject?.id &&
        sessionProjects.has(project.id) &&
        !queued &&
        Boolean(duration) &&
        !recording?.revisions[0]?.job.transcriptOnly,
    );
  const selecting = selection.size > 0;
  const toggleSelected = (key: string) =>
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const combine = async () => {
    if (!canCombine || !batchProject || combining) return;
    setCombining(true);
    setSessionError(false);
    await andFinally(
      async () => {
        try {
          const { session } = await transcriptionCommand("session", batchProject.workspaceRoot, {
            command: {
              kind: "combine",
              selection: selectedRows.map(({ source, session }) =>
                session ? { id: session.id, version: session.version } : { source },
              ),
            },
          });
          const first = session?.parts[0];
          setSelection(new Set());
          refreshList();
          if (session && first)
            await openRecording(
              { project: batchProject, source: first.source, revisions: [] },
              undefined,
              false,
              session,
            );
        } catch {
          setSessionError(true);
          refreshList();
        }
      },
      () => setCombining(false),
    );
  };
  const restore = async (project: Project, session: RecordingSession) => {
    setSessionError(false);
    try {
      await transcriptionCommand("session", project.workspaceRoot, {
        command: { kind: "restore", id: session.id, version: session.version },
      });
    } catch {
      setSessionError(true);
    }
    refreshList();
  };
  type Row = (typeof rows)[number];
  /** The menu a row shows on right-click and from its ⋯ button. */
  const rowActions = (item: Row): RecordingAction[] => {
    const { key, project, source, title, recording, session } = item;
    const queued = item.queued === true;
    const latest = recording?.revisions[0];
    const job = latest?.job;
    const stage = latest?.state.stage;
    const working =
      queued || (stage !== undefined && ["decoding", "transcribing", "writing"].includes(stage));
    const transcript: RecordingAction[] =
      session && session.parts.length > 1
        ? []
        : !job
          ? [
              {
                id: "transcribe",
                label: gt`Transcribe`,
                disabled: queued,
                run: () => transcribeOne(project, source),
              },
              {
                id: "import",
                label: gt`Import transcript`,
                disabled: !canAdd || queued,
                run: () => chooseTranscript({ project, source }),
              },
            ]
          : [
              ...(!queued && !job.transcriptOnly && (stage === "completed" || stage === "failed")
                ? [
                    {
                      id: "again",
                      label: gt`Transcribe again`,
                      run: () => transcribeOne(project, source, job.id),
                    },
                  ]
                : []),
              ...(!queued && (stage === "decoding" || stage === "transcribing")
                ? [
                    {
                      id: "pause",
                      label: gt`Pause`,
                      disabled: jobActionPending,
                      run: () => void runJobAction(recording!, "pause"),
                    },
                  ]
                : []),
              ...(job.transcriptOnly
                ? []
                : [
                    {
                      id: "import",
                      label: gt`Import transcript`,
                      disabled: !canAdd || queued,
                      run: () => chooseTranscript({ project, source, revision: job.id }),
                    },
                  ]),
            ];
    return [
      {
        id: "open",
        label: gt`Open`,
        run: () => void openRecording({ project, source, revisions: recording?.revisions ?? [] }),
      },
      {
        id: "select",
        label: selection.has(key) ? gt`Deselect` : gt`Select`,
        run: () => toggleSelected(key),
      },
      ...transcript.map((action, index) => (index ? action : { ...action, separatorBefore: true })),
      ...manageActions(
        key,
        { workspaceRoot: project.workspaceRoot, source, title },
        working,
        recordingDetails({
          ...item,
          ...(job
            ? {
                language:
                  job.settings.language === "auto"
                    ? undefined
                    : speechLanguageLabel(job.settings.language, locale),
                versions: recording!.revisions.length,
              }
            : {}),
        }),
      ),
    ];
  };
  const showActions = (item: Row, point: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const actions = rowActions(item);
    void api.contextMenu
      .show(
        actions.map(({ run: _run, ...action }) => action),
        point,
      )
      .then((id) => actions.find((action) => action.id === id)?.run(point));
  };
  /** The voices a row names: the names people gave, else how many there are. */
  const speakersOf = (item: Row) => {
    const parts = item.session?.parts.map(({ source }) => source) ?? [item.source];
    const names = new Map(item.session?.speakers?.map(({ speaker, name }) => [speaker, name]));
    const voices = new Set<string>();
    for (const source of parts)
      for (const speaker of grouped
        .get(`${item.project.id}/${source}`)
        ?.revisions.find(({ state }) => state.stage === "completed")?.speakers ?? [])
        voices.add(speaker);
    const named = [...voices].flatMap((voice) => {
      const name = names.get(voice) ?? (unnamedSpeaker(voice) === undefined ? voice : undefined);
      return name ? [name] : [];
    });
    if (named.length)
      return named.length > 3
        ? gt`${{ names: named.slice(0, 3).join(", ") }} +${{ count: named.length - 3 }}`
        : named.join(", ");
    return voices.size > 1 ? gt`${{ count: voices.size }} speakers` : undefined;
  };
  const togglePlay = (key: string) => {
    const audio = rowAudio.current;
    if (playingKey === key && audio) {
      if (audio.paused) void audio.play().catch(() => setPlaying(false));
      else audio.pause();
      return;
    }
    rowAudio.current = null;
    playRequest.current = key;
    setPlaying(false);
    setPlayingKey(key);
  };
  const heading = collectionDateHeading(now, messages);
  const sections = rows.map((row, index) => {
    const label = sort === "newest" ? heading(row.created > 0 ? row.created : null) : "";
    const previous = rows[index - 1];
    const opens =
      label && (!previous || heading(previous.created > 0 ? previous.created : null) !== label);
    return { row, label, opens: Boolean(opens), index };
  });
  const sectionCounts = new Map<string, number>();
  for (const { label } of sections) sectionCounts.set(label, (sectionCounts.get(label) ?? 0) + 1);
  const sectionStarts = sections.filter(({ opens }) => opens).map(({ label }) => label);
  const sectionHeading = (label: string) => (
    <SourcesSectionHeading
      section={{
        label,
        count: sectionCounts.get(label) ?? 0,
        start: sectionStarts.indexOf(label),
      }}
    />
  );
  const filtered = Boolean(statusFilter || projectFilter);
  const shownSessions =
    statusFilter === "archive" ? archive : statusFilter === "trash" ? trash : undefined;
  const shownHidden = (shownSessions ?? []).filter(
    ({ project, session }) =>
      (!projectFilter || projectFilter === project.id) &&
      session.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const renderRow = (item: Row, card: boolean) => {
    const { key, project, source, title, recording, duration, snippet, matchedRevision, session } =
      item;
    const selected = selection.has(key);
    const queued = item.queued === true;
    const multipart = (session?.parts.length ?? 0) > 1;
    const latest = recording?.revisions[0];
    const stage = latest?.state.stage;
    const playable = !multipart && !latest?.job.transcriptOnly;
    const opened = playingKey === key;
    const RowIcon = multipart
      ? LayersIcon
      : latest?.job.transcriptOnly
        ? FileTextIcon
        : /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(source)
          ? ClapperboardIcon
          : AudioLinesIcon;
    const open = () =>
      void openRecording({ project, source, revisions: recording?.revisions ?? [] });
    const meta = [
      lockedProject ? undefined : project.title,
      multipart ? gt`${{ count: session!.parts.length }} parts` : undefined,
      speakersOf(item),
      item.created > 0 ? formatDate.format(item.created) : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    const renameSession = session
      ? (name: string) =>
          transcriptionCommand("session", project.workspaceRoot, {
            command: { kind: "edit", id: session.id, version: session.version, title: name },
          })
      : undefined;
    const primary =
      matchedRevision?.matchTime !== undefined ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void openRecording(
              { ...recording!, source },
              {
                version: matchedRevision.job.id,
                time: matchedRevision.matchTime!,
                query,
              },
            )
          }
        >
          {gt`Open at ${{ time: recordingTime(matchedRevision.matchTime) }}`}
        </Button>
      ) : queued ? (
        <Badge variant="secondary" size="sm">
          {gt`Queued`}
        </Badge>
      ) : latest ? (
        <>
          <RecordingBadge state={latest.state} reviewCount={latest.reviewCount} />
          {stage === "failed" ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => transcribeOne(project, source, latest.job.id)}
            >
              {gt`Try again`}
            </Button>
          ) : (stage === "interrupted" || stage === "paused") &&
            (latest.job.settings.engine === "local" || latest.job.settings.engine === "chatgpt") &&
            latest.job.correction?.mode !== "thorough" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={jobActionPending}
              onClick={() => void runJobAction(recording!, "resume")}
            >
              {gt`Resume`}
            </Button>
          ) : null}
        </>
      ) : multipart ? null : (
        <span className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
          <Button size="xs" variant="ghost" onClick={() => transcribeOne(project, source)}>
            {gt`Transcribe`}
          </Button>
        </span>
      );
    const tail = (
      <div
        className={
          card
            ? "col-span-full mt-1 flex min-w-0 flex-wrap items-center justify-end gap-1 border-t border-border/60 pt-2"
            : "me-1 flex min-w-0 shrink-0 items-center gap-1"
        }
      >
        {primary}
        {duration ? (
          <span
            className={`w-12 text-end text-xs tabular-nums text-muted-foreground ${card ? "me-auto order-first w-auto text-start" : "@max-[26rem]/row:hidden"}`}
          >
            {recordingTime(duration)}
          </span>
        ) : null}
        {playable ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={opened && playing ? gt`Pause ${{ title }}` : gt`Play ${{ title }}`}
            onClick={() => togglePlay(key)}
          >
            {opened && playing ? <PauseIcon /> : <PlayIcon />}
          </Button>
        ) : (
          !card && <span aria-hidden className="size-6" />
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Actions for ${{ title }}`}
          onClick={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            showActions(item, { x: bounds.right, y: bounds.bottom });
          }}
        >
          <MoreVertical />
        </Button>
      </div>
    );
    const label = (
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">
          {renaming === key ? (
            <RecordingNameInput
              recording={{ workspaceRoot: project.workspaceRoot, source, title }}
              onDone={(changed) => {
                setRenaming(undefined);
                if (changed) refreshList();
              }}
              {...(renameSession ? { onRename: renameSession } : {})}
            />
          ) : (
            <MiddleTruncate value={title} valueDirection="auto" />
          )}
        </span>
        {meta && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{meta}</span>
        )}
        {snippet && (
          <bdi className="mt-0.5 block truncate text-xs text-muted-foreground">{snippet}</bdi>
        )}
      </span>
    );
    const body = (
      <div
        data-recording={key}
        className={
          card
            ? "group grid min-w-0 flex-1 grid-cols-[1.5rem_minmax(0,1fr)] grid-rows-[1fr_auto] items-start gap-x-2 gap-y-1 p-3"
            : COLLECTION_ROW + (selected ? " bg-accent/35" : "")
        }
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          showActions(item, { x: event.clientX, y: event.clientY });
        }}
      >
        {(card || selecting) && (
          <span className={card ? "flex h-8 items-center justify-center" : "ms-1 flex shrink-0"}>
            {selecting ? (
              <Checkbox
                checked={selected}
                aria-label={gt`Select ${{ recording: title }}`}
                onCheckedChange={() => toggleSelected(key)}
              />
            ) : (
              <RowIcon className="size-5 text-muted-foreground" aria-hidden />
            )}
          </span>
        )}
        {renaming === key ? (
          <div className="flex min-w-0 flex-1 items-center gap-3 px-1 py-1.5">
            {!card && <RowIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
            {label}
          </div>
        ) : (
          <button
            type="button"
            className={COLLECTION_ROW_BUTTON}
            onClick={(event) =>
              selecting || event.metaKey || event.ctrlKey || event.shiftKey
                ? toggleSelected(key)
                : open()
            }
          >
            {!card && <RowIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
            {label}
          </button>
        )}
        {tail}
      </div>
    );
    const player = opened && (
      <div
        className={card ? "min-w-0 px-3 pb-3" : "px-3 pb-2"}
        onLoadedMetadataCapture={(event) => {
          const element = event.target;
          if (!(element instanceof HTMLAudioElement)) return;
          rowAudio.current = element;
          if (playRequest.current !== key) return;
          playRequest.current = undefined;
          void element.play().catch(() => setPlaying(false));
        }}
        onPlayCapture={() => setPlaying(true)}
        onPauseCapture={() => setPlaying(false)}
        onEndedCapture={() => setPlaying(false)}
      >
        <AudioPreviewUnmountContext value={(element) => element.pause()}>
          <WorkspaceAudioPreview
            environmentId={project.environmentId}
            draft
            absolutePath={source}
            workspaceRoot={project.workspaceRoot}
            name={fileName(source)}
            workspaceMutationId={null}
            refreshKey={0}
          />
        </AudioPreviewUnmountContext>
      </div>
    );
    return card ? (
      <div
        key={key}
        className={`flex min-w-0 flex-col rounded-lg border transition-colors ${selected ? "border-primary/65 bg-primary/5" : "border-border bg-card"}`}
      >
        {body}
        {player}
      </div>
    ) : (
      <>
        {body}
        {player}
      </>
    );
  };
  const selectedKeys = rows.filter(({ key }) => selection.has(key));
  return (
    <WorkspacePageContainer
      width="readable"
      className={
        lockedProject
          ? "relative h-full min-h-0 gap-1! px-0! pt-3! pb-0"
          : "relative h-full min-h-0 gap-1! px-0! pb-0"
      }
      onDragOver={(event) => {
        if (canAdd && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setDragging(false);
      }}
      onDrop={(event) => {
        if (!canAdd || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        addFiles([...event.dataTransfer.files]);
      }}
    >
      {finding ? (
        <ProjectMediaFinder
          projects={projects}
          onBack={() => setFinding(false)}
          onAdded={(added) => {
            setFinding(false);
            void transcribeAll(added);
          }}
        />
      ) : (
        <>
          <div className="mx-3 flex items-center justify-between gap-3 px-2">
            <h1 className="text-lg font-medium">
              {gt`Sessions`}{" "}
              <span className="text-sm tabular-nums text-muted-foreground">
                {shownSessions ? shownHidden.length : rows.length}
              </span>
            </h1>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={!available || !projects.length}
                onClick={() => openRecordingCapture(destination?.id)}
              >
                <span aria-hidden className="size-2.5 rounded-full bg-destructive" />
                {gt`Record`}
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!available || !projects.length}
                      aria-label={gt`Add recording`}
                    />
                  }
                >
                  <PlusIcon aria-hidden />
                  {gt`Add`}
                  <ChevronDownIcon aria-hidden className="-me-1 size-3.5 opacity-60" />
                </MenuTrigger>
                <MenuPopup align="end" className="w-max">
                  <MenuItem disabled={!canAdd || adding} onClick={() => picker.current?.click()}>
                    <FileAudioIcon aria-hidden />
                    {gt`Files…`}
                  </MenuItem>
                  <MenuItem disabled={!available} onClick={() => setFinding(true)}>
                    <FolderSearchIcon aria-hidden />
                    {gt`From your projects…`}
                  </MenuItem>
                </MenuPopup>
              </Menu>
              <input
                type="file"
                ref={transcriptPicker}
                accept=".srt,.vtt,.ass,.ssa,.docx"
                hidden
                onChange={(event) => {
                  setTranscriptFile(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept="audio/*,video/*,.mkv,.m4a,.flac,.ogg,.srt,.vtt,.ass,.ssa,.docx"
                onChange={(event) => {
                  const files = [...(event.currentTarget.files ?? [])];
                  event.currentTarget.value = "";
                  addFiles(files);
                }}
              />
            </div>
          </div>
          {selecting ? (
            <CollectionSelectionBar
              count={selectedKeys.length}
              allVisibleSelected={rows.length > 0 && selectedKeys.length === rows.length}
              selectAllLabel={gt`Select all shown sessions`}
              onToggleAll={() =>
                setSelection(
                  selectedKeys.length === rows.length
                    ? new Set()
                    : new Set(rows.map(({ key }) => key)),
                )
              }
              onClear={() => setSelection(new Set())}
            >
              {canCombine && (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={combining}
                  onClick={() => void combine()}
                >
                  <CombineIcon />
                  {gt`Combine`}
                </Button>
              )}
              {selectedFiles.length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    void transcribeAll(
                      [...new Set(selectedFiles.map(({ project }) => project))].map((project) => ({
                        project,
                        sources: selectedFiles
                          .filter((file) => file.project.id === project.id)
                          .map(({ source }) => source),
                      })),
                    )
                  }
                >
                  <AudioLinesIcon />
                  {gt`Transcribe`}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Move selected sessions to the Trash`}
                onClick={() => {
                  // A recording still being transcribed stays, as its own menu would keep it.
                  for (const row of selectedKeys)
                    rowActions(row)
                      .find(({ id, disabled }) => id === "trash" && !disabled)
                      ?.run();
                  setSelection(new Set());
                }}
              >
                <Trash2Icon />
              </Button>
            </CollectionSelectionBar>
          ) : (
            <CollectionSearchBar
              label={gt`Search recordings and transcripts`}
              placeholder={gt`Search`}
              clearLabel={gt`Clear search`}
              value={search}
              onChange={setSearch}
            >
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant={filtered ? "selected" : "ghost"}
                      aria-label={gt`Filter sessions`}
                    />
                  }
                >
                  <ListFilterIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuRadioGroup
                    value={statusFilter}
                    onValueChange={(value) => {
                      setSelection(new Set());
                      setStatusFilter(value);
                    }}
                  >
                    {statusOptions.map(({ value, label }) => (
                      <MenuRadioItem key={value} value={value}>
                        {label}
                      </MenuRadioItem>
                    ))}
                    {(archive.length > 0 || trash.length > 0) && <MenuSeparator />}
                    {archive.length > 0 && (
                      <MenuRadioItem value="archive">{gt`Archive`}</MenuRadioItem>
                    )}
                    {trash.length > 0 && <MenuRadioItem value="trash">{gt`Trash`}</MenuRadioItem>}
                  </MenuRadioGroup>
                  {!lockedProject && projects.length > 1 && (
                    <>
                      <MenuSeparator />
                      <MenuRadioGroup value={projectFilter} onValueChange={setProjectFilter}>
                        <MenuRadioItem value="">{gt`All projects`}</MenuRadioItem>
                        {projects.map((project) => (
                          <MenuRadioItem key={project.id} value={project.id}>
                            {project.title}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </>
                  )}
                </MenuPopup>
              </Menu>
              <Select
                value={sort}
                items={sorts}
                onValueChange={(value) => {
                  if (value) setSort(value);
                }}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  className="w-auto shrink-0 cursor-pointer"
                  aria-label={gt`Sort sessions`}
                >
                  <ArrowDownUp className="size-3.5" />
                  <SelectValue className="max-w-20 @max-[20rem]:hidden" />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {sorts.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={view === "list" ? gt`Show as cards` : gt`Show as a list`}
                onClick={() => {
                  setPlayingKey(undefined);
                  setView(view === "list" ? "cards" : "list");
                }}
              >
                {view === "list" ? <LayoutGridIcon /> : <ListIcon />}
              </Button>
            </CollectionSearchBar>
          )}
          {dragging && (
            <div className="pointer-events-none absolute inset-3 z-10 grid place-items-center rounded-xl border border-dashed border-primary bg-background/95 text-sm">
              {destination
                ? gt`Drop to add to ${{ project: destination.title }}`
                : gt`Drop to add recordings`}
            </div>
          )}
          {openError && <p role="status">{gt`Could not open the recording thread`}</p>}
          {jobActionError && <p role="status">{gt`Could not update the transcription job`}</p>}
          {addError && <p role="status">{gt`Could not copy the recording into the project`}</p>}
          {pendingImport && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setPendingImport(undefined);
              }}
            >
              <DialogPopup>
                <DialogHeader>
                  <DialogTitle>{gt`Choose a project`}</DialogTitle>
                </DialogHeader>
                <DialogPanel>
                  <RecordingSelect
                    label={gt`Destination project`}
                    value={destinationId}
                    options={projects.map(({ id, title }) => ({ value: id, label: title }))}
                    onChange={setDestinationId}
                  />
                </DialogPanel>
                <DialogFooter>
                  <Button
                    disabled={!chosenDestination}
                    onClick={() => {
                      if (!chosenDestination) return;
                      setPendingImport(undefined);
                      void add(pendingImport, chosenDestination);
                    }}
                  >
                    {gt`Add recording`}
                  </Button>
                </DialogFooter>
              </DialogPopup>
            </Dialog>
          )}
          {transcriptFile && (
            <ImportTranscriptDialog
              file={transcriptFile}
              projects={projects}
              selectedProject={transcriptMatch?.project ?? destination}
              matched={transcriptMatch}
              media={unfilteredRows.flatMap(({ project, source, recording }) => {
                const latest = recording?.revisions[0]?.job;
                return latest?.transcriptOnly
                  ? []
                  : [{ project, source, ...(latest ? { revision: latest.id } : {}) }];
              })}
              copy={copyTranscript}
              onClose={() => setTranscriptFile(undefined)}
              onImported={() => {
                setTranscriptFile(undefined);
                refreshList();
              }}
            />
          )}
          {info && (
            <RecordingInfo
              details={info.details}
              anchor={info.anchor}
              onClose={() => setInfo(undefined)}
            />
          )}
          {sessionError && (
            <p role="status" className="mx-5 text-sm text-muted-foreground">
              {gt`Could not update the selected sessions. Check their files and try again.`}
            </p>
          )}
          {!available && (
            <p role="status" className="mx-5 text-sm text-muted-foreground">
              {gt`Recordings are unavailable in this session`}
            </p>
          )}
          {list.data?.some((result) => result.status === "rejected") && (
            <p role="status" className="mx-5 text-sm text-muted-foreground">
              {lockedProject
                ? gt`Could not open recordings.`
                : gt`Could not load recordings from every project`}
            </p>
          )}
          {shownSessions ? (
            <div className="min-h-0 flex-1 overflow-auto">
              {shownHidden.length === 0 && (
                <CenteredState
                  icon={statusFilter === "trash" ? <Trash2Icon /> : <ArchiveIcon />}
                  title={statusFilter === "trash" ? gt`Trash is empty` : gt`No archived sessions`}
                />
              )}
              {shownHidden.map(({ project, session }, index) => (
                <CollectionListRow key={`${project.id}:${session.id}`} divided={index > 0}>
                  <div className={COLLECTION_ROW}>
                    <span className="flex min-w-0 flex-1 items-center gap-3 px-1 py-1.5">
                      <LayersIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{session.title}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {[
                            lockedProject ? undefined : project.title,
                            session.parts.length > 1
                              ? gt`${{ count: session.parts.length }} parts`
                              : undefined,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="me-1"
                      onClick={() => {
                        if (statusFilter === "trash") {
                          void restore(project, session);
                          return;
                        }
                        const source = session.parts[0]?.source;
                        if (source)
                          void openRecording(
                            { project, source, revisions: [] },
                            undefined,
                            false,
                            session,
                          );
                      }}
                    >
                      {statusFilter === "trash" ? <RotateCcwIcon /> : null}
                      {statusFilter === "trash" ? gt`Restore` : gt`Open`}
                    </Button>
                  </div>
                </CollectionListRow>
              ))}
            </div>
          ) : (
            <>
              {available &&
                rows.length === 0 &&
                list.data?.every((result) => result.status === "fulfilled") && (
                  <CenteredState
                    icon={<AudioLinesIcon />}
                    title={
                      unfilteredRows.length ? gt`No matching recordings` : gt`No recordings yet`
                    }
                    action={
                      unfilteredRows.length === 0 ? (
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button
                            disabled={!canAdd || adding}
                            onClick={() => picker.current?.click()}
                          >
                            {gt`Add recording`}
                          </Button>
                          <Button variant="outline" onClick={() => setFinding(true)}>
                            {gt`From your projects`}
                          </Button>
                        </div>
                      ) : (
                        <Button variant="outline" onClick={clearFilters}>
                          {gt`Clear filters`}
                        </Button>
                      )
                    }
                  />
                )}
              {view === "cards" ? (
                <div className="min-h-0 flex-1 overflow-auto pb-4">
                  {[...new Set(sections.map(({ label }) => label))].map((label) => (
                    <section key={label}>
                      {label && sectionHeading(label)}
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-3 px-3">
                        {sections
                          .filter((section) => section.label === label)
                          .map(({ row }) => renderRow(row, true))}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <LegendList
                  className="min-h-0 flex-1"
                  data={sections}
                  estimatedItemSize={56}
                  keyExtractor={({ row }) => row.key}
                  contentContainerStyle={{ paddingBottom: 16 }}
                  renderItem={({ item: { row, label, opens, index } }) => (
                    <CollectionListRow
                      divided={index > 0 && !opens}
                      heading={opens ? sectionHeading(label) : null}
                    >
                      {renderRow(row, false)}
                    </CollectionListRow>
                  )}
                />
              )}
            </>
          )}
        </>
      )}
    </WorkspacePageContainer>
  );
}

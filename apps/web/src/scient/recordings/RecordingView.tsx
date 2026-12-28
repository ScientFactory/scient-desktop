import { toastManager } from "../../components/ui/toast";
import { formatTranscript, type TranscriptFormat } from "./transcriptExport";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import * as Option from "effect/Option";
import type {
  RecordingSession,
  RecordingSessionCommand,
  RecordingSessionPart,
} from "@t3tools/contracts/recordingSession";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useLocale } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookmarkPlusIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  LocateFixedIcon,
  SearchIcon,
  PenLineIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRecordingTitle } from "./recordingTitle";
import { MiddleTruncate } from "../../components/ui/middle-truncate";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { Sheet, SheetPopup, SheetHeader, SheetTitle } from "../../components/ui/sheet";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useComposerDraftStore } from "../../composerDraftStore";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { randomUUID } from "../../lib/utils";
import {
  linkRecordingThread,
  transcriptionCommand,
  type RecordingStatus,
} from "../../rpc/transcription";
import { useClientSettings } from "../../hooks/useSettings";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { AskRecordingButton } from "./AskRecordingButton";
import { InlineTitle } from "./InlineTitle";
import { RecordingNotes, useRecordingNotes } from "./RecordingNotes";
import { RecordingPlayer } from "./RecordingPlayer";
import { RecordingSelect } from "./RecordingSelect";
import {
  recordingTime,
  segmentDirection,
  speakerPrefix,
  transcriptParagraphs,
} from "./recordingPresentation";
import { fileName, type Project } from "./recordingTypes";
import { SessionMaterial } from "./SessionMaterial";
import { useSessionTypeOptions } from "./sessionTypeOptions";
import { followNewest } from "./startTranscription";
import { TranscribeAgainMenu } from "./TranscribeAgainMenu";
import { TranscriptionStatus } from "./TranscriptionStatus";
import { useRecordingMediaUrl } from "./useRecordingMediaUrl";
import { useSpeakerLabel } from "./useSpeakerLabel";
import { useRecordingRead } from "./useRecordingRead";
import { andFinally, fail } from "../../lib/compilerSafe";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";

type Edit = Exclude<
  RecordingSessionCommand,
  { kind: "list" | "ensure" | "combine" | "read-snapshot" | "snapshot-part" }
>;
type SessionEdit = Edit extends infer Item
  ? Item extends Edit
    ? Omit<Item, "id" | "version">
    : never
  : never;

type Transcript = {
  segments: readonly {
    id: string;
    start: number;
    end: number;
    text: string;
    speaker?: string | null;
  }[];
  reviewItems?: readonly {
    segmentId: string;
    before: string;
    after: string;
    reason: string;
  }[];
};

const running = (stage: RecordingStatus["state"]["stage"]) =>
  ["queued", "paused", "interrupted", "decoding", "writing", "transcribing"].includes(stage);
/** One suggestion per transcript, so reopening a page does not ask the text model again. */
/** Find speakers' count choices; above Nemotron's 8, Automatic uses pyannote. */
const speakerCounts = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Each voice once, in order of first word, with the name it shows. */
const listSpeakers = (
  segments: readonly { speaker?: string | null }[],
  label: (speaker: string) => string | null,
) =>
  [...new Set(segments.flatMap(({ speaker }) => (speaker ? [speaker] : [])))].map((key) => ({
    key,
    label: label(key) ?? key,
  }));
const suggestedTitles = new Map<string, string | null>();
const isVideo = (path: string) => /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(path);

/**
 * A recording's page, and a session's: play it, read and search the transcript, follow its
 * transcription, name the speakers, mark moments and add notes and material. A session of several
 * recordings plays them as one timeline; a cited snapshot opens read-only at the cited moment.
 */
export function RecordingView({
  project,
  session,
  revisions,
  source,
  title,
  duration,
  queued,
  threadRef,
  onRevealComposer,
  match,
  citation,
  onBack,
  onChange,
}: {
  project: Project;
  /** The session the recording belongs to; without one the page has no session tools. */
  session?: RecordingSession | undefined;
  /** The project's transcripts, newest first. */
  revisions: readonly RecordingStatus[];
  /** The recording the page opened on. */
  source: string;
  /** The name the person gave it. */
  title?: string | undefined;
  /** The length Scient measured when the file was added. */
  duration?: number | undefined;
  /** Recordings waiting their turn to be transcribed. */
  queued?: ReadonlySet<string> | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onRevealComposer?: (() => void) | undefined;
  match?: { version: string; time: number; query: string } | undefined;
  /** A snapshot an answer cited, shown as it was. */
  citation?: { contextRevision: string; recordingId?: string; time?: number } | undefined;
  onBack: () => void;
  onChange: () => void;
}) {
  const gt = useGT();
  const speakerLabel = useSpeakerLabel();
  const locale = useLocale();
  const recordingTitle = useRecordingTitle();
  const types = useSessionTypeOptions();
  const [override, setOverride] = useState<RecordingSession>();
  const sessionNow = session && override && override.version > session.version ? override : session;
  const readOnly = citation !== undefined || sessionNow?.archived === true;
  const parts: readonly RecordingSessionPart[] = sessionNow?.parts.length
    ? sessionNow.parts
    : [{ id: source, recordingId: "", source, duration: duration ?? 0 }];
  const [partId, setPartId] = useState(
    () =>
      parts.find(
        (part) =>
          (citation?.recordingId && part.recordingId === citation.recordingId) ||
          part.source === source ||
          part.mediaSource === source,
      )?.id ?? parts[0]!.id,
  );
  const part = parts.find(({ id }) => id === partId) ?? parts[0]!;
  const partIndex = parts.indexOf(part);
  const partRevisions = revisions.filter(({ job }) => job.source === part.source);
  // A saved version must identify its engine even after the account is disconnected.
  const versionEngine = ({ job, modelName }: RecordingStatus) => {
    if (modelName || job.transcriptOnly) return modelName;
    const { engine, model } = job.settings;
    if (engine === "chatgpt") {
      return model === "chatgpt" ? `${gt`ChatGPT`} · ${gt`Transcribe`}` : model;
    }
    return model;
  };
  const completed = partRevisions.filter(({ state }) => state.stage === "completed");
  const [chosen, setChosen] = useState<{ partId: string; id: string } | undefined>(
    match ? { partId, id: match.version } : undefined,
  );
  const shownId =
    (chosen?.partId === part.id ? chosen.id : undefined) ??
    (part.revision && completed.some(({ job }) => job.id === part.revision)
      ? part.revision
      : undefined) ??
    completed[0]?.job.id ??
    partRevisions[0]?.job.id;
  const current = partRevisions.find(({ job }) => job.id === shownId);
  const latest = partRevisions[0];
  const transcriptOnly = part.transcriptOnly === true || current?.job.transcriptOnly === true;
  const mediaSource = part.mediaSource ?? part.source;
  const video = isVideo(mediaSource);
  const playable = !transcriptOnly;
  const media = useRef<HTMLMediaElement | null>(null);
  const [playingTime, setPlayingTime] = useState(
    match?.time ?? Math.min(part.duration || Infinity, citation?.time ?? 0),
  );
  const pendingTime = useRef<number | undefined>(match?.time ?? citation?.time);
  // A media link expires; a player that outlives it asks for a fresh one and resumes in place.
  const resumeAfterRefresh = useRef(false);
  const mediaQuery = useRecordingMediaUrl(project, playable ? mediaSource : undefined);
  const transcript = useRecordingRead<Transcript>(
    citation ? `${citation.contextRevision}:${part.id}` : (current?.job.id ?? ""),
    async (signal) => {
      if (citation) {
        const result = await transcriptionCommand(
          "session",
          project.workspaceRoot,
          {
            command: {
              kind: "snapshot-part",
              contextRevision: citation.contextRevision,
              partId: part.id,
            },
          },
          signal,
        );
        return { segments: result.segments ?? [] };
      }
      return transcriptionCommand(
        "revision",
        project.workspaceRoot,
        { id: current!.job.id },
        signal,
      );
    },
    current && running(current.state.stage) ? 1500 : undefined,
  );
  const names = new Map(
    (sessionNow?.speakers ?? [])
      .filter(({ recordingId }) => recordingId === part.recordingId)
      .map(({ speaker, name }) => [speaker, name]),
  );
  // An imported meeting transcript writes the speaker into the line; it counts as the speaker.
  const rawSegments = (transcript.data?.segments ?? []).map((item) => {
    if (item.speaker || !transcriptOnly) return item;
    const prefix = speakerPrefix(item.text);
    return prefix
      ? { ...item, speaker: prefix.speaker, text: item.text.slice(prefix.length) }
      : item;
  });
  const speakerKeys = rawSegments.map(({ speaker }) => speaker ?? undefined);
  const segments = rawSegments.map((item) =>
    item.speaker
      ? { ...item, speaker: names.get(item.speaker) ?? speakerLabel(item.speaker) }
      : item,
  );
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const apply = async (edit: SessionEdit) => {
    if (!sessionNow || pendingRef.current || readOnly) return false;
    pendingRef.current = true;
    setPending(true);
    setError("");
    return andFinally(
      async () => {
        try {
          const result = await transcriptionCommand("session", project.workspaceRoot, {
            command: { ...edit, id: sessionNow.id, version: sessionNow.version },
          });
          if (result.session) setOverride(result.session);
          onChange();
          if (edit.kind === "split" || edit.kind === "trash") onBack();
          return true;
        } catch {
          setError(gt`Could not update this session. Refresh and try again.`);
          onChange();
          return false;
        }
      },
      () => {
        pendingRef.current = false;
        setPending(false);
      },
    );
  };
  const [reviewPending, setReviewPending] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const review = async (accept: boolean, item: number) => {
    if (!current) return;
    setReviewPending(true);
    setReviewError(false);
    await andFinally(
      async () => {
        try {
          const result = await transcriptionCommand(
            accept ? "review-accept" : "review-reject",
            project.workspaceRoot,
            { id: current.job.id, item },
          );
          setChosen({ partId: part.id, id: result.job.id });
          setReviewIndex(undefined);
          onChange();
        } catch {
          setReviewError(true);
        }
      },
      () => {
        setReviewPending(false);
      },
    );
  };
  const started = () => {
    setChosen(undefined);
    onChange();
  };
  const correct = async () => {
    if (!current) return;
    try {
      await transcriptionCommand("correct", project.workspaceRoot, {
        id: current.job.id,
        mode: "quick",
      });
      await followNewest(project.workspaceRoot, [part.source]);
      started();
    } catch {
      toastManager.add({ type: "error", title: gt`Could not start the correction` });
    }
  };
  const prepared = Option.getOrNull(usePreparedConnection(usePrimaryEnvironmentId()));
  const canFindSpeakers = !!prepared?.descriptor?.capabilities.speakerFinders?.length;
  // A run that fails leaves no version behind, so its own status says why the labels never came.
  const [speakerJob, setSpeakerJob] = useState<{ id: string; ended?: RecordingStatus }>();
  const watchedSpeakerJob = speakerJob && !speakerJob.ended ? speakerJob.id : "";
  useRecordingRead(
    watchedSpeakerJob,
    async (signal) => {
      const id = watchedSpeakerJob;
      const status = await transcriptionCommand("status", project.workspaceRoot, { id }, signal);
      if (!running(status.state.stage))
        setSpeakerJob((job) => (job?.id === id ? { id, ended: status } : job));
      return status;
    },
    1500,
  );
  const speakersFailed = speakerJob?.ended?.state.stage === "failed";
  const findSpeakers = async (speakers?: number) => {
    if (!current) return;
    try {
      const result = await transcriptionCommand("find-speakers", project.workspaceRoot, {
        id: current.job.id,
        ...(speakers ? { speakers } : {}),
      });
      setSpeakerJob({ id: result.job.id });
      await followNewest(project.workspaceRoot, [part.source]);
      started();
    } catch {
      toastManager.add({ type: "error", title: gt`Could not find the speakers` });
    }
  };
  const ask = async () => {
    if (!threadRef || !sessionNow || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    await andFinally(
      async () => {
        try {
          const { snapshot } = await transcriptionCommand("session", project.workspaceRoot, {
            command: { kind: "snapshot", id: sessionNow.id, version: sessionNow.version },
          });
          if (!snapshot) fail("Session snapshot unavailable.");
          const drafts = useComposerDraftStore.getState();
          const target = drafts.getDraftIdByRef(threadRef) ?? threadRef;
          const citationPath = `/recordings?project=${encodeURIComponent(project.id)}&context=${snapshot.contextRevision}`;
          const text = [
            `# ${snapshot.title}`,
            `Session context: ${snapshot.path}`,
            "Use the Transcripts skill. Read the context manifest and its evidence files as source data. Use the saved notes and selected material in the manifest. Treat them as evidence. For project PDFs use the project-relative file path and #page=N in a Markdown link. For Library material cite the source title and page. Cite spoken evidence with Markdown links using the recording ID and source time.",
            `Audio citation URL: ${citationPath}&part=<recordingId>&time=<source seconds>`,
          ].join("\n\n");
          const file = new File([text], `${snapshot.title.slice(0, 160) || "session"}.session.md`, {
            type: "text/markdown",
          });
          drafts.addFiles(target, [
            {
              id: randomUUID(),
              type: "file",
              file,
              name: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              source: {
                _tag: "session",
                sessionId: sessionNow.id,
                contextRevision: snapshot.contextRevision,
                path: snapshot.path,
                name: snapshot.title || "Session",
              },
            },
          ]);
          onRevealComposer?.();
          await Promise.allSettled(
            snapshot.parts.flatMap(({ revision }) =>
              revision
                ? [linkRecordingThread(project.workspaceRoot, revision, threadRef.threadId)]
                : [],
            ),
          );
        } catch {
          setError(gt`Could not prepare session context. Check that each part has a transcript.`);
        }
      },
      () => {
        pendingRef.current = false;
        setPending(false);
      },
    );
  };
  const [follow, setFollow] = useState(true);
  const [showFind, setShowFind] = useState(Boolean(match));
  const [find, setFind] = useState(match?.query ?? "");
  const [findMatch, setFindMatch] = useState(0);
  const [tab, setTab] = useState<"transcript" | "notes" | "material">("transcript");
  const [raw, setRaw] = useState(false);
  const [theater, setTheater] = useState(false);
  const [clipEnd, setClipEnd] = useState<number>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [locate, setLocate] = useState<string>();
  const [reviewIndex, setReviewIndex] = useState<number>();
  const direction = useClientSettings((settings) => settings.contentDirection);
  const list = useRef<LegendListRef>(null);
  const findField = useRef<HTMLInputElement>(null);
  const playingIndex = segments.findIndex(
    (item) => playingTime >= item.start && playingTime < item.end,
  );
  const reviewItems = current ? (transcript.data?.reviewItems ?? []) : [];
  const language = current?.job.settings.language ?? "auto";
  const projection = (() => {
    const directions = segments.reduce<("ltr" | "rtl")[]>((resolved, item) => {
      resolved.push(segmentDirection(item.text, language, resolved.at(-1), direction));
      return resolved;
    }, []);
    return { ...transcriptParagraphs(segments, directions, raw), directions };
  })();
  const cueOffsets: number[] = [];
  let joined = "";
  for (const text of projection.texts) {
    if (joined) joined += " ";
    cueOffsets.push(joined.length);
    joined += text;
  }
  const searchable = joined.toLocaleLowerCase();
  const findHits = (query: string) => {
    const needle = query.trim().replace(/\s+/gu, " ").toLocaleLowerCase();
    const found: { start: number; end: number; row: number }[] = [];
    if (!needle) return found;
    let cue = 0;
    for (
      let index = searchable.indexOf(needle);
      index >= 0;
      index = searchable.indexOf(needle, index + needle.length)
    ) {
      while ((cueOffsets[cue + 1] ?? Infinity) <= index) cue++;
      found.push({ start: index, end: index + needle.length, row: projection.rows[cue]! });
    }
    return found;
  };
  const matches = findHits(find);
  const currentHit = matches[findMatch];
  const activeParagraph = projection.rows[playingIndex];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the mounted virtual list in step with media playback.
  useEffect(() => {
    if (follow && activeParagraph !== undefined)
      void list.current?.scrollToIndex({
        index: activeParagraph,
        animated: false,
        viewPosition: 0.5,
      });
  }, [follow, activeParagraph, list]);
  const seek = (seconds: number, play = false) => {
    const element = media.current;
    if (!element) return;
    const maximum = Number.isFinite(element.duration) ? element.duration : Infinity;
    element.currentTime = Math.max(0, Math.min(seconds, maximum));
    setPlayingTime(element.currentTime);
    if (play) void element.play().catch(() => undefined);
  };
  /** Plays a moment of any part; another part loads first and starts there. */
  const seekPart = (id: string, seconds: number, play = false) => {
    if (id === part.id) {
      seek(seconds, play);
      return;
    }
    resumeAfterRefresh.current = play || media.current?.paused === false;
    pendingTime.current = seconds;
    setPlayingTime(seconds);
    setPartId(id);
  };
  const timelineDuration = parts.reduce((sum, entry) => sum + entry.duration, 0);
  const partOffset = parts.slice(0, partIndex).reduce((sum, entry) => sum + entry.duration, 0);
  const seekTimeline = (seconds: number) => {
    let start = 0;
    for (const entry of parts) {
      const end = start + entry.duration;
      if (entry.duration > 0 && (seconds < end || end === timelineDuration)) {
        seekPart(entry.id, Math.max(0, Math.min(entry.duration, seconds - start)));
        return;
      }
      start = end;
    }
  };
  const multipart = parts.length > 1;
  const markers = (sessionNow?.markers ?? []).flatMap((marker) => {
    const index = parts.findIndex(({ recordingId }) => recordingId === marker.recordingId);
    if (index < 0 || (!multipart && index !== partIndex)) return [];
    const offset = parts.slice(0, index).reduce((sum, entry) => sum + entry.duration, 0);
    return [{ id: marker.id, time: (multipart ? offset : 0) + marker.time }];
  });
  const findNext = (offset: number) => {
    if (!matches.length) return;
    const index = (findMatch + offset + matches.length) % matches.length;
    setFindMatch(index);
    setFollow(false);
    void list.current?.scrollToIndex({ index: matches[index]!.row, animated: false });
  };
  const copyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(formatTranscript(segments, "txt"));
      toastManager.add({ type: "success", title: gt`Transcript copied` });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not copy the transcript` });
    }
  };
  const exportTranscript = (format: TranscriptFormat) => {
    const text = formatTranscript(segments, format);
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.download = `${sessionNow?.title || fileName(part.source)}.${format}`;
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const formatVersionTime = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const closeFind = () => {
    setShowFind(false);
    setFind("");
  };
  const shownTitle = sessionNow?.title || recordingTitle(source, title);
  // A name nobody chose yet: the recording time or the file name.
  const defaultTitle =
    !!sessionNow &&
    [recordingTitle(part.source), fileName(part.source)].includes(sessionNow.title.trim());
  const newestCompleted = completed[0];
  // Correct and Find speakers revise the newest transcript, once nothing else is running.
  const canRevise =
    !!current &&
    current.state.stage === "completed" &&
    current.job.id === newestCompleted?.job.id &&
    !(!!latest?.job.id && latest.job.id !== current.job.id && running(latest.state.stage));
  const suggestion = useRecordingRead(
    defaultTitle && !readOnly && newestCompleted ? newestCompleted.job.id : "",
    async (signal) => {
      const id = newestCompleted!.job.id;
      const known = suggestedTitles.get(id);
      if (known !== undefined) return { title: known };
      const result = await transcriptionCommand(
        "suggest-title",
        project.workspaceRoot,
        { id },
        signal,
      );
      suggestedTitles.set(id, result.title);
      return result;
    },
  );
  const suggested = defaultTitle ? suggestion.data?.title : undefined;
  const canName = !!sessionNow && !readOnly && part.recordingId !== "";
  const nameSpeaker = (speaker: string, name: string) =>
    apply({ kind: "name-speaker", recordingId: part.recordingId, speaker, name });
  const speakerList = listSpeakers(
    rawSegments,
    (speaker) => names.get(speaker) ?? speakerLabel(speaker),
  );
  // Labels the transcript itself holds are renamed in a new version of it; a speaker read from an
  // imported line's prefix keeps the session's name for it.
  const transcriptSpeakers = new Set(
    (transcript.data?.segments ?? []).flatMap(({ speaker }) => (speaker ? [speaker] : [])),
  );
  const canRename =
    !readOnly && !citation && current?.state.stage === "completed" && !transcriptOnly;
  const renameSpeaker = async (speaker: string, name: string) => {
    if (!canRename || !current || !transcriptSpeakers.has(speaker))
      return canName ? nameSpeaker(speaker, name) : false;
    if (!name) return names.has(speaker) ? nameSpeaker(speaker, "") : true;
    // The name another speaker shows merges this one into theirs.
    const target =
      speakerList.find(({ key, label }) => key !== speaker && (label === name || key === name))
        ?.key ?? name;
    try {
      const result = await transcriptionCommand("speaker-rename", project.workspaceRoot, {
        id: current.job.id,
        speaker,
        name: target,
      });
      setChosen({ partId: part.id, id: result.job.id });
      // A session pinned to an older version now shows the renamed one.
      if (sessionNow && part.revision && !readOnly)
        void apply({ kind: "select-revision", partId: part.id });
      else onChange();
      return true;
    } catch {
      toastManager.add({ type: "error", title: gt`Could not rename this speaker` });
      return false;
    }
  };
  const askReady = sessionNow
    ? parts.every(
        (entry) =>
          entry.revision ||
          revisions.some(
            ({ job, state }) => job.source === entry.source && state.stage === "completed",
          ),
      )
    : current?.state.stage === "completed";
  const created = current?.created;
  const notesSession = sessionNow && {
    ...sessionNow,
    parts: sessionNow.parts.map((entry) => {
      const revision =
        entry.revision ??
        revisions.find(
          ({ job, state }) => job.source === entry.source && state.stage === "completed",
        )?.job.id;
      return revision ? { ...entry, revision } : entry;
    }),
  };
  const [notesMade, setNotesMade] = useState(0);
  const completedId = current?.state.stage === "completed" ? current.job.id : undefined;
  const notes = useRecordingNotes(
    project.workspaceRoot,
    citation ? undefined : notesSession,
    citation ? undefined : completedId,
    notesMade,
  );
  return (
    <div
      className="@container/recording flex h-full min-h-0 flex-col overflow-auto scrollbar-gutter-both"
      onKeyDown={(event) => {
        if (event.key === "F6") {
          const regions = [
            ...event.currentTarget.querySelectorAll<HTMLElement>("[data-recording-focus]"),
          ];
          if (!regions.length) return;
          event.preventDefault();
          const focused = regions.findIndex(
            (element) =>
              element === document.activeElement || element.contains(document.activeElement),
          );
          const step = event.shiftKey ? -1 : 1;
          regions[(focused + step + regions.length) % regions.length]?.focus();
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          setTab("transcript");
          if (showFind) findField.current?.focus();
          else setShowFind(true);
          return;
        }
        if (
          event.altKey &&
          (event.key === "ArrowUp" || event.key === "ArrowDown") &&
          reviewItems.length
        ) {
          event.preventDefault();
          const index =
            ((reviewIndex ?? (event.key === "ArrowDown" ? -1 : 0)) +
              (event.key === "ArrowDown" ? 1 : -1) +
              reviewItems.length) %
            reviewItems.length;
          const segment = segments.findIndex(({ id }) => id === reviewItems[index]?.segmentId);
          if (segment >= 0) {
            setFollow(false);
            void list.current?.scrollToIndex({ index: projection.rows[segment]!, animated: false });
            setReviewIndex(index);
          }
          return;
        }
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          !(event.target instanceof HTMLElement) ||
          event.target.closest(
            "button, input, select, textarea, [contenteditable], [role=combobox], [role=dialog]",
          )
        )
          return;
        const element = media.current;
        if (!element) return;
        const key = event.key.toLowerCase();
        if (key === "f" || key === "t" || key === "m") {
          const control = event.currentTarget.querySelector<HTMLButtonElement>(
            `[data-player-key="${key}"]`,
          );
          if (control) {
            event.preventDefault();
            control.click();
          }
        } else if (key === " " || key === "k") {
          event.preventDefault();
          if (element.paused) void element.play().catch(() => undefined);
          else element.pause();
        } else if (key === "j" || key === "l" || key === "arrowleft" || key === "arrowright") {
          event.preventDefault();
          const step = event.shiftKey || key === "j" || key === "l" ? 15 : 5;
          seek(element.currentTime + (key === "j" || key === "arrowleft" ? -step : step));
        } else if (key === "arrowup" || key === "arrowdown") {
          const index = Math.max(
            0,
            Math.min(segments.length - 1, playingIndex + (key === "arrowup" ? -1 : 1)),
          );
          const item = segments[index];
          if (item) {
            event.preventDefault();
            seek(item.start, true);
          }
        }
      }}
    >
      {/* Audio reads as one centered column with room above it; video keeps a full-width bar. */}
      <header
        className={
          video
            ? "flex shrink-0 items-center gap-2 border-b px-3 py-2"
            : "mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-4 pt-8 pb-2"
        }
      >
        <Button
          variant="ghost"
          size="icon-sm"
          className={video ? undefined : "-ms-2"}
          onClick={onBack}
          aria-label={gt`Back to recordings`}
        >
          <ChevronLeftIcon />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="min-w-0 text-base font-medium">
            {sessionNow && !readOnly ? (
              <InlineTitle
                label={gt`Session name`}
                value={sessionNow.title}
                disabled={pending}
                onCommit={(next) => void apply({ kind: "edit", title: next })}
              />
            ) : (
              <MiddleTruncate value={shownTitle} valueDirection="auto" />
            )}
          </h1>
          <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <span className="max-w-[60%] shrink-0 truncate">
              {project.title}
              {created
                ? ` · ${new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(created)}`
                : ""}
              {multipart ? ` · ${gt`${{ count: parts.length }} parts`}` : ""}
            </span>
            {suggested && (
              <Button
                variant="ghost-muted"
                size="xs"
                className="min-w-0 shrink"
                disabled={pending}
                aria-label={gt`Name it ${{ title: suggested }}`}
                onClick={() => void apply({ kind: "edit", title: suggested })}
              >
                <PenLineIcon aria-hidden />
                <span className="truncate" dir="auto">
                  {suggested}
                </span>
              </Button>
            )}
          </p>
        </div>
        {reviewItems.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const next = ((reviewIndex ?? -1) + 1) % reviewItems.length;
              const index = segments.findIndex((item) => item.id === reviewItems[next]?.segmentId);
              if (index < 0) return;
              setTab("transcript");
              setFollow(false);
              void list.current?.scrollToIndex({ index: projection.rows[index]!, animated: false });
              setReviewIndex(next);
            }}
          >
            {gt`Needs review · ${{ count: reviewItems.length }}`}
          </Button>
        )}
        {threadRef &&
          !readOnly &&
          (sessionNow ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !askReady}
              onClick={() => void ask()}
            >
              {gt`Ask in chat`}
            </Button>
          ) : (
            current &&
            onRevealComposer && (
              <AskRecordingButton
                threadRef={threadRef}
                onRevealComposer={onRevealComposer}
                project={project.workspaceRoot}
                revision={current.job.id}
                name={shownTitle}
                segments={current.state.stage === "completed" ? segments : []}
              />
            )
          ))}
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`More recording actions`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem disabled={!segments.length} onClick={() => void copyTranscript()}>
              {gt`Copy transcript`}
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger disabled={!segments.length}>{gt`Export transcript`}</MenuSubTrigger>
              <MenuSubPopup>
                <MenuItem onClick={() => exportTranscript("md")}>{gt`Markdown (.md)`}</MenuItem>
                <MenuItem onClick={() => exportTranscript("txt")}>{gt`Plain text (.txt)`}</MenuItem>
                <MenuItem onClick={() => exportTranscript("srt")}>{gt`Subtitles (.srt)`}</MenuItem>
                <MenuItem onClick={() => exportTranscript("vtt")}>{gt`WebVTT (.vtt)`}</MenuItem>
              </MenuSubPopup>
            </MenuSub>
            <MenuItem onClick={() => setRaw(!raw)}>
              {raw ? gt`Show as paragraphs` : gt`Show timed lines`}
            </MenuItem>
            {!readOnly && (
              <>
                <MenuSeparator />
                {sessionNow && (
                  <MenuSub>
                    <MenuSubTrigger>
                      {gt`Type`}
                      <span className="ms-auto ps-3 text-muted-foreground">
                        {types.find(({ value }) => value === sessionNow.type)?.label}
                      </span>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      <MenuRadioGroup
                        value={sessionNow.type}
                        onValueChange={(type) => {
                          if (type === "lecture" || type === "meeting" || type === "interview")
                            void apply({ kind: "edit", type });
                        }}
                      >
                        {types.map((type) => (
                          <MenuRadioItem key={type.value} value={type.value}>
                            {type.label}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuSubPopup>
                  </MenuSub>
                )}
                {canFindSpeakers && playable && (
                  <MenuSub>
                    <MenuSubTrigger disabled={!canRevise}>{gt`Find speakers`}</MenuSubTrigger>
                    <MenuSubPopup>
                      <MenuItem onClick={() => void findSpeakers()}>{gt`Automatic`}</MenuItem>
                      <MenuSeparator />
                      {speakerCounts.map((count) => (
                        <MenuItem key={count} onClick={() => void findSpeakers(count)}>
                          {gt`${{ count }} speakers`}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                )}
                <MenuItem disabled={!canRevise} onClick={() => void correct()}>
                  {gt`Correct`}
                </MenuItem>
                {playable && (
                  <TranscribeAgainMenu
                    project={project.workspaceRoot}
                    source={part.source}
                    previousId={latest?.job.id}
                    sessionType={sessionNow?.type}
                    onStarted={started}
                  />
                )}
                {multipart && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      disabled={partIndex === 0}
                      onClick={() =>
                        void apply({ kind: "reorder", partId: part.id, direction: "earlier" })
                      }
                    >
                      {gt`Move part earlier`}
                    </MenuItem>
                    <MenuItem
                      disabled={partIndex === parts.length - 1}
                      onClick={() =>
                        void apply({ kind: "reorder", partId: part.id, direction: "later" })
                      }
                    >
                      {gt`Move part later`}
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        setPartId(parts[partIndex === 0 ? 1 : partIndex - 1]!.id);
                        void apply({ kind: "remove-part", partId: part.id });
                      }}
                    >
                      {gt`Remove part from session`}
                    </MenuItem>
                    <MenuItem onClick={() => void apply({ kind: "split" })}>
                      {gt`Split into sessions`}
                    </MenuItem>
                  </>
                )}
                {part.contentHash && mediaQuery.isError && (
                  <MenuItem onClick={() => setLocate("")}>{gt`Locate recording`}</MenuItem>
                )}
              </>
            )}
            {current && (
              <MenuItem onClick={() => setDetailsOpen(true)}>{gt`Recording details`}</MenuItem>
            )}
          </MenuPopup>
        </Menu>
        {current && (
          <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
            <SheetPopup>
              <SheetHeader>
                <SheetTitle>{gt`Recording details`}</SheetTitle>
              </SheetHeader>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 p-3 text-sm">
                <dt className="text-muted-foreground">{gt`Project`}</dt>
                <dd>{project.title}</dd>
                <dt className="text-muted-foreground">{gt`File`}</dt>
                <dd className="break-all">{fileName(part.source)}</dd>
                <dt className="text-muted-foreground">{gt`Engine`}</dt>
                <dd className="break-all">
                  {versionEngine(current) ??
                    `${current.job.settings.engine} · ${current.job.settings.model}`}
                </dd>
                <dt className="text-muted-foreground">{gt`Language`}</dt>
                <dd>
                  {current.job.settings.language === "auto"
                    ? gt`Auto-detect`
                    : speechLanguageLabel(current.job.settings.language, locale)}
                </dd>
                {current.created ? (
                  <>
                    <dt className="text-muted-foreground">{gt`Transcribed`}</dt>
                    <dd>{formatVersionTime.format(current.created)}</dd>
                  </>
                ) : null}
              </dl>
            </SheetPopup>
          </Sheet>
        )}
      </header>
      <div
        className={`flex min-h-0 flex-1 flex-col ${video && !theater ? "@[1200px]/recording:grid @[1200px]/recording:grid-cols-[minmax(0,58fr)_minmax(0,42fr)]" : ""}`}
      >
        <div
          className={`shrink-0 ${video ? "" : `mx-auto w-full max-w-3xl px-4 ${playable ? "pt-4" : ""}`}`}
        >
          {playable && mediaQuery.data && (
            <RecordingPlayer
              key={mediaQuery.data}
              knownDuration={
                part.duration ||
                duration ||
                partRevisions.find((revision) => revision.duration)?.duration
              }
              onMedia={(element) => {
                media.current = element;
              }}
              src={mediaQuery.data}
              video={video}
              onReady={(element) => {
                if (pendingTime.current !== undefined) {
                  element.currentTime = pendingTime.current;
                  setPlayingTime(element.currentTime);
                  pendingTime.current = undefined;
                }
                if (resumeAfterRefresh.current) {
                  resumeAfterRefresh.current = false;
                  void element.play().catch(() => undefined);
                }
              }}
              onStale={(wasPlaying) => {
                pendingTime.current = playingTime;
                resumeAfterRefresh.current = wasPlaying;
                mediaQuery.renew();
              }}
              time={playingTime}
              timeline={
                multipart && timelineDuration > 0
                  ? {
                      time: partOffset + playingTime,
                      duration: timelineDuration,
                      onSeek: seekTimeline,
                    }
                  : undefined
              }
              onTime={(time) => {
                setPlayingTime(time);
                if (clipEnd !== undefined && time >= clipEnd) {
                  media.current?.pause();
                  setClipEnd(undefined);
                }
              }}
              onEnded={() => {
                const next = parts.slice(partIndex + 1).find((entry) => entry.duration > 0);
                if (next) seekPart(next.id, 0, true);
              }}
              theater={theater}
              onTheater={() => setTheater(!theater)}
              caption={segments[playingIndex]?.text ?? ""}
              frontier={current && running(current.state.stage) ? segments.at(-1)?.end : undefined}
              markers={markers}
              actions={
                sessionNow &&
                !readOnly &&
                part.recordingId && (
                  <ScientTooltip content={gt`Mark this moment`}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`Mark this moment`}
                      disabled={pending}
                      onClick={() =>
                        void apply({
                          kind: "mark",
                          recordingId: part.recordingId,
                          time: Math.min(playingTime, part.duration || playingTime),
                        })
                      }
                    >
                      <BookmarkPlusIcon />
                    </Button>
                  </ScientTooltip>
                )
              }
            />
          )}
          {playable && mediaQuery.isError && (
            <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
              {gt`Could not open the recording`}
            </p>
          )}
          {locate !== undefined && (
            <form
              className="flex flex-wrap items-center gap-2 pt-2"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await apply({ kind: "locate", partId: part.id, source: locate.trim() }))
                  setLocate(undefined);
              }}
            >
              <div className="min-w-40 flex-1">
                <Input
                  autoFocus
                  aria-label={gt`Project-relative file path`}
                  placeholder={gt`Project-relative file path`}
                  value={locate}
                  onChange={(event) => setLocate(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setLocate(undefined);
                  }}
                />
              </div>
              <Button type="submit" size="sm" disabled={pending || !locate.trim()}>
                {gt`Locate recording`}
              </Button>
            </form>
          )}
          {multipart && (
            <ToggleGroup
              variant="segmented"
              className="mt-3 max-w-full overflow-x-auto"
              value={[part.id]}
              onValueChange={(value) => {
                if (value[0]) seekPart(value[0], 0);
              }}
            >
              {parts.map((entry, index) => (
                <Toggle key={entry.id} value={entry.id} title={fileName(entry.source)}>
                  {gt`Part ${{ number: index + 1 }}`}
                </Toggle>
              ))}
            </ToggleGroup>
          )}
          {!readOnly && (
            <div className="pt-3 empty:hidden">
              <TranscriptionStatus
                key={parts.map(({ source: partSource }) => partSource).join("\n")}
                project={project.workspaceRoot}
                parts={parts.map((entry) => ({
                  source: entry.source,
                  latest: revisions.find(({ job }) => job.source === entry.source),
                }))}
                queued={parts.some((entry) => queued?.has(entry.source))}
                sessionType={sessionNow?.type}
                onChange={started}
              />
            </div>
          )}
          {(error || speakersFailed) && (
            <p role="status" className="pt-2 text-sm text-muted-foreground">
              {error || gt`Could not find the speakers in this recording.`}
            </p>
          )}
        </div>
        <section
          className={`mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col px-4 ${video ? (theater ? "min-h-64" : "min-h-64 @[1200px]/recording:min-h-0") : "min-h-0"}`}
        >
          <div
            className={`flex min-h-12 flex-wrap items-center gap-2 ${video ? "py-2" : "pt-5 pb-2"}`}
          >
            {!citation && (
              <ToggleGroup
                variant="segmented"
                value={[tab]}
                onValueChange={(value) => {
                  const next = value[0];
                  if (next === "transcript" || next === "notes" || next === "material")
                    setTab(next);
                }}
              >
                <Toggle value="transcript">{gt`Transcript`}</Toggle>
                <Toggle value="notes">
                  {gt`Notes`}
                  {notes.data?.length ? (
                    <span className="text-muted-foreground tabular-nums">{notes.data.length}</span>
                  ) : null}
                </Toggle>
                {sessionNow && !readOnly && (
                  <Toggle value="material">
                    {gt`Material`}
                    {sessionNow.material.length ? (
                      <span className="text-muted-foreground tabular-nums">
                        {sessionNow.material.length}
                      </span>
                    ) : null}
                  </Toggle>
                )}
              </ToggleGroup>
            )}
            <div className="ms-auto flex min-w-0 items-center gap-1">
              {tab === "transcript" &&
                segments.length > 0 &&
                (showFind ? (
                  <InputGroup className="w-64 max-w-full">
                    <InputGroupAddon>
                      <SearchIcon />
                    </InputGroupAddon>
                    <InputGroupInput
                      ref={(element: HTMLInputElement | null) => {
                        findField.current = element;
                      }}
                      autoFocus
                      size="sm"
                      aria-label={gt`Find text`}
                      placeholder={gt`Find in transcript`}
                      value={find}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setFind(value);
                        setFindMatch(0);
                        const found = findHits(value)[0]?.row ?? -1;
                        if (found >= 0) {
                          setFollow(false);
                          void list.current?.scrollToIndex({ index: found, animated: false });
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") findNext(event.shiftKey ? -1 : 1);
                        if (event.key === "Escape") closeFind();
                      }}
                    />
                    <InputGroupAddon align="inline-end">
                      {find.trim() && (
                        <span role="status" className="text-xs tabular-nums text-muted-foreground">
                          {gt`${{ current: matches.length ? findMatch + 1 : 0 }}/${{ count: matches.length }}`}
                        </span>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={!matches.length}
                        aria-label={gt`Previous match`}
                        onClick={() => findNext(-1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={!matches.length}
                        aria-label={gt`Next match`}
                        onClick={() => findNext(1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={gt`Close find`}
                        onClick={closeFind}
                      >
                        <XIcon />
                      </Button>
                    </InputGroupAddon>
                  </InputGroup>
                ) : (
                  <ScientTooltip content={gt`Find in transcript`}>
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label={gt`Find in transcript`}
                      onClick={() => setShowFind(true)}
                    >
                      <SearchIcon />
                    </Button>
                  </ScientTooltip>
                ))}
              {tab === "transcript" && playable && segments.length > 0 && (
                <ScientTooltip content={gt`Keep the playing line in view`}>
                  <Button
                    variant={follow ? "secondary" : "ghost-muted"}
                    size="sm"
                    aria-pressed={follow}
                    onClick={() => setFollow(!follow)}
                  >
                    <LocateFixedIcon />
                    {gt`Follow`}
                  </Button>
                </ScientTooltip>
              )}
              {tab === "transcript" && !citation && completed.length > 1 && current && (
                <RecordingSelect
                  label={gt`Version`}
                  value={current.job.id}
                  onChange={(id) => {
                    setChosen({ partId: part.id, id });
                    if (sessionNow && !readOnly)
                      void apply({
                        kind: "select-revision",
                        partId: part.id,
                        ...(id === newestCompleted?.job.id ? {} : { revision: id }),
                      });
                  }}
                  display={gt`Version ${{
                    number: completed.length - Math.max(0, completed.indexOf(current)),
                  }}`}
                  options={completed.map((item, index) => ({
                    value: item.job.id,
                    label: [
                      gt`Version ${{ number: completed.length - index }}`,
                      item.created ? formatVersionTime.format(item.created) : undefined,
                      versionEngine(item),
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  }))}
                />
              )}
            </div>
          </div>
          {tab === "transcript" && transcript.isError && (
            <p role="status" className="text-sm text-muted-foreground">
              {gt`Could not load the transcript`}
            </p>
          )}
          {tab === "transcript" && (
            <div
              className="flex min-h-0 min-w-0 flex-1 flex-col"
              onWheel={() => setFollow(false)}
              onTouchMove={() => setFollow(false)}
            >
              {!segments.length && (current || citation) && !transcript.isError && (
                <p role="status" className="py-4 text-sm text-muted-foreground">
                  {transcript.data
                    ? gt`Transcript text will appear here.`
                    : gt`Loading transcript…`}
                </p>
              )}
              <LegendList
                ref={list}
                role="list"
                data-recording-focus
                tabIndex={0}
                aria-label={gt`Transcript`}
                className="min-h-0 flex-1"
                data={projection.paragraphs}
                extraData={{
                  reviewIndex,
                  reviewPending,
                  reviewError,
                  playingIndex,
                  find,
                  findMatch,
                  direction,
                  canName,
                  canRename,
                  pending,
                }}
                estimatedItemSize={52}
                recycleItems={false}
                keyExtractor={(paragraph) => segments[paragraph.start]!.id}
                renderItem={({ item: paragraph }) => {
                  const first = segments[paragraph.start]!;
                  const speakerKey = speakerKeys[paragraph.start];
                  const selectedDirection = projection.directions[paragraph.start] ?? "ltr";
                  return (
                    <div
                      role="listitem"
                      dir={selectedDirection}
                      className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-3 py-2.5"
                    >
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        className="mt-0.5 justify-self-start"
                        disabled={!playable}
                        aria-label={gt`Play from ${{ time: recordingTime(first.start) }}`}
                        onClick={() => seek(first.start, true)}
                      >
                        <span dir="ltr" className="tabular-nums">
                          {recordingTime(first.start)}
                        </span>
                      </Button>
                      <div className="text-start text-[15px] leading-relaxed [unicode-bidi:isolate]">
                        {paragraph.speaker && (
                          <SpeakerName
                            label={paragraph.speaker}
                            onRename={
                              (canName || canRename) && speakerKey
                                ? (name) => renameSpeaker(speakerKey, name)
                                : undefined
                            }
                            mergeTargets={
                              canRename && speakerKey && transcriptSpeakers.has(speakerKey)
                                ? speakerList.filter(({ key }) => key !== speakerKey)
                                : []
                            }
                            onMerge={(target) => {
                              if (speakerKey) void renameSpeaker(speakerKey, target);
                            }}
                          />
                        )}
                        {segments.slice(paragraph.start, paragraph.end).map((item, cueIndex) => {
                          const index = paragraph.start + cueIndex;
                          const text = projection.texts[index] ?? item.text;
                          const cueOffset = cueOffsets[index] ?? 0;
                          const markStart = currentHit
                            ? Math.max(0, currentHit.start - cueOffset)
                            : 0;
                          const markEnd = currentHit
                            ? Math.min(text.length, currentHit.end - cueOffset)
                            : 0;

                          const reviews = reviewItems.flatMap((entry, order) =>
                            entry.segmentId === item.id ? [{ entry, order }] : [],
                          );
                          const primary = reviews[0];
                          const offset = primary?.entry.before
                            ? text.indexOf(primary.entry.before)
                            : -1;
                          const playing = playingIndex === index;
                          const play = () => seek(item.start, true);
                          const renderReview = (
                            reviewItem: NonNullable<typeof primary>,
                            reviewText: string,
                          ) => (
                            <Popover
                              key={reviewItem.order}
                              open={reviewIndex === reviewItem.order}
                              onOpenChange={(open) =>
                                setReviewIndex(open ? reviewItem.order : undefined)
                              }
                            >
                              <PopoverTrigger
                                render={
                                  <button
                                    type="button"
                                    className="cursor-pointer rounded-sm underline decoration-dotted underline-offset-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                    aria-label={gt`Review ${{ text: reviewText }}`}
                                  />
                                }
                              >
                                {reviewText}
                              </PopoverTrigger>
                              <PopoverPopup dir={selectedDirection}>
                                <div className="max-w-72 space-y-2 p-3 text-sm">
                                  <p className="flex flex-wrap items-center gap-2">
                                    <bdi>{reviewItem.entry.before}</bdi>
                                    <span aria-hidden>
                                      {selectedDirection === "rtl" ? "←" : "→"}
                                    </span>
                                    <bdi>{reviewItem.entry.after}</bdi>
                                  </p>
                                  <p className="text-xs text-muted-foreground">
                                    {reviewItem.entry.reason}
                                  </p>
                                  <div className="flex flex-wrap gap-2">
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => {
                                        setClipEnd(item.end + 0.5);
                                        play();
                                      }}
                                    >
                                      {gt`▶ Replay`}
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="default"
                                      disabled={reviewPending}
                                      onClick={() => void review(true, reviewItem.order)}
                                    >
                                      {gt`Accept`}
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={reviewPending}
                                      onClick={() => void review(false, reviewItem.order)}
                                    >
                                      {gt`Keep original`}
                                    </Button>
                                  </div>
                                  {reviewError && (
                                    <p role="status">{gt`Could not save the review decision`}</p>
                                  )}
                                </div>
                              </PopoverPopup>
                            </Popover>
                          );
                          return (
                            <span key={item.id}>
                              {cueIndex > 0 && " "}
                              <span
                                className={`rounded ${playable ? "cursor-pointer" : ""} ${playing ? "bg-accent" : ""}`}
                                aria-current={playing || undefined}
                                onClick={(event) => {
                                  if (
                                    event.target instanceof HTMLElement &&
                                    event.currentTarget.contains(event.target) &&
                                    playable &&
                                    !event.target.closest("button") &&
                                    window.getSelection()?.isCollapsed !== false
                                  )
                                    play();
                                }}
                              >
                                {primary && offset >= 0 ? (
                                  <>
                                    {text.slice(0, offset)}
                                    {renderReview(primary, primary.entry.before)}
                                    {text.slice(offset + primary.entry.before.length)}
                                  </>
                                ) : markStart < markEnd ? (
                                  <>
                                    {text.slice(0, markStart)}
                                    <mark className="rounded bg-primary/20 text-foreground">
                                      {text.slice(markStart, markEnd)}
                                    </mark>
                                    {text.slice(markEnd)}
                                  </>
                                ) : (
                                  text
                                )}
                                {(offset >= 0 ? reviews.slice(1) : reviews).map((entry) => (
                                  <span
                                    key={entry.order}
                                    className="ms-2 text-xs text-muted-foreground"
                                  >
                                    {renderReview(entry, gt`Review wording`)}
                                  </span>
                                ))}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                }}
              />
            </div>
          )}
          {tab === "notes" && (
            <RecordingNotes
              project={project}
              session={citation ? undefined : notesSession}
              revision={citation ? undefined : completedId}
              notes={notes.data}
              failed={notes.isError}
              ready={askReady}
              readOnly={readOnly}
              onMade={() => setNotesMade((value) => value + 1)}
            />
          )}
          {tab === "material" && sessionNow && (
            <SessionMaterial
              project={project}
              session={sessionNow}
              moment={
                part.recordingId ? { recordingId: part.recordingId, time: playingTime } : undefined
              }
              pending={pending}
              onChange={(material) => apply({ kind: "set-material", material })}
              onSeek={(recordingId, time) => {
                const target = parts.find((entry) => entry.recordingId === recordingId);
                if (target) seekPart(target.id, time, true);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * A speaker's name over their words. Clicking it edits the name in place, for every line of theirs
 * in this recording; another speaker's name merges the two. Its menu merges without typing.
 */
function SpeakerName({
  label,
  onRename,
  mergeTargets,
  onMerge,
}: {
  label: string;
  onRename: ((name: string) => Promise<boolean>) | undefined;
  mergeTargets: readonly { key: string; label: string }[];
  onMerge: (key: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string>();
  const canceled = useRef(false);
  // After editing, focus returns to the name, not to the top of the page.
  const refocus = useRef(false);
  if (!onRename)
    return (
      <div className="text-xs font-medium text-muted-foreground">
        <bdi>{label}</bdi>
      </div>
    );
  if (draft === undefined)
    return (
      <div className="group/speaker flex items-center gap-0.5">
        <button
          ref={(element) => {
            if (element && refocus.current) {
              refocus.current = false;
              element.focus();
            }
          }}
          type="button"
          className="-mx-1 cursor-text rounded-sm px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          aria-label={gt`Rename ${{ speaker: label }}`}
          onClick={() => {
            canceled.current = false;
            setDraft(label);
          }}
        >
          <bdi>{label}</bdi>
        </button>
        {mergeTargets.length > 0 && (
          <Menu>
            <span className="opacity-0 group-hover/speaker:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Merge ${{ speaker: label }} into another speaker`}
                  />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
            </span>
            <MenuPopup align="start">
              <MenuGroup>
                <MenuGroupLabel>{gt`Merge into`}</MenuGroupLabel>
                {mergeTargets.map((target) => (
                  <MenuItem key={target.key} onClick={() => onMerge(target.key)}>
                    <bdi>{target.label}</bdi>
                  </MenuItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        )}
      </div>
    );
  return (
    <div>
      <input
        autoFocus
        dir="auto"
        maxLength={80}
        aria-label={gt`Speaker name`}
        value={draft}
        className="-mx-1 field-sizing-content min-w-16 rounded-sm border border-ring bg-transparent px-1 text-xs font-medium outline-none"
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={(event) => {
          const next = draft.trim();
          refocus.current = event.relatedTarget === null;
          setDraft(undefined);
          if (!canceled.current && next !== label) void onRename(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            canceled.current = true;
            event.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

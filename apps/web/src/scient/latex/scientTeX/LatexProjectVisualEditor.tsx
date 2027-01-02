import { useAtomValue } from "@effect/atom-react";
import { sameLatexProjectContext } from "../latexProjectContextMatch";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  applyDocumentSourcePatches,
  type DocumentSourceEditOutcome,
} from "@scientfactory/scient-document";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { warmVisualProcessing } from "./visualProcessing";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isLatexPreviewFile } from "~/components/files/filePreviewMode";
import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";
import { documentFailureReason } from "~/scient/markdownEditor/persistence/documentFailureReason";
import { onDocumentSaved } from "~/scient/markdownEditor/persistence/documentPublication";
import { useMarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/useMarkdownPersistenceLease";
import { projectEnvironment } from "~/state/projects";
import {
  LatexVisualEditor,
  type LatexVisualEditorProps,
  type LatexVisualOpenResult,
} from "./LatexVisualEditor";
import { ProjectOpening } from "../ProjectOpening";
import { projectSelectionRange } from "../latexProjectRanges";
import {
  planVisualProjectEdit,
  sameVisualIncludes,
  selectedVisualFileEdit,
  type VisualProjectFile,
  type PhysicalLatexSourceEdit,
  type VisualProjectDocument,
} from "../latexProjectVisual";
import {
  assembleLatexProject,
  latexProjectOwners,
  type VisualProject,
  type VisualProjectContext,
} from "../latexProjectContext";
import {
  markdownPersistenceRegistry,
  applyDocumentEditBatch,
  type DocumentLeaseEdit,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { latexReadFoundNothing } from "../prepareLatexDocument";
import { checkpointVisualDraft, confirmVisualDraft, type ProjectDraft } from "./visualDrafts";
import type { ProjectRecovery } from "./visualRecovery";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
} from "../latexSourceEditPlan";
import type { ResolveLatexSourceOwner } from "../latexSourceSelection";
import { projectVisualNavigation, type LatexSourceNavigation } from "../latexSourceNavigation";
import { toastManager } from "~/components/ui/toast";
import { beginScientUiOperation } from "~/scient/analytics/client";
import { createVisualEditAnalytics } from "../visualEditAnalytics";
import { msg, useGT } from "gt-react";
import { traceLive } from "@scientfactory/scientex/trace";
import { publishParagraph } from "../scientTeXPublication";
import { m } from "~/scient/bidi/englishInterfaceMessages";

interface FileState {
  data: VisualProjectFile | null;
  error: string | null;
  /** Nothing exists at this path; an include of it stays in place as source. */
  absent: boolean;
  /** The file's working source right now, or null while it cannot take an edit. */
  live: () => VisualProjectFile | null;
  /** Whether the file has unsaved work right now, read from its session, not from a render. */
  unsaved: () => boolean;
  /** The selected file can belong to an external session. Compare the lease
   * itself, since a render can recreate the handler for an unchanged file. */
  editLease: MarkdownPersistenceLease | null;
  flush: () => Promise<boolean>;
  persistence?: MarkdownPersistenceLease | undefined;
}
interface Props extends LatexVisualEditorProps {
  /** Bind an edit of the selected file and its companions in one transaction. */
  onProjectEdit?: (
    request: Parameters<LatexVisualEditorProps["onEdit"]>[0],
    companions: readonly DocumentLeaseEdit[],
  ) => LatexVisualEditOutcome;
  sourceNavigation?: LatexSourceNavigation | null | undefined;
  registerSaveProject?: (save: (() => Promise<boolean>) | null) => void;
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  rootRelativePath: string | null;
  rootResolutionMessage?: string | null | undefined;
  onRetryRootResolution?: (() => void) | undefined;
  rootResolutionPending?: boolean | undefined;
  /** The open file is unsaved, saving, or waiting on a conflict or a failed save. */
  selectedPending: boolean;
  fileTruncated: boolean;
  fileReadOnly?: boolean | undefined;
  onOpenFileSource: (path: string, line?: number) => void;
  /** A save of one of the document's included files reached the disk. */
  onSaved: () => void;
  onProjectStateChange: (state: {
    pending: boolean;
    error: string | null;
    sourceKey?: string;
  }) => void;
}

/** Paths whose files exist but could not be read, as their sessions last reported. */
function unreadablePaths(states: ReadonlyMap<string, FileState>): ReadonlySet<string> {
  const result = new Set<string>();
  for (const [path, state] of states)
    if (state.error && !state.absent && !state.data) result.add(path);
  return result;
}

/** Paths whose files are known not to exist, as their sessions last reported. */
function absentPaths(states: ReadonlyMap<string, FileState>): ReadonlySet<string> {
  const result = new Set<string>();
  for (const [path, state] of states) if (state.absent && !state.data) result.add(path);
  return result;
}

function projectRevision(paths: readonly string[], files: ReadonlyMap<string, VisualProjectFile>) {
  return JSON.stringify(paths.map((path) => [path, files.get(path)?.revision]));
}

const notLive = () => null;
const nothingUnsaved = () => false;
const refuseEdit = (): DocumentSourceEditOutcome => ({ accepted: false, reason: "unavailable" });
function applyOwnedEdit(
  lease: MarkdownPersistenceLease | null,
  edit: PhysicalLatexSourceEdit,
): DocumentSourceEditOutcome {
  if (!lease || lease.documentId !== edit.documentId) return refuseEdit();
  const current = lease.getSnapshot();
  if (current.editingBlocked) return refuseEdit();
  return lease.applyEdit(edit);
}
const nothingToFlush = () => Promise.resolve(true);

/**
 * The files the editor composes. The open file's text is read from its session,
 * outside React, so the surface's editor snapshot stands for its version.
 */
function projectFiles(
  states: ReadonlyMap<string, FileState>,
  relativePath: string,
  source: string,
  fileRevision: string,
  fileTruncated: boolean,
  documentPersistence: Props["documentPersistence"],
  _sourceSnapshotId: string,
) {
  const result = new Map<string, VisualProjectFile>();
  for (const [path, state] of states) if (state.data) result.set(path, state.data);
  // The active source buffer is already optimistic and should never wait for a query round trip.
  const selected = documentPersistence?.find((lease) => lease.target.relativePath === relativePath);
  const selectedSource = selected?.getSnapshot();
  result.set(relativePath, {
    contents: selectedSource?.draftSource ?? source,
    revision: selectedSource?.baselineRevision ?? fileRevision,
    truncated: selectedSource ? false : fileTruncated,
    ...(selected && selectedSource
      ? {
          owner: {
            documentId: selected.documentId,
            editVersion: selectedSource.editVersion,
          },
        }
      : {}),
  });
  return result;
}

/** The projection an editor snapshot was made for, or that an accepted edit produced. */
interface EditorProjection {
  readonly fragment: boolean;
  readonly root: string | null;
  readonly document: VisualProjectDocument | null;
  readonly files: ReadonlyMap<string, VisualProjectFile>;
  /** The open file's text, which the snapshot holds while no document is assembled. */
  readonly source: string;
  readonly editorSnapshot: LatexEditorSourceSnapshot;
  /** The declarations read for the document, and the paths known not to be there. */
  readonly context: VisualProjectContext | null;
  readonly absent: ReadonlySet<string>;
  readonly unreadable: ReadonlySet<string>;
}

/** The projection whose document and context were assembled from exactly these files. */
function sameAssembly(
  previous: EditorProjection | null,
  root: string | null,
  fragment: boolean,
  files: ReadonlyMap<string, VisualProjectFile>,
  absent: ReadonlySet<string>,
  unreadable: ReadonlySet<string>,
): previous is EditorProjection & { readonly document: VisualProjectDocument } {
  if (!previous?.document || !previous.context || previous.root !== root) return false;
  if (previous.fragment !== fragment) return false;
  if (previous.files.size !== files.size || previous.absent.size !== absent.size) return false;
  if (previous.unreadable.size !== unreadable.size) return false;
  for (const path of absent) if (!previous.absent.has(path)) return false;
  for (const path of unreadable) if (!previous.unreadable.has(path)) return false;
  for (const [path, file] of files) {
    const before = previous.files.get(path);
    if (before?.contents !== file.contents || before.truncated !== file.truncated) return false;
  }
  return true;
}

/** Whether the editor's snapshot still describes this projection, so its identity is kept. */
function keepsEditorSnapshot(
  previous: EditorProjection | null,
  root: string | null,
  document: VisualProjectDocument | null,
  files: ReadonlyMap<string, VisualProjectFile>,
  source: string,
): previous is EditorProjection {
  if (!previous) return false;
  if (document === null)
    return previous.document === null && previous.root === root && previous.source === source;
  return (
    root?.split("/").slice(0, -1).join("/") === previous.root?.split("/").slice(0, -1).join("/") &&
    previous.document?.source === document?.source &&
    (previous.root ? previous.files.get(previous.root)?.contents : undefined) ===
      (root ? files.get(root)?.contents : undefined) &&
    document.paths.length === previous.document?.paths.length &&
    document.paths.every((path, index) => {
      const beforePath = previous.document!.paths[index]!;
      const before = previous.files.get(beforePath);
      const after = files.get(path);
      return (
        // Only the same physical owner may change its diagnostic filename.
        (path === beforePath ||
          (before?.owner !== undefined &&
            after?.owner !== undefined &&
            path.split("/").slice(0, -1).join("/") ===
              beforePath.split("/").slice(0, -1).join("/"))) &&
        before?.contents === after?.contents &&
        before?.truncated === after?.truncated &&
        before?.owner?.documentId === after?.owner?.documentId &&
        before?.owner?.editVersion === after?.owner?.editVersion
      );
    })
  );
}

/**
 * Reuse one document session per file so multiple views never become competing savers. The surface
 * owns its open file; non-LaTeX inputs are displayed read-only here and saved by their generic
 * editor.
 */
function ProjectFileSession(props: {
  owner: Props;
  path: string;
  /** Read only for its declarations: never given a session, never written. */
  declarationsOnly: boolean;
  update: (path: string, file: FileState) => void;
  pending: (path: string, value: boolean) => void;
  failure: (path: string, message: string | null) => void;
  reported: (path: string, value: boolean) => void;
  detach: (path: string) => void;
}) {
  const gt = useGT();
  const { owner, path } = props;
  const { environmentId, cwd } = owner;
  const selected = path === owner.relativePath;
  const query = useProjectFileQuery(environmentId, cwd, path, !selected);
  const ownsSession = !selected && !props.declarationsOnly && isLatexPreviewFile(path);
  // A clean file deleted on disk gives up its session; created again, it gets a new one.
  const [released, setReleased] = useState(false);
  const target = ownsSession && !released ? { environmentId, cwd, relativePath: path } : null;
  const { lease, snapshot, admissionError, retryAdmission } = useMarkdownPersistenceLease({
    target,
    authoritativeSnapshot: query.authoritativeData,
  });
  const sourceLease = selected
    ? (owner.documentPersistence?.find((item) => item.target.relativePath === path) ?? null)
    : lease;
  // Until a session watches the file, a change to it is the only news that a
  // missing or unreadable file may now be there.
  const changes = useAtomValue(
    projectEnvironment.fileChanges({ environmentId, input: { cwd, relativePath: path } }),
  );
  const change = Option.getOrNull(AsyncResult.value(changes));
  const refresh = query.refresh;
  const sessionOpen = lease !== null;
  const seenChange = useRef(change);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the file over the environment connection when the change watcher fires while no session owns it
  useEffect(() => {
    if (change === seenChange.current) return;
    seenChange.current = change;
    if (selected || sessionOpen) return;
    refresh();
    if (ownsSession) retryAdmission();
  }, [change, selected, sessionOpen, ownsSession, refresh, retryAdmission]);

  const disk = query.authoritativeData;
  // Not there, with no unsaved text of a session's own: an include of it stays in place.
  const gone =
    !selected &&
    (query.isMissing === true ||
      latexReadFoundNothing(query.readError, { cwd, relativePath: path })) &&
    (snapshot === null || (!snapshot.pending && snapshot.draftSource === snapshot.baselineSource));
  // Too large, read-only, or not a LaTeX file: never written from here, and
  // shown as it is on disk. Text another editor has not saved yet is not part
  // of what this document compiles from or keeps a recovery copy of.
  const sessionless =
    !selected &&
    (target !== null ? disk !== null && (disk.truncated || disk.readOnly === true) : true);
  const selectedSource = selected ? sourceLease?.getSnapshot() : undefined;
  const file: VisualProjectFile | null = selected
    ? {
        contents: selectedSource?.draftSource ?? owner.source,
        revision: selectedSource?.baselineRevision ?? owner.fileRevision,
        truncated: selectedSource ? false : owner.fileTruncated,
        ...(sourceLease && selectedSource
          ? {
              owner: {
                documentId: sourceLease.documentId,
                editVersion: selectedSource.editVersion,
              },
            }
          : {}),
      }
    : snapshot && lease && !gone
      ? {
          contents: snapshot.draftSource,
          revision: snapshot.baselineRevision,
          truncated: false,
          owner: { documentId: lease.documentId, editVersion: snapshot.editVersion },
        }
      : sessionless
        ? disk
        : null;
  const error = selected
    ? null
    : lease
      ? null
      : admissionError !== null
        ? (documentFailureReason(admissionError) ??
          (admissionError instanceof Error
            ? admissionError.message
            : gt`Could not open ${{ path }}.`))
        : query.error;

  // A session's own draft of a deleted file still counts as its text. A file the system says
  // is not there, such as one of the TeX distribution's own, keeps its include in place; other
  // read failures stay errors, for an include and for a package alike.
  const absent = gone;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release a clean deleted file's persistence session asynchronously outside render
  useEffect(() => {
    if (!ownsSession || released === gone) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setReleased(gone);
    });
    return () => {
      cancelled = true;
    };
  }, [ownsSession, released, gone]);
  const { pending, failure, reported, update } = props;
  const isPending = snapshot?.pending ?? false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this file pending state into the parent registry until unmount
  useEffect(() => {
    pending(path, isPending);
    return () => pending(path, false);
  }, [path, isPending, pending]);
  const needsAttention =
    snapshot !== null && !gone && (snapshot.conflict !== null || snapshot.error !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this file save-failure state into the parent registry when attention changes
  useEffect(() => {
    failure(
      path,
      needsAttention
        ? m(msg`Could not save ${{ path }}. Open its Source view to resolve the save.`)
        : null,
    );
  }, [path, needsAttention, failure]);
  const saved = useEffectEvent((source: string) => {
    confirmVisualDraft(`${environmentId}\0${cwd}\0${path}`, source);
    owner.onSaved();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the lease document-saved notifications until the lease changes
  useEffect(
    () => (lease === null ? undefined : onDocumentSaved(lease, ({ source }) => saved(source))),
    [lease],
  );
  // A file counts as observed once its saving state is known: the open file's
  // comes from the surface, a session's from its snapshot, and a file that
  // cannot be written has none.
  const observed = selected || lease !== null || (sessionless && disk !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this file observed state into the parent registry until unmount
  useEffect(() => {
    if (!observed) return;
    reported(path, true);
    return () => reported(path, false);
  }, [path, observed, reported]);

  const live =
    sourceLease === null
      ? notLive
      : () => {
          const current = sourceLease.getSnapshot();
          return current.editingBlocked
            ? null
            : {
                contents: current.draftSource,
                revision: current.baselineRevision,
                truncated: false,
                owner: { documentId: sourceLease.documentId, editVersion: current.editVersion },
              };
        };
  const unsaved = lease === null ? nothingUnsaved : () => lease.getSnapshot().pending;
  const flush = lease?.flushNow ?? nothingToFlush;
  const contents = file?.contents,
    revision = file?.revision,
    truncated = file?.truncated;
  const ownerId = file?.owner?.documentId;
  const ownerVersion = file?.owner?.editVersion;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this file state into the parent file-state registry when its data changes
  useEffect(() => {
    update(path, {
      data:
        contents === undefined || revision === undefined
          ? null
          : {
              contents,
              revision,
              truncated: truncated === true,
              ...(ownerId === undefined || ownerVersion === undefined
                ? {}
                : { owner: { documentId: ownerId, editVersion: ownerVersion } }),
            },
      error,
      absent,
      live,
      unsaved,
      editLease: sourceLease,
      flush,
      persistence: lease ?? undefined,
    });
  }, [
    path,
    contents,
    revision,
    truncated,
    ownerId,
    ownerVersion,
    error,
    absent,
    live,
    unsaved,
    sourceLease,
    flush,
    lease,
    update,
  ]);
  // The project keeps a removed file's last text. It must not keep its session.
  const detach = props.detach;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- detaches this file session from the registry on unmount
  useEffect(() => () => detach(path), [path, detach]);
  return null;
}

/** One editor for the compiled root, with revision-checked sessions for its source files. */
export function LatexProjectVisualEditor(props: Props) {
  const analytics = useRef<ReturnType<typeof createVisualEditAnalytics> | null>(null);
  const environmentId = props.environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the visual-edit analytics observer resource until unmount
  useEffect(() => {
    const observer = createVisualEditAnalytics(() =>
      beginScientUiOperation(environmentId, "latex-visual-edit"),
    );
    analytics.current = observer;
    return () => {
      analytics.current = null;
      observer.dispose();
    };
  }, [environmentId]);
  // Start module loading while the root and local declarations resolve.
  // No manuscript bytes or editing authority pass to the worker here.
  const warmProjection = props.stableOpening && !props.fileTruncated && props.source.length >= 4096;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- start local worker resources for the opening document
  useEffect(() => {
    if (warmProjection) warmVisualProcessing();
  }, [warmProjection]);
  const [states, setStates] = useState(new Map<string, FileState>());
  const [pendingPaths, setPendingPaths] = useState(new Set<string>());
  // Files an insertion is about to include. Read first, so the edit that adds
  // the include assembles with their text instead of as a missing file.
  const [includePaths, setIncludePaths] = useState<ReadonlySet<string>>(new Set());
  const includeWaiters = useRef(new Map<string, Array<(loaded: boolean) => void>>());
  const [saveErrors, setSaveErrors] = useState(new Map<string, string>());
  const [editError, setEditError] = useState<string | null>(null);
  const update = (path: string, file: FileState) => {
    setStates((previous) => {
      const current = previous.get(path);
      if (
        current?.data?.contents === file.data?.contents &&
        current?.data?.revision === file.data?.revision &&
        current?.data?.truncated === file.data?.truncated &&
        current?.data?.owner?.documentId === file.data?.owner?.documentId &&
        current?.data?.owner?.editVersion === file.data?.owner?.editVersion &&
        current?.error === file.error &&
        current?.absent === file.absent &&
        current?.editLease === file.editLease &&
        current.persistence === file.persistence
      )
        return previous;
      return new Map(previous).set(path, file);
    });
  };
  // Children unregister in effect cleanup. Keep those registrations alive
  // across parent renders even without React Compiler memoization.
  const detach = useStableCallback((path: string) =>
    setStates((previous) => {
      const current = previous.get(path);
      if (!current) return previous;
      return new Map(previous).set(path, {
        ...current,
        live: notLive,
        unsaved: nothingUnsaved,
        editLease: null,
        flush: nothingToFlush,
        persistence: undefined,
      });
    }),
  );
  const pending = useStableCallback((path: string, value: boolean) =>
    setPendingPaths((previous) => {
      if (previous.has(path) === value) return previous;
      const next = new Set(previous);
      if (value) next.add(path);
      else next.delete(path);
      return next;
    }),
  );
  // Files whose session has reported its saver's state since it mounted. Data
  // kept from an earlier session of a file does not count.
  const [reportedPaths, setReportedPaths] = useState(new Set<string>());
  const reported = useStableCallback((path: string, value: boolean) =>
    setReportedPaths((previous) => {
      if (previous.has(path) === value) return previous;
      const next = new Set(previous);
      if (value) next.add(path);
      else next.delete(path);
      return next;
    }),
  );
  const failure = (path: string, message: string | null) =>
    setSaveErrors((previous) => {
      if ((previous.get(path) ?? null) === message) return previous;
      const next = new Map(previous);
      if (message) next.set(path, message);
      else next.delete(path);
      return next;
    });
  const files = projectFiles(
    states,
    props.relativePath,
    props.source,
    props.fileRevision,
    props.fileTruncated,
    props.documentPersistence,
    props.sourceSnapshot.id,
  );
  // With no document found to include this file, it opens alone, as a fragment.
  const alone =
    props.rootRelativePath === null && !props.rootResolutionPending && !props.onRetryRootResolution;
  const absent = absentPaths(states);
  // A chapter that is there but cannot be read stays in place; the rest of the document opens.
  const unreadable = unreadablePaths(states);
  const [editorProjection, setEditorProjection] = useState<EditorProjection | null>(null);
  /** The document at `path`; an accepted edit has already assembled the files it leaves. */
  const projectAt = (path: string, fragment: boolean): VisualProject =>
    sameAssembly(editorProjection, path, fragment, files, absent, unreadable)
      ? { document: editorProjection.document, context: editorProjection.context! }
      : assembleLatexProject(path, files, { absent, unreadable, fragment });
  const chosenRoot = props.rootRelativePath ?? (alone ? props.relativePath : null);
  const chosen = chosenRoot === null ? null : projectAt(chosenRoot, alone);
  // A document whose assembly never shows the open file: the file opens alone instead.
  const unreached =
    chosen !== null &&
    chosenRoot !== props.relativePath &&
    chosen.document.missing.length === 0 &&
    chosen.context.missing.length === 0 &&
    !chosen.document.spans.some((span) => span.path === props.relativePath);
  const fragment = alone || unreached;
  const root = unreached ? props.relativePath : chosenRoot;
  const project = unreached ? projectAt(props.relativePath, true) : chosen;
  const document = project?.document ?? null;
  // Declarations other files make for this document, read and never written.
  const context = project?.context ?? null;
  const owners = project && root ? latexProjectOwners(root, project) : new Set<string>();
  const setupSource = context === null ? null : context.setupSource;
  // Watched while the document loads them, found or not, so a file created later is read.
  const declarationPaths =
    context === null ? [] : [...context.paths, ...context.missing, ...context.absent];
  const declarationsPending = context !== null && context.missing.length > 0;
  const paths = document?.paths ?? [];
  const primary = root === props.relativePath ? files.get(root) : undefined;
  // Never infer file history from equal rendered text or a linked appearance.
  const occurrences = new Map<string, Set<number>>();
  for (const span of document?.spans ?? []) {
    if (span.path === null) continue;
    const seen = occurrences.get(span.path) ?? new Set<number>();
    seen.add(span.occurrence);
    occurrences.set(span.path, seen);
  }
  const repeatedPath = paths.some((path) => (occurrences.get(path)?.size ?? 0) > 1);
  const historyFiles =
    props.sourceSession && document && !repeatedPath
      ? paths.flatMap((path) => {
          const file = files.get(path);
          if (!file?.owner || file.truncated || occurrences.get(path)?.size !== 1) return [];
          return [{ path, ...file.owner, contents: file.contents }];
        })
      : [];
  const sourceOwner =
    props.sourceSession &&
    primary?.owner &&
    !primary.truncated &&
    document &&
    paths.length === historyFiles.length &&
    !document.incomplete &&
    !document.errors.length &&
    !document.missing.length &&
    !document.absent.length &&
    !context?.paths.length &&
    !declarationsPending &&
    primary.contents === props.source &&
    historyFiles.some((file) => file.path === root)
      ? { ...primary.owner, path: props.relativePath, files: historyFiles }
      : undefined;
  const readError =
    paths
      .map((path) => states.get(path))
      .map((state) => (state?.absent || !state?.data ? null : state.error))
      .find(Boolean) ?? null;
  const saveError = saveErrors.values().next().value ?? null;
  const error = saveError ?? readError ?? document?.errors[0] ?? null;
  const isPending = pendingPaths.size > 0 || props.selectedPending;
  const sourceKey = JSON.stringify(
    paths.map((path) => {
      const file = states.get(path)?.data;
      return [path, file?.revision, file?.owner?.documentId, file?.owner?.editVersion];
    }),
  );
  const stateChanged = props.onProjectStateChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports project pending/error state to the parent through its imperative callback
  useEffect(() => {
    stateChanged({ pending: isPending, error: saveError, sourceKey });
  }, [stateChanged, isPending, saveError, sourceKey]);
  const draftKey = `${props.environmentId}\0${props.cwd}\0project-visual:${root ?? props.relativePath}`;
  const fileRevision = projectRevision(paths, files);
  const fileLease = (path: string, sessions: ReadonlyMap<string, FileState>) =>
    path === props.relativePath
      ? props.documentPersistence?.find((item) => item.target.relativePath === path)
      : sessions.get(path)?.persistence;
  const saversReady = paths.every((path) => reportedPaths.has(path));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- confirms the visual draft in the recovery registry once all savers are idle
  useEffect(() => {
    // Idle has to be an observed state, not the flags a component starts with.
    // Each session is also asked now: an edit accepted in this very update is
    // in its session before any render reports it as pending.
    if (
      document &&
      saversReady &&
      !isPending &&
      !error &&
      !document.missing.length &&
      !paths.some((path) => states.get(path)?.unsaved())
    )
      confirmVisualDraft(
        draftKey,
        document.source,
        (path, source) => {
          if (!paths.includes(path)) return false;
          const lease = fileLease(path, states);
          const saved = lease?.getSnapshot();
          return !!saved && !saved.pending && saved.baselineSource === source;
        },
        paths,
      );
  }, [document, draftKey, saversReady, isPending, error, paths, states, fileLease]);
  const snapshot = useRef<{
    root: string | null;
    document: VisualProjectDocument | null;
    /** The files a save made for this document may write. */
    owners: ReadonlySet<string>;
    files: ReadonlyMap<string, VisualProjectFile>;
    states: ReadonlyMap<string, FileState>;
    selectedSnapshot: LatexEditorSourceSnapshot;
    editorSnapshot: LatexEditorSourceSnapshot;
  } | null>(null);
  const registerSaveProject = props.registerSaveProject;
  // Read the accepted snapshot at save time. A file kept for context or a
  // removed include must never be saved by this document's shortcut.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the save command with the enclosing file panel.
  useLayoutEffect(() => {
    if (!registerSaveProject) return;
    registerSaveProject(async () => {
      const current = snapshot.current;
      if (!current?.document) return true;
      const results = await Promise.all(
        [...current.states]
          .filter(
            ([path, file]) =>
              path !== props.relativePath && current.owners.has(path) && file.unsaved(),
          )
          .map(([, file]) => file.flush()),
      );
      return results.every(Boolean);
    });
    return () => registerSaveProject(null);
  }, [registerSaveProject, props.relativePath]);
  const acceptedEdit = useRef<{
    snapshotId: string;
    source: string;
    paths: readonly string[];
    files: ReadonlyMap<string, VisualProjectFile>;
  } | null>(null);
  // Kept while the projection is unchanged; an accepted edit records its own.
  const keepsSnapshot = keepsEditorSnapshot(editorProjection, root, document, files, props.source);
  // A changed declaration file changes the projection without changing the document.
  const keepsSetup =
    setupSource === null ||
    (editorProjection !== null &&
      sameLatexProjectContext(editorProjection, { document, context, files }));
  const editorSnapshot =
    keepsSnapshot && keepsSetup
      ? editorProjection.editorSnapshot
      : createLatexEditorSourceSnapshot(
          document?.source ?? props.source,
          root ? files.get(root)?.contents : undefined,
          setupSource ?? document?.source ?? props.source,
        );
  const needsProjectionSync =
    !keepsSnapshot || !keepsSetup || editorProjection.fragment !== fragment;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cache the current project snapshot after commit to preserve referential identity across renders
  useLayoutEffect(() => {
    if (!needsProjectionSync) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled)
        setEditorProjection({
          root,
          fragment,
          document,
          files,
          source: props.source,
          editorSnapshot,
          context,
          absent,
          unreadable,
        });
    });
    return () => {
      cancelled = true;
    };
  }, [
    needsProjectionSync,
    root,
    fragment,
    document,
    files,
    props.source,
    editorSnapshot,
    context,
    absent,
    unreadable,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a snapshot ref of the projection for echo suppression across commits
  useLayoutEffect(() => {
    const previous = snapshot.current;
    const selected = files.get(props.relativePath);
    // A parent render may still echo pre-edit props after synchronous acceptance.
    // Keep only the already accepted binding for this exact working owner/version.
    let selectedSnapshot = props.sourceSnapshot;
    if (
      selected?.owner &&
      props.sourceSnapshot.source !== selected.contents &&
      previous?.selectedSnapshot.source === selected.contents
    )
      for (const file of previous.files.values())
        if (
          file.owner?.documentId === selected.owner.documentId &&
          file.owner.editVersion === selected.owner.editVersion &&
          file.contents === selected.contents
        ) {
          selectedSnapshot = previous.selectedSnapshot;
          break;
        }
    snapshot.current = {
      root,
      document,
      owners,
      files,
      states,
      selectedSnapshot,
      editorSnapshot,
    };
  }, [
    root,
    document,
    owners,
    files,
    states,
    props.relativePath,
    props.sourceSnapshot,
    editorSnapshot,
    snapshot,
  ]);
  const projectRecovery: ProjectRecovery = {
    paths,
    checkpoint: ({ id, source }) => {
      // A new include can change the file list before the React echo.
      // Stamp both encodings with the accepted graph, even if a lease
      // cannot be verified and only the assembled source is available.
      const current = snapshot.current;
      if (!current?.document || current.editorSnapshot.id !== id)
        return checkpointVisualDraft(draftKey, source, fileRevision);
      const paths = current.document.paths;
      const revision = projectRevision(paths, current.files);
      const before = acceptedEdit.current;
      const previous =
        before?.snapshotId === id
          ? {
              source: before.source,
              projectPaths: before.paths,
              matchesProject: (draft: ProjectDraft) =>
                draft.files.every(
                  (file) =>
                    before.paths.includes(file.path) &&
                    before.files.get(file.path)?.contents === file.source,
                ),
              retainsFile: (path: string) => paths.includes(path),
            }
          : undefined;
      if (paths.length < 2)
        return checkpointVisualDraft(draftKey, source, revision, undefined, previous);
      const changed: ProjectDraft["files"][number][] = [];
      for (const path of paths) {
        const file = current.files.get(path);
        if (!file?.owner) continue;
        const lease = fileLease(path, current.states);
        const live = lease?.getSnapshot();
        if (
          !live ||
          lease?.documentId !== file.owner.documentId ||
          live.editVersion !== file.owner.editVersion ||
          live.draftSource !== file.contents
        )
          return checkpointVisualDraft(draftKey, source, revision, undefined, previous);
        if (live.pending || live.baselineSource !== file.contents)
          changed.push({ path, source: file.contents, baseRevision: live.baselineRevision });
      }
      const [first, ...others] = changed;
      return checkpointVisualDraft(
        draftKey,
        source,
        revision,
        first ? [first, ...others] : undefined,
        previous,
      );
    },
    matches: (draft) =>
      draft.files.every(
        (file) => paths.includes(file.path) && files.get(file.path)?.contents === file.source,
      ),
    compare: (draft) => {
      // Only reconstruct the old projection over unchanged neighbours. A
      // changed graph still offers the original physical text for copying.
      if (!root || paths.length < 2 || draft.baseRevision !== fileRevision) return null;
      const restored = new Map(files);
      // A sibling may already have a different live draft over that same revision.
      const changed = new Set(draft.files.map((file) => file.path));
      for (const path of paths) {
        const file = files.get(path);
        if (
          file?.owner &&
          !changed.has(path) &&
          fileLease(path, states)?.getSnapshot().baselineSource !== file.contents
        )
          return null;
      }
      for (const file of draft.files) {
        const current = files.get(file.path);
        if (!current || !paths.includes(file.path)) return null;
        restored.set(file.path, { ...current, contents: file.source });
      }
      const recovered = assembleLatexProject(root, restored, {
        absent,
        unreadable,
        fragment,
      }).document;
      if (
        recovered.errors.length ||
        recovered.missing.length ||
        recovered.source === document?.source ||
        !draft.files.every((file) => recovered.spans.some((span) => span.path === file.path))
      )
        return null;
      return recovered.source;
    },
  };
  const visualNavigation =
    document && props.sourceNavigation
      ? projectVisualNavigation({ document, files, editorSnapshot }, props.sourceNavigation)
      : null;
  const warnedNavigation = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts an imperative warning toast when a source-navigation request cannot be located
  useEffect(() => {
    const request = props.sourceNavigation;
    if (!document || !request || visualNavigation || warnedNavigation.current === request.requestId)
      return;
    if (document.missing.length > 0 || !files.has(request.path)) return;
    warnedNavigation.current = request.requestId;
    toastManager.add({
      type: "warning",
      title: m(msg("Could not locate this source in Visual")),
      description:
        files.get(request.path)?.contents !== request.source
          ? m(msg("The draft has changed. Double-click the source again."))
          : m(msg("This source line has no unique match in Visual.")),
    });
  }, [document, files, props.sourceNavigation, visualNavigation, warnedNavigation]);
  const resolveSourceOwner: ResolveLatexSourceOwner = (source, from, to) => {
    const current = snapshot.current;
    if (!root || current?.root !== root || current.document?.source !== source) return null;
    const project = {
      document: current.document,
      files: current.files,
      editorSnapshot: current.editorSnapshot,
    };
    const mapped = projectSelectionRange(project, editorSnapshot.id, { from, to });
    if (!mapped) return null;
    const { path } = mapped.physical;
    const file = current.files.get(path)!;
    const lease =
      path === props.relativePath
        ? props.documentPersistence?.find((item) => item.target.relativePath === path)
        : current.states.get(path)?.persistence;
    const state = lease?.getSnapshot();
    if (state && state.draftSource !== file.contents) return null;
    return {
      path,
      rootRelativePath: root,
      source: file.contents,
      baselineSource: state?.baselineSource ?? file.contents,
      from: mapped.physical.from,
      to: mapped.physical.to,
    };
  };
  const onEdit: LatexVisualEditorProps["onEdit"] = (request) => {
    const refuse = (reason: string): LatexVisualEditOutcome => {
      if (!request.quiet) {
        analytics.current?.refused();
        setEditError(reason);
      }
      return { accepted: false, reason };
    };
    const current = snapshot.current;
    if (
      props.disabled ||
      !root ||
      !current?.document ||
      current.root !== root ||
      current.document.errors.length ||
      current.document.missing.length ||
      request.snapshot.id !== current.editorSnapshot.id ||
      request.snapshot.source !== current.editorSnapshot.source ||
      request.snapshot.setupSource !== current.editorSnapshot.setupSource ||
      request.snapshot.rootSource !== current.editorSnapshot.rootSource
    )
      return refuse(m(msg("The source context changed while this edit was being prepared.")));
    for (const path of current.document.paths) {
      const file = current.files.get(path);
      if (!file?.owner) continue;
      const live = current.states.get(path)?.live();
      if (
        !live ||
        live.contents !== file.contents ||
        live.owner?.documentId !== file.owner.documentId ||
        live.owner.editVersion !== file.owner.editVersion
      )
        return refuse(m(msg("The source changed while this edit was being prepared.")));
    }
    const plan = planVisualProjectEdit(
      current.document,
      request.edit,
      current.files,
      root,
      request.expectedTarget,
    );
    if (plan.error) return refuse(plan.error);
    if (request.expectedTarget) traceLive("range-planned", []);
    if (!plan.edits.size) {
      setEditError(null);
      return {
        accepted: true,
        snapshot: current.editorSnapshot,
        inverseEdit: { source: current.document.source, patches: [], physical: [] },
      };
    }
    const nextFiles = new Map(current.files);
    const nextStates = new Map(current.states);
    const inverses: NonNullable<typeof request.edit.physical>[number][] = [];
    let selectedSnapshot = current.selectedSnapshot;
    const batch = plan.edits.size > 1;
    if (batch || request.edit.projectSelection || request.acceptsProjection) {
      // An explicit selection can leave one of its owners unchanged. Check
      // the resulting include tree even if only one file needs a write.
      const companions: DocumentLeaseEdit[] = [];
      const predicted = new Map(current.files);
      for (const [path, edit] of plan.edits) {
        const lease = current.states.get(path)?.editLease;
        const file = current.files.get(path);
        if (
          !file ||
          !lease ||
          lease.target.relativePath !== path ||
          lease.documentId !== edit.documentId ||
          lease.getSnapshot().editVersion !== edit.basedOnVersion
        )
          return refuse(m(msg("The source changed while this edit was being prepared.")));
        predicted.set(path, {
          ...file,
          contents: applyDocumentSourcePatches(file.contents, edit.patches),
        });
        if (path !== props.relativePath) companions.push({ lease, edit });
      }
      // Undo must still be able to reach every edited file afterwards.
      const { document: after, context } = assembleLatexProject(root, predicted, {
        absent: absentPaths(current.states),
        unreadable: unreadablePaths(current.states),
        fragment,
      });
      if (
        after.errors.length ||
        after.missing.length ||
        after.incomplete ||
        (request.edit.projectSelection && !sameVisualIncludes(current.document, after)) ||
        [...plan.edits.keys()].some((path) => !after.paths.includes(path))
      )
        return refuse(m(msg("The edit would make an included file unavailable for undo.")));
      if (
        request.acceptsProjection &&
        !request.acceptsProjection(after.source, context.setupSource)
      )
        return refuse(m(msg("Place the cursor in ordinary text to insert this item.")));
      const selected = plan.edits.get(props.relativePath);
      if (batch && selected) {
        if (!props.onProjectEdit)
          return refuse(m(msg("These files cannot be edited together right now.")));
        const outcome = props.onProjectEdit(
          {
            snapshot: current.selectedSnapshot,
            edit: selectedVisualFileEdit(
              props.relativePath,
              current.files.get(props.relativePath)!.contents,
              selected,
            ),
          },
          companions,
        );
        if (!outcome.accepted) return refuse(outcome.reason);
        selectedSnapshot = outcome.snapshot;
      } else if (batch) {
        const outcome = applyDocumentEditBatch(companions);
        if (!outcome.accepted)
          return refuse(m(msg("These files cannot be edited together right now.")));
      }
    }
    for (const [path, edit] of plan.edits) {
      const file = current.files.get(path)!;
      const state = current.states.get(path);
      if (!state) return refuse(m(msg`The source session for ${{ path }} is unavailable.`));
      if (!batch && path === props.relativePath) {
        const outcome = props.onEdit({
          snapshot: current.selectedSnapshot,
          edit: selectedVisualFileEdit(path, file.contents, edit),
        });
        if (!outcome.accepted) return refuse(outcome.reason);
        selectedSnapshot = outcome.snapshot;
      } else if (!batch) {
        const outcome = applyOwnedEdit(state.editLease, edit);
        if (!outcome.accepted)
          return refuse(m(msg`The source edit was refused (${{ reason: outcome.reason }}).`));
      }
      const lease =
        path === props.relativePath
          ? props.documentPersistence?.find((item) => item.target.relativePath === path)
          : state.persistence;
      if (lease) analytics.current?.accepted(lease, edit.basedOnVersion);
      const live = state.live();
      if (!live) throw new Error("An accepted LaTeX source owner became unavailable.");
      nextFiles.set(path, live);
      nextStates.set(path, { ...state, data: live });
      inverses.push({
        path,
        documentId: edit.documentId,
        source: live.contents,
        patches: invertLatexSourcePatches(file.contents, edit.patches),
      });
      if (path !== props.relativePath)
        checkpointVisualDraft(
          `${props.environmentId}\0${props.cwd}\0${path}`,
          live.contents,
          file.revision,
          undefined,
          { source: file.contents },
        );
    }
    const nextAbsent = absentPaths(nextStates);
    const nextUnreadable = unreadablePaths(nextStates);
    if (request.expectedTarget) traceLive("range-assemble", []);
    const targetPath = request.expectedTarget?.path;
    const local =
      request.paragraph &&
      targetPath &&
      plan.edits.size === 1 &&
      plan.edits.has(targetPath) &&
      project?.document === current.document &&
      sameAssembly(editorProjection, root, fragment, current.files, nextAbsent, nextUnreadable)
        ? publishParagraph(
            project,
            request,
            current.files.get(targetPath),
            nextFiles.get(targetPath),
          )
        : null;
    const next =
      local ??
      assembleLatexProject(root, nextFiles, {
        absent: nextAbsent,
        unreadable: nextUnreadable,
        fragment,
      });
    const { document: nextDocument, context: nextContext } = next;
    if (request.expectedTarget) traceLive("range-assembled", [!!local]);
    const nextSnapshot = createLatexEditorSourceSnapshot(
      nextDocument.source,
      nextFiles.get(root)?.contents,
      nextContext.setupSource,
    );
    acceptedEdit.current = {
      snapshotId: nextSnapshot.id,
      source: current.editorSnapshot.source,
      paths: current.document.paths,
      files: current.files,
    };
    snapshot.current = {
      root,
      document: nextDocument,
      owners: latexProjectOwners(root, next),
      files: nextFiles,
      states: nextStates,
      selectedSnapshot,
      editorSnapshot: nextSnapshot,
    };
    setEditorProjection({
      root,
      fragment,
      document: nextDocument,
      files: nextFiles,
      source: props.source,
      editorSnapshot: nextSnapshot,
      context: nextContext,
      absent: nextAbsent,
      unreadable: nextUnreadable,
    });
    setStates(nextStates);
    props.sourceSession?.visualEdited();
    setEditError(null);
    return {
      accepted: true,
      snapshot: nextSnapshot,
      ...(local ? { reusedAssembly: true } : {}),
      inverseEdit: { source: nextSnapshot.source, patches: [], physical: inverses },
    };
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- answers callers waiting for a file they asked to read before including it
  useEffect(() => {
    for (const [path, waiters] of includeWaiters.current) {
      if (!states.get(path)?.data) continue;
      includeWaiters.current.delete(path);
      for (const resolve of waiters) resolve(true);
    }
  }, [states]);
  const prepareIncludedFiles = (paths: ReadonlyArray<string>) => {
    const needed = paths.filter(
      (path) => isLatexPreviewFile(path) && !states.get(path)?.data && path !== props.relativePath,
    );
    if (needed.length === 0) return Promise.resolve(true);
    setIncludePaths((previous) => new Set([...previous, ...needed]));
    return Promise.all(
      needed.map(
        (path) =>
          new Promise<boolean>((resolve) => {
            const waiters = includeWaiters.current.get(path) ?? [];
            includeWaiters.current.set(path, [...waiters, resolve]);
            globalThis.setTimeout(() => {
              // A file that never arrived is not kept open for an insertion that gave up.
              const left = (includeWaiters.current.get(path) ?? []).filter(
                (item) => item !== resolve,
              );
              if (left.length > 0) includeWaiters.current.set(path, left);
              else includeWaiters.current.delete(path);
              if (left.length === 0)
                setIncludePaths((previous) => {
                  if (!previous.has(path)) return previous;
                  const next = new Set(previous);
                  next.delete(path);
                  return next;
                });
              resolve(false);
            }, 8000);
          }),
      ),
    ).then((loaded) => loaded.every(Boolean));
  };
  const ready =
    !!document &&
    !document.missing.length &&
    !declarationsPending &&
    !readError &&
    !document.errors.length &&
    // The open file's text comes from the surface (`files` above), so it never
    // waits for its session to report; after an in-place rename that would
    // unmount the editor for a render.
    // A file that could not be read stays in place as its include.
    paths.every((path) => {
      const state = states.get(path);
      return path === props.relativePath || state?.data || (state?.error && !state.absent);
    });
  const nativeProject =
    ready &&
    !props.rootResolutionPending &&
    !sourceOwner &&
    (root !== props.relativePath ||
      !!context?.paths.length ||
      repeatedPath ||
      document.incomplete ||
      document.absent.length > 0 ||
      paths.some((path) => files.get(path)?.truncated));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release shared undo only after project discovery confirms incompatible ownership
  useLayoutEffect(() => {
    if (nativeProject) props.sourceSession?.resumeNative();
  }, [nativeProject, props.sourceSession]);
  const preparationError =
    (root === null && !props.rootResolutionPending ? props.rootResolutionMessage : null) ??
    readError ??
    document?.errors[0] ??
    null;
  let preparationFailure: Extract<LatexVisualOpenResult, { reason: string }>["reason"] | null =
    null;
  if (props.fileTruncated) preparationFailure = "source-truncated";
  else if (ready && props.fileReadOnly) preparationFailure = "source-read-only";
  else if (!ready && preparationError) {
    if (root === null) {
      preparationFailure = props.onRetryRootResolution ? "root-resolution" : "root-unresolved";
    } else {
      preparationFailure = readError ? "source-read" : "source-assembly";
    }
  }
  const reportPreparationResult = useEffectEvent(
    (reason: NonNullable<typeof preparationFailure>) => {
      props.onOpenResult?.(
        reason === "source-truncated" ||
          reason === "source-read-only" ||
          reason === "root-unresolved"
          ? { outcome: "unavailable", reason }
          : { outcome: "open-error", reason },
      );
    },
  );
  const observingOpen = props.onOpenResult !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports a terminal result for a visible opening
  useEffect(() => {
    if (observingOpen && preparationFailure) reportPreparationResult(preparationFailure);
  }, [observingOpen, preparationFailure]);
  // Discovery temporarily leaves includes unexpanded. Releasing a chapter
  // just because its sibling is still loading makes them reopen in turn.
  // Once settled, hidden inputs (e.g. past the text limit) need only a read.
  const discovering = !!document?.missing.length || declarationsPending;
  const shown = new Set(document?.spans.map((span) => span.path));
  const sessionPaths = new Set([
    ...paths.filter(
      (path) =>
        !files.has(path) || shown.has(path) || (discovering && states.get(path)?.persistence),
    ),
    // Watched, so a file created later joins the document.
    ...(document?.absent ?? []),
    ...pendingPaths,
    ...saveErrors.keys(),
    ...includePaths,
  ]);
  return (
    <>
      {[...new Set([...paths, ...sessionPaths, ...declarationPaths])].map((path) => (
        <ProjectFileSession
          key={path}
          owner={props}
          path={path}
          declarationsOnly={!sessionPaths.has(path)}
          update={update}
          pending={pending}
          failure={failure}
          reported={reported}
          detach={detach}
        />
      ))}
      {ready && document ? (
        <LatexVisualEditor
          {...props}
          sourceNavigationTarget={visualNavigation}
          projectIncomplete={document.incomplete}
          key={props.editorInstanceKey ?? files.get(root!)?.owner?.documentId ?? root}
          source={document.source}
          readLiveProject={() => {
            const p = snapshot.current;
            return p?.document
              ? { document: p.document, files: p.files, editorSnapshot: p.editorSnapshot }
              : null;
          }}
          sourceSnapshot={editorSnapshot}
          canEditRoot={!error && !!files.get(root!)?.owner}
          singleFileDocument={paths.length === 1}
          sourceOwner={sourceOwner}
          relativePath={root!}
          draftKey={draftKey}
          fileRevision={fileRevision}
          projectRecovery={projectRecovery}
          onEdit={onEdit}
          prepareIncludedFiles={prepareIncludedFiles}
          flushReferenceEdits={async () => {
            const current = snapshot.current;
            if (!current?.document) return false;
            // Only files the document owns are saved here; unsaved work in another file it reads
            // stops the confirmation.
            const unresolved = (path: string) => {
              if (current.states.get(path)?.unsaved()) return true;
              const saved = markdownPersistenceRegistry.getTargetSnapshot({
                environmentId: props.environmentId,
                cwd: props.cwd,
                relativePath: path,
              });
              return (
                saved !== null && (saved.pending || saved.draftSource !== saved.baselineSource)
              );
            };
            if (
              current.document.paths.some(
                (path) =>
                  path !== props.relativePath && !current.owners.has(path) && unresolved(path),
              )
            )
              return false;
            const results = await Promise.all([
              props.flushReferenceEdits?.() ?? Promise.resolve(false),
              ...[...current.states]
                .filter(([path]) => current.owners.has(path))
                .map(([, file]) => file.flush()),
            ]);
            return results.every(Boolean);
          }}
          confirmedReferenceSource={() => {
            const confirmed = new Map<string, VisualProjectFile>();
            for (const [path, file] of snapshot.current?.states ?? []) {
              const lease =
                path === props.relativePath
                  ? props.documentPersistence?.find((item) => item.target.relativePath === path)
                  : file.persistence;
              if (lease) {
                const saved = lease.getSnapshot();
                confirmed.set(path, {
                  contents: saved.baselineSource,
                  revision: saved.baselineRevision,
                  truncated: false,
                });
              } else if (path !== props.relativePath && file.data) {
                confirmed.set(path, file.data);
              }
            }
            const published = assembleLatexProject(root!, confirmed, {
              absent: absentPaths(snapshot.current?.states ?? new Map()),
              unreadable: unreadablePaths(snapshot.current?.states ?? new Map()),
              fragment,
            }).document;
            return published.missing.length || published.errors.length ? null : published.source;
          }}
          documentPersistence={[
            ...(props.documentPersistence ?? []),
            ...[...states.values()].flatMap((file) => (file.persistence ? [file.persistence] : [])),
          ]}
          referenceFiles={{
            onSaved: props.onSaved,
          }}
          sourceError={editError}
          onOpenSourceAt={(offset) => {
            const span = document.spans.find(
              (item) => item.path && item.from <= offset && item.to > offset,
            );
            if (!span?.path) {
              props.onOpenSource();
              return;
            }
            const source = files.get(span.path)?.contents ?? "";
            const position = span.sourceFrom + offset - span.from;
            props.onOpenFileSource(span.path, source.slice(0, position).split("\n").length);
          }}
          resolveSourceOwner={resolveSourceOwner}
          // A chapter that could not be saved keeps its notice and its draft;
          // the paper stays open for writing.
          disabled={props.disabled || !!(readError ?? document?.errors[0])}
        />
      ) : (
        <ProjectOpening
          error={preparationError}
          canRetry={root === null}
          onRetryRootResolution={props.onRetryRootResolution}
          rootResolutionPending={props.rootResolutionPending}
          onOpenSource={props.onOpenSource}
        />
      )}
    </>
  );
}

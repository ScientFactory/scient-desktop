import {
  createHostedSession,
  type LatexEditorSourceSnapshot,
  type LatexVisualDocument,
  type LatexVisualEditRequest,
  type ProjectSnapshot,
  type SessionOwner,
} from "@scientfactory/scientex";

/** Capture the same immutable project for both the revision check and range lookup. */
export function bindScientex<
  Project extends { readonly editorSnapshot: LatexEditorSourceSnapshot },
>(
  map: (
    project: Project,
    range: Parameters<ProjectSnapshot["map"]>[0],
  ) => ReturnType<ProjectSnapshot["map"]>,
  files?: (project: Project) => ProjectSnapshot["files"],
) {
  return (
    document: LatexVisualDocument,
    initial: LatexEditorSourceSnapshot,
    owner: Omit<SessionOwner, "read"> & { read?: (() => Project | null) | undefined },
  ): ReturnType<typeof createHostedSession> => {
    const { read } = owner;
    return createHostedSession(document, initial, {
      ...owner,
      read: read
        ? () => {
            const project = read();
            return (
              project && {
                editorSnapshot: project.editorSnapshot,
                get files() {
                  return files?.(project);
                },
                map: (range) => map(project, range),
              }
            );
          }
        : undefined,
    });
  };
}

export interface EditHost {
  disabled?: boolean | undefined;
  projectIncomplete?: boolean | undefined;
  /** `onEdit` itself refuses what an incomplete project cannot prove. Otherwise nothing is sent. */
  checksPartialEdits?: boolean | undefined;
  onEdit: SessionOwner["write"];
  projectRecovery?: { checkpoint(snapshot: LatexEditorSourceSnapshot): unknown } | null | undefined;
  sourceSession?: { visualEdited(): void } | undefined;
  onDocumentChange?: ((change: { revision: string; changed: "all" }) => void) | undefined;
}

/** Project recovery owns multi-file drafts. A refused change must never advance either history. */
export function commitScientexEdit(
  host: EditHost,
  request: LatexVisualEditRequest,
  checkpoint: (source: string, previous: string) => void,
  newRevision: () => string,
) {
  if (host.disabled || (host.projectIncomplete && !host.checksPartialEdits))
    return { accepted: false, reason: "unavailable" } as const;
  const result = host.onEdit(request);
  if (result.accepted) {
    if (host.projectRecovery) host.projectRecovery.checkpoint(result.snapshot);
    else checkpoint(result.snapshot.source, request.snapshot.source);
    host.sourceSession?.visualEdited();
    const notify = host.onDocumentChange;
    if (notify) queueMicrotask(() => notify({ revision: newRevision(), changed: "all" }));
  }
  return result;
}

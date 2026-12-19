export type DocumentMode = "read" | "write";

export interface DocumentExternalConflict {
  readonly externalSource: string;
  readonly externalRevision: string;
}

export interface DocumentSession {
  readonly mode: DocumentMode;
  readonly baselineSource: string;
  readonly baselineRevision: string;
  readonly draftSource: string;
  readonly editVersion: number;
  readonly confirmedEditVersion: number;
  readonly conflict: DocumentExternalConflict | null;
  /** The acknowledged source remains historical when an explicitly reviewed path is absent. */
  readonly currentMissing?: boolean;
}

export interface DocumentSaveIntent {
  /** Identity of one logical publication; replay this same intent after ambiguity. */
  readonly mutationId: string;
  readonly source: string;
  readonly expectedRevision: string;
  readonly editVersion: number;
  /** Exclusive recreation after reviewed absence; transports must omit the historical revision guard. */
  readonly createOnly?: true;
}

export function createDocumentSession(input: {
  readonly source: string;
  readonly revision: string;
  readonly draftSource?: string;
  readonly mode?: DocumentMode;
}): DocumentSession {
  const draftSource = input.draftSource ?? input.source;
  const editVersion = draftSource === input.source ? 0 : 1;
  return {
    mode: input.mode ?? "read",
    baselineSource: input.source,
    baselineRevision: input.revision,
    draftSource,
    editVersion,
    confirmedEditVersion: 0,
    conflict: null,
  };
}

/** Mode is presentation state. It cannot create a document edit or save intent. */
export function setDocumentMode(session: DocumentSession, mode: DocumentMode): DocumentSession {
  return session.mode === mode ? session : { ...session, mode };
}

/** Apply only source produced by an explicit user-authored document transaction. */
export function applyUserDocumentSource(session: DocumentSession, source: string): DocumentSession {
  if (source === session.draftSource) return session;
  return {
    ...session,
    draftSource: source,
    editVersion: session.editVersion + 1,
  };
}

export function beginDocumentSave(session: DocumentSession): DocumentSaveIntent | null {
  if (
    session.conflict !== null ||
    (!session.currentMissing && session.draftSource === session.baselineSource)
  )
    return null;
  return {
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- This synchronous, framework-free session boundary also runs in browser editors.
    mutationId: crypto.randomUUID(),
    source: session.draftSource,
    expectedRevision: session.baselineRevision,
    editVersion: session.editVersion,
    ...(session.currentMissing ? { createOnly: true as const } : {}),
  };
}

/**
 * Confirm exactly the snapshot sent to disk. Newer keystrokes remain dirty and
 * will produce another intent against the returned revision.
 */
export function confirmDocumentSave(
  session: DocumentSession,
  intent: DocumentSaveIntent,
  revision: string,
): DocumentSession {
  if (intent.expectedRevision !== session.baselineRevision) return session;
  if (
    intent.editVersion < session.confirmedEditVersion ||
    (intent.editVersion === session.confirmedEditVersion &&
      !(intent.createOnly === true && session.currentMissing))
  )
    return session;
  return {
    ...session,
    baselineSource: intent.source,
    baselineRevision: revision,
    confirmedEditVersion: intent.editVersion,
    currentMissing: false,
    // A later observed external write is not undone by an older command's
    // acknowledgement. Keep the explicit conflict until the user resolves it.
    conflict: session.conflict?.externalSource === intent.source ? null : session.conflict,
  };
}

/** Receive a read/refresh from disk without misclassifying it as user authorship. */
export function receiveExternalDocumentSource(
  session: DocumentSession,
  input: { readonly source: string; readonly revision: string },
): DocumentSession {
  const locallyDirty = session.currentMissing || session.draftSource !== session.baselineSource;
  if (!locallyDirty || input.source === session.draftSource) {
    return {
      ...session,
      baselineSource: input.source,
      baselineRevision: input.revision,
      draftSource: input.source,
      confirmedEditVersion: session.editVersion,
      currentMissing: false,
      conflict: null,
    };
  }
  if (input.source === session.baselineSource) {
    return { ...session, currentMissing: false, baselineRevision: input.revision };
  }
  return {
    ...session,
    conflict: { externalSource: input.source, externalRevision: input.revision },
    currentMissing: false,
  };
}

export function resolveDocumentConflictWithDisk(session: DocumentSession): DocumentSession {
  if (session.conflict === null) return session;
  return {
    ...session,
    baselineSource: session.conflict.externalSource,
    baselineRevision: session.conflict.externalRevision,
    draftSource: session.conflict.externalSource,
    confirmedEditVersion: session.editVersion,
    conflict: null,
  };
}

/** Keep the local draft, but retry it against the externally observed revision. */
export function resolveDocumentConflictWithLocal(session: DocumentSession): DocumentSession {
  if (session.conflict === null) return session;
  return rebaseLocalDocumentDraft(session, {
    source: session.conflict.externalSource,
    revision: session.conflict.externalRevision,
  });
}

/**
 * Keep the current local draft while adopting one complete authoritative disk
 * snapshot as its compare-and-swap baseline. This is also valid when the host
 * learned about the snapshot from a rejected write before the session's
 * external-source effect observed it.
 */
export function rebaseLocalDocumentDraft(
  session: DocumentSession,
  input: { readonly source: string; readonly revision: string },
): DocumentSession {
  return {
    ...session,
    baselineSource: input.source,
    baselineRevision: input.revision,
    conflict: null,
  };
}

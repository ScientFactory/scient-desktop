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

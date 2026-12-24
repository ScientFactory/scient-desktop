import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  ComputeSessionGeneration,
  ComputeSessionId,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import { AnalysisRunId } from "@t3tools/contracts/scientAnalysis";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { randomUUID } from "~/lib/utils";
import { resolveStorage } from "~/lib/storage";

import {
  createCrossWindowStateSync,
  createMergingStorage,
  mergeWindowEntries,
  onStorageKey,
  readStoredState,
} from "../multiWindow/crossWindowMerge";

const MAX_COMPUTE_CONTEXT_PATH_LENGTH = 32 * 1024;
export const MAX_COMPUTE_CONTEXT_ID_LENGTH = 32 * 1024;
const MAX_COMPUTE_CONTEXT_OWNER_KEY_LENGTH = 32 * 1024;

export const ComputeContextId = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_COMPUTE_CONTEXT_ID_LENGTH),
).pipe(Schema.brand("ComputeContextId"));
export type ComputeContextId = typeof ComputeContextId.Type;

export type ComputeContextLifecycle =
  | "unbound"
  | "starting"
  | "live"
  | "closing"
  | "close-failed"
  | "terminal";

export interface ComputeContextBinding {
  readonly contextId: ComputeContextId;
  readonly parentContextId?: ComputeContextId | undefined;
  readonly batchRunId?: AnalysisRunId | undefined;
  /** When a run was asked for, which is how a person tells runs apart. */
  readonly startedAt?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly ownerKey: string;
  readonly relativePath: string | null;
  readonly sessionId: ComputeSessionId | null;
  readonly generation: ComputeSessionGeneration | null;
  readonly lifecycle: ComputeContextLifecycle;
  readonly closeError: string | null;
  /** This tab runs in a Console's session: closing the tab leaves that session running. */
  readonly borrowed?: true | undefined;
}

interface ComputeContextSurfaceInput {
  readonly contextId: ComputeContextId;
  readonly parentContextId?: ComputeContextId;
  readonly batchRunId?: AnalysisRunId;
  readonly startedAt?: string;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** Defaults to the context id. */
  readonly ownerKey?: string;
  readonly relativePath?: string | null;
}

interface ComputeContextStoreState {
  readonly bindings: Readonly<Record<string, ComputeContextBinding>>;
  observeSession: (
    contextId: ComputeContextId,
    session: Pick<ComputeSessionRecord, "sessionId" | "generation" | "status">,
  ) => void;
  ensureContext: (input: ComputeContextSurfaceInput) => ComputeContextBinding;
  reserveSession: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation?: ComputeSessionGeneration;
  }) => boolean;
  releasePendingReservation: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation: ComputeSessionGeneration;
  }) => boolean;
  /** Runs this tab in another tab's live session, without taking ownership of it. */
  borrowSession: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation: ComputeSessionGeneration;
  }) => boolean;
  /** Lets go of a borrowed session; its owner keeps it running. */
  releaseBorrowedSession: (contextId: ComputeContextId) => void;
  bindSession: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation: ComputeSessionGeneration;
  }) => boolean;
  updateClosingGeneration: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation: ComputeSessionGeneration;
  }) => boolean;
  markSessionTerminal: (input: {
    readonly contextId: ComputeContextId;
    readonly sessionId: ComputeSessionId;
    readonly generation: ComputeSessionGeneration;
    readonly lifecycle?: ComputeContextLifecycle;
  }) => boolean;
  markClosing: (contextId: ComputeContextId) => boolean;
  markCloseFailed: (input: {
    readonly contextId: ComputeContextId;
    readonly error: string;
  }) => boolean;
  clearCloseFailure: (contextId: ComputeContextId) => boolean;
  removeContext: (contextId: ComputeContextId) => boolean;
}

export const INITIAL_COMPUTE_CONTEXT_GENERATION = ComputeSessionGeneration.make(1);
const COMPUTE_CONTEXT_STORAGE_KEY = "scient:compute-context-bindings:v1";
const MAX_TERMINAL_COMPUTE_CONTEXT_BINDINGS = 64;

const ComputeContextBindingFields = {
  contextId: ComputeContextId,
  parentContextId: Schema.optional(ComputeContextId),
  batchRunId: Schema.optional(AnalysisRunId),
  startedAt: Schema.optional(Schema.String),
  environmentId: EnvironmentId,
  cwd: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_COMPUTE_CONTEXT_PATH_LENGTH)),
  ownerKey: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_COMPUTE_CONTEXT_OWNER_KEY_LENGTH)),
  relativePath: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(MAX_COMPUTE_CONTEXT_PATH_LENGTH)),
  ),
  borrowed: Schema.optional(Schema.Literal(true)),
};
const PersistedComputeContextBindingSchema = Schema.Union([
  Schema.Struct({
    ...ComputeContextBindingFields,
    sessionId: Schema.Null,
    generation: Schema.Null,
    lifecycle: Schema.Literals(["unbound", "starting", "live", "terminal", "closing"]),
    closeError: Schema.Null,
  }),
  Schema.Struct({
    ...ComputeContextBindingFields,
    sessionId: Schema.Null,
    generation: Schema.Null,
    lifecycle: Schema.Literal("close-failed"),
    closeError: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    ...ComputeContextBindingFields,
    sessionId: ComputeSessionId,
    generation: ComputeSessionGeneration,
    lifecycle: Schema.Literals(["starting", "live", "closing", "terminal"]),
    closeError: Schema.Null,
  }),
  Schema.Struct({
    ...ComputeContextBindingFields,
    sessionId: ComputeSessionId,
    generation: ComputeSessionGeneration,
    lifecycle: Schema.Literal("close-failed"),
    closeError: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  }),
]);
const PersistedComputeContextStateSchema = Schema.Struct({
  bindings: Schema.Record(Schema.String, Schema.Unknown),
});
const decodePersistedComputeContextState = Schema.decodeUnknownOption(
  PersistedComputeContextStateSchema,
);
const decodeComputeContextBinding = Schema.decodeUnknownOption(
  PersistedComputeContextBindingSchema,
);

function pruneTerminalBindings(
  bindings: Readonly<Record<string, ComputeContextBinding>>,
): Record<string, ComputeContextBinding> {
  const parentIds = new Set(Object.values(bindings).map((binding) => binding.parentContextId));
  const terminalIds = Object.entries(bindings)
    .filter(
      ([, binding]) =>
        binding.lifecycle === "terminal" &&
        binding.parentContextId === undefined &&
        !parentIds.has(binding.contextId),
    )
    .map(([contextId]) => contextId);
  if (terminalIds.length <= MAX_TERMINAL_COMPUTE_CONTEXT_BINDINGS) return { ...bindings };
  const next = { ...bindings };
  for (const contextId of terminalIds.slice(0, -MAX_TERMINAL_COMPUTE_CONTEXT_BINDINGS)) {
    delete next[contextId];
  }
  return next;
}

export function migratePersistedComputeContextState(persistedState: unknown): {
  bindings: Record<string, ComputeContextBinding>;
} {
  const decoded = decodePersistedComputeContextState(persistedState);
  if (Option.isNone(decoded)) return { bindings: {} };

  const bindings: Record<string, ComputeContextBinding> = {};
  for (const [key, rawBinding] of Object.entries(decoded.value.bindings)) {
    const decodedBinding = decodeComputeContextBinding(rawBinding);
    if (Option.isNone(decodedBinding)) continue;
    const binding = decodedBinding.value;
    // The schema bounds every field, but it allows an empty relativePath.
    if (key !== binding.contextId || binding.relativePath === "") continue;
    bindings[key] = binding;
  }
  return { bindings: pruneTerminalBindings(bindings) };
}

export function createComputeContextId(): ComputeContextId {
  return ComputeContextId.make(randomUUID());
}

/** One default owner for one visible source tab; a separate standalone tab gets a fresh id. */
export function computeFileContextId(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly cwd: string;
  readonly relativePath: string;
}): ComputeContextId {
  return ComputeContextId.make(
    `file:${encodeURIComponent(input.environmentId)}:${encodeURIComponent(input.threadId)}:${encodeURIComponent(input.cwd)}:${encodeURIComponent(input.relativePath)}`,
  );
}

export function computeContextBindingForSurface(
  input: ComputeContextSurfaceInput,
): ComputeContextBinding {
  return {
    contextId: input.contextId,
    ...(input.parentContextId === undefined ? {} : { parentContextId: input.parentContextId }),
    ...(input.batchRunId === undefined ? {} : { batchRunId: input.batchRunId }),
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
    environmentId: input.environmentId,
    cwd: input.cwd,
    ownerKey: input.ownerKey ?? input.contextId,
    relativePath: input.relativePath ?? null,
    sessionId: null,
    generation: null,
    lifecycle: input.batchRunId === undefined ? "unbound" : "starting",
    closeError: null,
  };
}

type ComputeContextBindings = Readonly<Record<string, ComputeContextBinding>>;

const COMPUTE_CONTEXT_STORAGE_VERSION = 2;
const computeContextBaseStorage = resolveStorage(
  typeof window !== "undefined" ? window.localStorage : undefined,
);

function readStoredComputeContextBindings(): ComputeContextBindings | null {
  const state = readStoredState(
    computeContextBaseStorage,
    COMPUTE_CONTEXT_STORAGE_KEY,
    COMPUTE_CONTEXT_STORAGE_VERSION,
  );
  return state === null ? null : migratePersistedComputeContextState(state).bindings;
}

const computeContextWindowSync = createCrossWindowStateSync<ComputeContextBindings>({
  read: readStoredComputeContextBindings,
  merge: mergeWindowEntries,
});

// App windows share the bindings key; a stale window must not drop another window's bindings.
const computeContextStorage = createMergingStorage(
  computeContextBaseStorage,
  COMPUTE_CONTEXT_STORAGE_KEY,
  computeContextWindowSync,
  {
    get: (state: { readonly bindings: ComputeContextBindings }) => state.bindings,
    set: (state, bindings) => ({ ...state, bindings: pruneTerminalBindings(bindings) }),
  },
);

/**
 * Applies one guarded change to a binding. `next` returns the fields to change, or null to
 * refuse; a refusal or a missing binding returns false and leaves the state object as it was.
 */
function transitionBinding(
  set: (update: (state: ComputeContextStoreState) => Partial<ComputeContextStoreState>) => void,
  contextId: ComputeContextId,
  next: (
    current: ComputeContextBinding,
    bindings: ComputeContextBindings,
  ) => Partial<ComputeContextBinding> | null,
  prune = false,
): boolean {
  let changed = false;
  set((state) => {
    const current = state.bindings[contextId];
    const patch = current === undefined ? null : next(current, state.bindings);
    if (current === undefined || patch === null) return state;
    changed = true;
    const bindings = { ...state.bindings, [contextId]: { ...current, ...patch } };
    return { bindings: prune ? pruneTerminalBindings(bindings) : bindings };
  });
  return changed;
}

export const useComputeContextStore = create<ComputeContextStoreState>()(
  persist(
    (set, get) => ({
      bindings: {},
      // Observation never starts, stops, or replays work. Reconcile a restored
      // owner with server facts, but only explicit close may confirm cleanup.
      observeSession: (contextId, session) => {
        transitionBinding(
          set,
          contextId,
          (current) => {
            if (
              current.sessionId !== session.sessionId ||
              current.generation === null ||
              session.generation < current.generation ||
              current.lifecycle === "closing" ||
              current.lifecycle === "close-failed" ||
              current.lifecycle === "terminal"
            )
              return null;
            const lifecycle = TERMINAL_COMPUTE_SESSION_STATUSES.has(session.status)
              ? "terminal"
              : session.status === "starting"
                ? "starting"
                : "live";
            if (current.lifecycle === lifecycle && current.generation === session.generation)
              return null;
            return { generation: session.generation, lifecycle, closeError: null };
          },
          true,
        );
      },
      ensureContext: (input) => {
        const existing = get().bindings[input.contextId];
        if (existing !== undefined) return existing;
        const binding = computeContextBindingForSurface(input);
        set((state) => ({
          bindings: pruneTerminalBindings({ ...state.bindings, [input.contextId]: binding }),
        }));
        return binding;
      },
      reserveSession: (input) =>
        transitionBinding(set, input.contextId, (current, bindings) => {
          const parent =
            current.parentContextId === undefined ? undefined : bindings[current.parentContextId];
          if (
            (current.parentContextId !== undefined &&
              (parent === undefined ||
                parent.lifecycle === "closing" ||
                parent.lifecycle === "close-failed")) ||
            current.lifecycle === "live" ||
            current.lifecycle === "closing" ||
            current.lifecycle === "close-failed" ||
            (current.lifecycle === "starting" && current.sessionId !== input.sessionId)
          )
            return null;
          return {
            sessionId: input.sessionId,
            generation: input.generation ?? INITIAL_COMPUTE_CONTEXT_GENERATION,
            lifecycle: "starting",
            closeError: null,
            borrowed: undefined,
          };
        }),
      borrowSession: (input) =>
        transitionBinding(set, input.contextId, (current) => {
          if (
            current.parentContextId !== undefined ||
            current.lifecycle === "starting" ||
            current.lifecycle === "live" ||
            current.lifecycle === "closing" ||
            current.lifecycle === "close-failed"
          )
            return null;
          return {
            sessionId: input.sessionId,
            generation: input.generation,
            lifecycle: "live",
            closeError: null,
            borrowed: true,
          };
        }),
      releaseBorrowedSession: (contextId) => {
        transitionBinding(set, contextId, (current) =>
          current.borrowed !== true
            ? null
            : {
                sessionId: null,
                generation: null,
                lifecycle: "unbound",
                closeError: null,
                borrowed: undefined,
              },
        );
      },
      releasePendingReservation: (input) =>
        transitionBinding(set, input.contextId, (current) =>
          current.lifecycle !== "starting" ||
          current.sessionId !== input.sessionId ||
          current.generation !== input.generation
            ? null
            : { sessionId: null, generation: null, lifecycle: "unbound", closeError: null },
        ),
      bindSession: (input) =>
        transitionBinding(set, input.contextId, (current) =>
          current.sessionId !== input.sessionId ||
          current.lifecycle === "closing" ||
          current.lifecycle === "close-failed" ||
          current.lifecycle === "terminal"
            ? null
            : { generation: input.generation, lifecycle: "live", closeError: null },
        ),
      updateClosingGeneration: (input) =>
        transitionBinding(set, input.contextId, (current) =>
          current.sessionId !== input.sessionId || current.lifecycle !== "closing"
            ? null
            : { generation: input.generation },
        ),
      markSessionTerminal: (input) =>
        transitionBinding(
          set,
          input.contextId,
          (current) =>
            current.sessionId !== input.sessionId ||
            current.generation !== input.generation ||
            current.lifecycle === "close-failed" ||
            (current.lifecycle === "closing" && input.lifecycle !== "terminal")
              ? null
              : { lifecycle: input.lifecycle ?? "terminal", closeError: null },
          true,
        ),
      markClosing: (contextId) =>
        transitionBinding(set, contextId, (current) =>
          current.lifecycle === "closing" ? null : { lifecycle: "closing", closeError: null },
        ),
      markCloseFailed: ({ contextId, error }) =>
        transitionBinding(set, contextId, () => ({ lifecycle: "close-failed", closeError: error })),
      clearCloseFailure: (contextId) =>
        transitionBinding(set, contextId, (current) =>
          current.lifecycle !== "close-failed"
            ? null
            : {
                lifecycle: current.sessionId === null ? "unbound" : "live",
                closeError: null,
              },
        ),
      removeContext: (contextId) => {
        let removed = false;
        set((state) => {
          if (!(contextId in state.bindings)) return state;
          removed = true;
          const next = { ...state.bindings };
          delete next[contextId];
          for (const child of Object.values(next)) {
            if (child.parentContextId === contextId) delete next[child.contextId];
          }
          return { bindings: next };
        });
        return removed;
      },
    }),
    {
      name: COMPUTE_CONTEXT_STORAGE_KEY,
      storage: createJSONStorage(() => computeContextStorage),
      version: COMPUTE_CONTEXT_STORAGE_VERSION,
      migrate: (persistedState) => migratePersistedComputeContextState(persistedState),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...migratePersistedComputeContextState(persistedState),
      }),
      partialize: (state) => ({ bindings: pruneTerminalBindings(state.bindings) }),
    },
  ),
);

computeContextWindowSync.setBaseline(readStoredComputeContextBindings() ?? {});
onStorageKey(COMPUTE_CONTEXT_STORAGE_KEY, () => {
  const local = useComputeContextStore.getState().bindings;
  const bindings = computeContextWindowSync.adoptStored(local);
  if (bindings !== local) useComputeContextStore.setState({ bindings });
});

export function getComputeContext(contextId: ComputeContextId): ComputeContextBinding | null {
  return useComputeContextStore.getState().bindings[contextId] ?? null;
}

/** "Python · analysis.py" or "Python · Agent"; commands always use the full session id. */
export function computeSessionOwnerLabel(
  session: Pick<ComputeSessionRecord, "sessionId" | "label" | "owner">,
  environmentId: EnvironmentId,
  cwd: string,
): string {
  const binding = Object.values(useComputeContextStore.getState().bindings).find(
    (candidate) =>
      candidate.environmentId === environmentId &&
      candidate.cwd === cwd &&
      candidate.sessionId === session.sessionId,
  );
  const owner =
    binding?.relativePath ??
    (session.owner?._tag === "file"
      ? session.owner.path
      : session.owner?._tag === "agent"
        ? "Agent"
        : null);
  return owner === null ? session.label : `${session.label} · ${owner}`;
}

/** The live session of a Console in this project, which scripts in its language share. */
export function computeConsoleSession<
  Session extends Pick<ComputeSessionRecord, "sessionId" | "generation" | "status" | "languageId">,
>(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly languageId: string;
  readonly sessions: ReadonlyArray<Session>;
}): Session | null {
  for (const binding of Object.values(useComputeContextStore.getState().bindings)) {
    if (
      binding.relativePath !== null ||
      binding.parentContextId !== undefined ||
      binding.borrowed === true ||
      binding.lifecycle !== "live" ||
      binding.environmentId !== input.environmentId ||
      binding.cwd !== input.cwd
    )
      continue;
    const session = input.sessions.find(
      (candidate) =>
        candidate.sessionId === binding.sessionId &&
        candidate.generation === binding.generation &&
        candidate.languageId === input.languageId &&
        !TERMINAL_COMPUTE_SESSION_STATUSES.has(candidate.status),
    );
    if (session !== undefined) return session;
  }
  return null;
}

export function ownsLiveComputeSession(
  binding: Pick<ComputeContextBinding, "sessionId" | "generation" | "lifecycle"> | null,
  session: Pick<ComputeSessionRecord, "sessionId" | "generation">,
): boolean {
  return (
    binding?.lifecycle === "live" &&
    binding.sessionId === session.sessionId &&
    binding.generation === session.generation
  );
}

export function ensureComputeContext(input: ComputeContextSurfaceInput): ComputeContextBinding {
  return useComputeContextStore.getState().ensureContext(input);
}

import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { isEnvironmentRpcUnavailable } from "@t3tools/client-runtime/state/runtime";
import { createArchivedThreadSnapshotsAtomFamily } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2GetArchivedShellSnapshotInput,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { archivedRelationshipQuery, type RelationshipLinks } from "./archivedRelationshipQuery";

const isConnectionTransient = Schema.is(ConnectionTransientError);

/** The host has not answered yet: the read is under way, or waits for the connection. */
function isUnanswered(result: AsyncResult.AsyncResult<unknown, unknown>): boolean {
  if (result._tag !== "Failure") return result._tag === "Initial";
  const error = Option.getOrNull(Cause.findErrorOption(result.cause));
  return isEnvironmentRpcUnavailable(error) || isConnectionTransient(error);
}

type ArchiveFilters<E> = Omit<
  Parameters<typeof createArchivedThreadSnapshotsAtomFamily<E>>[0],
  "getSnapshotAtom"
>;

/** The archive entries related to one thread, filtered like the full archive. */
export function createArchivedRelationshipsAtomFamily<E>({
  initialConfigValueAtom,
  threadOutlineAtom,
  archivedShellSnapshotAtom,
  ...filters
}: ArchiveFilters<E> & {
  readonly initialConfigValueAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<ServerConfig, "archivedThreadRelationships"> | null>;
  readonly threadOutlineAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<{ readonly projection: RelationshipLinks } | null>;
  readonly archivedShellSnapshotAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: OrchestrationV2GetArchivedShellSnapshotInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E>>;
}) {
  // The config is null while disconnected. The last host's answer still finds the cached archive,
  // for as long as that cache lives, and the next session's config replaces it.
  const supportedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): boolean | null => {
      const config = get(initialConfigValueAtom(environmentId));
      return config === null
        ? Option.getOrNull(get.self<boolean | null>())
        : config.archivedThreadRelationships === true;
    }).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`archived-relationships-supported:${environmentId}`),
    ),
  );

  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    const { environmentId, threadId } = ref;
    // A string, so outline changes that leave the links alone don't reach the snapshot.
    const queryAtom = Atom.make((get) => {
      const query = archivedRelationshipQuery(
        threadId,
        get(threadOutlineAtom(ref))?.projection ?? null,
        get(supportedAtom(environmentId)),
      );
      return query === null ? null : JSON.stringify(query);
    });
    // Each set of links is its own query. Until the host answers a new one, this thread keeps the
    // last snapshot, unfiltered so that later tag and unarchive changes still apply to it. A read
    // the host fails is an answer: it never shows another query's threads.
    const snapshotAtom = Atom.make(
      (get): AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E> => {
        const query = get(queryAtom);
        const result: AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E> =
          query === null
            ? AsyncResult.initial(true)
            : get(archivedShellSnapshotAtom({ environmentId, input: JSON.parse(query) }));
        if (Option.isSome(AsyncResult.value(result)) || !isUnanswered(result)) return result;
        const previous = get.self<typeof result>();
        if (result._tag === "Failure") return AsyncResult.replacePrevious(result, previous);
        return Option.match(Option.flatMap(previous, AsyncResult.value), {
          onNone: () => result,
          onSome: (snapshot) => AsyncResult.success(snapshot, { waiting: true }),
        });
      },
    );
    return createArchivedThreadSnapshotsAtomFamily<E>({
      ...filters,
      getSnapshotAtom: () => snapshotAtom,
    })(environmentId);
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

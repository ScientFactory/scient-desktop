import { CommandId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ProjectFolderCopyError,
  type ProjectFolderCopyRead,
  type ProjectFolderCopyReadResult,
  type ProjectFolderCopyWrite,
  type ProjectFolderCopyWriteResult,
} from "@t3tools/contracts/projectFolderCopy";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isWslSharePath } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { makeProjectFolderCopy, retryFolderCopyCleanup } from "./ProjectFolderCopy.ts";
import * as ProjectService from "./ProjectService.ts";

const IDLE_MS = 10 * 60_000;
const MAX_LEASES = 24;
type Begin = Extract<ProjectFolderCopyWrite, { _tag: "begin" }>;
type Lease = {
  copy: ReturnType<typeof makeProjectFolderCopy>;
  lastUse: number;
  users: number;
  projectId?: ProjectId;
  target?: Begin;
  cancelled?: true;
  finishing?: true;
  receipt?: Extract<typeof ProjectFolderCopyWriteResult.Type, { _tag: "finished" }>;
  failure?: ProjectFolderCopyError;
};

type CopySession = Pick<EnvironmentAuth.AuthenticatedSession, "sessionId" | "proofKeyThumbprint">;

// Scient Connect replaces its session hourly. The proof key stays with the device.
const ownerOf = (session: CopySession) =>
  session.proofKeyThumbprint === undefined
    ? `session:${session.sessionId}`
    : `dpop:${session.proofKeyThumbprint}`;

// The system temp folder can be memory-backed on Linux and is shared between servers.
const stagingDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  return path.join(config.stateDir, "project-folder-copies");
});

export class ProjectFolderCopyService extends Context.Service<
  ProjectFolderCopyService,
  {
    readonly read: (
      session: CopySession,
      input: ProjectFolderCopyRead,
    ) => Effect.Effect<typeof ProjectFolderCopyReadResult.Type, ProjectFolderCopyError>;
    readonly write: (
      session: CopySession,
      input: ProjectFolderCopyWrite,
    ) => Effect.Effect<typeof ProjectFolderCopyWriteResult.Type, ProjectFolderCopyError>;
  }
>()("t3/project/ProjectFolderCopyService") {}

export const make = Effect.gen(function* () {
  const projectService = yield* ProjectService.ProjectService;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const isWindows = yield* HostProcess.isWindows;
  const stagingRoot = yield* stagingDirectory;
  const scope = yield* Effect.scope;
  const leases = new Map<string, Lease>();

  const reap = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* retryFolderCopyCleanup;
    for (const [key, lease] of leases) {
      if (lease.users === 0 && now - lease.lastUse >= IDLE_MS) {
        leases.delete(key);
        yield* lease.copy.close;
      }
    }
  });
  yield* Effect.addFinalizer(() =>
    Effect.forEach(leases.values(), (lease) => lease.copy.close, { discard: true }),
  );
  yield* reap().pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped);

  const withLease = <A>(
    key: string,
    action: "open" | "use" | "cancel",
    operation: (lease: Lease) => Effect.Effect<A, ProjectFolderCopyError>,
    cancelResult?: A,
  ): Effect.Effect<A, ProjectFolderCopyError> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let lease = leases.get(key);
        if (!lease) {
          if (action === "cancel" && cancelResult !== undefined) return cancelResult;
          if (action !== "open")
            return yield* new ProjectFolderCopyError({
              message:
                "The project copy expired or belongs to another session. Start the copy again.",
            });
          if (leases.size >= MAX_LEASES)
            return yield* new ProjectFolderCopyError({
              message: "Too many project copies are active. Try again in a few minutes.",
            });
          lease = { copy: makeProjectFolderCopy(stagingRoot), lastUse: 0, users: 0 };
          leases.set(key, lease);
        }
        if (lease.cancelled) {
          if (action === "cancel" && cancelResult !== undefined) return cancelResult;
          return yield* new ProjectFolderCopyError({ message: "The project copy was cancelled." });
        }
        if (action === "cancel") lease.cancelled = true;
        lease.users++;
        const held = lease;
        // A dropped socket only stops waiting. The server scope stops the operation itself.
        const fiber = yield* operation(held).pipe(
          Effect.interruptible,
          Effect.onExit(() =>
            Effect.gen(function* () {
              held.lastUse = yield* Clock.currentTimeMillis;
              held.users--;
              if (held.cancelled && held.users === 0) {
                yield* held.copy.close;
                leases.delete(key);
              }
            }),
          ),
          Effect.forkIn(scope, { startImmediately: true }),
        );
        return yield* restore(Fiber.join(fiber));
      }),
    );

  const read = Effect.fnUntraced(function* (session: CopySession, input: ProjectFolderCopyRead) {
    const key = `${ownerOf(session)}:source:${input.copyId}`;
    switch (input._tag) {
      case "prepare":
        return yield* withLease(
          key,
          "open",
          Effect.fnUntraced(function* (lease: Lease) {
            if (lease.projectId !== undefined && lease.projectId !== input.projectId) {
              return yield* new ProjectFolderCopyError({
                message: "The project copy source has changed.",
              });
            }
            lease.projectId = input.projectId;
            const project = yield* projectService
              .getById(input.projectId)
              .pipe(
                Effect.mapError(
                  () =>
                    new ProjectFolderCopyError({ message: "The source project is unavailable." }),
                ),
              );
            if (lease.cancelled) {
              return yield* new ProjectFolderCopyError({
                message: "The project copy was cancelled.",
              });
            }
            if (Option.isNone(project)) {
              return yield* new ProjectFolderCopyError({
                message: "The source project is unavailable.",
              });
            }
            return yield* lease.copy.prepare(input.copyId, project.value.workspaceRoot);
          }),
        );
      case "chunk":
        return yield* withLease(key, "use", (lease) =>
          lease.copy.read(input.copyId, input.offset, input.length),
        );
      case "cancel":
        return yield* withLease(key, "cancel", (lease) => lease.copy.cancelRead(input.copyId), {
          _tag: "cancelled",
        } as const);
    }
  });

  const write = Effect.fnUntraced(function* (session: CopySession, input: ProjectFolderCopyWrite) {
    const key = `${ownerOf(session)}:destination:${input.copyId}`;
    switch (input._tag) {
      case "begin":
        return yield* withLease(
          key,
          "open",
          Effect.fnUntraced(function* (lease: Lease) {
            const requestedPath = expandHomePath(input.destinationPath, home);
            if (!path.isAbsolute(requestedPath) || (isWindows && isWslSharePath(requestedPath))) {
              return yield* new ProjectFolderCopyError({
                message:
                  "Choose an absolute folder path on the destination machine. For WSL, connect to the Linux environment directly.",
              });
            }
            if (
              lease.target &&
              (lease.target.projectId !== input.projectId ||
                lease.target.title !== input.title ||
                lease.target.destinationPath !== input.destinationPath ||
                lease.target.size !== input.size ||
                lease.target.unpackedSize !== input.unpackedSize ||
                lease.target.digest !== input.digest)
            )
              return yield* new ProjectFolderCopyError({
                message: "The project copy destination has changed.",
              });
            lease.target = input;
            return (
              lease.receipt ??
              (yield* lease.copy.begin(
                input.copyId,
                path.resolve(requestedPath),
                input.size,
                input.unpackedSize,
                input.digest,
              ))
            );
          }),
        );
      case "chunk":
        return yield* withLease(key, "use", (lease) =>
          lease.copy.write(input.copyId, input.offset, input.bytes),
        );
      case "finish":
        return yield* withLease(
          key,
          "use",
          Effect.fnUntraced(function* (lease: Lease) {
            if (lease.receipt) return lease.receipt;
            if (lease.failure) return yield* lease.failure;
            if (lease.finishing)
              return yield* new ProjectFolderCopyError({
                message: "The copied project is still opening.",
                retryable: true,
              });
            const target = lease.target;
            if (!target)
              return yield* new ProjectFolderCopyError({
                message: "The project copy destination is unavailable.",
              });
            lease.finishing = true;
            const finish = Effect.fnUntraced(function* (workspaceRoot: string) {
              yield* projectService
                .create({
                  commandId: CommandId.make(`project-folder-copy:${target.projectId}`),
                  projectId: target.projectId,
                  title: target.title,
                  workspaceRoot,
                })
                .pipe(
                  Effect.mapError(
                    () =>
                      new ProjectFolderCopyError({
                        message: `The file copy is complete. Open the destination folder to register it as a project: ${workspaceRoot}`,
                      }),
                  ),
                );
              lease.receipt = { _tag: "finished", projectId: target.projectId };
              return lease.receipt;
            });
            // Once extraction commits, shutdown waits for the registration too.
            return yield* Effect.uninterruptibleMask((restore) =>
              restore(lease.copy.finish(input.copyId)).pipe(Effect.flatMap(finish)),
            ).pipe(
              // A failed finish is final. A retry after a lost reply still reports why.
              Effect.tapError((error) =>
                Effect.sync(() => {
                  if (!error.retryable) lease.failure = error;
                }),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  delete lease.finishing;
                }),
              ),
            );
          }),
        );
      case "cancel":
        return yield* withLease(key, "cancel", (lease) => lease.copy.cancelWrite(input.copyId), {
          _tag: "accepted",
        } as const);
    }
  });

  // WebSocket instrumentation covers these operations, including per-chunk calls.
  return ProjectFolderCopyService.of({ read, write });
});

// The server holds its state directory's ownership lock, so anything staged here is left over.
const removeAbandonedArchives = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(yield* stagingDirectory, { recursive: true, force: true });
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not remove unfinished project copies.", { cause }),
  ),
);

export const layer = Layer.effect(
  ProjectFolderCopyService,
  removeAbandonedArchives.pipe(Effect.andThen(make)),
);

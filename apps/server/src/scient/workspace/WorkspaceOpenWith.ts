import {
  WorkspaceOpenWithError,
  type WorkspaceOpenWithInput,
  type WorkspaceOpenWithTarget,
} from "@t3tools/contracts/scient/workspaceEntryChanges";
import { listFileApps, openFileWith } from "@t3tools/shared/hostOpenWith";
import * as Effect from "effect/Effect";

import type { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";

type ResolveEntryPath = WorkspaceFileSystem["Service"]["resolveEntryPath"];

const failure = (message: string) => new WorkspaceOpenWithError({ message });

const resolveTarget = (resolveEntryPath: ResolveEntryPath, input: WorkspaceOpenWithTarget) =>
  resolveEntryPath(input).pipe(
    Effect.mapError(() => failure(`Scient can't open ${input.relativePath} with another app.`)),
  );

export const listOpenWithApps = Effect.fn("WorkspaceOpenWith.list")(function* (
  resolveEntryPath: ResolveEntryPath,
  input: WorkspaceOpenWithTarget,
) {
  const target = yield* resolveTarget(resolveEntryPath, input);
  return yield* listFileApps(target.absolutePath);
});

export const openWith = Effect.fn("WorkspaceOpenWith.open")(function* (
  resolveEntryPath: ResolveEntryPath,
  input: WorkspaceOpenWithInput,
) {
  const target = yield* resolveTarget(resolveEntryPath, input);
  return yield* openFileWith(target.absolutePath, input.app);
});

import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { documentViewSubscription } from "./documentViewNotifications";

import { filesWithNoticeWithoutChoice } from "../../fileSurfaces/fileNoticeWithoutChoice";
import type { PendingSurfaceDepartureOptions } from "../../fileSurfaces/usePendingSurfaceDeparture";
import {
  markdownPersistenceRegistry,
  type MarkdownPersistenceRegistryState,
  type MarkdownPersistenceTarget,
} from "./markdownPersistenceRegistry";

interface WorkspaceIdentity {
  readonly environmentId: EnvironmentId | undefined;
  readonly cwd: string | undefined;
}

type GuardScope =
  | { readonly kind: "global" }
  | (WorkspaceIdentity & { readonly kind: "path" | "surface" });

interface GuardRegistry {
  readonly getSnapshot: () => readonly MarkdownPersistenceRegistryState[];
  readonly flushTarget: (target: MarkdownPersistenceTarget) => Promise<boolean>;
}

function isWorkspaceFile(file: MarkdownPersistenceTarget, workspace: WorkspaceIdentity): boolean {
  return file.environmentId === workspace.environmentId && file.cwd === workspace.cwd;
}

function scopeFiles<F extends MarkdownPersistenceTarget>(files: readonly F[], scope: GuardScope) {
  return scope.kind === "global" ? files : files.filter((file) => isWorkspaceFile(file, scope));
}

function surfaceId(file: MarkdownPersistenceTarget, scope: GuardScope): string {
  switch (scope.kind) {
    case "global":
      return projectFileOperationKey(file);
    case "surface":
      return `file:${file.relativePath}`;
    case "path":
      return file.relativePath;
  }
}

/** Shared mapping for panel paths, thread surface IDs, and cross-project departure IDs. */
export function createMarkdownPersistenceGuards(input: {
  readonly files: readonly MarkdownPersistenceRegistryState[];
  readonly registry: GuardRegistry;
  readonly subscribeToPending?: (listener: () => void) => () => void;
  readonly scope: GuardScope;
  readonly genericPendingIds: ReadonlySet<string>;
  readonly attentionWorkspace?: WorkspaceIdentity;
  readonly onAttention?: (surfaceId: string) => void;
}) {
  const select = (files: readonly MarkdownPersistenceRegistryState[]) => {
    const scoped = scopeFiles(files, input.scope);
    return {
      pendingSurfaceIds: new Set([
        ...input.genericPendingIds,
        ...scoped.filter((file) => file.pending).map((file) => surfaceId(file, input.scope)),
      ]),
      quietSurfaceIds: new Set(scoped.map((file) => surfaceId(file, input.scope))),
      attentionSurfaceIds: new Set(
        scoped.filter((file) => file.attention).map((file) => surfaceId(file, input.scope)),
      ),
    };
  };
  const snapshot = select(input.files);
  const departureOptions: PendingSurfaceDepartureOptions = {
    ...(input.subscribeToPending ? { subscribeToPending: input.subscribeToPending } : {}),
    quietSurfaceIds: snapshot.quietSurfaceIds,
    attentionSurfaceIds: snapshot.attentionSurfaceIds,
    // Guards read synchronous truth, including edits made before the next React commit.
    getPendingSurfaceIds: () => select(input.registry.getSnapshot()).pendingSurfaceIds,
    getAttentionSurfaceIds: () => select(input.registry.getSnapshot()).attentionSurfaceIds,
    getNoChoiceSurfaceIds: () =>
      new Set(
        scopeFiles(filesWithNoticeWithoutChoice(), input.scope).flatMap((file) =>
          input.scope.kind === "global"
            ? // Markdown files and other files are named differently across projects.
              [
                projectFileOperationKey(file),
                `${file.environmentId}:${file.cwd}:file:${file.relativePath}`,
              ]
            : [surfaceId(file, input.scope)],
        ),
      ),
    onFlush: (surfaceIds) => {
      const requested = new Set(surfaceIds);
      for (const file of scopeFiles(input.registry.getSnapshot(), input.scope)) {
        if (file.pending && requested.has(surfaceId(file, input.scope))) {
          void input.registry.flushTarget(file);
        }
      }
    },
    onAttention: (id) => {
      const file = scopeFiles(input.registry.getSnapshot(), input.scope).find(
        (candidate) => candidate.attention && surfaceId(candidate, input.scope) === id,
      );
      if (file === undefined) return;
      // Global guards retain every project, but may reveal a notice only in its
      // already-active owning workspace. Never open it in another thread/project.
      if (
        input.scope.kind === "global" &&
        (input.attentionWorkspace === undefined || !isWorkspaceFile(file, input.attentionWorkspace))
      )
        return;
      input.onAttention?.(
        input.scope.kind === "path" ? file.relativePath : `file:${file.relativePath}`,
      );
    },
  };
  return { ...snapshot, departureOptions };
}

// Keep panel subscription identity stable for the lifetime of its registry.
export function createGuardSource(
  registry: GuardRegistry & Pick<typeof markdownPersistenceRegistry, "subscribe">,
) {
  return { registry, subscribeToPanel: documentViewSubscription(registry.subscribe) };
}

const defaultSource = createGuardSource(markdownPersistenceRegistry);
const noSubscription = () => () => {};

export function useSelectedFilePending(
  workspace: WorkspaceIdentity,
  id: string | null,
  source = defaultSource,
) {
  const { registry, subscribeToPanel } = source;
  return useSyncExternalStore(
    id === null ? noSubscription : subscribeToPanel,
    () =>
      id !== null &&
      registry
        .getSnapshot()
        .some(
          (file) =>
            file.pending && isWorkspaceFile(file, workspace) && `file:${file.relativePath}` === id,
        ),
    () => false,
  );
}

// Chat displays attention and needs to know which files save quietly. Its
// rendered pending set contains generic files only. The live getters above
// always include document drafts, even before a render or during a flush.
function useGuardFiles(observePending: boolean, source: typeof defaultSource) {
  const { registry, subscribeToPanel } = source;
  const membership = useSyncExternalStoreWithSelector(
    registry.subscribe,
    registry.getSnapshot,
    registry.getSnapshot,
    (files) => files.map((file) => ({ ...file, pending: false })),
    (a, b) =>
      a.length === b.length &&
      a.every((file, index) => {
        const other = b[index]!;
        return (
          isWorkspaceFile(file, other) &&
          file.relativePath === other.relativePath &&
          file.attention === other.attention
        );
      }),
  );
  // Only panel presentation waits for local Ink paint. Membership, attention
  // and queued departures observe the unwrapped registry.
  const panel = useSyncExternalStore(
    observePending ? subscribeToPanel : noSubscription,
    () => (observePending ? registry.getSnapshot() : null),
    () => (observePending ? registry.getSnapshot() : null),
  );
  return panel ?? membership;
}

export function useMarkdownPersistenceGuards(
  input: WorkspaceIdentity & {
    readonly idKind: "path" | "surface";
    readonly observePending?: boolean;
    readonly genericPendingIds: ReadonlySet<string>;
    readonly onAttention?: (surfaceId: string) => void;
  },
  source = defaultSource,
) {
  const { registry } = source;
  const files = useGuardFiles(input.observePending !== false, source);
  return createMarkdownPersistenceGuards({
    files,
    subscribeToPending: registry.subscribe,
    registry,
    scope: { kind: input.idKind, environmentId: input.environmentId, cwd: input.cwd },
    genericPendingIds: input.genericPendingIds,
    ...(input.onAttention === undefined ? {} : { onAttention: input.onAttention }),
  });
}

export function useMarkdownPersistenceNavigationGuards(
  input: WorkspaceIdentity & {
    readonly genericPendingByWorkspace: ReadonlyMap<string, ReadonlySet<string>>;
    readonly onAttention?: (surfaceId: string) => void;
  },
  source = defaultSource,
) {
  const { registry } = source;
  const files = useGuardFiles(false, source);
  return createMarkdownPersistenceGuards({
    files,
    subscribeToPending: registry.subscribe,
    registry,
    scope: { kind: "global" },
    genericPendingIds: new Set(
      [...input.genericPendingByWorkspace].flatMap(([workspaceKey, ids]) =>
        [...ids].map((id) => `${workspaceKey}:${id}`),
      ),
    ),
    attentionWorkspace: { environmentId: input.environmentId, cwd: input.cwd },
    ...(input.onAttention === undefined ? {} : { onAttention: input.onAttention }),
  });
}

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  desktopWindowLocks,
  holdLock,
  type LockHold,
  runWithWindowLock,
} from "./scient/multiWindow/windowLocks";
import { onStorageKey } from "./scient/multiWindow/crossWindowMerge";
import { decodeLinkedThreadSurface } from "./linkedThreadSurface";
import { createMemoryStorage, resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import { decodeThreadSurface, type RightPanelSurface } from "./rightPanelStore";

export type ClosedView =
  | {
      kind: "panel-tab";
      threadRef: ScopedThreadRef;
      surface: Exclude<RightPanelSurface, { kind: "terminal" }>;
    }
  | { kind: "browser"; threadRef: ScopedThreadRef; snapshot: PreviewSessionSnapshot };

export type ClosedViewEntry = ClosedView & { id: string; closedAt?: number };

interface ClosedViewStoreState {
  entries: ClosedViewEntry[];
  remember: (view: ClosedView, closedAt?: number) => string;
  defer: (id: string) => void;
  remove: (id: string) => void;
  forget: (view: ClosedView) => void;
}

const sameTarget = (entry: ClosedViewEntry, view: ClosedView): boolean => {
  if (
    entry.kind !== view.kind ||
    scopedThreadKey(entry.threadRef) !== scopedThreadKey(view.threadRef)
  ) {
    return false;
  }
  switch (entry.kind) {
    case "panel-tab":
      return view.kind === "panel-tab" && entry.surface.id === view.surface.id;
    case "browser":
      return view.kind === "browser" && entry.snapshot.tabId === view.snapshot.tabId;
  }
};

// The launcher is consumed by choosing a tool. It is never a document to restore.
const isLauncher = (entry: ClosedView) =>
  entry.kind === "panel-tab" &&
  entry.surface?.kind === "scient" &&
  entry.surface.module === "new-tab";

const isPersistentView = (entry: ClosedViewEntry) =>
  entry.kind !== "browser" || entry.snapshot.profileId !== INCOGNITO_BROWSER_PROFILE_ID;

const isThreadRef = Schema.is(ScopedThreadRef);
const isSnapshot = Schema.is(PreviewSessionSnapshot);
const isAttachment = Schema.is(ChatFileAttachment);

const isClosedViewEntry = (entry: unknown): entry is ClosedViewEntry => {
  const view = entry as ClosedViewEntry | null;
  if (!view || typeof view.id !== "string" || !isThreadRef(view.threadRef)) return false;
  if (view.kind === "browser") return isSnapshot(view.snapshot);
  if (view.kind !== "panel-tab") return false;
  const surface = view.surface;
  if (!surface || typeof surface.id !== "string") return false;
  switch (surface.kind) {
    case "diff":
    case "files":
    case "pull-requests":
    case "subagents":
      return surface.id === surface.kind;
    case "preview":
      return surface.resourceId === null || typeof surface.resourceId === "string";
    case "file":
      return (
        typeof surface.relativePath === "string" &&
        (surface.revealLine === null || Number.isSafeInteger(surface.revealLine)) &&
        Number.isSafeInteger(surface.revealRequestId) &&
        (surface.attachment === undefined || isAttachment(surface.attachment))
      );
    case "device":
      return (
        (surface.title === undefined || typeof surface.title === "string") &&
        (surface.target === undefined ||
          (surface.target !== null &&
            typeof surface.target.hostId === "string" &&
            typeof surface.target.deviceId === "string" &&
            typeof surface.target.name === "string" &&
            (surface.target.platform === "ios" || surface.target.platform === "android")))
      );
    case "thread":
      return typeof surface.threadId === "string" && surface.id === `thread:${surface.threadId}`;
    case "linked-thread":
      return (
        (surface.title === null || typeof surface.title === "string") &&
        decodeLinkedThreadSurface(surface)?.id === surface.id
      );
    case "pull-request":
      return (
        typeof surface.projectId === "string" &&
        typeof surface.repository === "string" &&
        Number.isSafeInteger(surface.number) &&
        surface.number > 0 &&
        (surface.environmentId === undefined || typeof surface.environmentId === "string") &&
        (surface.host === undefined || typeof surface.host === "string") &&
        (surface.url === undefined || typeof surface.url === "string")
      );
    case "issue":
      return (
        typeof surface.projectId === "string" &&
        typeof surface.tracker === "string" &&
        typeof surface.scope === "string" &&
        typeof surface.key === "string" &&
        (surface.environmentId === undefined || typeof surface.environmentId === "string") &&
        (surface.host === undefined || typeof surface.host === "string") &&
        (surface.url === undefined || typeof surface.url === "string")
      );
    case "workflow-run":
      return (
        typeof surface.environmentId === "string" &&
        typeof surface.runId === "string" &&
        typeof surface.title === "string"
      );
    default:
      return false;
  }
};

/** A closed side chat tab saved before its surface became `thread`. */
const renamedSideChatTab = (entry: unknown): unknown => {
  const view = entry as { kind?: unknown; surface?: { kind?: unknown } | null } | null;
  if (view?.kind !== "panel-tab" || view.surface?.kind !== "side-chat") return entry;
  return { ...view, surface: decodeThreadSurface(view.surface) };
};

// SCIENT-FORK:START — order by user intent, even when unloading a browser is asynchronous.
const historyKey = "t3code:closed-views:v2";
const locks = desktopWindowLocks();
let lastClose = 0;
export function closeOrder() {
  lastClose = Math.max(lastClose + 0.001, performance.timeOrigin + performance.now());
  return lastClose;
}
function ordered(entries: ClosedViewEntry[]) {
  return entries.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)).slice(0, 20);
}

// A lock covers read + mutation + persist. Never overwrite a snapshot from another
// renderer with this window's stale array. Private entries stay in this renderer.
const updateHistory = (apply: () => void) => {
  if (!locks) {
    apply();
    return;
  }
  void runWithWindowLock(locks, historyKey, async () => {
    await useClosedViewStore.persist.rehydrate();
    apply();
  });
};
type RestoreNavigation = { id: string; navigate: () => Promise<void> };
const reservation = historyKey + ":navigating:";
export async function reopenInOrder(
  run: (reserved: ReadonlySet<string>) => Promise<void | RestoreNavigation>,
) {
  // The global lock protects selection and consumption. A navigation blocker must
  // only reserve its own workflow entry, never hold up unrelated windows.
  const plan = await runWithWindowLock(locks, historyKey + ":restore", async () => {
    const reserved = new Set<string>();
    if (locks) {
      await runWithWindowLock(locks, historyKey, async () => {
        await useClosedViewStore.persist.rehydrate();
      });
      const held = await locks.query?.().catch(() => undefined);
      for (const lock of held?.held ?? [])
        if (lock.name?.startsWith(reservation)) reserved.add(lock.name.slice(reservation.length));
    }
    const next = await run(reserved);
    let pending: LockHold | undefined;
    if (locks) {
      await runWithWindowLock(locks, historyKey, async () => {});
      if (next && useClosedViewStore.getState().entries.some((e) => e.id === next.id)) {
        pending = holdLock(locks, reservation + next.id, "exclusive");
        await pending.granted;
      }
    }
    return { next, pending };
  });
  if (!plan.next) return;
  try {
    await plan.next.navigate();
  } finally {
    if (locks && plan.pending) {
      await runWithWindowLock(locks, historyKey, async () => {});
      await plan.pending.release();
    }
  }
}
// SCIENT-FORK:END
export const useClosedViewStore = create<ClosedViewStoreState>()(
  persist(
    (write) => {
      const set = (
        update: (state: ClosedViewStoreState) => Pick<ClosedViewStoreState, "entries">,
      ) => updateHistory(() => write(update));
      return {
        entries: [],
        remember: (view, closedAt = closeOrder()) => {
          const id = randomUUID();
          if (isLauncher(view)) return id;
          set((state) => ({
            entries: ordered([
              { ...view, id, ...(locks ? { closedAt } : {}) },
              ...state.entries.filter((entry) => !sameTarget(entry, view)),
            ]),
          }));
          return id;
        },
        defer: (id) =>
          set((state) => {
            const entry = state.entries.find((entry) => entry.id === id);
            return entry
              ? {
                  entries: [
                    ...state.entries.filter((entry) => entry.id !== id),
                    {
                      ...entry,
                      closedAt: Math.min(0, ...state.entries.map((item) => item.closedAt ?? 0)) - 1,
                    },
                  ],
                }
              : state;
          }),
        remove: (id) =>
          set((state) => ({ entries: state.entries.filter((entry) => entry.id !== id) })),
        forget: (view) =>
          set((state) => {
            const entries = state.entries.filter((entry) => !sameTarget(entry, view));
            return entries.length === state.entries.length ? state : { entries };
          }),
      };
    },
    {
      name: historyKey,
      merge: (saved, current) => {
        const persisted = (saved as Partial<ClosedViewStoreState> | undefined)?.entries;
        const entries = Array.isArray(persisted)
          ? persisted.filter((entry) => entry && !isLauncher(entry))
          : [];
        return {
          ...current,
          entries: locks
            ? ordered([...entries, ...current.entries.filter((entry) => !isPersistentView(entry))])
            : entries,
        };
      },
      storage: createJSONStorage(() => {
        try {
          return resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined);
        } catch {
          return createMemoryStorage();
        }
      }),
      version: 3,
      migrate: (persisted) => {
        const entries = (persisted as Partial<Pick<ClosedViewStoreState, "entries">> | null)
          ?.entries;
        return {
          entries: Array.isArray(entries)
            ? entries.map(renamedSideChatTab).filter(isClosedViewEntry).filter(isPersistentView)
            : [],
        };
      },
      partialize: ({ entries }) => ({ entries: entries.filter(isPersistentView) }),
    },
  ),
);

if (locks) onStorageKey(historyKey, () => void useClosedViewStore.persist.rehydrate());

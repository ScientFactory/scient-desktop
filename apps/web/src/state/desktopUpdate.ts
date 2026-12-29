import { useEffect } from "react";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-react";

import { markedTextEnglish, type MarkedText } from "@t3tools/client-runtime/errors";

import { APP_VERSION } from "../branding";

type DesktopUpdateBridge = Pick<DesktopBridge, "getUpdateState" | "onUpdateState">;

const INITIAL_STATE_READ_ATTEMPT_COUNT = 3;

export class DesktopUpdateStateReadError extends Schema.TaggedError<DesktopUpdateStateReadError>()(
  "DesktopUpdateStateReadError",
  {
    attemptCount: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg`Failed to read the initial desktop update state after ${{ count: this.attemptCount }} attempts.`,
    ];
  }
}

function getDesktopUpdateBridge(): DesktopUpdateBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

// SCIENT-FORK: About requests a fresh snapshot through the existing shared subscription.
const refreshRequest = Atom.make(0);

function createDesktopUpdateStateAtom(getBridge: () => DesktopUpdateBridge | undefined) {
  const updates = Stream.callback<DesktopUpdateState | null, never, AtomRegistry.AtomRegistry>(
    (queue) =>
      Effect.gen(function* () {
        const bridge = getBridge();
        if (!bridge) {
          Queue.offerUnsafe(queue, null);
          return yield* Effect.never;
        }

        // SCIENT-FORK:START — same-version checks do not rebroadcast. Reconcile locally,
        // without asking the updater to check the feed or changing the active subscription.
        const registry = yield* AtomRegistry.AtomRegistry;
        const requests = yield* Queue.sliding<void>(1);
        let revision = 0;
        let reading = true;
        const refresh = () => {
          if (!reading) Queue.offerUnsafe(requests, undefined);
        };
        const onVisibility = () => {
          if (document.visibilityState === "visible") refresh();
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const unsubscribe = bridge.onUpdateState((state) => {
              revision++;
              Queue.offerUnsafe(queue, state);
            });
            const stopRefresh = registry.subscribe(refreshRequest, refresh);
            window.addEventListener("focus", refresh);
            document.addEventListener("visibilitychange", onVisibility);
            return () => {
              window.removeEventListener("focus", refresh);
              document.removeEventListener("visibilitychange", onVisibility);
              stopRefresh();
              unsubscribe();
            };
          }),
          (dispose) => Effect.sync(dispose),
        );

        const read = Effect.tryPromise({
          try: () => bridge.getUpdateState(),
          catch: (cause) =>
            new DesktopUpdateStateReadError({
              attemptCount: INITIAL_STATE_READ_ATTEMPT_COUNT,
              cause,
            }),
        });
        // SCIENT-FORK:END
        const initialState = yield* read.pipe(
          Effect.retry({ times: INITIAL_STATE_READ_ATTEMPT_COUNT - 1 }),
          Effect.catchTags({
            DesktopUpdateStateReadError: (error) =>
              Effect.logError(error.message, {
                error,
                errorTag: error._tag,
                attemptCount: error.attemptCount,
              }).pipe(Effect.as(null)),
          }),
        );
        // SCIENT-FORK:START — a live push wins over any older, slower IPC reply.
        if (revision === 0 && initialState !== null) Queue.offerUnsafe(queue, initialState);
        while (true) {
          reading = false;
          yield* Queue.take(requests);
          reading = true;
          const atStart = revision;
          const snapshot = yield* read.pipe(Effect.orElseSucceed(() => null));
          if (revision === atStart && snapshot !== null) Queue.offerUnsafe(queue, snapshot);
        }
        // SCIENT-FORK:END
      }),
  );

  return Atom.make(updates, { initialValue: null }).pipe(
    Atom.keepAlive,
    Atom.withLabel("desktop:update-state"),
  );
}

export const desktopUpdateStateAtom = createDesktopUpdateStateAtom(getDesktopUpdateBridge);

// SCIENT-FORK:START — refresh all subscribers when a user opens the version panel.
export function useDesktopUpdateState(options?: {
  readonly refreshOnMount: boolean;
}): DesktopUpdateState | null {
  const request = useAtomSet(refreshRequest);
  const refreshOnMount = options?.refreshOnMount;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resync with native Electron state when the version panel opens
  useEffect(() => {
    if (refreshOnMount) request((n) => n + 1);
  }, [refreshOnMount, request]);
  // SCIENT-FORK:END
  return AsyncResult.getOrElse(useAtomValue(desktopUpdateStateAtom), () => null);
}

// Derived so download progress does not re-render components that only read the version.
const runningAppVersionAtom = Atom.make(
  (get) =>
    AsyncResult.getOrElse(get(desktopUpdateStateAtom), () => null)?.currentVersion ?? APP_VERSION,
).pipe(Atom.withLabel("desktop:running-app-version"));

/** The installed app's version. A custom frontend's APP_VERSION is only its own build's. */
export function useRunningAppVersion(): string {
  return useAtomValue(runningAppVersionAtom);
}

/** `useRunningAppVersion` for code that can run before the update state has loaded. */
export async function readRunningAppVersion(
  bridge: Pick<DesktopBridge, "getUpdateState"> | undefined,
): Promise<string> {
  try {
    return (await bridge?.getUpdateState())?.currentVersion ?? APP_VERSION;
  } catch {
    return APP_VERSION;
  }
}

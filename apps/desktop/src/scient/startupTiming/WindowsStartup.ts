import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Tracer from "effect/Tracer";

type Phase =
  | "shell-start"
  | "shell-ready"
  | "electron-ready"
  | "ipc-ready"
  | "backend-requested"
  | "backend-ready"
  | "window-shown"
  | "workspace-ready";

/** Local launch milestones, separate from the coarse, opt-in update facts journal. */
export const WindowsStartup = Context.Reference<{
  readonly mark: (phase: Phase, elapsedMs?: number) => Effect.Effect<void>;
  readonly backendRequestedMs?: () => number | undefined;
  readonly awaitWarmup: Effect.Effect<void>;
}>("@t3tools/desktop/scient/startupTiming/WindowsStartup", {
  defaultValue: () => ({ mark: () => Effect.void, awaitWarmup: Effect.void }),
});

export function layer(localTracer: Tracer.Tracer, currentRunId: Effect.Effect<string>) {
  return Layer.effect(
    WindowsStartup,
    Effect.gen(function* () {
      // The shell-start fiber carries DesktopApp's runId; later window and IPC fibers may not.
      const launchId = yield* Effect.cached(currentRunId);
      const shown = yield* Deferred.make<void>();
      const workspace = yield* Deferred.make<void>();
      let requestedMs: number | undefined;
      const reached = new Set<Phase>();
      return {
        // A disconnected workspace may never hydrate. Never start that grace period during a
        // slow backend launch or in a background process with no window.
        backendRequestedMs: () => requestedMs,
        awaitWarmup: Deferred.await(shown).pipe(
          Effect.andThen(Deferred.await(workspace).pipe(Effect.timeoutOption("15 seconds"))),
          Effect.asVoid,
        ),
        // The local-only span below is the marker; do not create a second, exported span here.
        mark: Effect.fnUntraced(function* (phase: Phase, elapsedMs?: number) {
          if (reached.has(phase)) return;
          reached.add(phase);
          const sinceProcessStartMs = Math.round(elapsedMs ?? performance.now());
          if (phase === "backend-requested") requestedMs = sinceProcessStartMs;
          if (phase === "window-shown") yield* Deferred.succeed(shown, undefined);
          if (phase === "workspace-ready") yield* Deferred.succeed(workspace, undefined);
          // Isolate the marker, not the work it measures, from configured OTLP exporters.
          yield* Effect.void.pipe(
            Effect.withSpan("desktop.startup.phase", {
              attributes: { launchId: yield* launchId, phase, sinceProcessStartMs },
            }),
            Effect.withTracer(localTracer),
          );
        }),
      };
    }),
  );
}

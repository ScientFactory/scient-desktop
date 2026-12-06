import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type ResourceTelemetryHistory,
  type ResourceTelemetrySnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const monitor = vi.hoisted(() => ({
  telemetry:
    vi.fn<
      (args: {
        environmentId: EnvironmentId;
      }) => Atom.Atom<AsyncResult.AsyncResult<ResourceTelemetrySnapshot, MonitorError>>
    >(),
  history:
    vi.fn<
      (args: {
        environmentId: EnvironmentId;
        input: { windowMs: number; bucketMs: number };
      }) => Atom.Atom<AsyncResult.AsyncResult<ResourceTelemetryHistory, MonitorError>>
    >(),
  retry: vi.fn(),
}));

vi.mock("../components/settings/settingsLayout", () => ({
  SettingsSection: ({
    title,
    headerAction,
    children,
  }: {
    title: string;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section aria-label={title}>
      {headerAction}
      {children}
    </section>
  ),
}));

vi.mock("../i18n/runtime", () => ({ getFormattingLocale: () => "en" }));
vi.mock("../state/environments", () => ({ usePrimaryEnvironment: () => null }));
vi.mock("../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock("../state/server", () => ({
  serverEnvironment: {
    resourceTelemetry: monitor.telemetry,
    resourceTelemetryHistory: monitor.history,
  },
}));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => monitor.retry }));

// SCIENT-FORK:START
import { useResourceTelemetry } from "./resourceTelemetryState";
// SCIENT-FORK:END

class MonitorError extends Schema.TaggedError<MonitorError>()("MonitorError", {
  message: Schema.String,
}) {}

const environmentId = EnvironmentId.make("remote");
const startError = "The resource monitor is not available.";
const historyError = "Resource history could not start.";

function setup({ retryFails = false, holdRetry = false } = {}) {
  const readAt = DateTime.makeUnsafe(0);
  const aggregate = {
    processCount: 0,
    currentCpuPercent: 0,
    cpuTimeMs: 0,
    currentRssBytes: 0,
    peakRssBytes: 0,
    ioReadBytes: 0,
    ioWriteBytes: 0,
    ioReadBytesPerSecond: 0,
    ioWriteBytesPerSecond: 0,
    processStarts: 0,
    processExits: 0,
  };
  const source = {
    status: "healthy" as const,
    lastSampleAt: Option.some(readAt),
    lastError: Option.none<string>(),
  };
  const snapshot: ResourceTelemetrySnapshot = {
    readAt,
    sampleIntervalMs: 1000,
    processes: [],
    groups: { backend: aggregate, electron: aggregate, monitor: aggregate, allT3: aggregate },
    power: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: false,
      updatedAt: readAt,
    },
    speedLimitPercent: Option.none(),
    attribution: { readAt, entries: [] },
    health: {
      native: source,
      desktop: source,
      sidecarVersion: Option.none(),
      sidecarPid: Option.none(),
      restartCount: 1,
      collectionDurationMicros: 0,
      scannedProcessCount: 0,
      retainedProcessCount: 0,
      inaccessibleProcessCount: 0,
    },
  };
  const history: ResourceTelemetryHistory = {
    readAt,
    windowMs: 900000,
    bucketMs: 30000,
    sampleIntervalMs: 1000,
    retainedSampleCount: 0,
    buckets: [],
    topProcesses: [],
    health: snapshot.health,
  };
  let running = false;
  const telemetryQueries = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(
      Effect.suspend(() =>
        running ? Effect.succeed(snapshot) : Effect.fail(new MonitorError({ message: startError })),
      ),
    ).pipe(Atom.keepAlive),
  );
  monitor.telemetry.mockReset();
  monitor.telemetry.mockImplementation(({ environmentId }) => telemetryQueries(environmentId));
  const historyReads = vi.fn<(key: string) => void>();
  const historyQueries = Atom.family((key: string) =>
    Atom.make(
      Effect.suspend(() => {
        historyReads(key);
        return running
          ? Effect.succeed(history)
          : Effect.fail(new MonitorError({ message: historyError }));
      }),
    ).pipe(Atom.keepAlive),
  );
  monitor.history.mockReset();
  monitor.history.mockImplementation(({ environmentId, input }) =>
    historyQueries(`${environmentId}:${input.windowMs}`),
  );
  let releaseRetry = () => {};
  const retryRelease = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  monitor.retry.mockReset();
  monitor.retry.mockImplementation(async () => {
    if (holdRetry) await retryRelease;
    if (retryFails)
      return AsyncResult.failure(Cause.fail(new MonitorError({ message: "Restart failed." })));
    running = true;
    return AsyncResult.success({ accepted: true, snapshot });
  });
  const registry = AtomRegistry.make();
  return {
    registry,
    snapshot,
    historyQueries,
    historyReads,
    releaseRetry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("resource monitor retry", () => {
  // SCIENT-FORK:START
  it("stops reporting pending after an open subscription delivers its first snapshot", async () => {
    using fixture = setup();
    const telemetry = Atom.make<AsyncResult.AsyncResult<ResourceTelemetrySnapshot, MonitorError>>(
      AsyncResult.initial(true),
    );
    monitor.telemetry.mockImplementation(() => telemetry);
    function Probe() {
      const state = useResourceTelemetry(environmentId);
      return <output>{state.isPending ? "Loading resources" : "Resources ready"}</output>;
    }
    // This fixture observes the subscription hook directly, without navigation.
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <Probe />
      </RegistryContext.Provider>,
      { router: false },
    );
    await expect.element(screen.getByText("Loading resources", { exact: true })).toBeVisible();
    await act(() =>
      fixture.registry.set(telemetry, AsyncResult.success(fixture.snapshot, { waiting: true })),
    );
    expect(fixture.registry.get(telemetry).waiting).toBe(true);
    await expect.element(screen.getByText("Resources ready", { exact: true })).toBeVisible();
  });
  // SCIENT-FORK:END
});

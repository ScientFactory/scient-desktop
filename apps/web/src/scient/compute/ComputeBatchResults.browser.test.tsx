import { page } from "vitest/browser";
import {
  useComposerDraftStore,
  flushComposerDraftPersistence,
  COMPOSER_DRAFT_STORAGE_KEY,
} from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import "../../index.css";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { StrictMode, useEffect, type ReactNode } from "react";

import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import {
  EnvironmentId,
  AnalysisRuntimeId,
  AnalysisSourceRevision,
  type AnalysisRunSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  start: vi.fn(),
  cancel: vi.fn(),
  promote: vi.fn(),
  cleanup: vi.fn(),
  refresh: vi.fn(),
  openFile: vi.fn(),
  toast: vi.fn(),
  setPrompt: vi.fn(),
  citeText: vi.fn(() => true),
  artifacts: vi.fn(),
  runs: vi.fn(),
  timestampFormat: "24-hour" as "12-hour" | "24-hour" | "locale",
}));
vi.mock("~/composerHandleContext", () => ({
  useComposerHandleContext: () => ({ current: { citeText: mocks.citeText } }),
}));
vi.mock("~/state/analysis", () => ({
  analysisEnvironment: {
    runtimes: () => "runtimes",
    runEvents: () => "events",
    storage: () => "storage",
    runs: (input: unknown) => {
      mocks.runs(input);
      return "runs";
    },
    run: () => "run",
    startRun: "start",
    cancelRun: "cancel",
    promoteRun: "promote",
    cleanupRun: "cleanup",
    cleanupProject: "cleanup",
  },
}));

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts");
  const getClientSettings = () => ({
    ...DEFAULT_CLIENT_SETTINGS,
    timestampFormat: mocks.timestampFormat,
  });
  return {
    useEnvironmentSettings: () => true,
    getClientSettings,
    useClientSettings: (selector?: (settings: ReturnType<typeof getClientSettings>) => unknown) =>
      selector ? selector(getClientSettings()) : getClientSettings(),
  };
});
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: string) => mocks.values.get(atom),
  useAtomRefresh: () => mocks.refresh,
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: "start" | "cancel" | "promote" | "cleanup") => mocks[command],
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => ({
    data:
      atom === null
        ? null
        : ((mocks.values.get(atom) as { value?: unknown } | undefined)?.value ?? null),
  }),
}));

vi.mock("@tanstack/react-router", async (_actualRouter) => ({
  ...(await _actualRouter<typeof import("@tanstack/react-router")>()),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: { environmentId: string };
    children: ReactNode;
  }) => <a href={`${to}?environmentId=${search.environmentId}`}>{children}</a>,
}));

vi.mock("~/components/ui/toast", () => ({
  stackedThreadToast: (value: unknown) => value,
  toastManager: { add: mocks.toast },
}));

vi.mock("../analysis/AnalysisArtifactStrip", () => ({
  AnalysisArtifactStrip: (props: unknown) => {
    mocks.artifacts(props);
    return <div>Batch figures</div>;
  },
}));

import {
  ComputeBatchResults,
  useComputeBatchRun,
  type ComputeBatchRunOptions,
  type ComputeBatchRunModel,
  type ComputeBatchSource,
} from "./ComputeBatchResults";
import { useCancelComputeBatchRun } from "./useCancelComputeBatchRun";

const source: ComputeBatchSource = {
  environmentId: EnvironmentId.make("remote"),
  threadRef: { environmentId: "remote", threadId: "thread" } as ScopedThreadRef,
  cwd: "/project",
  relativePath: "analysis.m",
  sourceRevision: "sha256:saved",
  sourcePending: false,
  runtimeKind: "matlab",
  runtimeLabel: "MATLAB",
};
function run(
  id = "batch-1",
  status: AnalysisRunSnapshot["receipt"]["status"] = "running",
): AnalysisRunSnapshot {
  return {
    contractVersion: 1,
    projectId: "project",
    action: "run-file",
    runtime: {
      id: AnalysisRuntimeId.make("matlab:local"),
      kind: "matlab",
      label: "MATLAB",
      availability: "available",
      source: "custom",
      executablePath: "/matlab",
      version: "R2026a",
      detail: null,
      capabilities: ["run-file"],
      inspectedAt: "2026-09-15T00:00:00.000Z",
      verification: null,
    },
    source: {
      cwd: source.cwd,
      relativePath: source.relativePath,
      revision: AnalysisSourceRevision.make(source.sourceRevision),
    },
    phase: status === "running" ? "running" : "finished",
    queuePosition: null,
    diagnostics: [],
    artifacts: [],
    artifactReceipt: { status: "succeeded", failureMessage: null },
    localStorage: {
      status: "retained",
      outputBytes: 12,
      artifactBytes: 0,
      totalBytes: 12,
      removedAt: null,
    },
    receipt: {
      runId: id as AnalysisRunSnapshot["receipt"]["runId"],
      status,
      startedAt: "2026-09-15T00:00:00.000Z",
      finishedAt: status === "running" ? null : "2026-09-15T00:01:00.000Z",
      exitCode: status === "succeeded" ? 0 : null,
      failureMessage: null,
      cancellationRequested: false,
      outputTruncated: false,
      outputByteLength: 12,
      outputContentHash: null,
      output: [],
    },
  };
}
function success(value: unknown) {
  return { _tag: "Success", value };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function Harness({
  _fixture,
  pending = false,
  controls = true,
  options,
}: {
  pending?: boolean;
  controls?: boolean;
  options?: ComputeBatchRunOptions;
} & { _fixture: _Fixture }) {
  const model = useComputeBatchRun({ ...source, sourcePending: pending }, options);
  useEffect(() => {
    _fixture.publishBatch(model);
  }, [_fixture, model]);
  return <ComputeBatchResults model={model} showRunControls={controls} />;
}
async function render(_fixture: _Fixture, node: ReactNode = <Harness _fixture={_fixture} />) {
  await act(async () => await _fixture.root0.rerender(node));
}
async function click(_fixture: _Fixture, label: string) {
  const button = [..._fixture.container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function clickRunAction(_fixture: _Fixture, label: string) {
  await page
    .elementLocator(
      _fixture.container.querySelector<HTMLElement>('[aria-label="More run actions"]')!,
    )
    .click();
  await page.getByRole("menuitem", { name: label }).click();
  await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();
}
async function _setupFixture0(_fixture: _Fixture) {
  vi.clearAllMocks();
  const previousDraftState = useComposerDraftStore.getState();
  const previousDraftStorage = localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
  _fixture.stack.defer(() => {
    useComposerDraftStore.setState(previousDraftState, true);
    flushComposerDraftPersistence();
    if (previousDraftStorage === null) localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
    else localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, previousDraftStorage);
  });
  previousDraftState.setPrompt(source.threadRef, "Existing draft");
  _fixture.stack.use(
    vi.spyOn(useComposerDraftStore.getState(), "setPrompt").mockImplementation(mocks.setPrompt),
  );
  _fixture.stack.use(
    vi.spyOn(useRightPanelStore.getState(), "openFile").mockImplementation(mocks.openFile),
  );
  mocks.timestampFormat = "24-hour";
  mocks.values.clear();
  mocks.values.set("runtimes", AsyncResult.success({ runtimes: [run().runtime] }));
  mocks.values.set("events", AsyncResult.success([]));
  mocks.values.set("runs", AsyncResult.success({ runs: [], hasMore: false, nextCursor: null }));
  mocks.values.set("storage", AsyncResult.success({ totalBytes: 0, retainedRunCount: 0 }));
  mocks.start.mockResolvedValue(success(run()));
  mocks.cancel.mockResolvedValue(success(run("batch-1", "cancelled")));
  mocks.promote.mockResolvedValue(
    success({
      reused: false,
      readmeRelativePath: "results/batch/README.md",
      directoryRelativePath: "results/batch",
    }),
  );
  _fixture.container = document.createElement("div");
  document.body.append(_fixture.container);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.container, router: false }),
  );
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  _fixture.container.remove();
}

describe("Compute batch lifecycle", () => {
  it("stops a reserved run without waiting for the start response", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const pending = deferred<ReturnType<typeof success>>();
    mocks.start.mockReturnValue(pending.promise);
    mocks.cancel.mockImplementation(async ({ input }) => success(run(input.runId, "cancelled")));
    const onRunReserved = vi.fn(() => true);
    await render(_fixture, <Harness _fixture={_fixture} options={{ onRunReserved }} />);
    let started!: ReturnType<ComputeBatchRunModel["start"]>;
    await act(async () => {
      started = _fixture.batch.start();
      expect(await _fixture.batch.cancel()).toBe(true);
    });
    const reservedId = mocks.start.mock.calls[0]![0].input.runId;
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: reservedId, waitForExit: true },
    });
    expect(_fixture.batch.isStarting).toBe(true);
    await act(async () => {
      pending.resolve(success(run(reservedId, "cancelled")));
      await started;
    });
    expect(_fixture.batch.activeRun).toBeNull();
  });

  it("keeps the reserved identity after a disconnected start response without replaying", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const onRunReserved = vi.fn(() => true);
    const onStartRejected = vi.fn();
    mocks.start.mockRejectedValue(new Error("connection lost"));
    await render(
      _fixture,
      <Harness _fixture={_fixture} options={{ onRunReserved, onStartRejected }} />,
    );
    await act(async () => {
      expect(await _fixture.batch.start()).toBeNull();
    });
    expect(onRunReserved).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    expect(onStartRejected).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalled();
    expect(_fixture.batch.isStarting).toBe(false);
  });

  it("publishes the accepted run to the parent before resolving start and restores it after remount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const onRunStarted = vi.fn();
    await render(_fixture, <Harness _fixture={_fixture} options={{ onRunStarted }} />);
    await act(async () => {
      const started = await _fixture.batch.start();
      expect(onRunStarted).toHaveBeenCalledWith(started);
    });
    const saved = onRunStarted.mock.calls[0]![0] as AnalysisRunSnapshot;
    await render(_fixture, null);
    expect(mocks.cancel).not.toHaveBeenCalled();
    mocks.values.set("run", AsyncResult.success(saved));
    await render(
      _fixture,
      <Harness _fixture={_fixture} options={{ runId: saved.receipt.runId }} />,
    );
    expect(_fixture.batch.activeRun?.receipt.runId).toBe(saved.receipt.runId);
    await act(async () => {
      expect(await _fixture.batch.cancel()).toBe(true);
    });
    expect(mocks.cancel).toHaveBeenCalledWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: saved.receipt.runId },
    });
  });

  it("lets the parent close owner cancel a stored run without mounting batch results", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let cancel!: ReturnType<typeof useCancelComputeBatchRun>;
    function CloseOwner() {
      const command = useCancelComputeBatchRun(mSource);
      useEffect(() => {
        cancel = command;
      }, [command]);
      return null;
    }
    await render(_fixture, <CloseOwner />);
    expect(mocks.start).not.toHaveBeenCalled();
    await act(async () => {
      expect(
        await cancel({
          environmentId: source.environmentId,
          cwd: source.cwd,
          runId: run("stored").receipt.runId,
        }),
      ).toBe(true);
    });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: "stored" },
    });
    // A terminal response for another identity cannot dismiss this owner.
    await act(async () => {
      expect(
        await cancel({
          environmentId: source.environmentId,
          cwd: source.cwd,
          runId: run("stored").receipt.runId,
          waitForExit: true,
        }),
      ).toBe(false);
    });
    mocks.cancel.mockResolvedValue(success(run("stored", "cancelled")));
    await act(async () => {
      expect(
        await cancel({
          environmentId: source.environmentId,
          cwd: source.cwd,
          runId: run("stored").receipt.runId,
          waitForExit: true,
        }),
      ).toBe(true);
    });
  });

  it("cancels the pending new run even when the controlled ID still names its predecessor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const old = run("old", "succeeded");
    mocks.values.set("run", AsyncResult.success(old));
    const pending = deferred<ReturnType<typeof success>>();
    mocks.start.mockReturnValue(pending.promise);
    await render(_fixture, <Harness _fixture={_fixture} options={{ runId: old.receipt.runId }} />);
    let cancelled!: Promise<boolean>;
    await act(async () => {
      void _fixture.batch.start();
      cancelled = _fixture.batch.cancel();
    });
    await act(async () => {
      pending.resolve(success(run("new")));
      expect(await cancelled).toBe(true);
    });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: "new" },
    });
  });

  it("mounts passively and uses the direct batch request with the saved revision", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(
      _fixture,
      <StrictMode>
        <Harness _fixture={_fixture} />
      </StrictMode>,
    );
    expect(mocks.start).not.toHaveBeenCalled();
    await act(async () => {
      await _fixture.batch.start();
    });
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: {
        runId: expect.any(String),
        cwd: source.cwd,
        relativePath: source.relativePath,
        sourceRevision: source.sourceRevision,
        runtimeId: "matlab:local",
      },
    });
    expect(_fixture.batch.activeRun?.receipt.runId).toBe("batch-1");
    expect(_fixture.batch.canStart).toBe(false);
  });

  it("blocks unsaved sources and unavailable runtimes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture, <Harness _fixture={_fixture} pending />);
    await act(async () => {
      expect(await _fixture.batch.start()).toBeNull();
    });
    mocks.values.set("runtimes", AsyncResult.success({ runtimes: [] }));
    await render(_fixture);
    await act(async () => {
      expect(await _fixture.batch.start()).toBeNull();
    });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(_fixture.container.querySelector("a")?.getAttribute("href")).toBe(
      "/settings/scientific-computing?environmentId=remote",
    );
    expect(_fixture.container.querySelector("input")).toBeNull();
    expect(_fixture.container.textContent).not.toMatch(/Use path|Verify again/);
  });

  it("does not resurrect a finished run when the bounded event stream evicts it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await act(async () => {
      await _fixture.batch.start();
    });
    mocks.values.set("events", AsyncResult.success([run("batch-1", "succeeded")]));
    await render(_fixture);
    mocks.values.set("events", AsyncResult.success([]));
    await render(_fixture);
    expect(_fixture.batch.activeRun).toBeNull();
    expect(_fixture.batch.canStart).toBe(true);
    await act(async () => {
      expect(await _fixture.batch.cancel()).toBe(true);
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("settles a rejected pending start without issuing a phantom cancellation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const pending = deferred<unknown>();
    mocks.start.mockReturnValue(pending.promise);
    await render(_fixture);
    let cancelled!: Promise<boolean>;
    await act(async () => {
      void _fixture.batch.start();
      cancelled = _fixture.batch.cancel();
    });
    await act(async () => {
      pending.resolve({ _tag: "Failure", cause: Cause.fail(new Error("Source changed")) });
      expect(await cancelled).toBe(true);
    });
    expect(_fixture.batch.isStarting).toBe(false);
    expect(_fixture.batch.isCancelling).toBe(false);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Source changed" }),
    );
  });
});

describe("Compute batch results", () => {
  it("keeps Stop available in embedded results and targets the controlled run", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const owned = run("owned");
    mocks.values.set("events", AsyncResult.success([owned, run("other")]));
    await render(
      _fixture,
      <Harness
        _fixture={_fixture}
        controls={false}
        options={{ runId: owned.receipt.runId, onRunReserved: () => true }}
      />,
    );
    await click(_fixture, "Stop");
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: owned.receipt.runId },
    });
  });

  it("does not substitute another run's output while restoring the owned run", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const other = run("other", "succeeded");
    mocks.values.set(
      "events",
      AsyncResult.success([
        {
          ...other,
          artifacts: [{ artifactId: "other-figure", kind: "figure", representations: [] }],
          receipt: {
            ...other.receipt,
            output: [{ sequence: 1, stream: "stdout", text: "OTHER_RUN_OUTPUT" }],
          },
        },
      ]),
    );
    await render(
      _fixture,
      <Harness
        _fixture={_fixture}
        controls={false}
        options={{ runId: run("pending").receipt.runId, onRunReserved: () => true }}
      />,
    );
    expect(_fixture.container.textContent).not.toContain("OTHER_RUN_OUTPUT");
    expect(mocks.artifacts).not.toHaveBeenCalled();
    expect(_fixture.container.querySelector('[aria-label="MATLAB runs of this file"]')).toBeNull();
    expect(_fixture.container.textContent).toContain("Waiting for this run");
    expect(_fixture.container.textContent).not.toContain("Run this file to see output");
    await click(_fixture, "Stop");
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: "pending" },
    });
  });

  it("retains diagnostics, raw output, truncation and Save to project without run controls", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const completed = run("batch-1", "failed");
    const diagnostic = {
      diagnosticId: "diag-1",
      code: "MATLAB:error",
      message: "Bad input",
      relativePath: "analysis.m",
      line: 4,
      frames: [],
      related: [],
    };
    mocks.values.set(
      "events",
      AsyncResult.success([
        {
          ...completed,
          diagnostics: [diagnostic],
          receipt: {
            ...completed.receipt,
            outputTruncated: true,
            output: [{ sequence: 1, stream: "stderr", text: "raw failure" }],
          },
        },
      ]),
    );
    await render(_fixture, <Harness _fixture={_fixture} controls={false} />);
    expect(_fixture.container.textContent).toContain("Bad input");
    expect(_fixture.container.textContent).toContain("raw failure");
    expect(_fixture.container.textContent).toContain("Output was truncated");
    expect(_fixture.container.textContent).not.toContain("Run fresh");
    await click(_fixture, "analysis.m:4");
    expect(mocks.openFile).toHaveBeenCalledWith(source.threadRef, "analysis.m", 4);
    await click(_fixture, "Ask agent");
    expect(mocks.setPrompt).not.toHaveBeenCalled();
    expect(mocks.citeText).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "compute",
        text: "MATLAB:error: Bad input",
        place: { _tag: "file-run", runId: "batch-1", path: source.relativePath },
      }),
      expect.anything(),
    );
    await clickRunAction(_fixture, "Save to project");
    expect(mocks.promote).toHaveBeenCalledWith({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, runId: "batch-1" },
    });
    expect(mocks.openFile).toHaveBeenCalledWith(source.threadRef, "results/batch/README.md");
  });
  it("shows a file's last run when its tab comes back, and starts nothing", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.values.set(
      "runs",
      AsyncResult.success({
        runs: [run("earlier", "succeeded")],
        hasMore: false,
        nextCursor: null,
      }),
    );
    mocks.values.set("run", AsyncResult.success(run("earlier", "succeeded")));
    await render(_fixture, <Harness _fixture={_fixture} controls={false} />);
    await expect.poll(() => mocks.start.mock.calls.length).toBe(0);
    expect(_fixture.container.textContent).not.toContain("Run this file to see output");
  });
});

function _createFixture() {
  let _published_batch = undefined! as ComputeBatchRunModel;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get batch() {
      return _published_batch;
    },
    publishBatch(next: typeof _published_batch) {
      _published_batch = next;
      return next;
    },

    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

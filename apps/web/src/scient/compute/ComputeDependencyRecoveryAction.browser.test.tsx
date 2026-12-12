import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ReactNode } from "react";

import { Cause } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { hasRightToLeftLetter } from "@t3tools/shared/textDirection";
import {
  ComputeLanguageId,
  ComputeExecutionId,
  ComputeSessionGeneration,
  ComputeSessionId,
  ComputeToolkitId,
  EnvironmentId,
  type ComputeRuntimeInspection,
  type ComputeSessionRecord,
  type ScopedThreadRef,
} from "@t3tools/contracts";
const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  add: vi.fn(),
  get: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("~/state/compute", () => ({
  computeEnvironment: {
    refreshRuntimes: "refresh",
    addPythonLibrary: "add",
    startSession: "start",
    stopSession: "stop",
    session: "get",
  },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: "refresh" | "add" | "start" | "stop") => mocks[command],
}));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => mocks.get }));
vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: mocks.toast },
  anchoredToastManager: { add: vi.fn(), close: vi.fn() },
  stackedThreadToast: (toast: unknown) => toast,
}));
vi.mock("@tanstack/react-router", async (_actualRouter) => ({
  ...(await _actualRouter<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => (
    <a href="/settings/scientific-computing">{children}</a>
  ),
}));
import { EnglishInterfaceScope } from "../bidi/EnglishInterfaceScope";
import { ComputeDependencyRecoveryAction } from "./ComputeDependencyRecoveryAction";
import { ComputeOutputView } from "./ComputeOutputView";
import {
  ComputeContextId,
  ensureComputeContext,
  getComputeContext,
  useComputeContextStore,
} from "./computeContextStore";

const contextId = ComputeContextId.make("test-file-owner");
const environmentId = EnvironmentId.make("remote-host");
const languageId = ComputeLanguageId.make("python");
const session = {
  sessionId: ComputeSessionId.make("system-session"),
  generation: ComputeSessionGeneration.make(1),
  languageId,
  status: "ready",
  activity: "idle",
  runtime: {
    languageId,
    source: "path",
    executable: "/system/python",
    displayName: "Python",
    languageVersion: "3.14",
    architecture: null,
  },
} as ComputeSessionRecord;
const managed = { ...session.runtime!, source: "managed" as const, executable: "/managed/python" };
function inspection(): ComputeRuntimeInspection {
  return {
    contractVersion: 1,
    scope: "project",
    languages: [
      {
        descriptor: {
          languageId,
          displayName: "Python",
          sourceExtensions: [".py"],
          capabilities: ["packages"],
        },
        configuredExecutable: "/system/python",
        toolkits: [
          {
            toolkitId: ComputeToolkitId.make("python-data-and-figures"),
            languageId,
            displayName: "Scientific Python",
            summary: "Synthetic",
            required: true,
            packageRequirements: [{ name: "pandas", displayName: "pandas", minimumVersion: null }],
          },
        ],
        managedRuntime: {
          installed: true,
          selection: "existing",
          updateAvailable: false,
          runtimeVersion: "3.12",
          toolkitRevision: "synthetic",
          operation: null,
          failureMessage: null,
        },
        runtimes: [
          {
            profile: managed,
            toolkits: [],
            verification: {
              profile: managed,
              readiness: "ready",
              missingRequirements: [],
              message: null,
              packages: [{ name: "pandas", version: "2.3" }],
            },
          },
        ],
      },
    ],
  };
}

describe("confirmed managed-Python recovery action", () => {
  const onSettled = vi.fn();
  const render = async (_fixture: _Fixture) => {
    await act(
      async () =>
        await _fixture.root0.rerender(
          <ComputeDependencyRecoveryAction
            contextId={contextId}
            session={session}
            moduleName="pandas"
            executable={managed.executable}
            onSettled={onSettled}
          />,
        ),
    );
  };
  const click = async (_fixture: _Fixture, text: string) => {
    const button = [..._fixture.container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    expect(button).toBeDefined();
    await act(() => button!.click());
  };
  async function _setupFixture0(_fixture: _Fixture) {
    vi.clearAllMocks();
    useComputeContextStore.setState({ bindings: {} });
    ensureComputeContext({ contextId, environmentId, cwd: "/remote/project", ownerKey: "file.py" });
    useComputeContextStore
      .getState()
      .reserveSession({ contextId, sessionId: session.sessionId, generation: session.generation });
    useComputeContextStore
      .getState()
      .bindSession({ contextId, sessionId: session.sessionId, generation: session.generation });
    mocks.refresh.mockResolvedValue({ _tag: "Success", value: inspection() });
    mocks.get.mockResolvedValue({ _tag: "Success", value: session });
    mocks.stop.mockImplementation(async ({ input }: { input: { sessionId: string } }) => ({
      _tag: "Success",
      value: { ...session, sessionId: input.sessionId, status: "stopped" },
    }));
    mocks.start.mockImplementation(async ({ input }: { input: { sessionId: string } }) => ({
      _tag: "Success",
      value: { ...session, sessionId: input.sessionId, runtime: managed },
    }));
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    vi.unstubAllGlobals();
  }
  it.each([true, false])(
    "only an owned error result exposes the recovery action: %s",
    async (owned) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await act(
        async () =>
          await _fixture.root0.rerender(
            <ComputeOutputView
              session={session}
              executionId={ComputeExecutionId.make("failed-run")}
              cwd="/remote/project"
              environmentId={environmentId}
              threadRef={{} as ScopedThreadRef}
              runtimeInspection={inspection()}
              {...(owned ? { dependencyRecovery: { contextId, onSettled } } : {})}
              outputs={[
                {
                  _tag: "diagnostic",
                  sequence: 1,
                  observedAt: "2026-09-17T00:00:00Z",
                  diagnostic: {
                    errorName: "ModuleNotFoundError",
                    message: "No module named 'pandas'",
                    traceback: [],
                    frames: [],
                  },
                },
              ]}
            />,
          ),
      );
      expect(_fixture.container.textContent?.includes("Use managed Python")).toBe(owned);
      expect(_fixture.container.textContent?.includes("Add pandas")).toBe(owned);
      expect(_fixture.container.textContent).toContain("ModuleNotFoundError");
      expect(mocks.start).not.toHaveBeenCalled();
    },
  );
  it("refreshes the owning host and starts the explicit managed executable in one step", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await click(_fixture, "Use managed Python");
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { cwd: "/remote/project", refresh: true },
    });
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        cwd: "/remote/project",
        sessionId: expect.any(String),
        languageId,
        executable: "/managed/python",
      },
    });
    expect(getComputeContext(contextId)).toMatchObject({
      lifecycle: "live",
      sessionId: mocks.start.mock.calls[0]![0].input.sessionId,
    });
    expect(onSettled).toHaveBeenCalledOnce();
  });
  it.each(["managed generation changed", "session busy"])(
    "does not stop the current session after %s",
    async (change) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      if (change === "managed generation changed") {
        const data = inspection();
        const language = data.languages[0]!;
        const candidate = language.runtimes[0]!;
        const profile = { ...managed, executable: "/managed/new-generation/python" };
        mocks.refresh.mockResolvedValue({
          _tag: "Success",
          value: {
            ...data,
            languages: [
              {
                ...language,
                runtimes: [
                  { ...candidate, profile, verification: { ...candidate.verification, profile } },
                ],
              },
            ],
          },
        });
      } else {
        mocks.get.mockResolvedValue({
          _tag: "Success",
          value: { ...session, activity: "busy" },
        });
      }
      await render(_fixture);
      await click(_fixture, "Use managed Python");
      expect(mocks.start).not.toHaveBeenCalled();
      expect(mocks.stop).not.toHaveBeenCalled();
      expect(getComputeContext(contextId)).toMatchObject({
        sessionId: session.sessionId,
        lifecycle: "live",
      });
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    },
  );
  it("checks session activity after a deferred runtime check, without stopping work that became busy", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let resolve!: (value: unknown) => void;
    let current = session;
    mocks.refresh.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    mocks.get.mockImplementation(async () => ({ _tag: "Success", value: current }));
    await render(_fixture);
    await click(_fixture, "Use managed Python");
    expect(mocks.get).not.toHaveBeenCalled();
    current = { ...session, activity: "busy" };
    await act(() => {
      resolve({ _tag: "Success", value: inspection() });
    });
    expect(mocks.get).toHaveBeenCalledOnce();
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(getComputeContext(contextId)).toMatchObject({
      sessionId: session.sessionId,
      lifecycle: "live",
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: expect.stringContaining("busy") }),
    );
  });
});

// The chat and notebooks show this action in the app language; Compute's own surfaces in English.
describe("recovery failure messages follow the surface's language", () => {
  it.each([
    ["the app language outside Compute", false, true],
    ["English inside Compute", true, false],
  ])("reports a refused stop in %s", async (_label, insideCompute, hebrew) => {
    vi.clearAllMocks();
    useComputeContextStore.setState({ bindings: {} });
    ensureComputeContext({ contextId, environmentId, cwd: "/remote/project", ownerKey: "file.py" });
    useComputeContextStore
      .getState()
      .reserveSession({ contextId, sessionId: session.sessionId, generation: session.generation });
    useComputeContextStore
      .getState()
      .bindSession({ contextId, sessionId: session.sessionId, generation: session.generation });
    mocks.refresh.mockResolvedValue({ _tag: "Success", value: inspection() });
    mocks.get.mockResolvedValue({ _tag: "Success", value: session });
    // A refusal the server sends without an error message.
    mocks.stop.mockResolvedValue({ _tag: "Failure", cause: Cause.fail({ reason: "refused" }) });
    const action = (
      <ComputeDependencyRecoveryAction
        contextId={contextId}
        session={session}
        moduleName="pandas"
        executable={managed.executable}
        onSettled={() => {}}
      />
    );
    await using screen = await _fixtureRender(
      insideCompute ? <EnglishInterfaceScope>{action}</EnglishInterfaceScope> : action,
      { router: false, locale: "he" },
    );
    const button = [...screen.container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Python"),
    );
    expect(button).toBeDefined();
    await act(() => button!.click());
    const toast = mocks.toast.mock.calls.at(-1)?.[0] as { title: string; description: string };
    expect([hasRightToLeftLetter(toast.title), hasRightToLeftLetter(toast.description)]).toEqual([
      hebrew,
      hebrew,
    ]);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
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

import "../../index.css";

import { render as _fixtureRender, act } from "../../../test/render";
import {
  ComputeLanguageId,
  ComputeSessionGeneration,
  ComputeSessionId,
  type ComputeLanguageRuntimeInspection,
  type ComputeManagedRuntimeStatus,
} from "@t3tools/contracts/scient-compute";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ReactNode } from "react";

import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  languages: [] as ComputeLanguageRuntimeInspection[],
  managedStatus: null as ComputeManagedRuntimeStatus | null,
  sessions: [] as unknown[],
  start: vi.fn(),
  stop: vi.fn(),
  submit: vi.fn(),
  refresh: vi.fn(),
  runRequested: vi.fn(),
}));
vi.mock("~/hooks/useSettings", async (original) => ({
  ...(await original<typeof import("~/hooks/useSettings")>()),
  useEnvironmentSettings: () => ({ languages: { python: { executable: "" } } }),
}));
vi.mock("~/state/query", async (original) => ({
  ...(await original<typeof import("~/state/query")>()),
  useEnvironmentQuery: (query: string) => ({
    data:
      query === "runtimes"
        ? { languages: mocks.languages }
        : query === "sessions"
          ? mocks.sessions
          : query === "managed-status"
            ? mocks.managedStatus
            : null,
    isPending: false,
    isSuccess: true,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("~/state/use-atom-command", async (original) => ({
  ...(await original<typeof import("~/state/use-atom-command")>()),
  useAtomCommand: (command: unknown) =>
    command === computeEnvironment.startSession
      ? mocks.start
      : command === computeEnvironment.stopSession
        ? mocks.stop
        : command === computeEnvironment.submitExecution
          ? mocks.submit
          : mocks.refresh,
}));
vi.mock("~/components/ui/button", { spy: true });
import { Button } from "~/components/ui/button";

function buttonProps() {
  return vi.mocked(Button).mock.calls.map(([props]) => props);
}

import { PYTHON_COMPUTE_SOURCE } from "./computeSourceLanguage";
import { computeEnvironment } from "~/state/compute";

import { ComputeFileActions } from "./ComputeFileActions";
import {
  ensureComputeContext,
  useComputeContextStore,
  type ComputeContextId,
} from "./computeContextStore";

const testEnvironmentId = EnvironmentId.make("remote-server");
const testContextId = "compute-file-test" as ComputeContextId;

function runtime(
  source: "managed" | "path",
  ready = true,
): ComputeLanguageRuntimeInspection["runtimes"][number] {
  const profile = {
    languageId: ComputeLanguageId.make("python"),
    executable: `/${source}/python`,
    languageVersion: "3.12.13",
    architecture: null,
    displayName: "Python",
    source,
  };
  return {
    profile,
    verification: {
      profile,
      readiness: ready ? "ready" : "missing-requirement",
      missingRequirements: ready ? [] : ["ipykernel"],
      message: null,
      packages: [],
    },
    toolkits: [],
  };
}
function setRuntimeCandidates(candidates = [runtime("managed")], language = PYTHON_COMPUTE_SOURCE) {
  mocks.languages = [
    {
      descriptor: {
        languageId: language.languageId,
        displayName: language.displayName,
        sourceExtensions: [],
        capabilities: [],
      },
      configuredExecutable: null,
      managedRuntime: mocks.managedStatus,
      toolkits: [],
      runtimes: candidates,
    },
  ];
}
async function render(
  _fixture: _Fixture,
  candidates = [runtime("managed")],
  contextId?: ComputeContextId,
  language = PYTHON_COMPUTE_SOURCE,
) {
  setRuntimeCandidates(candidates, language);
  await _renderMarkup(
    _fixture,
    <ComputeFileActions
      language={language}
      environmentId={testEnvironmentId}
      cwd="/project"
      relativePath="test.py"
      contents="print(1)"
      sourceRevision="revision-1"
      sourcePending={false}
      selection={null}
      editorSelection={null}
      {...(contextId === undefined ? {} : { contextId })}
      onRunRequested={mocks.runRequested}
      onShowMatlabOneShot={vi.fn()}
      onExecutionSubmitted={vi.fn()}
    />,
  );
  return buttonProps().findLast((button) => button["aria-label"] === "Run file")!;
}

describe("Python file run actions", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    for (const [name, value] of [
      ["sessions", "sessions"],
      ["events", "events"],
      ["runtimes", "runtimes"],
      ["managedRuntime", "managed-status"],
    ] as const) {
      const spy = vi.spyOn(computeEnvironment, name).mockReturnValue(value as never);
      _fixture.stack.defer(() => spy.mockRestore());
    }
    _fixture.cleanup.defer(() => {
      vi.mocked(Button).mockClear();
    });
    vi.clearAllMocks();
    mocks.managedStatus = null;
    mocks.sessions = [];
    mocks.stop.mockReset();
    mocks.start.mockResolvedValue({
      _tag: "Success",
      value: { sessionId: ComputeSessionId.make("new-session"), generation: 1 },
    });
    mocks.submit.mockResolvedValue({ _tag: "Success", value: {} });
    useComputeContextStore.setState({ bindings: {} });
  }

  it("resolves the current default on the correct server instead of pinning a cached executable", async () => {
    await using _fixture = _createFixture();
    await _setupFixture0(_fixture);

    const button = await render(_fixture);
    expect(button.disabled).toBe(false);
    // Invoke the real event handler without launching a browser or executing Python.
    button.onClick?.({} as Parameters<NonNullable<typeof button.onClick>>[0]);
    await vi.waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    expect(mocks.runRequested).toHaveBeenCalledOnce();
    expect(mocks.start).toHaveBeenCalledWith({
      environmentId: "remote-server",
      input: {
        cwd: "/project",
        sessionId: expect.any(String),
        languageId: "python",
        executable: null,
        owner: { _tag: "file", path: "test.py" },
      },
    });
    expect(mocks.submit.mock.calls[0]?.[0].input).toMatchObject({
      sessionId: "new-session",
      code: "print(1)",
    });
  });

  it("never lets a borrowed script stop the Console it runs in", async () => {
    await using _fixture = _createFixture();
    await _setupFixture0(_fixture);

    await render(_fixture);
    const sessionId = ComputeSessionId.make("console-session");
    const generation = ComputeSessionGeneration.make(1);
    const consoleId = "compute-console-test" as ComputeContextId;
    ensureComputeContext({
      contextId: consoleId,
      environmentId: testEnvironmentId,
      cwd: "/project",
      ownerKey: "console",
    });
    ensureComputeContext({
      contextId: testContextId,
      environmentId: testEnvironmentId,
      cwd: "/project",
      ownerKey: "file",
    });
    const store = useComputeContextStore.getState();
    store.reserveSession({ contextId: consoleId, sessionId, generation });
    store.bindSession({ contextId: consoleId, sessionId, generation });
    store.borrowSession({ contextId: testContextId, sessionId, generation });
    mocks.sessions = [
      {
        sessionId,
        generation: 1,
        languageId: "python",
        label: "Python",
        workingDirectory: "/project",
        status: "ready",
        activity: "idle",
        runtime: runtime("managed").profile,
        updatedAt: "2026-09-15T00:00:00.000Z",
      },
    ];
    mocks.start.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail({ reason: "capacity-reached", message: "One slot in use" }),
    });

    const container = document.createElement("div");
    const root = _fixture.stack.use(await _fixtureRender(null, { container: container }));
    try {
      await act(
        async () =>
          await root.rerender(
            <ComputeFileActions
              language={PYTHON_COMPUTE_SOURCE}
              environmentId={testEnvironmentId}
              cwd="/project"
              relativePath="test.py"
              contents="print(1)"
              sourceRevision="revision-1"
              sourcePending={false}
              selection={null}
              editorSelection={null}
              contextId={testContextId}
              onRunRequested={mocks.runRequested}
              onShowMatlabOneShot={vi.fn()}
              onExecutionSubmitted={vi.fn()}
            />,
          ),
      );
      await page.getByRole("button", { name: "Choose Python code to run" }).last().click();
      await page.getByRole("menuitem", { name: "Run fresh", exact: true }).click();
      await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1));
      await page.getByRole("button", { name: "Choose a compute session to stop" }).click();
      await expect
        .element(page.getByRole("menuitem", { name: "No other sessions" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("menuitem", { name: "Stop this session and run fresh…" }))
        .not.toBeInTheDocument();
      expect(mocks.stop).not.toHaveBeenCalled();
    } finally {
      await act(async () => await root.unmount());
    }
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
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

async function _renderMarkup(_fixture: _Fixture, ui: ReactNode): Promise<string> {
  const screen = _fixture.stack.use(await _fixtureRender(ui, {}));
  return screen.container.innerHTML;
}

import { render as _fixtureRender, type Screen, act } from "../../../test/render";

import {
  ConversationImportId,
  ScientConversationImportError,
  type ScientConversationImportConfirmRequest,
  type ScientConversationImportPreview,
} from "@t3tools/contracts/scientConversationImport";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { useSyncExternalStore } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

const {
  createConversationImportUpload,
  uploadConversationFile,
  previewConversationImport,
  confirmConversationImport,
  cancelConversationImport,
  toastAdd,
  navigate,
} = vi.hoisted(() => ({
  createConversationImportUpload: vi.fn(),
  uploadConversationFile: vi.fn(),
  previewConversationImport: vi.fn(),
  confirmConversationImport: vi.fn(),
  cancelConversationImport: vi.fn(),
  toastAdd: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("./client", () => ({
  createConversationImportUpload,
  uploadConversationFile,
  previewConversationImport,
  confirmConversationImport,
  cancelConversationImport,
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: toastAdd } }));
vi.mock("@tanstack/react-router", async (_actualRouter) => ({
  ...(await _actualRouter<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const local = EnvironmentId.make("4b1b7c1e-8d1f-4a5e-9b0e-0c9f5f1d2a3b");
const remote = EnvironmentId.make("9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e");
const state = vi.hoisted(() => ({
  environmentIds: [] as EnvironmentId[],
  offline: [] as EnvironmentId[],
  projectModel: "codex/gpt-5-mini",
}));
const connected = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
function setConnectedEnvironments(ids: EnvironmentId[]) {
  state.environmentIds = ids;
  for (const listener of connected.listeners) listener();
}
function setOffline(ids: EnvironmentId[]) {
  state.offline = ids;
  for (const listener of connected.listeners) listener();
}

function provider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-28T00:00:00.000Z",
    models: [
      { slug: "gpt-5", name: "GPT-5", isCustom: false, isDefault: true, capabilities: null },
      { slug: "gpt-5-mini", name: "GPT-5 mini", isCustom: false, capabilities: null },
    ],
    slashCommands: [],
    skills: [],
  };
}

function config(): ServerConfig {
  return {
    providers: [provider()],
    settings: DEFAULT_SERVER_SETTINGS,
  } as unknown as ServerConfig;
}

vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: undefined,
    handleNewThread: async () => null,
    routeDraftId: null,
    routeThreadRef: null,
  }),
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [
    {
      id: ProjectId.make("project-1"),
      environmentId: local,
      title: "Field study",
      defaultModelSelection: {
        instanceId: ProviderInstanceId.make(state.projectModel.split("/")[0]!),
        model: state.projectModel.split("/")[1]!,
      },
    },
    {
      id: ProjectId.make("project-2"),
      environmentId: local,
      title: "Lab notes",
      defaultModelSelection: null,
    },
    {
      id: ProjectId.make("project-3"),
      environmentId: remote,
      title: "Survey",
      defaultModelSelection: null,
    },
  ],
  useThreadShells: () => [],
  // Connected environments are a subscription, as the real atom is.
  useServerConfigs: () => {
    const ids = useSyncExternalStore(
      (listener) => {
        connected.listeners.add(listener);
        return () => connected.listeners.delete(listener);
      },
      () => state.environmentIds,
    );
    return new Map(ids.map((id) => [id, config()]));
  },
}));
vi.mock("../../state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/environments")>();
  const entities = await import("../../state/entities");
  return {
    ...actual,
    // Provider statuses derive from the server configs, as the real atom does; the mocked
    // configs are full server configs.
    useEnvironmentProviders: () =>
      new Map(
        [...entities.useServerConfigs()].map(([id, config]) => [
          id,
          (config as ServerConfig).providers,
        ]),
      ),
    // Connection state is a subscription too; a dropped environment keeps its config.
    useEnvironments: () => {
      const offline = useSyncExternalStore(
        (listener) => {
          connected.listeners.add(listener);
          return () => connected.listeners.delete(listener);
        },
        () => state.offline,
      );
      const environments = [
        { environmentId: local, label: "Local" },
        { environmentId: remote, label: "Lab workstation" },
      ].map((environment) => ({
        ...environment,
        connection: {
          phase: offline.includes(environment.environmentId) ? "reconnecting" : "connected",
        },
      }));
      return { environments };
    },
    usePrimaryEnvironmentId: () => local,
  };
});

const { ConversationImportDialogHost } = await import("./ConversationImportDialog");
const {
  dropConversationImportFile,
  replaceConversationImportSource,
  requestConversationImport,
  useConversationImportRequests,
} = await import("./requests");

const importId = ConversationImportId.make("cimp_00000000-0000-4000-8000-000000000001");
const secondImportId = ConversationImportId.make("cimp_00000000-0000-4000-8000-000000000002");

function previewOf(
  overrides: Partial<ScientConversationImportPreview> = {},
): ScientConversationImportPreview {
  return {
    importId,
    kind: "scic",
    fileName: "field-notes.scic",
    package: { packageSha256: `sha256:${"a".repeat(64)}` },
    conversation: {
      title: "Field notes",
      createdAt: "2026-09-27T10:00:00.000Z",
      updatedAt: "2026-09-27T10:00:00.000Z",
      provider: "codex",
      model: "gpt-5",
    },
    counts: {
      messages: 1,
      attachments: 2,
      reasoning: 0,
      workLogEntries: 0,
      proposedPlans: 0,
      questionAnswers: 0,
    },
    omissions: [],
    warnings: [],
    markdownIssues: [],
    expiresAt: 0,
    ...overrides,
  } as unknown as ScientConversationImportPreview;
}

function committedResult(request: ScientConversationImportConfirmRequest) {
  return {
    importId: request.importId,
    threadId: ThreadId.make("thread-9"),
    destination: request.destination,
    messageCount: 1,
    attachmentCount: 2,
  };
}

async function _setupFixture0(_fixture: _Fixture) {
  state.environmentIds = [local];
  state.offline = [];
  state.projectModel = "codex/gpt-5-mini";
  useConversationImportRequests.setState({ nextId: 0, queue: [], replaceable: false });
  for (const mock of [
    createConversationImportUpload,
    uploadConversationFile,
    previewConversationImport,
    confirmConversationImport,
    cancelConversationImport,
    toastAdd,
    navigate,
  ]) {
    mock.mockReset();
  }
  let uploads = 0;
  createConversationImportUpload.mockImplementation(async () => ({
    importId: uploads++ === 0 ? importId : secondImportId,
    url: "http://127.0.0.1/api/scient/conversation-import/v1/upload/token",
    relativeUrl: "/api/scient/conversation-import/v1/upload/token",
    expiresAt: 0,
  }));
  uploadConversationFile.mockResolvedValue(undefined);
  previewConversationImport.mockResolvedValue(previewOf());
  cancelConversationImport.mockResolvedValue({ _tag: "cancelled" });
  confirmConversationImport.mockImplementation(async (_environmentId, request) =>
    committedResult(request),
  );
  navigate.mockResolvedValue(undefined);
  _fixture.container = document.createElement("div");
  document.body.append(_fixture.container);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.container, router: false }),
  );
}

async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  _fixture.container.remove();
  delete (window as { desktopBridge?: unknown }).desktopBridge;
  vi.unstubAllGlobals();
}

async function flush() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function openWith(_fixture: _Fixture, file: File, suspended = false) {
  await act(
    async () =>
      await _fixture.root0.rerender(<ConversationImportDialogHost suspended={suspended} />),
  );
  await act(async () => requestConversationImport({ _tag: "browser-file", file }));
  await flush();
}

const scic = () => new File(["archive"], "field-notes.scic");
const opened = { token: "token-1", fileName: "field-notes.scic", sizeBytes: 7 };
const opened2 = { token: "token-2", fileName: "more-notes.scic", sizeBytes: 7 };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
const alerts = () =>
  [...document.querySelectorAll('[role="alert"]')].map((element) => element.textContent);
const title = () => dialog()?.querySelector("[data-slot='dialog-title']")?.textContent;
const statusText = () => document.querySelector('p[role="status"]')?.textContent;

/**
 * A desktop that keeps the real contract: each upload is an attempt; a cancel
 * stops that attempt only (or keeps it from starting); a release forgets the
 * file. Uploads wait until settled or cancelled while `holding`.
 */
function fakeDesktop() {
  type Request = { readonly token: string; readonly attemptId: string; readonly url: string };
  const cancelledResult = { _tag: "failed", reason: "cancelled" } as const;
  const released = new Set<string>();
  const cancelled = new Set<string>();
  const inFlight = new Map<string, (result: unknown) => void>();
  const desktop = {
    holding: true,
    uploads: [] as Request[],
    bridge: {
      uploadOpenedConversationFile: vi.fn(async (request: Request) => {
        desktop.uploads.push(request);
        if (released.has(request.token)) return { _tag: "failed", reason: "file-unavailable" };
        if (cancelled.delete(request.attemptId)) return cancelledResult;
        if (!desktop.holding) return { _tag: "uploaded" };
        return new Promise((resolve) => inFlight.set(request.attemptId, resolve));
      }),
      cancelOpenedConversationFileUpload: vi.fn(
        async (request: { readonly token: string; readonly attemptId: string }) => {
          const settle = inFlight.get(request.attemptId);
          if (settle === undefined) cancelled.add(request.attemptId);
          inFlight.delete(request.attemptId);
          settle?.(cancelledResult);
        },
      ),
      releaseOpenedConversationFile: vi.fn(async (request: { readonly token: string }) => {
        released.add(request.token);
        for (const settle of inFlight.values()) settle(cancelledResult);
        inFlight.clear();
      }),
    },
  };
  Object.assign(window, { desktopBridge: desktop.bridge });
  return desktop;
}

async function chooseProject(label: string) {
  const trigger = dialog()!.querySelector<HTMLElement>('[data-slot="select-trigger"]')!;
  await act(async () => trigger.click());
  const item = [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(
    (candidate) => candidate.textContent === label,
  );
  expect(item, label).toBeDefined();
  await act(async () => {
    item!.click();
    await Promise.resolve();
  });
  await flush();
}

describe("ConversationImportDialog", () => {
  it("imports on the model a new chat in that project would use, then opens it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await openWith(_fixture, scic());
    await act(async () => button("Import")!.click());
    await flush();
    expect(confirmConversationImport).toHaveBeenCalledWith(local, {
      importId,
      packageSha256: `sha256:${"a".repeat(64)}`,
      destination: {
        projectId: "project-1",
        modelSelection: { instanceId: "codex", model: "gpt-5-mini" },
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
    });
    expect(toastAdd).toHaveBeenCalledWith({ type: "success", title: "Conversation imported" });
    expect(navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: expect.objectContaining({ threadId: "thread-9" }),
    });
    expect(dialog()).toBeNull();
    expect(cancelConversationImport).not.toHaveBeenCalled();
  });

  it("stops, and never sends the file elsewhere, when the destination disappears", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    state.environmentIds = [local, remote];
    previewConversationImport.mockReturnValue(new Promise(() => {}));
    await openWith(_fixture, scic());
    expect(statusText()).toBe("Checking the file…");

    await act(async () => setConnectedEnvironments([remote]));
    await flush();

    expect(createConversationImportUpload).toHaveBeenCalledOnce();
    expect(uploadConversationFile).toHaveBeenCalledOnce();
    expect(cancelConversationImport).toHaveBeenCalledWith(local, importId);
    expect(alerts()).toEqual([
      "That project's environment is no longer available. Choose another project.",
    ]);
    expect(button("Try again")).toBeUndefined();
    expect(button("Import")?.disabled).toBe(true);

    // It stays stopped when the remaining environments change again.
    await act(async () => setConnectedEnvironments([remote, EnvironmentId.make("third")]));
    await flush();
    expect(createConversationImportUpload).toHaveBeenCalledOnce();
  });

  it("stops when the destination's connection drops, and resends only on Try again", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let signal: AbortSignal | undefined;
    uploadConversationFile.mockImplementation(
      (_url: string, _file: File, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = options.signal;
          options.signal.addEventListener("abort", () =>
            reject(new DOMException("cancelled", "AbortError")),
          );
        }),
    );
    await openWith(_fixture, scic());
    expect(statusText()).toBe("Sending the file…");

    // The config stays cached while the connection is down.
    await act(async () => setOffline([local]));
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(cancelConversationImport).toHaveBeenCalledWith(local, importId);
    const lost = "Lost the connection to This device. Choose another project or try again.";
    expect(alerts()).toEqual([lost]);
    expect(button("Try again")).toBeUndefined();

    // Reconnecting offers Try again but does not resend by itself.
    uploadConversationFile.mockResolvedValue(undefined);
    await act(async () => setOffline([]));
    await flush();
    expect(createConversationImportUpload).toHaveBeenCalledOnce();
    expect(alerts()).toEqual([lost]);

    await act(async () => button("Try again")!.click());
    await flush();
    expect(createConversationImportUpload).toHaveBeenCalledTimes(2);
    expect(createConversationImportUpload).toHaveBeenLastCalledWith(
      local,
      "field-notes.scic",
      7,
      undefined,
    );
    expect(alerts()).toEqual([]);
    expect(button("Import")?.disabled).toBe(false);
  });

  it("stops a desktop upload on Cancel before releasing the staged import", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const calls: string[] = [];
    let settle: (result: unknown) => void = () => {};
    const uploadOpenedConversationFile = vi.fn(
      (_request: { readonly token: string; readonly attemptId: string }) =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const cancelOpenedConversationFileUpload = vi.fn(async () => {
      calls.push("desktop");
      settle({ _tag: "failed", reason: "cancelled" });
    });
    cancelConversationImport.mockImplementation(async () => {
      calls.push("server");
      return { _tag: "cancelled" };
    });
    Object.assign(window, {
      desktopBridge: { uploadOpenedConversationFile, cancelOpenedConversationFileUpload },
    });
    await act(async () => await _fixture.root0.rerender(<ConversationImportDialogHost />));
    await act(async () => requestConversationImport({ _tag: "desktop-file", file: opened }));
    await flush();
    expect(uploadOpenedConversationFile).toHaveBeenCalledOnce();

    await act(async () => button("Cancel")!.click());
    await flush();
    expect(cancelOpenedConversationFileUpload).toHaveBeenCalledWith({
      token: "token-1",
      attemptId: uploadOpenedConversationFile.mock.calls[0]![0].attemptId,
    });
    expect(cancelConversationImport).toHaveBeenCalledWith(local, importId);
    expect(calls).toEqual(["desktop", "server"]);
    expect(dialog()).toBeNull();
    expect(toastAdd).not.toHaveBeenCalled();
  });

  it("sends an opened file again when the destination changes during its upload", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    state.environmentIds = [local, remote];
    const desktop = fakeDesktop();
    await act(async () => await _fixture.root0.rerender(<ConversationImportDialogHost />));
    await act(async () => requestConversationImport({ _tag: "desktop-file", file: opened }));
    await flush();
    expect(desktop.uploads).toHaveLength(1);
    expect(statusText()).toBe("Sending the file…");

    desktop.holding = false;
    await chooseProject("Survey");

    const [first, second] = desktop.uploads;
    expect(desktop.uploads).toHaveLength(2);
    expect(desktop.bridge.cancelOpenedConversationFileUpload).toHaveBeenCalledWith({
      token: "token-1",
      attemptId: first!.attemptId,
    });
    expect(cancelConversationImport).toHaveBeenCalledWith(local, importId);
    expect(second!.token).toBe("token-1");
    expect(second!.attemptId).not.toBe(first!.attemptId);
    expect(createConversationImportUpload).toHaveBeenLastCalledWith(
      remote,
      "field-notes.scic",
      7,
      undefined,
    );
    expect(previewConversationImport).toHaveBeenCalledWith(remote, secondImportId);
    expect(title()).toBe("Import “Field notes”");
    expect(alerts()).toEqual([]);
    expect(desktop.bridge.releaseOpenedConversationFile).not.toHaveBeenCalled();
  });

  it("gives up an opened file when its dialog closes or another file replaces it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const desktop = fakeDesktop();
    desktop.holding = false;
    await act(async () => await _fixture.root0.rerender(<ConversationImportDialogHost />));
    await act(async () => requestConversationImport({ _tag: "desktop-file", file: opened }));
    await flush();
    expect(button("Import")?.disabled).toBe(false);
    expect(desktop.bridge.releaseOpenedConversationFile).not.toHaveBeenCalled();

    await act(async () => dropConversationImportFile(scic()));
    await flush();
    expect(desktop.bridge.releaseOpenedConversationFile).toHaveBeenCalledWith({
      token: "token-1",
    });

    await act(async () => requestConversationImport({ _tag: "desktop-file", file: opened2 }));
    await act(async () => button("Cancel")!.click());
    await flush();
    // The next queued file opens; closing it gives it up too.
    expect(desktop.bridge.releaseOpenedConversationFile).toHaveBeenCalledTimes(1);
    await act(async () => button("Cancel")!.click());
    await flush();
    expect(desktop.bridge.releaseOpenedConversationFile).toHaveBeenLastCalledWith({
      token: "token-2",
    });
    expect(dialog()).toBeNull();
  });

  it("never starts a queued desktop upload once its attempt is cancelled", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let settleFirst: (result: unknown) => void = () => {};
    const uploadOpenedConversationFile = vi.fn(
      () =>
        new Promise((resolve) => {
          settleFirst = resolve;
        }),
    );
    // This desktop cannot stop a stream early; the next upload waits for it.
    Object.assign(window, { desktopBridge: { uploadOpenedConversationFile } });
    await act(async () => await _fixture.root0.rerender(<ConversationImportDialogHost />));
    await act(async () => requestConversationImport({ _tag: "desktop-file", file: opened }));
    await flush();
    await act(async () =>
      replaceConversationImportSource({
        _tag: "desktop-file",
        file: { token: "token-2", fileName: "other.scic", sizeBytes: 7 },
      }),
    );
    await flush();
    expect(createConversationImportUpload).toHaveBeenCalledTimes(2);

    await act(async () => button("Cancel")!.click());
    await act(async () => settleFirst({ _tag: "failed", reason: "cancelled" }));
    await flush();
    expect(uploadOpenedConversationFile).toHaveBeenCalledOnce();
    expect(cancelConversationImport).toHaveBeenCalledWith(local, secondImportId);
    expect(dialog()).toBeNull();
  });

  it("treats an unanswered confirm as unknown, without connection details", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    confirmConversationImport.mockRejectedValueOnce(
      new Error("Remote environment endpoint http://127.0.0.1:4000/api timed out after 300000ms."),
    );
    await openWith(_fixture, scic());
    await act(async () => button("Import")!.click());
    await flush();
    expect(alerts()).toEqual(["Scient couldn't tell whether the import finished."]);
    expect(dialog()?.textContent).not.toContain("127.0.0.1");
    expect(cancelConversationImport).not.toHaveBeenCalled();

    await act(async () => button("Check again")!.click());
    await flush();
    expect(confirmConversationImport).toHaveBeenCalledTimes(2);
    expect(confirmConversationImport.mock.calls[1]?.[1]).toEqual(
      confirmConversationImport.mock.calls[0]?.[1],
    );
    expect(dialog()).toBeNull();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("tries the same staged import again when the lost confirm did not commit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    confirmConversationImport.mockReturnValueOnce(new Promise(() => {}));
    confirmConversationImport.mockRejectedValueOnce(
      new ScientConversationImportError({
        reason: "import-failed",
        rejection: null,
        message: "The import was interrupted. Scient will finish cleaning up; try again later.",
      }),
    );
    await openWith(_fixture, scic());
    await act(async () => button("Import")!.click());
    await flush();
    await act(async () => setOffline([local]));
    await flush();
    await act(async () => setOffline([]));
    await flush();

    expect(alerts()).toEqual([
      "The import was interrupted. Scient will finish cleaning up; try again later.",
    ]);
    await act(async () => button("Try again")!.click());
    await flush();
    expect(confirmConversationImport).toHaveBeenCalledTimes(3);
    expect(confirmConversationImport.mock.calls[2]?.[1]).toMatchObject({ importId });
    expect(createConversationImportUpload).toHaveBeenCalledOnce();
    expect(cancelConversationImport).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("finishes with the committed thread when a reconnected confirm finds it already imported", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    confirmConversationImport.mockReturnValueOnce(new Promise(() => {}));
    confirmConversationImport.mockRejectedValueOnce(
      new ScientConversationImportError({
        reason: "already-imported",
        rejection: null,
        message: "This conversation was already imported to another project or model.",
      }),
    );
    cancelConversationImport.mockImplementation(async () => ({
      _tag: "already-imported",
      result: {
        ...committedResult(confirmConversationImport.mock.calls[0]![1]),
        threadId: ThreadId.make("thread-committed"),
        destination: {
          ...confirmConversationImport.mock.calls[0]![1].destination,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        },
      },
    }));
    await openWith(_fixture, scic());
    await act(async () => button("Import")!.click());
    await flush();
    await act(async () => setOffline([local]));
    await flush();
    await act(async () => setOffline([]));
    await flush();

    expect(cancelConversationImport).toHaveBeenCalledWith(local, importId);
    expect(toastAdd).toHaveBeenCalledWith({ type: "success", title: "Conversation imported" });
    expect(navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: expect.objectContaining({ threadId: "thread-committed" }),
    });
    expect(dialog()).toBeNull();
    expect(createConversationImportUpload).toHaveBeenCalledOnce();
    expect(button("Try again")).toBeUndefined();
  });

  it("sends the file again only when the server no longer has the staged import", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    confirmConversationImport.mockRejectedValueOnce(new Error("socket closed"));
    confirmConversationImport.mockRejectedValueOnce(
      new ScientConversationImportError({
        reason: "import-not-found",
        rejection: null,
        message: "This import is no longer available.",
      }),
    );
    await openWith(_fixture, scic());
    await act(async () => button("Import")!.click());
    await flush();
    await act(async () => button("Check again")!.click());
    await flush();
    expect(alerts()).toEqual(["The import didn't finish. Send the file again to import it."]);

    await act(async () => button("Try again")!.click());
    await flush();
    expect(createConversationImportUpload).toHaveBeenCalledTimes(2);
  });

  it("opens every file dropped during setup in turn", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await openWith(_fixture, scic(), true);
    await act(async () => dropConversationImportFile(new File(["b"], "second.scic")));
    expect(useConversationImportRequests.getState().queue).toHaveLength(2);

    await act(async () => await _fixture.root0.rerender(<ConversationImportDialogHost />));
    await flush();
    expect(createConversationImportUpload).toHaveBeenLastCalledWith(
      local,
      "field-notes.scic",
      7,
      undefined,
    );
    await act(async () => button("Cancel")!.click());
    await flush();
    expect(dialog()).not.toBeNull();
    expect(createConversationImportUpload).toHaveBeenLastCalledWith(
      local,
      "second.scic",
      1,
      undefined,
    );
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

import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  act,
  fakeTimers,
} from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientDocumentHostRequest,
  ScientDocumentHostStreamEvent,
} from "@t3tools/contracts/scientDocumentHost";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { describe, expect, it, vi } from "vite-plus/test";

type StreamResult = AsyncResult.AsyncResult<ScientDocumentHostStreamEvent, Error>;
const mocks = vi.hoisted(() => ({
  operations: [] as string[],
  wordEditor: false,
  requestsAtom: null as Atom.Writable<StreamResult> | null,
  respond: vi.fn(),
  renderHtmlPdf: vi.fn(),
  openFile: vi.fn(),
  openScient: vi.fn(),
  byThreadKey: {},
  httpBaseUrl: "http://localhost:3773",
}));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { renderHtmlPdf: mocks.renderHtmlPdf },
}));
vi.mock("./documentPagePdf", () => ({ renderDocumentPagePdfForHost: vi.fn() }));
vi.mock("~/rightPanelStore", () => ({ useRightPanelStore: { getState: () => mocks } }));
vi.mock("~/assets/assetUrls", () => ({
  resolveAssetUrl: (base: string, path: string) => `${base}${path}`,
}));
vi.mock("~/state/entities", () => ({
  useServerConfigs: () =>
    new Map([
      [
        "documents-host",
        { environment: { capabilities: mocks.wordEditor ? { wordEditor: true } : {} } },
      ],
    ]),
}));
vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "documents-host" }] }),
  useEnvironmentHttpBaseUrl: () => mocks.httpBaseUrl,
}));
vi.mock("~/state/scientDocumentPdf", () => ({
  scientDocumentPdfEnvironment: {
    hostRequests: ({ input }: { input: { supportedOperations: string[] } }) => {
      mocks.operations = input.supportedOperations;
      return mocks.requestsAtom!;
    },
    respondToHost: "respondToHost",
  },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => mocks.respond }));
vi.mock("~/lib/utils", () => ({ randomUUID: () => "mounted-test" }));
import { ScientDocumentHosts } from "./documentHost";

const environmentId = EnvironmentId.make("documents-host");
const threadId = ThreadId.make("background-build");
const artifact = {
  title: "Study",
  sourceUrl: "http://localhost:3773/assets/study.html",
  profile: "source-authored",
  media: "print",
  warnings: [],
  sourceSignals: [],
  blockedRequestCount: 0,
  data: new Uint8Array([37, 80, 68, 70]),
};

const latexRequest = (requestId: string): ScientDocumentHostRequest => ({
  requestId,
  threadId,
  timeoutMs: 15_000,
  operation: "documentLatexPresent",
  input: {
    sourcePath: `papers/${requestId}.tex`,
    rootSourcePath: `papers/${requestId}.tex`,
  },
});
const renderRequest = (requestId: string): ScientDocumentHostRequest => ({
  requestId,
  threadId,
  timeoutMs: 15_000,
  operation: "documentPdfRender",
  input: { assetRelativeUrl: "/assets/study.html" },
});
// A stream atom marks every emission as waiting while its stream stays open.
const emit = (_fixture: _Fixture, event: ScientDocumentHostStreamEvent) =>
  _fixture.registry.set(mocks.requestsAtom!, AsyncResult.success(event, { waiting: true }));
const mount = async (_fixture: _Fixture) => {
  await act(async () => {
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await _fixture.root0.rerender(
      <RegistryContext.Provider value={_fixture.registry}>
        <ScientDocumentHosts />
      </RegistryContext.Provider>,
    );
  });
};
async function _setupFixture0(_fixture: _Fixture) {
  _fixture.stack.use(_fixtureStubGlobal("desktopBridge", {}));
  _fixture.registry = AtomRegistry.make();
  mocks.requestsAtom = Atom.make<StreamResult>(AsyncResult.initial(false)).pipe(Atom.keepAlive);
  mocks.wordEditor = false;
  mocks.httpBaseUrl = "http://localhost:3773";
  mocks.respond.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  mocks.renderHtmlPdf.mockReset().mockResolvedValue(artifact);
  mocks.openFile.mockReset();
  mocks.openScient.mockReset();
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0?.unmount());
  _fixture.root0 = undefined;
  _fixture.registry.dispose();
  vi.unstubAllGlobals();
}

describe("mounted controlled document host", () => {
  it.each([false, true])("preserves PDF hosting when Word support is %s", async (supported) => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    mocks.wordEditor = supported;
    await mount(fixture);
    expect(mocks.operations).toEqual([
      "documentPdfPresent",
      "documentLatexPresent",
      "documentPdfRender",
      ...(supported ? ["documentFilePresent", "documentWordView"] : []),
    ]);
  });

  it("consumes both requests emitted before React can commit another render", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture);
    await act(async () => {
      emit(_fixture, { type: "connected", connectionId: "connection-1" });
      // No render or asynchronous boundary occurs between these two stream emissions.
      emit(_fixture, {
        type: "request",
        connectionId: "connection-1",
        request: latexRequest("first"),
      });
      emit(_fixture, {
        type: "request",
        connectionId: "connection-1",
        request: latexRequest("second"),
      });
    });
    await vi.waitFor(() => expect(mocks.respond).toHaveBeenCalledTimes(2));
    expect(mocks.openFile.mock.calls.map((call) => call[1])).toEqual([
      "papers/first.tex",
      "papers/second.tex",
    ]);
    expect(mocks.openFile.mock.calls.map((call) => call[0])).toEqual([
      { environmentId, threadId },
      { environmentId, threadId },
    ]);
    expect(mocks.respond.mock.calls.map(([response]) => response)).toEqual([
      {
        environmentId,
        input: {
          clientId: "scient-documents-mounted-test",
          connectionId: "connection-1",
          requestId: "first",
          ok: true,
          result: {},
        },
      },
      {
        environmentId,
        input: {
          clientId: "scient-documents-mounted-test",
          connectionId: "connection-1",
          requestId: "second",
          ok: true,
          result: {},
        },
      },
    ]);
  });

  it("suppresses a completed old render and old-stream presentation after connection replacement", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finish: ((value: typeof artifact) => void) | undefined;
    mocks.renderHtmlPdf.mockImplementationOnce(
      () =>
        new Promise<typeof artifact>((resolve) => {
          finish = resolve;
        }),
    );
    await mount(_fixture);
    await act(async () => {
      emit(_fixture, { type: "connected", connectionId: "old-connection" });
      emit(_fixture, {
        type: "request",
        connectionId: "old-connection",
        request: renderRequest("old-print"),
      });
    });
    expect(mocks.renderHtmlPdf).toHaveBeenCalledTimes(1);
    await act(async () => {
      emit(_fixture, { type: "connected", connectionId: "new-connection" });
      emit(_fixture, {
        type: "request",
        connectionId: "old-connection",
        request: latexRequest("stale"),
      });
      emit(_fixture, {
        type: "request",
        connectionId: "new-connection",
        request: latexRequest("current"),
      });
      finish!(artifact);
    });
    await vi.waitFor(() => expect(mocks.respond).toHaveBeenCalledTimes(1));
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
      { environmentId, threadId },
      "papers/current.tex",
      undefined,
      { latexPreviewMode: "split", latexRootRelativePath: "papers/current.tex" },
    );
    expect(mocks.respond).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        clientId: "scient-documents-mounted-test",
        connectionId: "new-connection",
        requestId: "current",
        ok: true,
        result: {},
      },
    });
  });

  it("does not return an in-flight renderer receipt after the host unmounts", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finish: ((value: typeof artifact) => void) | undefined;
    mocks.renderHtmlPdf.mockImplementationOnce(
      () =>
        new Promise<typeof artifact>((resolve) => {
          finish = resolve;
        }),
    );
    await mount(_fixture);
    await act(async () => {
      emit(_fixture, {
        type: "request",
        connectionId: "connection-1",
        request: renderRequest("printing"),
      });
    });
    expect(mocks.renderHtmlPdf).toHaveBeenCalledTimes(1);
    using _clock = fakeTimers();
    await act(async () => {
      await _fixture.root0!.unmount();
    });
    _fixture.root0 = undefined;
    // IdleTTL zero finalizes the atom when React releases its lifetime mount.
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => {
      finish!(artifact);
    });
    expect(mocks.respond).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  let registry: AtomRegistry.AtomRegistry;
  return {
    get registry() {
      return registry;
    },
    set registry(value: AtomRegistry.AtomRegistry) {
      registry = value;
    },

    stack,
    cleanup,
    root0: undefined! as Screen | undefined,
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

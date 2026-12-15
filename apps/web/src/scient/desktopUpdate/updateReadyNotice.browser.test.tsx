import { page } from "vitest/browser";

import { render as _fixtureRender, type Screen } from "../../../test/render";
import type { DesktopUpdateActionResult, DesktopUpdateState } from "@t3tools/contracts";
import { mSource } from "gt-react";
import type { ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

const toasts = vi.hoisted(() => ({
  add: vi.fn(() => "corner-toast"),
  close: vi.fn(),
  anchoredAdd: vi.fn(() => "anchored-toast"),
  anchoredClose: vi.fn(),
}));

vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: toasts.add, close: toasts.close },
  anchoredToastManager: { add: toasts.anchoredAdd, close: toasts.anchoredClose },
  stackedThreadToast: (options: Record<string, unknown>) => ({
    ...options,
    data: { actionLayout: "stacked-end" },
  }),
}));

import { installDesktopUpdateNow, showScientUpdateReadyNotice } from "./updateReadyNotice";

interface NoticeOptions {
  readonly title: string;
  readonly description?: ReactNode;
  readonly timeout: number;
  readonly actionProps: { readonly children: ReactNode; readonly onClick: () => void };
  readonly positionerProps?: { readonly anchor: Element; readonly side: string };
}

function downloadedState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "0.6.18",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.6.19",
    downloadedVersion: "0.6.19",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: true,
    ...overrides,
  };
}

function installResult(overrides: Partial<DesktopUpdateActionResult> = {}) {
  return {
    accepted: true,
    completed: true,
    state: downloadedState(),
    ...overrides,
  } satisfies DesktopUpdateActionResult;
}

const noUpdateStates = () => () => {};

function shell(installUpdate = vi.fn(async () => installResult())) {
  return { installUpdate, onUpdateState: noUpdateStates, openExternal: vi.fn(async () => true) };
}

function lastNotice(add: typeof toasts.add | typeof toasts.anchoredAdd): NoticeOptions {
  const call = add.mock.calls.at(-1) as unknown as [NoticeOptions] | undefined;
  if (!call) throw new Error("no notice was shown");
  return call[0];
}

async function renderDescription(_fixture: _Fixture, description: ReactNode): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(_ownDOM(_fixture, host));
  const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
  _fixture.root0.push(root);
  await root.rerender(<>{description}</>);
  await vi.waitFor(() => expect(host.textContent).not.toBe(""));
  return host;
}

async function _setupFixture0(_fixture: _Fixture) {
  const previousViewport = { width: innerWidth, height: innerHeight };
  _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
  await page.viewport(1280, 800);
}

async function _cleanupFixture1(_fixture: _Fixture) {
  for (const root of _fixture.root0.splice(0)) await root.unmount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  toasts.add.mockClear();
  toasts.close.mockClear();
  toasts.anchoredAdd.mockClear();
  toasts.anchoredClose.mockClear();
  _clearOwnedDOM(_fixture);
}

describe("showScientUpdateReadyNotice", () => {
  it("Restart now runs the caller's install when one is given", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const install = vi.fn(async () => {});
    const installUpdate = vi.fn(async () => installResult());
    showScientUpdateReadyNotice({
      shell: shell(installUpdate),
      state: downloadedState(),
      anchor: null,
      install,
      m: mSource,
    });

    lastNotice(toasts.add).actionProps.onClick();

    expect(install).toHaveBeenCalledTimes(1);
    expect(installUpdate).not.toHaveBeenCalled();
    expect(toasts.close).toHaveBeenCalledWith("corner-toast");
  });

  it("links the downloaded build's release notes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const noticeShell = shell();
    showScientUpdateReadyNotice({
      shell: noticeShell,
      state: downloadedState({ availableVersion: "0.6.20" }),
      anchor: null,
      m: mSource,
    });

    const host = await renderDescription(_fixture, lastNotice(toasts.add).description);
    host.querySelector("button")?.click();
    await vi.waitFor(() =>
      expect(noticeShell.openExternal).toHaveBeenCalledWith(
        "https://github.com/ScientFactory/scient-desktop/releases/tag/v0.6.19",
      ),
    );
  });
});

describe("installDesktopUpdateNow", () => {
  it("reports an install the updater refused, with its message", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await installDesktopUpdateNow({
      onUpdateState: noUpdateStates,
      installUpdate: vi.fn(async () =>
        installResult({
          accepted: false,
          completed: false,
          state: downloadedState({ message: "No downloaded update" }),
        }),
      ),
    });
    expect(toasts.add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not install update",
        description: "No downloaded update",
      }),
    );
  });

  it("shares one request between concurrent callers, then allows a new one", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finish: (value: DesktopUpdateActionResult) => void = () => {};
    const installUpdate = vi.fn(
      () => new Promise<DesktopUpdateActionResult>((resolve) => (finish = resolve)),
    );
    const first = installDesktopUpdateNow({ onUpdateState: noUpdateStates, installUpdate });
    const second = installDesktopUpdateNow({ onUpdateState: noUpdateStates, installUpdate });
    expect(second).toBe(first);
    expect(installUpdate).toHaveBeenCalledTimes(1);

    finish(installResult());
    await first;

    const third = vi.fn(async () => installResult());
    await installDesktopUpdateNow({ onUpdateState: noUpdateStates, installUpdate: third });
    expect(third).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["after", false],
    ["before", true],
  ])(
    "reports a restart macOS refuses %s the accepted install reply arrives",
    async (_when, refuseFirst) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const listeners = new Set<(state: DesktopUpdateState) => void>();
      const refuse = () => {
        for (const listener of listeners)
          listener(
            downloadedState({
              status: "downloaded",
              errorContext: "install",
              message: "macOS did not allow the restart",
            }),
          );
      };
      const reply = Promise.withResolvers<DesktopUpdateActionResult>();
      const relaunching = installDesktopUpdateNow({
        installUpdate: vi.fn(() => reply.promise),
        onUpdateState: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });
      const accepted = installResult({
        completed: false,
        state: downloadedState({ status: "preparing" }),
      });
      if (refuseFirst) refuse();
      reply.resolve(accepted);
      if (!refuseFirst) {
        // The reply is in once the action listens for the refusal that follows it.
        await reply.promise;
        await Promise.resolve();
        refuse();
      }
      expect(await relaunching).toBe(false);
      expect(toasts.add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Could not install update",
          description: "macOS did not allow the restart",
        }),
      );
      expect(listeners.size).toBe(0);
    },
  );
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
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

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}

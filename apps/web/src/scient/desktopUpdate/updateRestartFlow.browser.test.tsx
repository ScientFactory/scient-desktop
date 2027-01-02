import type { CSSProperties } from "react";
import { render as _fixtureRender, stubGlobal, type Screen } from "../../../test/render";
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateActionResult, DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { UpdateEverythingRun } from "../../components/sidebar/updateEverything.logic";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { Sidebar, SidebarProvider } from "../../components/ui/sidebar";
import { ScientReleaseNotesProvider } from "../releaseNotes/ScientReleaseNotes";
import { SidebarChromeFooter } from "../../components/sidebar/SidebarChrome";

const updateStore = vi.hoisted(() => {
  let state: DesktopUpdateState | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: DesktopUpdateState | null) => {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
const other = vi.hoisted(() => ({ circle: null as "idle" | "failed" | null }));
function otherCircle(circle: typeof other.circle) {
  other.circle = circle;
  return {
    [Symbol.dispose]: () => {
      other.circle = null;
    },
  };
}
vi.mock(import("./useOtherUpdates"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useOtherUpdates: (...args) => {
      const result = actual.useOtherUpdates(...args);
      return other.circle ? { ...result, circle: other.circle } : result;
    },
  };
});

vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: true,
}));
vi.mock("../../state/desktopUpdate", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<object>()),
    useDesktopUpdateState: () => useSyncExternalStore(updateStore.subscribe, updateStore.get),
  };
});
// Something here is working unless a test says otherwise, so the download offers Restart.
const localWork = vi.hoisted(() => ({ blocksRestart: true }));
vi.mock("./restartWhenIdle", () => ({
  useLocalWorkBlocksRestart: () => () => localWork.blocksRestart,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useParams: () => null,
}));
// A pass for other machines can start while the restart card is open.
const updateRun = vi.hoisted(() => ({
  current: null as UpdateEverythingRun | null,
  save: vi.fn(),
}));
vi.mock("../../components/sidebar/updateEverythingRun", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateEverythingRun: () => updateRun.current,
  saveUpdateEverythingResult: updateRun.save,
  clearSavedUpdateEverythingResult: vi.fn(),
}));

import { SidebarOtherUpdates } from "./SidebarOtherUpdates";
import { SidebarUpdatePill } from "../../components/sidebar/SidebarUpdatePill";
import { AnchoredToastProvider, ToastProvider } from "../../components/ui/toast";

function updateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "latest",
    currentVersion: "0.6.18",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.6.19",
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: true,
    ...overrides,
  };
}

const downloaded = () =>
  updateState({ status: "downloaded", downloadedVersion: "0.6.19", downloadPercent: 100 });
// The desktop downloads an offered update by itself; the footer downloads only after that failed.
const failedDownload = (overrides: Partial<DesktopUpdateState> = {}) =>
  updateState({ message: "network timeout", errorContext: "download", ...overrides });

function result(state: DesktopUpdateState, completed = true): DesktopUpdateActionResult {
  return { accepted: true, completed, state };
}

const bridge = {
  downloadUpdate: vi.fn(async () => {
    updateStore.set(downloaded());
    return result(downloaded());
  }),
  installUpdate: vi.fn(async () => result(downloaded())),
  onUpdateState: vi.fn(() => () => {}),
  checkForUpdate: vi.fn(),
  openExternal: vi.fn(async () => true),
};

async function mount(
  _fixture: _Fixture,
  footerStyle = "position:fixed;left:24px;bottom:24px;width:240px",
) {
  _fixture.host = document.createElement("div");
  _fixture.host.setAttribute("style", footerStyle);
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  await _fixture.root0.rerender(tree(true));
}

function tree(showFooterControl: boolean, placement: "header" | "footer" = "footer") {
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <ul>
          {showFooterControl ? (
            <SidebarUpdatePill
              placement={placement}
              idleContent="Full brand"
              activeLeading={<span data-symbol="" />}
            />
          ) : null}
        </ul>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function footerButton(_fixture: _Fixture): HTMLButtonElement {
  const button = _fixture.host.querySelector("button");
  if (!button) throw new Error("update button is not rendered");
  return button;
}

const anchoredNotice = () =>
  document.querySelector<HTMLElement>(
    '[data-slot="toast-viewport-anchored"] [data-slot="toast-popup"]',
  );
// Corner toasts carry no popup slot; a non-empty corner viewport means a notice is up.
const cornerNotice = () => {
  const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
  return viewport && viewport.textContent !== "" ? viewport : null;
};
const tooltipText = () => document.querySelector('[data-slot="tooltip-popup"]')?.textContent ?? "";
const restartNow = (notice: HTMLElement) =>
  [...notice.querySelectorAll("button")].find((button) => button.textContent === "Restart now");

async function downloadThroughFooter(_fixture: _Fixture) {
  await vi.waitFor(() => expect(footerButton(_fixture).textContent).toContain("Retry"));
  footerButton(_fixture).click();
  await vi.waitFor(() => expect(anchoredNotice() ?? cornerNotice()).not.toBeNull());
}

async function _setupFixture0(_fixture: _Fixture) {
  Object.assign(window, { desktopBridge: bridge });
  updateStore.set(failedDownload());
  localWork.blocksRestart = true;
  bridge.downloadUpdate.mockClear();
  bridge.installUpdate.mockClear();
  updateRun.current = null;
  updateRun.save.mockClear();
}

async function _cleanupFixture1(_fixture: _Fixture) {
  await _fixture.root0.unmount();
  _fixture.host.remove();
  delete (window as { desktopBridge?: unknown }).desktopBridge;
  vi.restoreAllMocks();
}

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each(["up-to-date", "manual"] as const)(
    "keeps the other updates circle and utility buttons inside for status %s",
    async (status) => {
      await page.viewport(1280, 800);
      using _bridge = stubGlobal("desktopBridge", bridge);
      using _other = otherCircle("idle");
      updateStore.set(updateState({ enabled: status !== "manual", status }));
      await using screen = await _fixtureRender(
        <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
          <Sidebar>
            <ScientReleaseNotesProvider>
              <SidebarChromeFooter isElectron />
            </ScientReleaseNotesProvider>
          </Sidebar>
        </SidebarProvider>,
      );
      const last = screen.getByRole("button", { name: "Other updates available" });
      await expect.element(last).toBeVisible();
      const footer = last.element().closest('[data-sidebar="footer"]')!;
      if (status === "manual") {
        await expect
          .element(screen.getByRole("button", { name: "Manual update required" }))
          .toBeVisible();
      }
      const bounds = footer.getBoundingClientRect();
      for (const button of footer.querySelectorAll("button")) {
        const rect = button.getBoundingClientRect();
        if (rect.width === 0) continue;
        expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
        expect(rect.right).toBeLessThanOrEqual(bounds.right);
      }
    },
  );
});

it.each([
  { circle: null, label: "Server update skipped" },
  { circle: "failed", label: "Other update failed" },
] as const)(
  "labels the circle '$label' when a server refuses a release",
  async ({ circle, label }) => {
    using _other = otherCircle(circle);
    await using screen = await _fixtureRender(
      <SidebarOtherUpdates
        servers={[]}
        current={[]}
        report={{
          hasRefusedServer: true,
          rows: [
            {
              environmentId: EnvironmentId.make("lab"),
              label: "Lab",
              app: null,
              skipped: "Old launcher",
              providers: [],
            },
          ],
          uncheckedProvidersNote: "Could not check Desktop",
        }}
        updateAll={vi.fn()}
      />,
    );
    await screen.getByRole("button", { name: label }).click();
    await expect.element(page.getByText("Old launcher", { exact: false })).toBeVisible();
    await expect.element(page.getByText("Could not check Desktop")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^(Update all|Retry)$/ }))
      .not.toBeInTheDocument();
  },
);

describe("update restart flow", () => {
  it.each(["footer", "header"] as const)(
    "shows and dismisses a manual update in the %s",
    async (placement) => {
      await using fixture = _createFixture();
      fixture.cleanup.defer(() => _cleanupFixture1(fixture));
      await _setupFixture0(fixture);
      const key = "t3code:dismissed-manual-update";
      localStorage.removeItem(key);
      fixture.cleanup.defer(() => localStorage.removeItem(key));
      updateStore.set(updateState({ enabled: false, status: "manual" }));
      await mount(fixture);
      await fixture.root0.rerender(tree(true, placement));
      const notice = () =>
        fixture.host.querySelector<HTMLButtonElement>('[aria-label="Manual update required"]');
      await vi.waitFor(() => expect(notice()).not.toBeNull());
      const symbol = () => fixture.host.querySelector("[data-symbol]");
      if (placement === "header") {
        expect(fixture.host.textContent).not.toContain("Full brand");
        expect(
          symbol()!.compareDocumentPosition(notice()!) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
      notice()!.click();
      const action = (label: string) =>
        [...document.querySelectorAll("button")].find((button) => button.textContent === label);
      await vi.waitFor(() => expect(action("Open downloads")).toBeDefined());
      action("Dismiss")!.click();
      await vi.waitFor(() => expect(notice()).toBeNull());
      if (placement === "header") {
        expect(symbol()).toBeNull();
        expect(fixture.host.textContent).toContain("Full brand");
      }
      updateStore.set(
        updateState({ enabled: false, status: "manual", availableVersion: "0.6.20" }),
      );
      await vi.waitFor(() => expect(notice()).not.toBeNull());
    },
  );

  it("moves the notes into the restart card when a screen reader presses Update", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const item = "Faster sidebar scrolling.";
    updateStore.set({
      ...downloaded(),
      channel: "nightly",
      releaseNotes: [{ version: "0.6.19", items: [item], totalItems: 1 }],
    });
    await mount(fixture);
    await userEvent.tab();
    await vi.waitFor(() => expect(document.body.textContent).toContain(item));

    // A screen reader sends the whole pointer press before the focus timer fires.
    const button = footerButton(fixture);
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => {
      expect(
        anchoredNotice()?.querySelector('[aria-label="Update release notes"]')?.textContent,
      ).toContain(item);
      expect(document.body.textContent?.split(item)).toHaveLength(2);
    });
    expect(restartNow(anchoredNotice()!)).toBeDefined();
    expect(bridge.installUpdate).not.toHaveBeenCalled();
  });

  it("marks only a failed install with the restart icon", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture);
    const failed = { status: "error", message: "Failed", canRetry: true } as const;
    for (const [state, label, icons] of [
      [downloaded(), "Update", []],
      [{ ...downloaded(), ...failed, errorContext: "install" }, "Retry", ["rotate-cw"]],
      [failedDownload(failed), "Retry", ["download"]],
      [{ ...downloaded(), ...failed }, "Update", []],
    ] as const) {
      updateStore.set(state);
      await vi.waitFor(() => {
        const button = footerButton(_fixture);
        expect(button.textContent).toBe(label);
        const shown = ["rotate-cw", "download"].filter((name) =>
          button.querySelector(`svg.lucide-${name}`),
        );
        expect(shown).toEqual(icons);
      });
    }
  });

  it("a failed install releases the footer so Update can be tried again", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    bridge.installUpdate.mockImplementationOnce(async () => {
      throw new Error("IPC closed");
    });
    updateStore.set(downloaded());
    await mount(_fixture);

    await vi.waitFor(() => expect(footerButton(_fixture).textContent).toBe("Update"));
    footerButton(_fixture).click();
    await vi.waitFor(() => expect(anchoredNotice()).not.toBeNull());
    restartNow(anchoredNotice()!)?.click();
    // The reason stays where the user was looking, not in a corner toast.
    await vi.waitFor(() => expect(tooltipText()).toContain("IPC closed"));
    expect(tooltipText()).toContain("Could not install update");
    expect(cornerNotice()).toBeNull();
    await vi.waitFor(() => expect(footerButton(_fixture).getAttribute("aria-disabled")).toBeNull());

    footerButton(_fixture).click();
    await vi.waitFor(() => expect(anchoredNotice()).not.toBeNull());
    restartNow(anchoredNotice()!)?.click();
    await vi.waitFor(() => expect(bridge.installUpdate).toHaveBeenCalledTimes(2));
  });

  it("Restart now holds the footer pending, so a second click sends nothing", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finishInstall: (value: DesktopUpdateActionResult) => void = () => {};
    bridge.installUpdate.mockImplementationOnce(
      () => new Promise<DesktopUpdateActionResult>((resolve) => (finishInstall = resolve)),
    );
    await mount(_fixture);
    await downloadThroughFooter(_fixture);
    await vi.waitFor(() => expect(footerButton(_fixture).getAttribute("aria-disabled")).toBeNull());

    restartNow(anchoredNotice()!)?.click();
    await vi.waitFor(() =>
      expect(footerButton(_fixture).getAttribute("aria-disabled")).toBe("true"),
    );
    footerButton(_fixture).click();
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);

    finishInstall(result(downloaded()));
    await vi.waitFor(() => expect(footerButton(_fixture).getAttribute("aria-disabled")).toBeNull());
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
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

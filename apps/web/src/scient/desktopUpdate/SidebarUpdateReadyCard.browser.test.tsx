import "../../index.css";

import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateActionResult, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";

const FIXED_NOW = 1_700_000_000_000;

function readyState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "0.6.24",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.6.25",
    downloadedVersion: "0.6.25",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: "2026-12-30T10:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: true,
    ...overrides,
  };
}

function createDesktopBridgeFixture(initialState: DesktopUpdateState) {
  let currentState = initialState;
  const foregroundListeners = new Set<(event: { awayMs: number; returnedAt: number }) => void>();
  const updateListeners = new Set<(state: DesktopUpdateState) => void>();

  const emitUpdateState = (next: DesktopUpdateState) => {
    currentState = next;
    for (const listener of updateListeners) {
      listener(next);
    }
  };

  const installUpdate = vi.fn(
    async (_expectedVersion?: string): Promise<DesktopUpdateActionResult> => ({
      accepted: true,
      completed: true,
      state: currentState,
    }),
  );
  const dismissUpdateReadyCard = vi.fn(async (_version: string) => {
    emitUpdateState({
      ...currentState,
      readyCardDismissedUntil: FIXED_NOW + 24 * 60 * 60 * 1000,
    });
  });
  const openExternal = vi.fn(async (_url: string) => true);
  const reportUserActivity = vi.fn(async () => undefined);
  const getUpdateState = vi.fn(async () => currentState);

  window.localStorage.clear();
  const bridge = {
    getAppBranding: () => null,
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    getRelayTelemetryEnabled: () => false,
    getUpdateState,
    installUpdate,
    dismissUpdateReadyCard,
    openExternal,
    reportUserActivity,
    onUpdateState: (listener: (state: DesktopUpdateState) => void) => {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
    onForegroundReturn: (listener: (event: { awayMs: number; returnedAt: number }) => void) => {
      foregroundListeners.add(listener);
      return () => foregroundListeners.delete(listener);
    },
  };

  return {
    bridge,
    installUpdate,
    dismissUpdateReadyCard,
    openExternal,
    triggerForegroundReturn: (awayMs: number, returnedAt = FIXED_NOW) => {
      for (const listener of foregroundListeners) {
        listener({ awayMs, returnedAt });
      }
    },
  };
}

function checkCardLayout(card: HTMLElement) {
  const bounds = card.getBoundingClientRect();
  const restartButton = Array.from(card.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("Restart to update"),
  )!;
  expect(restartButton.querySelector("svg")).toBeNull();
  const restart = restartButton.getBoundingClientRect();
  const version = card.querySelector("bdi")!.getBoundingClientRect();
  expect(Math.abs((restart.left + restart.right - bounds.left - bounds.right) / 2)).toBeLessThan(1);
  expect(version.top).toBeGreaterThanOrEqual(restart.bottom);
  expect(bounds.right - version.right).toBeLessThan(16);
  expect(bounds.bottom - version.bottom).toBeLessThan(20);
}

describe("SidebarUpdateReadyCard", () => {
  it("reveals inline on foreground return after >=1h away, restarts exact version, and fits narrow sidebar", async () => {
    const fixture = createDesktopBridgeFixture(readyState({ readySince: FIXED_NOW - 10 * 60_000 }));
    using _bridge = stubGlobal("desktopBridge", fixture.bridge);

    // The app decides whether it runs on desktop when its modules load.
    const [{ SidebarUpdateReadyCard }, { useDesktopUpdateState }] = await Promise.all([
      import("./SidebarUpdateReadyCard"),
      import("../../state/desktopUpdate"),
    ]);
    function UpdateStateProbe() {
      const state = useDesktopUpdateState();
      return <span data-state-version={state?.downloadedVersion ?? ""} />;
    }

    await page.viewport(320, 600);
    await using screen = await render(
      <RegistryProvider>
        <UpdateStateProbe />
        <div className="w-[210px] border border-border bg-sidebar">
          <SidebarUpdateReadyCard placement="header" />
          <div data-testid="thread-list">Thread list</div>
        </div>
      </RegistryProvider>,
    );

    await expect
      .poll(() => screen.container.querySelector('[data-state-version="0.6.25"]'))
      .not.toBeNull();
    expect(screen.container.querySelector("[data-scient-update-ready-card]")).toBeNull();

    // Brief return (<1h) while ready <24h does not show card.
    fixture.triggerForegroundReturn(30 * 60_000, FIXED_NOW);
    await expect
      .poll(() => screen.container.querySelector("[data-scient-update-ready-card]"))
      .toBeNull();

    // Foreground return after >=1h away surfaces the inline card above the thread list.
    fixture.triggerForegroundReturn(60 * 60_000, FIXED_NOW + 1_000);
    await expect
      .poll(() => screen.container.querySelector<HTMLElement>("[data-scient-update-ready-card]"))
      .not.toBeNull();

    const cardEl = screen.container.querySelector<HTMLElement>("[data-scient-update-ready-card]")!;
    const listEl = screen.container.querySelector<HTMLElement>('[data-testid="thread-list"]')!;
    expect(cardEl.textContent).toContain("A new version of Scient is ready");
    expect(cardEl.textContent).toContain("Restart to update");
    expect(cardEl.textContent).toContain("v0.6.25");

    // Pushes thread list below it without overlapping or overflowing narrow width.
    checkCardLayout(cardEl);
    const cardRect = cardEl.getBoundingClientRect();
    expect(cardRect.bottom).toBeLessThanOrEqual(listEl.getBoundingClientRect().top + 1);
    expect(cardEl.scrollWidth).toBeLessThanOrEqual(cardEl.clientWidth + 1);
    for (const btn of cardEl.querySelectorAll<HTMLElement>("button")) {
      const btnRect = btn.getBoundingClientRect();
      expect(btnRect.right).toBeLessThanOrEqual(cardRect.right + 1);
      expect(btnRect.left).toBeGreaterThanOrEqual(cardRect.left - 1);
    }

    // Release notes opens exact version URL.
    await userEvent.click(screen.getByRole("button", { name: /Release notes/i }));
    expect(fixture.openExternal).toHaveBeenCalledWith(
      expect.stringContaining("/releases/tag/v0.6.25"),
    );

    // Restart to update passes exact downloadedVersion.
    await userEvent.click(screen.getByRole("button", { name: /Restart to update/i }));
    expect(fixture.installUpdate).toHaveBeenCalledWith("0.6.25");
  });

  it("reveals on next return after 24h ready, avoids interrupting active editing, and shares 24h dismiss", async () => {
    const fixture = createDesktopBridgeFixture(
      readyState({ readySince: FIXED_NOW - 25 * 60 * 60_000 }),
    );
    using _bridge = stubGlobal("desktopBridge", fixture.bridge);

    const [{ SidebarUpdateReadyCard }, { useDesktopUpdateState }] = await Promise.all([
      import("./SidebarUpdateReadyCard"),
      import("../../state/desktopUpdate"),
    ]);
    function UpdateStateProbe() {
      const state = useDesktopUpdateState();
      return <span data-state-version={state?.downloadedVersion ?? ""} />;
    }

    await using screen = await render(
      <RegistryProvider>
        <UpdateStateProbe />
        <div className="w-[240px] border border-border bg-sidebar">
          <textarea aria-label="Composer draft" />
          <SidebarUpdateReadyCard placement="footer" />
        </div>
      </RegistryProvider>,
    );

    await expect
      .poll(() => screen.container.querySelector('[data-state-version="0.6.25"]'))
      .not.toBeNull();
    const composer = screen.container.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.focus();
    expect(document.activeElement).toBe(composer);

    // While user is actively editing, does NOT pop up even after 24h ready.
    fixture.triggerForegroundReturn(10_000, FIXED_NOW);
    await expect
      .poll(() => screen.container.querySelector("[data-scient-update-ready-card]"))
      .toBeNull();

    // Blurring the composer reveals the deferred qualifying return immediately without requiring
    // another foreground-return transition (fixes composer focus permanently suppressing the card).
    composer.blur();
    await expect
      .poll(() => screen.container.querySelector("[data-scient-update-ready-card]"))
      .not.toBeNull();

    checkCardLayout(
      screen.container.querySelector<HTMLElement>("[data-scient-update-ready-card]")!,
    );

    // Dismiss hides for 24h and notifies main process for cross-window/restart persistence.
    await userEvent.click(screen.getByRole("button", { name: /Dismiss update reminder/i }));
    expect(fixture.dismissUpdateReadyCard).toHaveBeenCalledWith("0.6.25");
    await expect
      .poll(() => screen.container.querySelector("[data-scient-update-ready-card]"))
      .toBeNull();

    // Returning again within 24h stays dismissed.
    fixture.triggerForegroundReturn(2 * 60 * 60_000, FIXED_NOW + 60_000);
    await expect
      .poll(() => screen.container.querySelector("[data-scient-update-ready-card]"))
      .toBeNull();
  });
});

// SCIENT-OWNED: exercise the real desktop state subscription with synthetic IPC.
import { RegistryContext } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import { AboutSettingsPanel } from "~/components/settings/SettingsPanels";
import { SidebarUpdatePill } from "~/components/sidebar/SidebarUpdatePill";
import { AnchoredToastProvider, ToastProvider } from "~/components/ui/toast";
import "../../index.css";

vi.mock("~/env", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: true,
}));
vi.mock("~/state/managedPolicy", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePrimaryManagedPolicy: () => null,
}));

const downloading: DesktopUpdateState = {
  enabled: true,
  status: "downloading",
  channel: "beta",
  currentVersion: "0.6.36-beta.20261208.1",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: "0.6.42-beta.20261215.1",
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: 99,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};
const ready: DesktopUpdateState = {
  ...downloading,
  status: "downloaded",
  downloadedVersion: downloading.availableVersion,
  downloadPercent: 100,
  canRetry: true,
};

it("recovers both controls when About opens after a missed completion", async () => {
  const registry = AtomRegistry.make();
  using _cleanup = { [Symbol.dispose]: () => registry.dispose() };
  let native = downloading;
  const getUpdateState = vi.fn(async () => native);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getUpdateState,
    onUpdateState: () => () => {},
  });
  const tree = (about: boolean) => (
    <RegistryContext.Provider value={registry}>
      <ToastProvider>
        <AnchoredToastProvider>
          <ul>
            <SidebarUpdatePill placement="header" idleContent="Scient" />
          </ul>
          {about && <AboutSettingsPanel />}
        </AnchoredToastProvider>
      </ToastProvider>
    </RegistryContext.Provider>
  );
  await using screen = await render(tree(false));
  await vi.waitFor(() => expect(getUpdateState).toHaveBeenCalled());
  await expect.element(screen.getByText("Scient", { exact: true })).toBeVisible();
  native = ready;
  await screen.rerender(tree(true));
  const directory = import.meta.env.VITE_SCIENT_UPDATE_SCREENSHOTS;
  if (directory) {
    await page.screenshot({ path: directory + "/light.png" });
    document.documentElement.classList.add("dark");
    try {
      await page.screenshot({ path: directory + "/dark.png" });
    } finally {
      document.documentElement.classList.remove("dark");
    }
  }
  await expect.element(screen.getByRole("button", { name: "Restart to update" })).toBeEnabled();
  await expect.element(screen.getByText("Update", { exact: true })).toBeVisible();
});

it("keeps a newer push when a focus read resolves late, and detaches on disposal", async () => {
  const registry = AtomRegistry.make();
  const late = Promise.withResolvers<DesktopUpdateState>();
  const getUpdateState = vi.fn(() => late.promise).mockResolvedValueOnce(downloading);
  const unsubscribe = vi.fn();
  const onUpdateState = vi.fn((_listen: (value: DesktopUpdateState) => void) => unsubscribe);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getUpdateState,
    onUpdateState,
  });
  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <AboutSettingsPanel />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByRole("button", { name: "Downloading…" })).toBeDisabled();
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(getUpdateState).toHaveBeenCalledTimes(2));
    document.dispatchEvent(new Event("visibilitychange"));
    onUpdateState.mock.calls[0]![0](ready);
    const restart = screen.getByRole("button", { name: "Restart to update" });
    await expect.element(restart).toBeEnabled();
    await act(async () => {
      late.resolve(downloading);
      await late.promise;
    });
    await expect.element(restart).toBeEnabled();
  } finally {
    registry.dispose();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  expect(getUpdateState).toHaveBeenCalledTimes(2);
});

it("keeps the last good state across a failed read and recovers on visibility", async () => {
  const registry = AtomRegistry.make();
  using _cleanup = { [Symbol.dispose]: () => registry.dispose() };
  const getUpdateState = vi
    .fn(async () => ready)
    .mockResolvedValueOnce(downloading)
    .mockRejectedValueOnce(new Error("temporary read failure"));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getUpdateState,
    onUpdateState: () => () => {},
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <AboutSettingsPanel />
    </RegistryContext.Provider>,
  );
  const pending = screen.getByRole("button", { name: "Downloading…" });
  await expect.element(pending).toBeDisabled();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(getUpdateState).toHaveBeenCalledTimes(2));
  await expect.element(pending).toBeDisabled();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.element(screen.getByRole("button", { name: "Restart to update" })).toBeEnabled();
  expect(getUpdateState).toHaveBeenCalledTimes(3);
});

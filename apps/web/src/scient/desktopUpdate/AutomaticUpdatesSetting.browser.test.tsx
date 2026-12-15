// SCIENT-OWNED: exercise the user-facing About page with synthetic desktop state.
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import { AboutSettingsPanel } from "~/components/settings/SettingsPanels";
import "../../index.css";

const update = vi.hoisted(() => ({ message: null as string | null }));
vi.mock("~/env", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: true,
}));
vi.mock("~/state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesktopUpdateState: () => ({
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "0.6.38",
    availableVersion: "0.6.40",
    downloadedVersion: "0.6.40",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: null,
    message: update.message,
    errorContext: null,
    canRetry: true,
  }),
}));
vi.mock("~/state/managedPolicy", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePrimaryManagedPolicy: () => null,
}));
vi.mock("~/components/ProviderUpdatesAction", () => ({ useCheckProviderUpdates: () => vi.fn() }));

it("keeps Restart to update available independently of the automatic preference", async () => {
  let enabled = true;
  const save = vi.fn(async (next: boolean) => {
    enabled = next;
  });
  using _bridge = stubGlobal("desktopBridge", {
    getAutomaticUpdates: () => enabled,
    setAutomaticUpdates: save,
  });
  await using _screen = await render(<AboutSettingsPanel />);
  const toggle = page.getByRole("switch", { name: "Automatically install updates" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByText("Update ready to install", { exact: false })).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  expect(save).toHaveBeenCalledWith(false);
  await expect.element(page.getByRole("button", { name: "Restart to update" })).toBeEnabled();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
});

it("shows the native handoff message in About while retaining the version", async () => {
  const message = "macOS may finish installing this update when you quit Scient.";
  update.message = message;
  try {
    await using _screen = await render(<AboutSettingsPanel />);
    await expect.element(page.getByText(message, { exact: false })).toBeVisible();
    await expect.element(page.getByText("0.6.40")).toBeVisible();
  } finally {
    update.message = null;
  }
});

import "~/index.css";
import "./accounts.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import type { BrowserImportSource } from "@t3tools/contracts/browserImport";
import { render, stubGlobal } from "../../../test/render";
import { BrowserImportDialog } from "./BrowserProfiles";
import AccessSetup from "./AccessSetup";

const state = vi.hoisted(() => ({
  sources: [] as BrowserImportSource[],
  importCookies: vi.fn(),
  toast: vi.fn(),
  command: vi.fn(async (): Promise<{ ok: boolean; value?: unknown }> => ({
    ok: true,
    value: { created: 2, updated: 1, skipped: 1 },
  })),
  intoMain: vi.fn(),
  writable: true,
  discover: vi.fn(),
}));
vi.mock("./mainFill", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mainFill")>()),
  chromeSignInIntoMain: state.intoMain,
}));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: {
    listBrowserImportSources: async () => {
      state.discover();
      return state.sources;
    },
  },
}));
vi.mock("~/components/settings/IntegrationsSettings", () => ({
  importBrowserCookiesIntoTarget: state.importCookies,
  clearBrowserProfileData: vi.fn(),
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => PRIMARY_LOCAL_ENVIRONMENT_ID,
}));
vi.mock("~/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/toast")>()),
  toastManager: { add: state.toast },
}));
vi.mock("./useAccounts", () => ({
  useAccountCommand: () => state.command,
  useAccounts: () => ({
    canWrite: state.writable,
    data: {
      ...snapshot,
      agentAccess: false,
      stores: {
        ...snapshot.stores,
        scient: { protection: "keychain", credentialsHelper: true, usesHelper: true },
        keychain: { available: true, platform: "macos" },
      },
    },
  }),
  toastAccountFailure: () => undefined,
}));
const snapshot: AccountsSnapshot = {
  agentAccess: true,
  accounts: [],
  profiles: [],
  approvals: [],
  recentActivity: [],
  customModelKeys: [],
  stores: {
    scient: { protection: "keychain" },
    keychain: { available: false, platform: "linux" },
    onePassword: { state: "not-connected" },
  },
};
const setupId = EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID);
const setupButton = (name: string) => page.getByRole("button", { name, exact: true });

it("keeps setup optional, read-only when restricted, and discards edits on skip", async () => {
  const close = vi.fn();
  state.command.mockClear();
  state.discover.mockClear();
  state.writable = false;
  try {
    await using screen = await render(<AccessSetup environmentId={setupId} onClose={close} />);
    await expect.element(page.getByText("Read only on this device")).toBeVisible();
    await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
    state.writable = true;
    await screen.rerender(<AccessSetup environmentId={setupId} onClose={close} />);
    const agents = page.getByRole("switch", { name: "Agent access" });
    await expect.element(agents).not.toBeChecked();
    await expect.element(setupButton("Set up selected access")).toBeDisabled();
    await agents.click();
    await page.getByRole("checkbox", { name: "Safari" }).click();
    await expect.element(page.getByText(/Safari import requires/)).toBeVisible();
    await setupButton("Skip for now").click();
    expect(close).toHaveBeenCalledOnce();
    expect(state.command).not.toHaveBeenCalled();
    expect(state.discover).not.toHaveBeenCalled();
  } finally {
    state.writable = true;
  }
});

it("checks the vault separately and only applies a requested agent change", async () => {
  const close = vi.fn();
  state.command
    .mockClear()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: false });
  state.discover.mockClear();
  await using _screen = await render(<AccessSetup environmentId={setupId} onClose={close} />);
  await setupButton("Check access").click();
  await expect.element(page.getByText(/Couldn’t verify access/)).toBeVisible();
  expect(state.command).toHaveBeenCalledWith({ omitExternalIdentities: true, verifyVault: true });
  await page.getByRole("switch", { name: "Agent access" }).click();
  await setupButton("Set up selected access").click();
  expect(close).not.toHaveBeenCalled();
  await setupButton("Set up selected access").click();
  expect(state.command).toHaveBeenLastCalledWith({ enabled: true });
  expect(close).toHaveBeenCalledOnce();
  expect(state.discover).not.toHaveBeenCalled();
});

it("reviews only selected browsers, without importing sign-ins or opting into passwords", async () => {
  const close = vi.fn();
  const passwords = vi.fn();
  state.sources = [
    {
      id: "chrome",
      name: "Chrome",
      profiles: [{ name: "Home", directory: "Default", cookieCount: 9 }],
    },
    { id: "safari", name: "Safari", profiles: [], unavailable: "needsFullDiskAccess" },
    { id: "firefox", name: "Firefox", profiles: [{ name: "Work", directory: "Other" }] },
  ];
  state.command.mockClear();
  state.importCookies.mockClear();
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getClientPlatform: () => "darwin",
    accounts: {
      sourceProfiles: async () => [
        { sourceId: "chrome", directory: "Default", name: "Home", passwordCount: 5 },
      ],
      importBrowserPasswords: passwords,
    },
  });
  await using _screen = await render(<AccessSetup environmentId={setupId} onClose={close} />);
  await page.getByRole("checkbox", { name: "Chrome" }).click();
  await expect.element(page.getByText(/For Chrome, Always Allow/)).toBeVisible();
  await setupButton("Set up selected access").click();
  const home = page.getByRole("checkbox", { name: "Home · Chrome" });
  await expect.element(home).not.toBeChecked();
  await expect.element(page.getByText("Safari")).not.toBeInTheDocument();
  await expect.element(page.getByText("Work")).not.toBeInTheDocument();
  await home.click();
  await expect
    .element(page.getByRole("checkbox", { name: "Also import saved passwords (5)" }))
    .not.toBeChecked();
  await setupButton("Cancel").click();
  expect(close).toHaveBeenCalledOnce();
  expect(state.command).not.toHaveBeenCalled();
  expect(state.importCookies).not.toHaveBeenCalled();
  expect(passwords).not.toHaveBeenCalled();
});
it("lists running-browser metadata, imports the selection only after quit and recheck, and says what it brought", async () => {
  state.sources = [
    { id: "chrome", name: "Chrome", profiles: [], unavailable: "browserRunning" },
    { id: "edge", name: "Edge", profiles: [], unavailable: "notInstalled" },
    { id: "brave", name: "Brave", profiles: [], unavailable: "notInstalled" },
  ];
  state.importCookies.mockReset().mockResolvedValue({
    kind: "imported",
    imported: 4,
    skipped: 0,
    skippedDomains: [],
    importedSites: 2,
    targetName: "Work",
  });
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    accounts: {
      sourceProfiles: async () => [
        {
          sourceId: "chrome",
          directory: "Profile 1",
          name: "Work",
          email: "synthetic@example.invalid",
        },
      ],
    },
  });
  const close = vi.fn();
  await using _screen = await render(
    <BrowserImportDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      canWrite
      onClose={close}
    />,
  );
  await expect
    .element(page.getByText("Chrome · open, quit to import", { exact: true }))
    .toBeVisible();
  const moreBrowsers = page.getByRole("button", { name: "More browsers" });
  await expect.element(moreBrowsers).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText("Edge", { exact: true })).not.toBeInTheDocument();
  await moreBrowsers.click();
  await expect.element(moreBrowsers).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Edge", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Brave", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("checkbox")).toHaveLength(1);
  await moreBrowsers.click();
  await expect.element(page.getByText("Edge", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: "Work · Chrome" }).click();
  await page.getByRole("button", { name: "Import (1)", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "Quit Chrome to import" })).toBeVisible();
  expect(state.importCookies).not.toHaveBeenCalled();
  state.sources = [
    { id: "chrome", name: "Chrome", profiles: [{ directory: "Profile 1", name: "Work" }] },
  ];
  await page.getByRole("button", { name: "I’ve quit it" }).click();
  await expect
    .element(page.getByText("Chrome · synthetic@example.invalid · cookies for 2 sites"))
    .toBeVisible();
  expect(close).not.toHaveBeenCalled();
  expect(state.importCookies).toHaveBeenCalledOnce();
  expect(state.importCookies.mock.calls[0]?.[3]).toMatchObject({
    sourceProfileDirectory: "Profile 1",
    profileName: "Work",
    target: { kind: "new" },
  });
});

it("imports a Chromium profile's saved passwords through the Accounts importer, saying so meanwhile", async () => {
  state.sources = [
    {
      id: "chrome",
      name: "Chrome",
      profiles: [{ directory: "Default", name: "Personal", cookieCount: 1200 }],
    },
    { id: "firefox", name: "Firefox", profiles: [{ directory: "Default", name: "Work" }] },
  ];
  state.importCookies.mockReset().mockResolvedValue({
    kind: "imported",
    imported: 1,
    skipped: 0,
    skippedDomains: [],
    targetName: "Personal",
  });
  state.toast.mockReset();
  state.command.mockClear();
  const passwords = Promise.withResolvers<{
    result: { created: number; updated: number; skipped: number };
    skipped: number;
  }>();
  const handed: unknown[] = [];
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getClientPlatform: () => "darwin",
    accounts: {
      sourceProfiles: async () => [
        { sourceId: "chrome", directory: "Default", name: "Personal", passwordCount: 7 },
      ],
      // The desktop reads and hands them to its own backend itself (round 6f).
      importBrowserPasswords: (input: unknown) => {
        handed.push(input);
        return passwords.promise;
      },
    },
  });
  await using _screen = await render(
    <BrowserImportDialog
      environmentId={EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID)}
      snapshot={snapshot}
      canWrite
      onClose={() => {}}
    />,
  );
  await expect.element(page.getByText("Chrome · 1,200 cookies", { exact: true })).toBeVisible();
  const notice = page.getByText(/macOS may ask for Keychain access/);
  const firefox = page.getByRole("checkbox", { name: "Work · Firefox" });
  const chrome = page.getByRole("checkbox", { name: "Personal · Chrome" });
  await firefox.click();
  await expect.element(notice).not.toBeInTheDocument();
  await chrome.click();
  await expect.element(notice).toBeVisible();
  await chrome.click();
  await expect.element(notice).not.toBeInTheDocument();
  await firefox.click();
  await chrome.click();
  await expect.element(notice).toBeVisible();
  expect(state.importCookies).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole("checkbox", { name: "Also import saved passwords (7)" }))
    .toBeChecked();
  await page.getByRole("button", { name: "Import (1)", exact: true }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent("Importing saved passwords…");
  await expect.element(notice).toBeVisible();
  passwords.resolve({ result: { created: 3, updated: 0, skipped: 1 }, skipped: 3 });
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Imported 3 passwords, 4 skipped",
    }),
  );
  // regression: the page read the CSV and chose where to send it.
  expect(state.command).not.toHaveBeenCalledWith(expect.objectContaining({ format: "chrome" }));
  expect(handed).toEqual([
    { sourceId: "chrome", directory: "Default", profileId: expect.stringMatching(/^profile-/) },
  ]);
});

it("imports Windows Chrome profiles through Chrome itself, once remote debugging is on", async () => {
  state.sources = [
    {
      id: "chrome",
      name: "Chrome",
      profiles: [{ directory: "Profile 2", name: "Lab" }],
      unavailable: "appBoundEncryption",
      connection: { settingsUrl: "chrome://inspect/#remote-debugging" },
    },
  ];
  const imported = Promise.withResolvers<unknown>();
  state.importCookies.mockReset().mockReturnValue(imported.promise);
  state.toast.mockReset();
  let on = false;
  const browserConnection = vi.fn(async () => ({ on }));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getClientPlatform: () => "win32",
    accounts: {
      sourceProfiles: async () => [
        { sourceId: "chrome", directory: "Profile 2", name: "Lab", email: "lab@example.invalid" },
      ],
      browserConnection,
      chromeSignIn: vi.fn(),
      chromeSignInBrowser: async () => ({ name: "Chrome", canQuit: true }),
    },
  });
  await using _screen = await render(
    <BrowserImportDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      canWrite
      onClose={vi.fn()}
    />,
  );
  // A profile like any other: no protected row, nothing counted from files Windows locks.
  await expect
    .element(page.getByText("Windows protects this browser's saved sign-ins from other apps."))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByText("Chrome · lab@example.invalid", { exact: true }))
    .toBeVisible();
  await page.getByRole("checkbox", { name: "Lab · Chrome" }).click();
  await page.getByRole("button", { name: "Import (1)", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "Import from Chrome" })).toBeVisible();
  await expect.element(page.getByText("chrome://inspect/#remote-debugging")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Sign in in a Chrome window instead" }))
    .toBeVisible();
  const proceed = page.getByRole("button", { name: "Continue" });
  await expect.element(proceed).toBeDisabled();
  expect(state.importCookies).not.toHaveBeenCalled();
  // The person turns the switch on in Chrome; the step notices by itself.
  on = true;
  await expect.element(page.getByText("It’s on.")).toBeVisible();
  await proceed.click();
  await expect
    .element(page.getByText("Chrome asks “Allow remote debugging?”: click Allow in Chrome."))
    .toBeVisible();
  expect(state.importCookies).toHaveBeenCalledOnce();
  expect(state.importCookies.mock.calls[0]?.[3]).toMatchObject({
    sourceProfileDirectory: "Profile 2",
    profileName: "Lab",
    target: { kind: "new" },
  });
  imported.resolve({
    kind: "imported",
    imported: 9,
    skipped: 0,
    skippedDomains: [],
    importedSites: 3,
    targetName: "Lab",
  });
  await expect
    .element(page.getByText("Chrome · lab@example.invalid · cookies for 3 sites"))
    .toBeVisible();
  await expect
    .element(page.getByText("Chrome asks “Allow remote debugging?”: click Allow in Chrome."))
    .not.toBeInTheDocument();
  expect(state.toast).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Remote debugging is still on in Chrome",
      description: "To turn it off, open chrome://inspect/#remote-debugging in Chrome.",
    }),
  );
});

it("asks Chrome once per import: after a refusal its other profiles wait", async () => {
  state.sources = [
    {
      id: "chrome",
      name: "Chrome",
      profiles: [
        { directory: "Default", name: "Home" },
        { directory: "Profile 2", name: "Lab" },
      ],
      unavailable: "appBoundEncryption",
      connection: { settingsUrl: "chrome://inspect/#remote-debugging" },
    },
  ];
  state.importCookies
    .mockReset()
    .mockResolvedValue({ kind: "blocked", reason: "connectionDeclined" });
  state.toast.mockReset();
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    accounts: { sourceProfiles: async () => [], browserConnection: async () => ({ on: true }) },
  });
  await using _screen = await render(
    <BrowserImportDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      canWrite
      onClose={vi.fn()}
    />,
  );
  await page.getByRole("checkbox", { name: "Home · Chrome" }).click();
  await page.getByRole("checkbox", { name: "Lab · Chrome" }).click();
  await page.getByRole("button", { name: "Import (2)", exact: true }).click();
  await expect.element(page.getByText("It’s on.")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith({
      type: "error",
      title: "The browser didn't allow the connection. Try again and click Allow.",
    }),
  );
  expect(state.importCookies).toHaveBeenCalledOnce();
  // Both stay selected for another try.
  await expect.element(page.getByRole("button", { name: "Import (2)", exact: true })).toBeEnabled();
});

import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  AccountId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  defaultAccountControls,
  defaultBrowserProfileRecord,
  type AccountSummary,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { render } from "../../../test/render";
import {
  AccountsPage,
  MainSiteChoice,
  SavedPasswordsDialog,
  SignInCodesDialog,
} from "./AccountsPage";
import { browserIconUrl, mergeProfiles } from "./accountsView";
import { BrowserProfiles } from "./BrowserProfiles";
import { RemoteComputers } from "./RemoteComputers";
import { RemovedBand } from "./RemovedBand";

const state = vi.hoisted(() => ({
  link: vi.fn(),
  clipboard: vi.fn(),
  open: vi.fn(),
  external: vi.fn(),
  settings: {} as Partial<ClientSettings>,
  calls: [] as unknown[],
  protocol: 1 as number | undefined,
  primary: "synthetic" as string | null,
  rows: [] as AccountSummary[],
  results: {} as Record<string, unknown>,
  environments: [] as unknown[],
  copy: vi.fn(),
  toast: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("~/components/ui/toast", async (original) => ({
  ...(await original<typeof import("~/components/ui/toast")>()),
  toastManager: { add: state.toast },
}));
vi.mock("~/hooks/useSettings", async (original) => ({
  ...(await original<typeof import("~/hooks/useSettings")>()),
  useClientSettings: (select?: (settings: ClientSettings) => unknown) => {
    const settings = { ...DEFAULT_CLIENT_SETTINGS, ...state.settings };
    return select ? select(settings) : settings;
  },
  useClientSettingsHydrated: () => true,
  persistClientSettingsUpdate: async (update: (current: ClientSettings) => ClientSettings) => {
    state.settings = update({ ...DEFAULT_CLIENT_SETTINGS, ...state.settings });
    return state.settings;
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => state.primary,
  useEnvironment: () => ({ label: "Lab server" }),
  useEnvironments: () => ({ environments: state.environments, isReady: true }),
}));

vi.mock("~/browser/openFileInPreview", () => ({ openUrlInPreview: state.open }));
vi.mock("~/scient/sameHost", async () => {
  const { Atom } = await import("effect/reactivity");
  // This desktop runs the "synthetic" server; "remote-primary" is a primary on another computer.
  return { sameHostEnvironmentIdsAtom: Atom.make(new Set(["synthetic"])) };
});
vi.mock("./mainFill", async (original) => ({
  ...(await original<typeof import("./mainFill")>()),
  copySignInIntoMain: state.copy,
}));
vi.mock("~/localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal: state.external } }),
  ensureLocalApi: () => ({ shell: { openExternal: state.external } }),
}));
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    openScratchProject: async (environmentId: string) => ({
      environmentId,
      id: ProjectId.make("synthetic-project"),
    }),
  }),
}));
vi.mock("~/hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => ({ threadId: ThreadId.make("synthetic-thread") }),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success", value: {} }),
}));
vi.mock("~/hooks/useCopyToClipboard", async (original) => ({
  ...(await original<typeof import("~/hooks/useCopyToClipboard")>()),
  writeTextToClipboard: state.clipboard,
}));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: {
      accountsProtocol: state.protocol,
      pendingFeatures: ["page-seal"],
      accounts: state.rows,
      profiles: [],
      agentAccess: true,
      approvals: [],
      customModelKeys: [],
      recentActivity: [],
      stores: {
        scient: { protection: "keychain" },
        keychain: { available: false, platform: "linux" },
        onePassword: { state: "not-connected" },
      },
    },
    canWrite: true,
    refresh: state.refresh,
  }),
  useAccountCommand: (command: { label: string }) => async (input: unknown) => {
    if (command.label === "accounts:signInLink") return state.link(input);
    state.calls.push(["record", input]);
    if (
      input &&
      typeof input === "object" &&
      "accountId" in input &&
      input.accountId === "acc_partial02"
    )
      return { ok: false };
    return { ok: true, value: (await state.results[command.label]) ?? {} };
  },
  usePasswordStorePermission: () => true,
  toastAccountFailure: () => undefined,
}));

function fixture(platform = "MacIntel", desktop = true) {
  state.open.mockReset().mockResolvedValue({ _tag: "Success" });
  state.external.mockReset().mockResolvedValue(undefined);
  const bridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: desktop ? {} : undefined,
  });
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
  return {
    [Symbol.dispose]() {
      if (bridge) Object.defineProperty(window, "desktopBridge", bridge);
      else Reflect.deleteProperty(window, "desktopBridge");
      if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
      else Reflect.deleteProperty(navigator, "platform");
    },
  };
}
const account: AccountSummary = {
  accountId: AccountId.make("acc_synthetic01"),
  name: "Synthetic",
  details: {
    kind: "website",
    sites: ["example.com"],
    loginUrl: "https://example.com/login",
    profileId: "work",
  },
  secrets: {
    password: { source: { type: "1password", reference: "op://Synthetic/Example/password" } },
    totp: { source: { type: "keychain", service: "synthetic", account: "synthetic" } },
  },
  controls: defaultAccountControls("website"),
  status: "ready",
  signIn: { state: "signed-out", at: "2026-10-26T00:00:00.000Z" },
  createdAt: "2026-10-26T00:00:00.000Z",
  updatedAt: "2026-10-26T00:00:00.000Z",
};

it.each([true, false])(
  "shows the effective Main checkbox preference (%s) and saves its inverse",
  async (enabled) => {
    state.settings = { browserProfiles: [] };
    state.calls = [];
    const snapshot = {
      profiles: enabled
        ? []
        : [{ ...defaultBrowserProfileRecord("default"), verificationCheckbox: false }],
      accounts: [],
      supportsVerificationCheckbox: true,
    } as unknown as AccountsSnapshot;
    await using _screen = await render(
      <BrowserProfiles
        environmentId={EnvironmentId.make("synthetic")}
        snapshot={snapshot}
        canWrite
        onImport={() => undefined}
        renderSignIn={() => null}
      />,
    );
    await page.getByRole("button", { name: "Account menu" }).first().click();
    const control = page.getByRole("menuitemcheckbox", {
      name: "Let agents click verification checkboxes",
    });
    await expect.element(control).toHaveAttribute("aria-checked", String(enabled));
    await control.click();
    expect(state.calls).toContainEqual([
      "record",
      { target: { type: "profile", profileId: "default" }, verificationCheckbox: !enabled },
    ]);
  },
);

it("uses persistent Chrome permissions independently of identically named Scient profiles", async () => {
  using _fixture = fixture();
  const profileId = "chrome-" + "a".repeat(32);
  const chromeProfiles = vi.fn(async () => [
    { name: "University", profileId, id: "chrome-" + "b".repeat(32) },
    { name: null, id: "chrome-" + "c".repeat(32) },
    { name: "Older installation", id: "chrome-" + "d".repeat(32) },
  ]);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: { chromeProfiles, openChromeSettings: vi.fn(), signedInSites: async () => [] },
    },
  });
  state.settings = { browserProfiles: [{ id: "lab", name: "University", kind: "persistent" }] };
  state.calls = [];
  const snapshot = {
    profiles: [{ ...defaultBrowserProfileRecord("lab"), access: "off" }],
    accounts: [],
  } as unknown as AccountsSnapshot;
  await using _screen = await render(
    <BrowserProfiles
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      canWrite
      onImport={() => undefined}
      renderSignIn={() => null}
    />,
  );
  await expect.element(page.getByText("Shared from Chrome")).toBeVisible();
  await expect.element(page.getByText("Update Scient Agent to manage access here.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Off", exact: true })).toBeVisible();
  const allowed = page.getByRole("button", { name: "Allowed", exact: true });
  expect(allowed.elements()).toHaveLength(2);
  await allowed.last().click();
  await page.getByRole("menuitemradio", { name: "Ask me" }).click();
  expect(state.calls).toContainEqual([
    "record",
    { target: { type: "profile", profileId }, access: "ask" },
  ]);
  chromeProfiles.mockResolvedValue([]);
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByText("Shared from Chrome")).not.toBeInTheDocument();
  expect(allowed.elements()).toHaveLength(1);
});

it("lists Main beside imported profiles, each showing where it came from", async () => {
  state.settings = {
    browserProfiles: [
      { id: "profile-safari", name: "Personal", kind: "persistent" },
      { id: "profile-lab", name: "Lab", kind: "persistent" },
    ],
    browserDefaultProfileId: "profile-safari",
  };
  const snapshot = {
    profiles: [
      {
        ...defaultBrowserProfileRecord("profile-safari"),
        source: {
          browser: "safari",
          profileName: "Personal",
          directory: ".",
          importedAt: "2026-11-03T00:00:00.000Z",
        },
      },
      {
        ...defaultBrowserProfileRecord("profile-lab"),
        source: {
          browser: "chrome",
          profileName: "Yaacov",
          directory: "Profile 1",
          importedAt: "2026-11-03T00:00:00.000Z",
        },
        // Held by this computer's browser until its server starts again (round 6l).
        unavailable: true,
      },
    ],
    accounts: [],
  } as unknown as AccountsSnapshot;
  await using _screen = await render(
    <BrowserProfiles
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      canWrite
      onImport={() => undefined}
      renderSignIn={() => null}
    />,
  );
  const profileRow = (name: string) =>
    page.getByRole("button", { name: `Signed-in sites for ${name}` }).element();
  await expect
    .element(page.getByRole("button", { name: "Signed-in sites for Main" }))
    .toBeVisible();
  expect(profileRow("Main").querySelector("img")?.src).toContain("scient-symbol.svg");
  expect(profileRow("Personal").querySelector("img")?.getAttribute("src")).toBe(
    browserIconUrl("safari"),
  );
  // Renamed here, the row names its source; a name that matches its source needs nothing more.
  const lab = page.getByRole("button", { name: "Signed-in sites for Lab" });
  await expect.element(lab.getByText("· Chrome · Yaacov")).toBeVisible();
  const label = lab.getByText("Lab", { exact: true }).element() as HTMLElement;
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  expect(
    page.getByRole("button", { name: "Signed-in sites for Personal" }).element().textContent,
  ).not.toContain("Safari");
  // regression: a held profile looked ready.
  await expect.element(lab.getByText("Unavailable", { exact: true })).toBeVisible();
  expect(
    page.getByRole("button", { name: "Signed-in sites for Personal" }).element().textContent,
  ).not.toContain("Unavailable");
});
it("records a sign-out on Main before its cookies go, and counts what Main holds", async () => {
  state.settings = {};
  state.calls = [];
  using _desktop = fixture();
  let held = [{ domain: "github.com", cookies: 3 }];
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        signedInSites: async () => held,
        signOutSite: async () => true,
        signOutMainSite: async (site: string) => {
          state.calls.push(["remove", site]);
          held = [];
          return true;
        },
      },
    },
  });
  await using _screen = await render(
    <BrowserProfiles
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ profiles: [], accounts: [] } as unknown as AccountsSnapshot}
      canWrite
      onImport={() => undefined}
      renderSignIn={() => null}
    />,
  );
  // Main has no sign-in rows here; its row still counts the site its cookies hold.
  const main = page.getByRole("button", { name: "Signed-in sites for Main" });
  await expect.element(main.getByText("1 site ›")).toBeVisible();
  await main.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await vi.waitFor(() => expect(state.calls).toHaveLength(2));
  expect(state.calls).toEqual([
    ["record", { profileId: "default", site: "github.com" }],
    ["remove", "github.com"],
  ]);
  await expect.element(main.getByText("1 site ›")).not.toBeInTheDocument();
});

it("says on Main's row which profile a site uses when Main's copy doesn't work, and copies Google into Main", async () => {
  using _fixture = fixture();
  const signIn = (profileId: string, sites: string[], patch: Partial<AccountSummary> = {}) => ({
    ...account,
    accountId: AccountId.make(`acc_group${profileId}${sites[0]!.length}`),
    name: sites[0]!,
    details: {
      kind: "website" as const,
      sites,
      profileId,
      username: "person@example.com",
      origin: "browser-session" as const,
    },
    secrets: {},
    ...patch,
  });
  const profiles = mergeProfiles([{ id: "work", name: "Work", kind: "persistent" }], []);
  const work = (sites: string[]) =>
    signIn("work", sites, { signIn: { state: "signed-in", at: "2026-11-03T00:00:00.000Z" } });
  const group = (sites: string[]) => {
    const main = signIn("default", sites, {
      signIn: { state: "unknown", at: "2026-11-04T00:00:00.000Z", from: "copy" },
    });
    return (
      <MainSiteChoice
        environmentId={EnvironmentId.make("synthetic")}
        account={main}
        accounts={[main, work(sites)]}
        profiles={profiles}
      />
    );
  };
  state.copy.mockReset().mockResolvedValue("copied");
  state.open.mockClear();
  await using screen = await render(group(["github.com"]));
  await expect.element(page.getByText("Using Work")).toBeVisible();
  await page.getByRole("button", { name: "Who Main uses on github.com" }).click();
  await page.getByRole("menuitem", { name: "Open in Work" }).click();
  await vi.waitFor(() =>
    expect(state.open).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://github.com", profileId: "work" }),
    ),
  );
  await screen.rerender(group(["google.com"]));
  await page.getByRole("button", { name: "Who Main uses on google.com" }).click();
  // Google refuses a sign-in here: Main gets Work's session through the copy, never a sign-in page.
  await page.getByRole("menuitem", { name: "Copy from Work" }).click();
  await vi.waitFor(() =>
    expect(state.copy).toHaveBeenCalledWith(EnvironmentId.make("synthetic"), work(["google.com"])),
  );
  expect(state.open).toHaveBeenCalledTimes(1);
});

it("on another computer, shows received controls as set on the desktop and signs out there only", async () => {
  state.settings = { browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }] };
  state.calls = [];
  state.primary = "desktop";
  state.results = { "accounts:sessionsList": { sites: [{ site: "github.com", cookies: 2 }] } };
  using _desktop = fixture();
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { accounts: { signedInSites: async () => [], signOutSite: async () => true } },
  });
  const received = {
    ...defaultBrowserProfileRecord("work"),
    received: [
      {
        source: EnvironmentId.make("macbook"),
        sessionId: "session-desktop",
        label: "MacBook",
        sentAt: "2026-11-04T10:14:00.000Z",
        units: [],
      },
    ],
  };
  try {
    await using _screen = await render(
      <BrowserProfiles
        environmentId={EnvironmentId.make("lab")}
        snapshot={{ profiles: [received], accounts: [] } as unknown as AccountsSnapshot}
        canWrite
        onImport={() => undefined}
        renderSignIn={() => null}
      />,
    );
    await expect.element(page.getByText("Set on MacBook")).toBeVisible();
    // Main is this computer's own; Work's controls are set on the desktop.
    await expect.element(page.getByRole("button", { name: "Allowed" }).nth(0)).toBeEnabled();
    await expect.element(page.getByRole("button", { name: "Allowed" }).nth(1)).toBeDisabled();
    await page.getByRole("button", { name: "Signed-in sites for Work" }).click();
    await expect.element(page.getByText("github.com")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Signs out on Lab server. MacBook's next sign-in to this site copies it again.",
        ),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await vi.waitFor(() =>
      expect(state.calls).toContainEqual(["record", { profileId: "work", site: "github.com" }]),
    );
  } finally {
    state.primary = "synthetic";
    state.results = {};
  }
});

it("signs in once on the computer that refused a copy, in that computer's own browser", async () => {
  state.calls = [];
  state.primary = "desktop";
  state.protocol = 1;
  const updatedAt = "2026-12-17T00:00:00.000Z";
  state.results = { "accounts:save": { accountId: "acc_lab", account: { updatedAt } } };
  state.environments = [
    {
      environmentId: EnvironmentId.make("lab"),
      label: "Lab server",
      connection: { phase: "connected" },
    },
  ];
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { accounts: { readSessions: async () => null } },
  });
  try {
    await using _screen = await render(
      <RemoteComputers
        environmentId={EnvironmentId.make("desktop")}
        snapshot={{
          profiles: [
            {
              ...defaultBrowserProfileRecord("work"),
              sharedWith: [
                {
                  environmentId: EnvironmentId.make("lab"),
                  label: "Lab server",
                  applied: 3,
                  waiting: 0,
                  needsYou: ["github.com"],
                },
              ],
            },
          ],
          accounts: [],
        }}
        canWrite
      />,
    );
    await page.getByRole("button", { name: "Sign in there" }).click();
    await vi.waitFor(() =>
      expect(state.calls).toEqual([
        [
          "record",
          {
            name: "github.com",
            details: {
              kind: "website",
              sites: ["github.com"],
              profileId: "work",
              origin: "browser-session",
            },
            secrets: {},
          },
        ],
        [
          "record",
          // regression: the row was dropped as the sign-in found it, an edit since its save included.
          expect.objectContaining({
            accountId: "acc_lab",
            discardIfUnfinished: true,
            madeAt: updatedAt,
          }),
        ],
      ]),
    );
  } finally {
    state.primary = "synthetic";
    state.results = {};
    state.environments = [];
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("offers Undo on Accounts for the hour, one for a university's rows removed together", async () => {
  state.protocol = 2;
  state.calls = [];
  const entry = (id: string, name: string, at: string, operationId?: string) => ({
    accountId: AccountId.make(`acc_${id}`),
    name,
    removalId: `removal-${id}`,
    ...(operationId ? { operationId } : {}),
    until: at,
  });
  try {
    await using _screen = await render(
      <RemovedBand
        environmentId={EnvironmentId.make("synthetic")}
        canWrite
        snapshot={{
          removed: [
            // One press, rows named apart; then two presses on one name, a moment apart.
            entry("huji0001", "Hebrew University", "2026-11-26T10:00:00.000Z", "press-1"),
            entry("huji0002", "huji.ac.il", "2026-11-26T10:00:00.400Z", "press-1"),
            entry("openai01", "OpenAI", "2026-11-26T10:05:00.000Z", "press-2"),
            entry("openai02", "OpenAI", "2026-11-26T10:05:01.000Z", "press-3"),
          ],
        }}
      />,
    );
    const undo = page.getByRole("button", { name: "Undo" });
    await expect.element(undo.nth(2)).toBeVisible();
    expect(undo.elements()).toHaveLength(3);
    await undo.first().click();
    await vi.waitFor(() =>
      expect(state.calls).toEqual([
        ["record", { accountId: "acc_huji0001", removalId: "removal-huji0001" }],
        ["record", { accountId: "acc_huji0002", removalId: "removal-huji0002" }],
      ]),
    );
  } finally {
    state.protocol = 1;
  }
});

it("opens Full Disk Access in one click, and asks again afresh on return", async () => {
  using _fixture = fixture();
  state.calls = [];
  state.primary = "synthetic";
  const openFullDiskAccess = vi.fn(async () => true);
  const relaunch = vi.fn(async () => true);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { openSystemSettings: vi.fn(), accounts: { openFullDiskAccess, relaunch } },
  });
  // The fresh check on return says it's still denied.
  state.results["accounts:checkCodeSources"] = { messagesNeedAccess: true };
  await using _screen = await render(
    <SignInCodesDialog
      sources={{ messages: true }}
      host={{ computer: "Lab Mac", readable: false }}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      onClose={() => undefined}
    />,
  );
  await page.getByRole("button", { name: "Open Full Disk Access" }).click();
  expect(openFullDiskAccess).toHaveBeenCalledOnce();
  expect(page.getByRole("button", { name: "Restart Scient" }).elements()).toHaveLength(0);
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByRole("button", { name: "Restart Scient" })).toBeVisible();
  // It asked afresh, and wrote no switch.
  expect(state.calls).toContainEqual(["record", {}]);
  expect(state.calls).not.toContainEqual(["record", { messages: true }]);
  await page.getByRole("button", { name: "Restart Scient" }).click();
  expect(relaunch).toHaveBeenCalledOnce();
});

it("names the Mac instead of opening Settings on a primary that runs elsewhere", async () => {
  using _fixture = fixture();
  state.primary = "remote-primary";
  const openFullDiskAccess = vi.fn(async () => true);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { openSystemSettings: vi.fn(), accounts: { openFullDiskAccess, relaunch: vi.fn() } },
  });
  await using _screen = await render(
    <SignInCodesDialog
      sources={{ messages: true }}
      host={{ computer: "Lab Mac", readable: false }}
      environmentId={EnvironmentId.make("remote-primary")}
      canWrite
      onClose={() => undefined}
    />,
  );
  // regression: a configured remote primary counted as this Mac.
  await expect.element(page.getByText("Allow Scient in Full Disk Access on Lab Mac")).toBeVisible();
  expect(page.getByRole("button", { name: "Open Full Disk Access" }).elements()).toHaveLength(0);
});

it("never turns reading back on from a view another client has since changed", async () => {
  using _fixture = fixture();
  state.calls = [];
  state.results["accounts:checkCodeSources"] = { messagesNeedAccess: false };
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      openSystemSettings: vi.fn(),
      accounts: { openFullDiskAccess: vi.fn(async () => true), relaunch: vi.fn() },
    },
  });
  await using _screen = await render(
    <SignInCodesDialog
      sources={{ messages: true }}
      host={{ computer: "Lab Mac", readable: false }}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      onClose={() => undefined}
    />,
  );
  await page.getByRole("button", { name: "Open Full Disk Access" }).click();
  // Another client turns codes off; this view still says On when the window comes back.
  state.refresh.mockClear();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(state.refresh).toHaveBeenCalled());
  // regression: the stale On went back to the server as a write.
  expect(state.calls).not.toContainEqual(["record", { messages: true }]);
  expect(state.calls).toContainEqual(["record", {}]);
});

it("turns a mailbox on for sign-in codes by itself, on a server that isn't a Mac", async () => {
  using _fixture = fixture();
  state.calls = [];
  state.results["accounts:setCodeSources"] = { messagesNeedAccess: false };
  await using _screen = await render(
    <SignInCodesDialog
      sources={{ messages: true, whatsapp: true }}
      host={undefined}
      connected={[
        { id: "mailbox:con_outlook", kind: "mailbox", name: "Outlook", on: false, state: "ready" },
        {
          id: "mailbox:con_gmail",
          kind: "mailbox",
          name: "Gmail",
          on: false,
          state: "unsupported",
        },
        { id: "whatsapp", kind: "whatsapp", name: "WhatsApp", on: true, state: "ready" },
      ]}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      onClose={() => undefined}
    />,
  );
  // No Mac here: no Messages row, and a mailbox Scient can't read has no switch.
  expect(page.getByRole("switch").elements()).toHaveLength(2);
  await expect
    .element(page.getByText("Scient can't read codes from this mailbox yet"))
    .toBeVisible();
  await page.getByRole("switch", { name: "Outlook" }).click();
  expect(state.calls).toContainEqual([
    "record",
    { messages: true, whatsapp: true, mailboxes: ["mailbox:con_outlook"] },
  ]);
});

it("keeps the Off switch for a mailbox that is on though Scient can no longer read it", async () => {
  using _fixture = fixture();
  state.calls = [];
  state.results["accounts:setCodeSources"] = { messagesNeedAccess: false };
  await using _screen = await render(
    <SignInCodesDialog
      sources={{ messages: false, mailboxes: ["mailbox:con_outlook"] }}
      host={undefined}
      connected={[
        {
          id: "mailbox:con_outlook",
          kind: "mailbox",
          name: "Outlook",
          on: true,
          state: "unsupported",
        },
      ]}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      onClose={() => undefined}
    />,
  );
  await expect
    .element(page.getByText("Scient can't read codes from this mailbox yet"))
    .toBeVisible();
  const outlook = page.getByRole("switch", { name: "Outlook" });
  await expect.element(outlook).toBeChecked();
  await outlook.click();
  expect(state.calls).toContainEqual(["record", { messages: false, mailboxes: [] }]);
  // Off now: nothing left to switch for a mailbox Scient can't read.
  await expect.element(outlook).not.toBeInTheDocument();
});

const savedLogin = (accountId: string, username: string, extra: Partial<AccountSummary> = {}) =>
  ({
    ...account,
    accountId: AccountId.make(accountId),
    name: "tss2.ada.huji.ac.il",
    details: { kind: "website", sites: ["tss2.ada.huji.ac.il"], username },
    secrets: { password: { source: { type: "scient" } } },
    signIn: undefined,
    ...extra,
  }) as AccountSummary;

it("draws only the saved passwords in view, however many there are", async () => {
  // regression: 226 logins drew 226 rows, each redrawn on every account update.
  using _fixture = fixture();
  state.protocol = 7;
  const many = Array.from({ length: 226 }, (_, i) => {
    const site = `site${String(i).padStart(3, "0")}.example`;
    return savedLogin(`acc_many${String(i).padStart(5, "0")}`, `user${i}`, {
      name: site,
      details: { kind: "website", sites: [site], username: `user${i}` },
    });
  });
  await using _screen = await render(
    <SavedPasswordsDialog
      accounts={many}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped
      onEdit={() => undefined}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  const rows = page.getByRole("button", { name: /Details for/ });
  await expect
    .element(page.getByRole("button", { name: "Details for site000.example" }))
    .toBeVisible();
  expect(rows.elements().length).toBeLessThan(60);
  // A screen reader still hears where a row is among all of them.
  const first = page.getByRole("list").getByRole("listitem").first();
  await expect.element(first).toHaveAttribute("aria-posinset", "1");
  await expect.element(first).toHaveAttribute("aria-setsize", "226");
  await page.getByRole("searchbox").fill("site225");
  const last = page.getByRole("button", { name: "Details for site225.example" });
  await expect.element(last).toBeVisible();
  await vi.waitFor(() => expect(rows.elements()).toHaveLength(1));
  await last.click();
  await expect.element(page.getByRole("button", { name: "Show password" })).toBeVisible();
  await page.getByRole("searchbox").fill("nothing-here");
  await expect.element(page.getByText("No saved passwords match")).toBeVisible();
});

it("carries account search into the password list and keeps all copies and other logins available", async () => {
  using _fixture = fixture();
  state.protocol = 7;
  const logins = ["work", "default"].map((profileId, i) =>
    savedLogin(i ? "acc_search001" : "acc_search002", "ada", {
      name: i ? "Research" : "Lab",
      details: { kind: "website", sites: ["example.org"], username: "ada", profileId },
    }),
  );
  await using _screen = await render(
    <SavedPasswordsDialog
      initialQuery="  LAB "
      accounts={[...logins, savedLogin("acc_search003", "other")]}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped
      onEdit={() => undefined}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  const search = page.getByRole("searchbox");
  await expect.element(search).toHaveValue("  LAB ");
  await expect.element(search).toHaveAttribute("placeholder", "Search 2 sites");
  expect(page.getByRole("button", { name: /Details for/ }).elements()).toHaveLength(1);
  const copies = page.getByRole("button", { name: "2 copies" });
  await copies.click();
  await expect.element(page.getByRole("button", { name: "Show password" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Turn off login and profile access" }))
    .toBeVisible();
  await copies.click();
  await search.fill("");
  expect(page.getByRole("button", { name: /Details for/ }).elements()).toHaveLength(2);
});

it("reports partial removal, retries the failed copy and undoes only the removed copy", async () => {
  using _fixture = fixture();
  state.protocol = 6;
  state.calls = [];
  state.toast.mockClear();
  state.results["accounts:remove"] = { removalId: "receipt" };
  const rows = ["acc_partial01", "acc_partial02"].map((id, i) =>
    savedLogin(id, "ada@example.org", {
      name: "example.org",
      details: {
        kind: "website",
        sites: ["example.org"],
        username: "ada@example.org",
        profileId: i ? "work" : "default",
      },
    }),
  );
  await using _screen = await render(
    <SavedPasswordsDialog
      accounts={rows}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped
      onEdit={() => undefined}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  await page.getByRole("button", { name: "Details for example.org" }).click();
  await page.getByRole("button", { name: "Turn off login and profile access" }).click();
  expect(state.calls).toEqual([]);
  await page.getByRole("button", { name: "Turn off access", exact: true }).click();
  await vi.waitFor(() => expect(state.calls).toHaveLength(4));
  expect(state.calls).toContainEqual([
    "record",
    { target: { type: "profile", profileId: "work" }, access: "off" },
  ]);
  expect(state.calls).toContainEqual([
    "record",
    {
      target: { type: "account", accountId: rows[0]!.accountId },
      updatedAt: rows[0]!.updatedAt,
      access: "off",
    },
  ]);
  state.calls = [];
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Removed 1 of 2 copies of ada@example.org" }),
    ),
  );
  const toast = state.toast.mock.calls.at(-1)![0];
  expect(state.calls).toHaveLength(2);
  state.calls = [];
  toast.data.additionalActions[0].props.onClick();
  expect(state.calls).toEqual([
    [
      "record",
      expect.objectContaining({ accountId: "acc_partial02", updatedAt: rows[1]!.updatedAt }),
    ],
  ]);
  state.calls = [];
  await toast.actionProps.onClick();
  expect(state.calls).toEqual([["record", { accountId: "acc_partial01", removalId: "receipt" }]]);
  delete state.results["accounts:remove"];
});

it("opens a saved login in place with its password, status, Edit and Remove", async () => {
  using _fixture = fixture();
  state.calls = [];
  state.protocol = 2;
  state.results["accounts:reveal"] = { value: "synthetic-saved-pass" };
  const onEdit = vi.fn();
  const logins = [
    savedLogin("acc_savedyaacov", "cc\\yaacovc", {
      secrets: { password: { source: { type: "scient" }, verifiedAt: "2026-11-24T00:00:00.000Z" } },
    }),
    savedLogin("acc_savedother1", "other@example.org", {
      name: "example.org",
      details: { kind: "website", sites: ["example.org"], username: "other@example.org" },
    }),
  ];
  await using _screen = await render(
    <SavedPasswordsDialog
      accounts={logins}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped
      onEdit={onEdit}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  // A click opens it in place: no editor, no dialog.
  await page.getByRole("button", { name: "Details for tss2.ada.huji.ac.il" }).click();
  expect(onEdit).not.toHaveBeenCalled();
  await expect.element(page.getByText(/^Worked /)).toBeVisible();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect.element(page.getByText("synthetic-saved-pass")).toBeVisible();
  expect(state.calls).toContainEqual([
    "record",
    { accountId: "acc_savedyaacov", field: "password" },
  ]);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  expect(onEdit).toHaveBeenCalledWith(logins[0]);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.calls).toContainEqual([
      "record",
      expect.objectContaining({ accountId: "acc_savedyaacov" }),
    ]),
  );
});

it("opens the logins the key offered on the page, by its origin and the key's site rule", async () => {
  using _fixture = fixture();
  state.protocol = 2;
  const at = (accountId: string, username: string, sites: string[]) =>
    savedLogin(accountId, username, {
      name: sites[0]!,
      details: { kind: "website", sites, username },
    });
  await using _screen = await render(
    <SavedPasswordsDialog
      site="https://login.example.com"
      accounts={[
        // regression: a login for the parent domain, offered by the key, was left out.
        at("acc_savedparent", "parent", ["example.com"]),
        at("acc_savedexact", "exact", ["https://login.example.com"]),
        // Another port is another page: the key offers neither of these there.
        at("acc_savedport", "port", ["https://login.example.com:8443"]),
        at("acc_savedother", "other", ["other.example.org"]),
      ]}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped
      onEdit={() => undefined}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  await expect.element(page.getByRole("searchbox")).toHaveValue("login.example.com");
  expect(page.getByRole("button", { name: "Show password" }).elements()).toHaveLength(2);
  expect(document.body.textContent).toContain("parent");
  expect(document.body.textContent).not.toContain("port");
});

it("offers no one-click Remove on a server that can't undo it", async () => {
  using _fixture = fixture();
  state.calls = [];
  // regression: an older server removed a login for good from the one-click Remove.
  state.protocol = 1;
  await using _screen = await render(
    <SavedPasswordsDialog
      site="tss2.ada.huji.ac.il"
      accounts={[
        savedLogin("acc_saveddomain", "cc\\yaacovc"),
        savedLogin("acc_savedplain1", "yaacovc"),
      ]}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      agentAccess
      grouped={false}
      onEdit={() => undefined}
      onActivity={() => undefined}
      onClose={() => undefined}
    />,
  );
  await expect.element(page.getByText("Possible duplicate").first()).toBeVisible();
  // Each login opened in place still has Edit, where removing asks first.
  expect(page.getByRole("button", { name: "Edit", exact: true }).elements()).toHaveLength(2);
  expect(page.getByRole("button", { name: /^Remove/ }).elements()).toHaveLength(0);
});

it.each([false, true])(
  "keeps the server profile once, even after leaving Accounts (already listed: %s)",
  async (listed) => {
    const profile = { id: "remote", name: "Work", kind: "persistent" as const };
    state.settings = { browserProfiles: [{ ...profile, id: listed ? "remote" : "existing" }] };
    const handoffId = "synthetic-new";
    const url = "https://example.org/finish#synthetic-only";
    const saved = Promise.withResolvers<unknown>();
    state.clipboard.mockReset().mockResolvedValue(true);
    state.link
      .mockReset()
      .mockResolvedValueOnce({ ok: true, value: { state: "offline" } })
      .mockResolvedValueOnce({
        ok: true,
        value: { state: "ready", handoffId, url, expiresAt: "2099-10-27T00:03:00Z" },
      })
      .mockReturnValueOnce(saved.promise);
    await using screen = await render(
      <BrowserProfiles
        environmentId={EnvironmentId.make("synthetic")}
        snapshot={{ profiles: [], accounts: [] } as unknown as AccountsSnapshot}
        canWrite
        onImport={() => undefined}
        renderSignIn={() => null}
      />,
    );
    await page.getByRole("button", { name: "Add profile" }).click();
    await page.getByRole("menuitem", { name: /Sign in on another device/ }).click();
    const address = page.getByLabelText("Public HTTPS sign-in page");
    const create = page.getByRole("button", { name: "Create and copy link" });
    for (const invalid of [
      "http://example.org",
      "https://127.0.0.1/login",
      "https://lab.internal/login",
      "https://example.org:8080/login",
      "https://name@example.org",
    ]) {
      await address.fill(invalid);
      await expect.element(create).toBeDisabled();
    }
    await address.fill("https://example.org/login");
    expect(state.link).not.toHaveBeenCalled();
    await create.click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Links need Scient Connect. Turn it on in Settings > Sharing & access.");
    await create.click();
    await expect.poll(() => state.clipboard.mock.calls).toEqual([[url]]);
    expect(state.link.mock.calls).toEqual([
      [{ action: "new", url: "https://example.org/login" }],
      [{ action: "new", url: "https://example.org/login" }],
      [{ action: "status", handoffId }],
    ]);
    await screen.unmount();
    const before = state.settings.browserProfiles;
    saved.resolve({ ok: true, value: { state: "saved", profileId: "remote", name: "Work" } });
    await expect
      .poll(() => state.settings.browserProfiles?.filter(({ id }) => id === "remote"))
      .toEqual([{ ...profile, name: listed ? "Work" : "Work 2" }]);
    expect(state.settings.browserProfiles?.[0]).toEqual(before?.[0]);
    expect(state.settings.browserProfiles).toHaveLength(listed ? 1 : 2);
  },
);

it("lets the owner revoke after a failed copy, ignoring a late status reply", async () => {
  state.settings = { browserProfiles: [] };
  const handoffId = "synthetic-revoked";
  const status = Promise.withResolvers<unknown>();
  state.clipboard.mockReset().mockRejectedValue(new Error("Clipboard unavailable"));
  state.link
    .mockReset()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        state: "ready",
        handoffId,
        url: "https://example.org/finish#synthetic-only",
        expiresAt: "2099-10-27T00:03:00Z",
      },
    })
    .mockReturnValueOnce(status.promise)
    .mockResolvedValueOnce({ ok: true, value: { state: "cancelled" } });
  await using screen = await render(
    <BrowserProfiles
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ profiles: [], accounts: [] } as unknown as AccountsSnapshot}
      canWrite
      onImport={() => undefined}
      renderSignIn={() => null}
    />,
  );
  await page.getByRole("button", { name: "Add profile" }).click();
  await page.getByRole("menuitem", { name: /Sign in on another device/ }).click();
  await page.getByLabelText("Public HTTPS sign-in page").fill("https://example.org/login");
  await page.getByRole("button", { name: "Create and copy link" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Couldn't copy the link. Try again.");
  await page.getByRole("button", { name: "Close" }).click();
  await screen.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Revoke link" }).click();
  expect(state.link).toHaveBeenLastCalledWith({ action: "cancel", handoffId });
  status.resolve({ ok: true, value: { state: "saved", profileId: "late", name: "Work" } });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Review" })).not.toBeInTheDocument();
  expect(state.settings.browserProfiles).toEqual([]);
});

it("offers university setup directly before a university is connected", async () => {
  using _fixture = fixture();
  state.results["accounts:plainKeys"] = [];
  try {
    await using _screen = await render(<AccountsPage />);
    await expect.element(page.getByRole("button", { name: "Connect university" })).toBeVisible();
    await expect
      .element(page.getByRole("searchbox", { name: "Search saved accounts, keys and secrets" }))
      .toBeVisible();
  } finally {
    delete state.results["accounts:plainKeys"];
  }
});

it("keeps the button and search field still while checking accounts", async () => {
  using _fixture = fixture();
  const check = Promise.withResolvers<{ checked: number }>();
  state.results["accounts:plainKeys"] = [];
  state.results["accounts:check"] = check.promise;
  try {
    await using _screen = await render(<AccountsPage />);
    const idle = page.getByRole("button", { name: "Check my accounts", exact: true });
    const busy = page.getByRole("button", { name: "Checking…", exact: true });
    const search = page.getByRole("searchbox", { name: "Search saved accounts, keys and secrets" });
    await expect.element(idle).toBeVisible();
    const bounds = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const buttonBox = bounds(idle.element());
    const searchBox = bounds(search.element());
    await idle.click();
    await expect.element(busy).toBeDisabled();
    expect(bounds(busy.element())).toEqual(buttonBox);
    expect(bounds(search.element())).toEqual(searchBox);
    check.resolve({ checked: 1 });
    await expect.element(idle).toBeEnabled();
    expect(bounds(idle.element())).toEqual(buttonBox);
  } finally {
    check.resolve({ checked: 1 });
    delete state.results["accounts:plainKeys"];
    delete state.results["accounts:check"];
  }
});

it("still says it is checking after the person leaves the page and returns", async () => {
  // regression: the button offered a new check while the first one ran on.
  using _fixture = fixture();
  const check = Promise.withResolvers<{ checked: number }>();
  state.results["accounts:plainKeys"] = [];
  state.results["accounts:check"] = check.promise;
  const idle = page.getByRole("button", { name: "Check my accounts", exact: true });
  const busy = page.getByRole("button", { name: "Checking…", exact: true });
  try {
    {
      await using _screen = await render(<AccountsPage />);
      await idle.click();
      await expect.element(busy).toBeDisabled();
    }
    await using _screen = await render(<AccountsPage />);
    await expect.element(busy).toBeDisabled();
    check.resolve({ checked: 1 });
    await expect.element(idle).toBeEnabled();
  } finally {
    check.resolve({ checked: 1 });
    delete state.results["accounts:plainKeys"];
    delete state.results["accounts:check"];
  }
});

it("continues a verified HUJI setup once in the saved profile without resending the setup", async () => {
  using _fixture = fixture();
  const protocol = state.protocol;
  const primary = state.primary;
  state.protocol = 11;
  state.primary = "synthetic";
  state.calls = [];
  state.results["accounts:plainKeys"] = [];
  const hujiSetupVersion = "2026-10-26T00:01:00.000Z";
  state.results["accounts:signInAsPerson"] = { finished: true, hujiSetupVersion };
  state.rows = [
    {
      ...account,
      secrets: {},
      details: {
        kind: "website",
        sites: ["huji.ac.il"],
        username: "reader@mail.huji.ac.il",
        institution: {
          name: "Hebrew University of Jerusalem",
          domain: "huji.ac.il",
          entityId: "https://idp.cc.huji.ac.il/fixture",
        },
      },
    },
  ];
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        enrollHuji: async () => ({ sealed: "synthetic-capture", hasPin: true }),
        signedInSites: async () => [],
      },
    },
  });
  try {
    await using _screen = await render(<AccountsPage />);
    await page.getByRole("button", { name: "Sign in automatically", exact: true }).click();
    await page.getByRole("button", { name: /Continue with HUJI/ }).click();
    await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill("012345678");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    const inputs = state.calls.flatMap((call) =>
      Array.isArray(call) && call[1]?.threadId ? [call[1]] : [],
    );
    expect(inputs).toEqual([
      expect.objectContaining({
        hujiSetup: expect.objectContaining({ sealed: "synthetic-capture" }),
      }),
      {
        accountId: account.accountId,
        threadId: "scient-accounts-check",
        quietUniversity: true,
        hujiSetupVersion,
      },
    ]);
    // Only the server's next account snapshot can establish the session.
    await expect.element(page.getByText("Signed in", { exact: true })).not.toBeInTheDocument();
  } finally {
    delete state.results["accounts:plainKeys"];
    delete state.results["accounts:signInAsPerson"];
    state.rows = [];
    state.protocol = protocol;
    state.primary = primary;
  }
});

it("opens automatic sign-in and verification codes directly from Accounts", async () => {
  using _fixture = fixture();
  const protocol = state.protocol;
  const primary = state.primary;
  state.primary = "synthetic";
  state.protocol = 10;
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        enrollHuji: vi.fn(async () => ({ sealed: "synthetic-capture", hasPin: true })),
        signedInSites: async () => [],
      },
    },
  });
  state.results["accounts:plainKeys"] = [];
  state.rows = [
    {
      ...account,
      name: "Example library",
      signIn: { state: "signed-in", at: "2026-10-26T00:00:00.000Z" },
      details: {
        kind: "website",
        username: "reader@mail.huji.ac.il",
        sites: ["huji.ac.il"],
        institution: {
          name: "Hebrew University of Jerusalem",
          domain: "huji.ac.il",
          entityId: "https://idp.cc.huji.ac.il/fixture",
        },
      },
      secrets: {},
    },
    {
      ...account,
      accountId: AccountId.make("acc_synthetic02"),
      secrets: { totp: { source: { type: "scient" } } },
    },
  ];
  try {
    await using _screen = await render(<AccountsPage />);
    await expect
      .element(page.getByText("University access", { exact: true }))
      .not.toBeInTheDocument();
    const status = page.getByText("Signed in", { exact: true });
    await expect.element(status).toBeVisible();
    const name = page.getByText("Example library", { exact: true });
    const nameBox = name.element().getBoundingClientRect();
    const statusBox = status.element().getBoundingClientRect();
    expect(statusBox.top + statusBox.height / 2).toBeLessThan(nameBox.bottom);
    await expect.element(page.getByText("Sign-in settings", { exact: true })).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search saved accounts, keys and secrets" });
    await expect.element(search).toBeVisible();
    await search.fill("no matching university");
    await expect
      .element(page.getByText("No matching saved accounts, keys or secrets"))
      .toBeVisible();
    await expect.element(page.getByText("Let agents use your accounts")).toBeVisible();
    await search.fill("");
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    await expect.element(page.getByRole("menuitem", { name: "Add university" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "Sign in automatically", exact: true }).click();
    await expect.element(page.getByText("Sign in with HUJI", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Continue with HUJI/ }).click();
    const id = page.getByLabelText("ID number (ת״ז)", { exact: true });
    await userEvent.keyboard("0123");
    await expect.element(id).toHaveValue("0123");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: /Continue with HUJI/ }).click();
    await expect.element(id).toHaveValue("0123");
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await expect.element(page.getByLabelText("University email")).toHaveFocus();
    await expect.element(id).toHaveValue("");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    const ready = page.getByText("Automatic sign-in is ready", { exact: true });
    await expect.element(ready).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Sign in automatically", exact: true }).click();
    state.calls = [];
    state.results["accounts:signInAsPerson"] = { finished: true };
    await page.getByRole("button", { name: /Continue with HUJI/ }).click();
    await id.fill("012345678");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(ready).toBeVisible();
    expect(state.calls).not.toContainEqual([
      "record",
      expect.objectContaining({ quietUniversity: true }),
    ]);
    expect(ready.element().closest('[aria-label="Edit Example library"]')).not.toBeNull();
    await expect.element(status).toBeVisible();
    await expect.element(ready, { timeout: 5500 }).not.toBeInTheDocument();
    await expect.element(page.getByText(/reader@mail.huji.ac.il/)).toBeVisible();
    const requests = () =>
      state.calls.filter((call) => Array.isArray(call) && call[1]?.field === "verification");
    expect(requests()).toHaveLength(0);
    state.results["accounts:reveal"] = { value: "123456", remainingMs: 30000 };
    await page.getByRole("button", { name: "Show verification codes" }).click();
    await expect.element(page.getByText("123456")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Copy", exact: true }).click();
    expect(state.clipboard).toHaveBeenCalledWith("123456");
    expect(requests()).toEqual([
      [
        "record",
        {
          accountId: "acc_synthetic02",
          field: "verification",
          verificationViewId: expect.any(String),
        },
      ],
    ]);
  } finally {
    delete state.results["accounts:reveal"];
    delete state.results["accounts:plainKeys"];
    delete state.results["accounts:signInAsPerson"];
    state.rows = [];
    state.protocol = protocol;
    state.primary = primary;
  }
});

it("reports access for each Mac source without prompting again after a grant", async () => {
  using _fixture = fixture();
  const dialog = (messages: boolean) => (
    <SignInCodesDialog
      sources={{ messages: true }}
      host={{ computer: "Lab Mac", readable: true, mail: true, messages }}
      environmentId={EnvironmentId.make("synthetic")}
      canWrite
      onClose={() => undefined}
    />
  );
  await using screen = await render(dialog(false));
  await expect.element(page.getByText("Mail is available. Messages is unavailable.")).toBeVisible();
  await screen.rerender(dialog(true));
  await expect.element(page.getByText("Messages and Mail are available.")).toBeVisible();
  await expect.element(page.getByText(/Needs Full Disk Access/)).not.toBeInTheDocument();
});

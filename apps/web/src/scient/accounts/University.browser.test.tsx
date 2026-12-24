import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  AccountId,
  defaultAccountControls,
  type AccountSummary,
  type AccountSignInAttempt,
} from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { render } from "../../../test/render";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { UniversityPicker, UniversityCrest } from "./University";

const state = vi.hoisted(() => ({
  protocol: 2,
  accounts: [] as AccountSummary[],
  attempts: [] as AccountSignInAttempt[],
  handoffs: [] as unknown[],
  start: vi.fn(async (_id: AccountId) => true),
  calls: [] as unknown[],
  cleared: [] as string[],
  /** Whether the server still has this sign-out open when the client asks. */
  open: true,
  holdCheck: false,
  /** Rows Scient has seen sign in with nothing more asked. */
  factors: {} as Record<string, "none">,
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "synthetic",
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
vi.mock("~/hooks/useSettings", async (original) => ({
  ...(await original<typeof import("~/hooks/useSettings")>()),
  useClientSettings: (select: (settings: ClientSettings) => unknown) =>
    select({
      ...DEFAULT_CLIENT_SETTINGS,
      browserProfiles: [{ id: "lab", name: "Lab", kind: "persistent" }],
    }),
}));
vi.mock("./useSignIn", () => ({ useSignIn: () => state.start }));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: {
      accounts: state.accounts,
      attempts: state.attempts,
      handoffs: state.handoffs,
      signInEnds: [],
      signInFactors: state.factors,
      accountsProtocol: state.protocol,
    },
    canWrite: true,
  }),
  useAccountCommand: (command: { label: string }) => async (input: unknown) => {
    state.calls.push([command.label, input]);
    if (command.label === "accounts:searchUniversities")
      return {
        ok: true,
        value: [
          {
            name: "Example University",
            domain: "example.edu",
            entityId: "https://idp.example.edu/",
          },
        ],
      };
    if (command.label === "accounts:save")
      return { ok: true, value: { accountId: "acc_university" } };
    if (state.holdCheck) return await new Promise(() => {});
    if (command.label === "accounts:universitySignOut")
      return {
        ok: true,
        value: {
          opId: "op-1",
          sites: [
            { profileId: DEFAULT_BROWSER_PROFILE_ID, site: "huji.ac.il" },
            { profileId: DEFAULT_BROWSER_PROFILE_ID, site: "openathens.net" },
          ],
        },
      };
    if (command.label === "accounts:read-snapshot")
      return { ok: true, value: { universitySignOuts: state.open ? [{ opId: "op-1" }] : [] } };
    return { ok: true, value: { checked: 1 } };
  },
}));

const university = (id: string, details: Record<string, unknown>): AccountSummary =>
  ({
    accountId: AccountId.make(id),
    name: id === "acc_huji_directory" ? "Hebrew University" : "HUJI library",
    details: { kind: "website", sites: ["huji.ac.il"], ...details },
    secrets: {},
    controls: defaultAccountControls("website"),
    status: "ready",
    signIn: { state: "signed-in", at: "2026-11-25T18:00:00.000Z" },
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  }) as AccountSummary;

it("shows the old library row and the directory row as one university, and signs it out", async () => {
  state.accounts = [
    university("acc_huji_library", {
      proxyUrl: "https://go.openathens.net/redirector/huji.ac.il?url={url}",
    }),
    university("acc_huji_directory", {
      institution: {
        name: "Hebrew University",
        entityId: "https://idp.huji.ac.il/openathens",
        domain: "huji.ac.il",
      },
    }),
  ];
  const bridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        signOutSite: async () => true,
        signOutMainSite: async (site: string) => {
          state.cleared.push(site);
          return true;
        },
      },
    },
  });
  try {
    await using _screen = await render(
      <UniversityCrest
        environmentId={EnvironmentId.make("synthetic")}
        threadId={ThreadId.make("synthetic-thread")}
      />,
    );
    await page.getByRole("button", { name: "University: Hebrew University" }).click();
    await expect.element(page.getByText("HUJI library")).not.toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    // Removing a university login lives only in Accounts & secrets, where it has Undo.
    await expect.element(page.getByRole("menuitem", { name: "Remove" })).not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await vi.waitFor(() => expect(state.cleared).toEqual(["huji.ac.il", "openathens.net"]));
    // Every site it named was cleared, and reported so for that very sign-out.
    await vi.waitFor(() =>
      expect(state.calls.at(-1)).toEqual([
        "accounts:universitySignOut",
        {
          accountId: "acc_huji_directory",
          opId: "op-1",
          cleared: [
            { profileId: DEFAULT_BROWSER_PROFILE_ID, site: "huji.ac.il" },
            { profileId: DEFAULT_BROWSER_PROFILE_ID, site: "openathens.net" },
          ],
        },
      ]),
    );
    // The server records the sign-out and each host first; this client only clears them.
    expect(
      state.calls.filter((call) => (call as [string])[0] === "accounts:profileSignedOut"),
    ).toEqual([]);
  } finally {
    if (bridge) Object.defineProperty(window, "desktopBridge", bridge);
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("stops clearing once a newer sign-in ended the sign-out, so that session stays", async () => {
  state.cleared = [];
  state.calls = [];
  state.open = false;
  const bridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        signOutSite: async () => true,
        signOutMainSite: async (site: string) => {
          state.cleared.push(site);
          return true;
        },
      },
    },
  });
  try {
    await using _screen = await render(
      <UniversityCrest
        environmentId={EnvironmentId.make("synthetic")}
        threadId={ThreadId.make("synthetic-thread")}
      />,
    );
    await page.getByRole("button", { name: "University: Hebrew University" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await vi.waitFor(() =>
      expect(state.calls.at(-1)).toMatchObject(["accounts:universitySignOut", { cleared: [] }]),
    );
    expect(state.cleared).toEqual([]);
  } finally {
    state.open = true;
    if (bridge) Object.defineProperty(window, "desktopBridge", bridge);
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("resumes the active membership without checking or starting the other one", async () => {
  const member = (id: string, username: string) =>
    university(id, {
      username,
      institution: {
        name: "HUJI",
        domain: "huji.ac.il",
        entityId: "https://idp.example.edu/entity",
      },
    });
  const active = member("acc_staff_login", "staff");
  state.accounts = [member("acc_student_login", "student"), active];
  const threadId = ThreadId.make("synthetic-thread");
  state.attempts = [
    {
      accountId: active.accountId,
      state: "person",
      threadId,
      tabId: PreviewTabId.make("active"),
      attemptId: "fixture",
    },
  ];
  state.start.mockClear();
  state.calls = [];
  try {
    await using _screen = await render(
      <UniversityCrest environmentId={EnvironmentId.make("synthetic")} threadId={threadId} />,
    );
    await expect.element(page.getByRole("button", { name: "Signing in…" })).toBeVisible();
    state.handoffs = [{ ...state.attempts[0], tabId: "obsolete" }];
    const crest = (
      <UniversityCrest environmentId={EnvironmentId.make("synthetic")} threadId={threadId} />
    );
    await _screen.rerender(crest);
    await expect.element(page.getByRole("button", { name: "Signing in…" })).toBeVisible();
    state.handoffs = [state.attempts[0]];
    await _screen.rerender(
      <UniversityCrest environmentId={EnvironmentId.make("synthetic")} threadId={threadId} />,
    );
    await page.getByRole("button", { name: "Continue sign-in" }).click();
    await page.getByRole("menuitem", { name: "Continue sign-in" }).click();
    expect(state.start.mock.calls.map(([id]) => id)).toEqual([active.accountId]);
    expect(state.calls).toEqual([]);
  } finally {
    state.attempts = [];
    state.handoffs = [];
  }
});

it("keeps the cached status visible during a passive check and skips deliberate sign-outs", async () => {
  const row = university("acc_huji_directory", {
    institution: {
      name: "Hebrew University",
      domain: "huji.ac.il",
      entityId: "https://idp.example.edu/entity",
    },
  });
  state.accounts = [row];
  state.calls = [];
  state.holdCheck = true;
  try {
    const crest = (env: string) => (
      <UniversityCrest
        key={env}
        environmentId={EnvironmentId.make(env)}
        threadId={ThreadId.make("synthetic-thread")}
      />
    );
    await using screen = await render(crest("passive"));
    const open = () => page.getByRole("button", { name: "University: Hebrew University" }).click();
    await open();
    await expect.element(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    expect(state.calls).toContainEqual([
      expect.anything(),
      { accountId: row.accountId, glance: true },
    ]);
    await expect.element(page.getByRole("status", { name: "Loading" })).not.toBeInTheDocument();
    state.accounts = [{ ...row, signIn: { state: "signed-out", by: "action", at: row.updatedAt } }];
    state.calls = [];
    await screen.rerender(crest("deliberate"));
    await open();
    await expect.element(page.getByText("Signed out", { exact: true })).toBeVisible();
    expect(state.calls).toEqual([]);
  } finally {
    state.holdCheck = false;
  }
});

it("shows a university Scient can sign back in to as Ready, with nothing to mend", async () => {
  const row = university("acc_huji_directory", {
    institution: {
      name: "Hebrew University",
      entityId: "https://idp.huji.ac.il/openathens",
      domain: "huji.ac.il",
    },
  });
  state.accounts = [
    {
      ...row,
      secrets: { password: { source: { type: "scient" } } },
      signIn: { state: "signed-out", at: row.updatedAt },
    },
  ];
  state.factors = { [row.accountId]: "none" };
  state.start.mockClear();
  try {
    await using _screen = await render(
      <UniversityCrest
        environmentId={EnvironmentId.make("ready")}
        threadId={ThreadId.make("synthetic-thread")}
      />,
    );
    await page.getByRole("button", { name: "University: Hebrew University" }).click();
    // regression: "Ready · Signed out" beside Sign in read as a broken connection.
    await expect.element(page.getByText("Ready · Signs in when needed")).toBeVisible();
    await page.getByRole("menuitem", { name: "Sign in now" }).click();
    expect(state.start).toHaveBeenCalledWith(row.accountId, expect.anything());
  } finally {
    state.factors = {};
  }
});

it("saves a university once with the chosen profiles, gated on server support", async () => {
  state.accounts = [];
  state.holdCheck = false;
  const picker = () => <UniversityPicker environmentId={EnvironmentId.make("synthetic")} />;
  await using screen = await render(picker());
  const select = page.getByRole("combobox", { name: "University access" });
  await expect.element(select).not.toBeInTheDocument();
  state.protocol = 13;
  try {
    await screen.rerender(picker());
    await expect.element(select).toHaveValue("matching");
    await select.selectOptions("selected");
    await expect.element(page.getByRole("checkbox", { name: "Main" })).toBeDisabled();
    await expect.element(page.getByText("Incognito")).not.toBeInTheDocument();
    await page.getByRole("checkbox", { name: "Lab" }).click();
    await page.getByRole("searchbox").fill("example");
    await page.getByRole("button", { name: /Example University/ }).click();
    await vi.waitFor(() =>
      expect(state.calls.at(-1)).toMatchObject([
        "accounts:save",
        {
          details: { profileId: DEFAULT_BROWSER_PROFILE_ID, universityProfiles: ["lab"] },
        },
      ]),
    );
  } finally {
    state.protocol = 2;
  }
});

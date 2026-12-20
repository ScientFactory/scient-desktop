import "~/index.css";
import "./accounts.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  AccountId,
  defaultAccountControls,
  EnvironmentId,
  type AccountSummary,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import { render, stubGlobal } from "../../../test/render";
import { VerificationCode } from "./VerificationCode";
import { HujiSetup } from "./HujiSetup";
import { AccountDialog } from "./AccountDialog";

const emptySnapshot: AccountsSnapshot = {
  agentAccess: true,
  accounts: [],
  profiles: [],
  stores: {
    scient: { protection: "keychain" },
    keychain: { available: false, platform: "linux" },
    onePassword: { state: "not-connected" },
  },
  approvals: [],
  recentActivity: [],
  customModelKeys: [],
};

it("opens the add-account picker outside the Extensions page", async () => {
  const snapshot = emptySnapshot;
  await using _screen = await render(
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      account={null}
      canWrite
      onClose={() => undefined}
    />,
  );
  // regression: extension icons once required the Extensions page and crashed this dialog.
  await expect.element(page.getByText("Any website")).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Find an account" });
  await search.fill("aistudio.google.com");
  await expect.element(page.getByText("Google Gemini", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Research", { exact: true })).not.toBeInTheDocument();
  await page.getByText("Google Gemini", { exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Google Gemini");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await search.fill("");
  await page.getByText("Google", { exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "Username", exact: true })).toHaveFocus();
  await page.getByLabelText("Password", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Google", { exact: true }).click();
  await expect.element(page.getByLabelText("Password", { exact: true })).toHaveValue("");
});

const browser = vi.hoisted(() => ({
  open: vi.fn(),
  signIn: vi.fn(),
  setupError: vi.fn(),
  record: vi.fn(),
  saved: [] as unknown[],
}));
vi.mock("~/scient/sameHost", async () => ({
  sameHostEnvironmentIdsAtom: (await import("effect/reactivity")).Atom.make(new Set(["synthetic"])),
}));
vi.mock("../analytics/accountBrowserAnalytics", async (original) => ({
  ...(await original<typeof import("../analytics/accountBrowserAnalytics")>()),
  beginAccountBrowserObservation: () => ({ record: browser.record }),
  recordAccountBrowserEvent: (_environment: unknown, name: string, facts: unknown) =>
    browser.record(name, facts),
}));
vi.mock("./useAccountBrowser", () => ({ useAccountBrowser: () => browser.open }));
vi.mock("./useSignIn", () => ({ useSignIn: () => browser.signIn }));
vi.mock("./useAccounts", async (original) => ({
  ...(await original<typeof import("./useAccounts")>()),
  useAccountCommand: () => async (input: unknown) => {
    browser.saved.push(input);
    const error = browser.setupError();
    if (error) return error;
    if (input && typeof input === "object" && "field" in input && input.field === "huji-enrollment")
      return { ok: true, value: { value: "012345678" } };
    if (input && typeof input === "object" && "hujiSetup" in input)
      return { ok: true, value: { finished: true, hujiSetupVersion: "2026-10-26T00:01:00.000Z" } };
    return {
      ok: true,
      value: {
        accountId: "acc_synthetic_added",
        account: { updatedAt: "2026-12-17T00:00:00.000Z" },
        finished: true,
      },
    };
  },
}));

it("keeps a script secret private and sends its chosen access on the first save", async () => {
  const dialog = (accountsProtocol: number) => (
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ ...emptySnapshot, accountsProtocol }}
      account={null}
      canWrite
      onClose={() => undefined}
    />
  );
  await using screen = await render(dialog(6));
  await expect.element(page.getByText("Secret", { exact: true })).not.toBeInTheDocument();
  await screen.rerender(dialog(7));
  await page.getByRole("searchbox").fill("unrelated query");
  await page.getByText("Secret", { exact: true }).click();
  const secret = page.getByLabelText("Secret value", { exact: true });
  await expect.element(secret).toHaveAttribute("type", "password");
  await secret.fill("synthetic-only");
  const access = page.getByRole("combobox", { name: "Agent access" });
  await expect.element(access).toHaveValue("allowed");
  await access.selectOptions("off");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Secret", { exact: true }).click();
  await expect.element(secret).toHaveValue("");
  await expect.element(access).toHaveValue("allowed");
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect.element(name).toHaveValue("");
  await name.fill("Lab script");
  await secret.fill("synthetic-only");
  await access.selectOptions("off");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(browser.saved.at(-1)).toMatchObject({
      name: "Lab script",
      controls: { access: "off" },
      details: {
        kind: "cli-login",
        simpleSecret: {},
        variables: [{ name: "SCIENT_SECRET", secret: true }],
      },
      secrets: { SCIENT_SECRET: { type: "scient", value: "synthetic-only" } },
    }),
  );
});

it("routes pasted keys out of search and into the matching private field", async () => {
  const snapshot: AccountsSnapshot = {
    agentAccess: true,
    accounts: [],
    profiles: [],
    approvals: [],
    recentActivity: [],
    customModelKeys: [],
    stores: {
      scient: { protection: "file" },
      keychain: { available: false, platform: "linux" },
      onePassword: { state: "not-connected" },
    },
  };
  await using _screen = await render(
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={snapshot}
      account={null}
      canWrite
      onClose={() => undefined}
    />,
  );
  const data = new DataTransfer();
  data.setData("text", "sk-ant-synthetic-private");
  page
    .getByRole("searchbox", { name: "Find an account" })
    .element()
    .dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Anthropic");
  await expect
    .element(page.getByLabelText("Key", { exact: true }))
    .toHaveValue("sk-ant-synthetic-private");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(page.getByRole("searchbox", { name: "Find an account" })).toHaveValue("");
});

it("signs in to a signed-in suggestion through Scient, in its profile, only where the server can", async () => {
  browser.signIn.mockReset().mockResolvedValue(true);
  browser.saved = [];
  const closed = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { signedInSites: vi.fn(async () => [{ domain: "synthetic.example.org" }]) },
  });
  const snapshot: AccountsSnapshot = {
    agentAccess: true,
    accounts: [],
    profiles: [],
    approvals: [],
    recentActivity: [],
    customModelKeys: [],
    stores: {
      scient: { protection: "file" },
      keychain: { available: false, platform: "linux" },
      onePassword: { state: "not-connected" },
    },
  };
  const dialog = (accountsProtocol: number | undefined) => (
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ ...snapshot, ...(accountsProtocol === undefined ? {} : { accountsProtocol }) }}
      account={null}
      canWrite
      onClose={closed}
    />
  );
  await using screen = await render(dialog(undefined));
  await page.getByRole("searchbox", { name: "Find an account" }).fill("synthetic");
  await expect.element(page.getByText("Signed in on Main", { exact: true })).toBeVisible();
  await page.getByText("synthetic.example.org", { exact: true }).first().click();
  // An older server can't sign in to a website row.
  await expect
    .element(page.getByRole("button", { name: "Sign in with the browser", exact: true }))
    .not.toBeInTheDocument();
  await screen.rerender(dialog(1));
  // regression: an empty name failed the save with no reason; the site is its name.
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("");
  await page.getByRole("button", { name: "Sign in with the browser", exact: true }).click();
  await vi.waitFor(() =>
    expect(browser.signIn).toHaveBeenCalledWith("acc_synthetic_added", {
      made: expect.objectContaining({ account: { updatedAt: "2026-12-17T00:00:00.000Z" } }),
    }),
  );
  expect(browser.saved).toContainEqual(
    expect.objectContaining({
      name: "synthetic.example.org",
      secrets: {},
      details: expect.objectContaining({
        kind: "website",
        sites: ["synthetic.example.org"],
        profileId: "default",
        origin: "browser-session",
      }),
    }),
  );
  expect(closed).toHaveBeenCalledOnce();
});

const exampleUniversity = (): AccountSummary => ({
  accountId: AccountId.make("acc_synthetic01"),
  name: "Example library",
  details: {
    kind: "website",
    username: "reader",
    sites: ["example.edu"],
    institution: {
      name: "Example",
      domain: "example.edu",
      entityId: "https://idp.example.edu/sso",
    },
  },
  secrets: { password: { source: { type: "scient" } } },
  controls: defaultAccountControls("website"),
  status: "ready",
  createdAt: "2026-10-26T00:00:00.000Z",
  updatedAt: "2026-10-26T00:00:00.000Z",
});

it("keeps a legacy university local until the person chooses all profiles", async () => {
  const account = exampleUniversity();
  await using _screen = await render(
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ ...emptySnapshot, accountsProtocol: 13, accounts: [account] }}
      account={account}
      canWrite
      onClose={() => undefined}
    />,
  );
  const select = page.getByRole("combobox", { name: "University access" });
  await expect.element(select).toHaveValue("selected");
  await select.selectOptions("all");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(browser.saved.at(-1)).toMatchObject({
      accountId: account.accountId,
      details: { universityProfiles: "all" },
      secrets: {},
    }),
  );
});

it("keeps a university password finding in the editor beside the password", async () => {
  const account = exampleUniversity();
  await using _screen = await render(
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{
        ...emptySnapshot,
        accounts: [account],
        passwordHealth: [{ accountId: account.accountId, finding: "leaked" }],
      }}
      account={account}
      canWrite
      onClose={() => undefined}
    />,
  );
  await expect.element(page.getByText("Password · Leaked")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Fix", exact: true }))
    .not.toBeInTheDocument();
});

it("enables HUJI only on supporting servers and shares just the chosen website password", async () => {
  const details = {
    kind: "website" as const,
    username: "reader@example.org",
    sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
    institution: {
      name: "Example",
      domain: "huji.ac.il",
      entityId: "https://idp.cc.huji.ac.il/fixture",
    },
  };
  const account: AccountSummary = {
    accountId: AccountId.make("acc_synthetic01"),
    name: "Example library",
    details,
    secrets: { password: { source: { type: "scient" } } },
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
  };
  const other: AccountSummary = {
    ...account,
    accountId: AccountId.make("acc_synthetic02"),
    details: { kind: "website", username: details.username, sites: ["idp.cc.huji.ac.il"] },
  };
  const copy = {
    ...other,
    accountId: AccountId.make("acc_synthetic03"),
    details: { ...other.details, profileId: "work" },
  };
  browser.signIn.mockClear();
  const onHujiReady = vi.fn();
  const finishHujiTrial = vi.fn(async () => undefined);
  const enrollHuji = vi.fn(
    async (): Promise<
      | null
      | { closedAt: "capture" }
      | {
          sealed: string;
          hasPin: boolean;
          needsSample?: boolean;
          trialId?: string;
        }
    > => ({ sealed: "synthetic-capture", hasPin: true, trialId: "trial" }),
  );
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { enrollHuji, finishHujiTrial, signedInSites: vi.fn(async () => []) },
  });
  const dialog = (accountsProtocol: number) => (
    <AccountDialog
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{
        ...emptySnapshot,
        accountsProtocol,
        pendingFeatures: ["page-seal"],
        accounts: [account, other, copy],
      }}
      account={account}
      canWrite
      onClose={() => undefined}
      onHujiReady={onHujiReady}
    />
  );
  await using screen = await render(dialog(7));
  const method = page.getByLabelText("University sign-in method");
  await expect.element(method).not.toBeInTheDocument();
  await screen.rerender(dialog(8));
  const guide = page.getByRole("button", { name: "Sign in automatically" });
  await expect.element(guide).not.toBeInTheDocument();
  await screen.rerender(dialog(9));
  await expect.element(guide).toBeVisible();
  await screen.rerender(dialog(11));
  await guide.click();
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await expect.element(page.getByLabelText("University email")).toHaveFocus();
  const proceed = page.getByRole("button", { name: "Continue", exact: true });
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  const idField = page.getByLabelText("ID number (ת״ז)", { exact: true });
  await expect.element(idField).toHaveAttribute("type", "text");
  await expect.element(idField).toHaveStyle({ textAlign: "center" });
  await expect.element(idField).not.toHaveAttribute("maxlength");
  await page.getByLabelText("University email").fill("reader@mail.huji.ac.il");
  await idField.fill("saved");
  await proceed.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Enter all nine digits of your ID number.");
  expect(enrollHuji).not.toHaveBeenCalled();
  await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill("023456789");
  browser.setupError.mockReturnValueOnce({
    ok: false,
    conflict: true,
    message: "No code was sent.",
  });
  await proceed.click();
  await expect.element(page.getByText("QR code and PIN received from HUJI")).toBeVisible();
  expect(browser.record.mock.calls.slice(-3)).toEqual([
    ["accounts.huji_setup", { variant: "guided", stage: "started" }],
    ["accounts.huji_setup", { variant: "guided", stage: "opening" }],
    ["accounts.huji_setup", { variant: "guided", stage: "captured" }],
  ]);
  expect(enrollHuji).toHaveBeenCalledWith({
    reportClose: true,
    accountId: account.accountId,
    id: "023456789",
    email: "reader@mail.huji.ac.il",
    updatedAt: account.updatedAt,
  });
  expect(browser.saved.at(-1)).toMatchObject({
    hujiSetup: {
      id: "023456789",
      sealed: "synthetic-capture",
      email: "reader@mail.huji.ac.il",
    },
  });
  expect(browser.saved.at(-1)).not.toHaveProperty("hujiSetup.sample");
  await expect
    .element(page.getByLabelText("Current code from your authenticator"))
    .not.toBeInTheDocument();
  await expect.element(page.getByLabelText("Fixed HUJI PIN")).not.toBeInTheDocument();
  await expect.element(page.getByRole("alert")).toHaveTextContent("No code was sent.");
  expect(finishHujiTrial).toHaveBeenCalledWith({ trialId: "trial", success: false });
  expect(browser.signIn).not.toHaveBeenCalled();
  const submit = page.getByRole("button", { name: "Test and save" });
  browser.setupError.mockReturnValueOnce({
    ok: false,
    conflict: true,
    resetHujiSetup: true,
    message: "This setup expired.",
  });
  await submit.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("This setup expired.");
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("123456789");
  browser.setupError.mockReturnValueOnce({
    ok: false,
    hujiTrialStop: "form",
    message: "No code was sent.",
  });
  await proceed.click();
  expect(finishHujiTrial).toHaveBeenLastCalledWith({
    trialId: "trial",
    success: false,
    stop: "form",
  });
  await page.getByRole("button", { name: "Replace imported PIN" }).click();
  await page.getByLabelText("Fixed HUJI PIN").fill("9876");
  await submit.click();
  expect(browser.saved.at(-1)).toMatchObject({
    hujiSetup: { sealed: "synthetic-capture", pin: "9876", id: "123456789" },
  });
  expect(onHujiReady).toHaveBeenCalledTimes(1);
  expect(browser.signIn).toHaveBeenCalledTimes(1);
  expect(browser.signIn).toHaveBeenCalledWith(account.accountId, {
    university: true,
    threadId: "scient-accounts-check",
    hujiSetupVersion: "2026-10-26T00:01:00.000Z",
  });
  expect(onHujiReady).toHaveBeenCalledWith(account.accountId);
  await guide.click();
  const beforeTrial = browser.saved.length;
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("023456789");
  await page.getByLabelText("University email").fill("reader@mail.huji.ac.il");
  await proceed.click();
  expect(browser.saved).toHaveLength(beforeTrial + 1);
  expect(browser.saved.at(-1)).not.toHaveProperty("hujiSetup.sample");
  expect(finishHujiTrial).toHaveBeenLastCalledWith({ trialId: "trial", success: true });
  expect(onHujiReady).toHaveBeenCalledTimes(2);
  await guide.click();
  const beforeClose = browser.saved.length;
  enrollHuji.mockResolvedValueOnce({ closedAt: "capture" });
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("023456789");
  await page.getByLabelText("University email").fill("reader@mail.huji.ac.il");
  await proceed.click();
  await expect.element(page.getByRole("button", { name: /Continue with HUJI/ })).toBeVisible();
  expect(browser.saved).toHaveLength(beforeClose);
  expect(browser.record).toHaveBeenLastCalledWith("accounts.huji_setup", {
    variant: "guided",
    stage: "closed",
    closedAt: "capture",
  });
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  enrollHuji.mockResolvedValueOnce(null);
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await proceed.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Open HUJI again or use your existing setup.");
  expect(browser.saved).toHaveLength(beforeClose);
  browser.setupError.mockReturnValueOnce({
    ok: false,
    resetHujiSetup: true,
    message:
      "HUJI didn’t accept the sign-in. Scient couldn’t tell which detail failed. Nothing was saved.",
  });
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("023456789");
  await proceed.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "HUJI didn’t accept the sign-in. Scient couldn’t tell which detail failed. Nothing was saved.",
    );
  // Older desktop bridges can still request a sample.
  enrollHuji.mockResolvedValueOnce({
    sealed: "synthetic-no-interval",
    hasPin: true,
    needsSample: true,
  });
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("023456789");
  await page.getByLabelText("University email").fill("reader@mail.huji.ac.il");
  const beforeSample = browser.saved.length;
  await proceed.click();
  await page.getByLabelText("Current code from your authenticator").fill("123456");
  expect(browser.saved).toHaveLength(beforeSample);
  await submit.click();
  expect(browser.saved.at(-1)).toMatchObject({
    hujiSetup: { sealed: "synthetic-no-interval", sample: "123456" },
  });
  expect(onHujiReady).toHaveBeenCalledTimes(3);
  await guide.click();
  enrollHuji.mockResolvedValueOnce({ sealed: "synthetic-missing-pin", hasPin: false });
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await idField.fill("023456789");
  await page.getByLabelText("University email").fill("reader@mail.huji.ac.il");
  const beforePin = browser.saved.length;
  await proceed.click();
  await expect.element(page.getByLabelText("Fixed HUJI PIN")).toBeVisible();
  expect(browser.saved).toHaveLength(beforePin);
  await page.getByLabelText("Fixed HUJI PIN").fill("1234");
  await submit.click();
  expect(browser.saved.at(-1)).toMatchObject({
    hujiSetup: { sealed: "synthetic-missing-pin", pin: "1234" },
  });
  expect(onHujiReady).toHaveBeenCalledTimes(4);
  await guide.click();
  await page.getByRole("button", { name: /Use existing setup/ }).click();
  await expect.element(page.getByRole("button", { name: /Choose QR image/ })).toBeVisible();
  await expect.element(page.getByText("Enter setup key", { exact: true })).not.toBeVisible();
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("button", { name: /Enter setup key/ }).click();
  await page.getByText("What’s this?", { exact: true }).click();
  await expect.element(page.getByText(/The long key inside HUJI/)).toBeVisible();
  const test = page.getByRole("button", { name: "Test and save" });
  await test.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Enter all nine digits of your ID number.");
  await page.getByLabelText("Authenticator setup key", { exact: true }).fill("synthetic-key");
  await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill("123456789");
  await page.getByLabelText("Fixed HUJI PIN").fill("1234");
  await page.getByLabelText("Current code from your authenticator").fill("123456");
  await test.click();
  expect(browser.saved.at(-1)).toMatchObject({
    accountId: account.accountId,
    hujiSetup: {
      id: "123456789",
      pin: "1234",
      sample: "123456",
      key: "synthetic-key",
      updatedAt: account.updatedAt,
    },
  });
  expect(onHujiReady).toHaveBeenCalledTimes(5);
  expect(browser.signIn).toHaveBeenCalledTimes(5);
  await expect.element(page.getByText("Automatic sign-in is ready")).not.toBeInTheDocument();
  await screen.rerender(dialog(8));
  await method.selectOptions("60");
  await page.getByText("Share password with other logins").click();
  await page.getByRole("checkbox", { name: /Share password/ }).click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Enter your ID number using digits only.");
  await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill(" 123456789 ");
  await save.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Enter your HUJI PIN and authenticator key.");
  await page.getByLabelText("HUJI PIN", { exact: true }).fill("synthetic-pin");
  await page.getByLabelText("HUJI authenticator setup key").fill("synthetic-key");
  await page.getByLabelText("Password", { exact: true }).fill("synthetic-password");
  await save.click();
  expect(browser.saved.at(-1)).toMatchObject({
    details: {
      username: details.username,
      hujiOtp: 60,
      passwordPeers: [{ accountId: other.accountId }, { accountId: copy.accountId }],
    },
    secrets: {
      password: { value: "synthetic-password" },
      hujiId: { type: "scient", value: "123456789" },
      hujiPin: { value: "synthetic-pin" },
      hujiKey: { value: "synthetic-key" },
    },
  });
  const saved = browser.saved.at(-1) as { details: AccountSummary["details"] };
  const linked: AccountSummary = {
    ...account,
    details: saved.details,
    secrets: {
      ...account.secrets,
      password: { source: { type: "scient" }, history: [{ version: "earlier" }] },
    },
  };
  await screen.rerender(
    <AccountDialog
      key="history"
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ ...emptySnapshot, accountsProtocol: 8, accounts: [linked, other, copy] }}
      account={linked}
      canWrite
      onClose={() => undefined}
    />,
  );
  await expect.element(page.getByText(/Restoring a password also updates/)).toBeVisible();
  await page.getByRole("button", { name: "Use this one", exact: true }).click();
  expect(browser.saved.at(-1)).toEqual({
    accountId: account.accountId,
    version: "earlier",
    sharedWith: [other.accountId, copy.accountId],
  });
  const paused = { ...linked, controls: { ...linked.controls, access: "off" as const } };
  await screen.rerender(
    <AccountDialog
      key="paused"
      environmentId={EnvironmentId.make("synthetic")}
      snapshot={{ ...emptySnapshot, accountsProtocol: 10, accounts: [paused, other, copy] }}
      account={paused}
      canWrite
      onClose={() => undefined}
    />,
  );
  await expect
    .element(page.getByText("Password sharing is paused while access is off."))
    .toBeVisible();
});

it("prefills an editable ID for the same HUJI version and discards edits when the account changes", async () => {
  const field = { source: { type: "scient" as const } };
  const account: AccountSummary = {
    accountId: AccountId.make("acc_synthetic01"),
    name: "Example library",
    details: {
      kind: "website",
      sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
      username: "reader@mail.huji.ac.il",
      institution: {
        name: "Example",
        domain: "huji.ac.il",
        entityId: "https://idp.cc.huji.ac.il/fixture",
      },
      hujiOtp: 30,
    },
    secrets: {
      hujiKey: { ...field, verifiedAt: "2026-10-26T00:00:00.000Z" },
      hujiId: field,
      hujiPin: field,
    },
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
  };
  const enrollHuji = vi.fn(async () => null);
  using _bridge = stubGlobal("desktopBridge", { accounts: { enrollHuji } });
  const dialog = (row: AccountSummary) => (
    <HujiSetup
      environmentId={EnvironmentId.make("synthetic")}
      account={row}
      snapshot={{ ...emptySnapshot, accounts: [row] }}
      canEnroll
      accountsProtocol={10}
      onSaved={() => undefined}
      onClose={() => undefined}
    />
  );
  await using screen = await render(dialog(account));
  const start = page.getByRole("button", { name: /Continue with HUJI/ });
  await start.click();
  const input = page.getByLabelText("ID number (ת״ז)", { exact: true });
  await expect.element(input).toHaveValue("012345678");
  expect(browser.saved.at(-1)).toEqual({
    accountId: account.accountId,
    field: "huji-enrollment",
    version: account.updatedAt,
  });
  await input.fill("023456789");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  expect(enrollHuji).toHaveBeenCalledWith(expect.objectContaining({ id: "023456789" }));
  await start.click();
  await expect.element(input).toHaveValue("023456789");
  await screen.rerender(dialog({ ...account, updatedAt: "2026-10-27T00:00:00.000Z" }));
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This account changed. Check the details and start again.");
  browser.setupError.mockReturnValueOnce({
    ok: false,
    conflict: true,
    message: "The HUJI login changed. Reopen it before continuing.",
  });
  await start.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This account changed. Check the details and start again.");
  await expect.element(input).toHaveValue("");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  browser.setupError.mockReturnValueOnce({ ok: false });
  await start.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not reach the server.");
  await expect.element(input).toHaveValue("");
  expect(enrollHuji).toHaveBeenCalledTimes(1);
});

it("offers the HUJI address of the account's browser profile", async () => {
  const account: AccountSummary = {
    accountId: AccountId.make("acc_synthetic01"),
    name: "Example library",
    details: { kind: "website", sites: ["huji.ac.il"], profileId: "work" },
    secrets: {},
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
  };
  const google: AccountSummary = {
    ...account,
    accountId: AccountId.make("acc_synthetic02"),
    details: {
      kind: "website",
      sites: ["google.com"],
      profileId: "work",
      username: "reader@mail.huji.ac.il",
    },
  };
  using _bridge = stubGlobal("desktopBridge", { accounts: { enrollHuji: vi.fn() } });
  await using _screen = await render(
    <HujiSetup
      environmentId={EnvironmentId.make("synthetic")}
      account={account}
      snapshot={{ ...emptySnapshot, accounts: [account, google] }}
      canEnroll
      accountsProtocol={10}
      onSaved={() => undefined}
      onClose={() => undefined}
    />,
  );
  await page.getByRole("button", { name: /Continue with HUJI/ }).click();
  await expect.element(page.getByText("reader@mail.huji.ac.il")).toBeVisible();
});

it("shows the code on open, keeps it on blur and replaces it at the server deadline", async () => {
  const account: AccountSummary = {
    accountId: AccountId.make("acc_synthetic04"),
    name: "Example",
    details: { kind: "website", sites: ["example.org"], username: "reader@example.org" },
    secrets: { totp: { source: { type: "scient" } } },
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
  };
  const before = browser.saved.length;
  browser.setupError
    .mockReturnValueOnce({ ok: true, value: { value: "123456", remainingMs: 15000 } })
    .mockReturnValueOnce({ ok: true, value: { value: "654321", remainingMs: 60000 } });
  using now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  await using screen = await render(
    <VerificationCode
      account={account}
      environmentId={EnvironmentId.make("synthetic")}
      profileName="Work"
    />,
  );
  await expect.element(page.getByText("reader@example.org · Work")).toBeVisible();
  const request = {
    accountId: account.accountId,
    field: "verification",
    verificationViewId: expect.any(String),
  };
  expect(browser.saved.slice(before)).toEqual([request]);
  await expect.element(page.getByText("123456")).toBeVisible();
  await expect.element(page.getByText("15s")).toBeVisible();
  expect(
    parseFloat(getComputedStyle(page.getByText("123456").element()).fontSize),
  ).toBeGreaterThanOrEqual(20);
  window.dispatchEvent(new Event("blur"));
  await expect.element(page.getByText("123456")).toBeVisible();
  now.mockReturnValue(Date.now() + 15000);
  await expect.element(page.getByText("654321")).toBeVisible();
  await expect.element(page.getByText("60s")).toBeVisible();
  await expect.element(page.getByText("123456")).not.toBeInTheDocument();
  expect(browser.saved.slice(before)).toEqual([request, browser.saved[before]]);
  await screen.rerender(<div />);
  now.mockReturnValue(Date.now() + 60000);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(browser.saved.slice(before)).toEqual([request, request]);
});

it("offers a retry if a verification code cannot be read", async () => {
  browser.setupError
    .mockReturnValueOnce({ ok: false, message: "Check the authenticator setup." })
    .mockReturnValueOnce({ ok: true, value: { value: "12345678", remainingMs: 30000 } });
  await using _screen = await render(
    <VerificationCode
      account={exampleUniversity()}
      environmentId={EnvironmentId.make("synthetic")}
    />,
  );
  await expect.element(page.getByText("Check the authenticator setup.")).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(page.getByText("12345678")).toBeVisible();
});

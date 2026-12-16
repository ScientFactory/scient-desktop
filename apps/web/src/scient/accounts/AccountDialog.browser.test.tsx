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
  saved: [] as unknown[],
}));
vi.mock("~/scient/sameHost", async () => ({
  sameHostEnvironmentIdsAtom: (await import("effect/reactivity")).Atom.make(new Set(["synthetic"])),
}));
vi.mock("./useAccountBrowser", () => ({ useAccountBrowser: () => browser.open }));
vi.mock("./useSignIn", () => ({ useSignIn: () => browser.signIn }));
vi.mock("./useAccounts", async (original) => ({
  ...(await original<typeof import("./useAccounts")>()),
  useAccountCommand: () => async (input: unknown) => {
    browser.saved.push(input);
    const error = browser.setupError();
    if (error) return error;
    return { ok: true, value: { accountId: "acc_synthetic_added", finished: true } };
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
  await page.getByRole("button", { name: "Sign in with the browser", exact: true }).click();
  await vi.waitFor(() =>
    expect(browser.signIn).toHaveBeenCalledWith("acc_synthetic_added", {
      discardIfUnfinished: true,
    }),
  );
  expect(browser.saved).toContainEqual(
    expect.objectContaining({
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

it("keeps a university password finding in the editor beside the password", async () => {
  const account: AccountSummary = {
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
  };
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
  const enrollHuji = vi.fn(async () => ({ sealed: "synthetic-capture", hasPin: true }));
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { enrollHuji, signedInSites: vi.fn(async () => []) },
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
    />
  );
  await using screen = await render(dialog(7));
  const method = page.getByLabelText("University sign-in method");
  await expect.element(method).not.toBeInTheDocument();
  await screen.rerender(dialog(8));
  const guide = page.getByRole("button", { name: "Set up automatic HUJI sign-in" });
  await expect.element(guide).not.toBeInTheDocument();
  await screen.rerender(dialog(9));
  await guide.click();
  await page.getByRole("button", { name: /No, help me get started/ }).click();
  await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill("123456789");
  await page.getByRole("button", { name: "Open HUJI and fill details" }).click();
  await expect.element(page.getByText("QR code and PIN received from HUJI")).toBeVisible();
  expect(enrollHuji).toHaveBeenCalledWith({
    accountId: account.accountId,
    id: "123456789",
    email: details.username,
    updatedAt: account.updatedAt,
  });
  const phone = page.getByLabelText("Current code from your authenticator");
  const submit = page.getByRole("button", { name: "Test and save" });
  await expect.element(page.getByLabelText("Fixed HUJI PIN")).not.toBeVisible();
  await submit.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "Enter the six digits currently on your phone. If you missed the scan, go back and choose “No, help me get started”. Keep your PIN and scan the QR before importing.",
    );
  browser.setupError.mockReturnValueOnce({
    ok: false,
    conflict: true,
    message: "No code was sent.",
  });
  await phone.fill("123456");
  await submit.click();
  await expect.element(page.getByText("QR code and PIN received from HUJI")).toBeVisible();
  await expect.element(phone).toHaveValue("");
  await expect.element(page.getByRole("alert")).toHaveTextContent("No code was sent.");
  browser.setupError.mockReturnValueOnce({ ok: false, conflict: true, resetHujiSetup: true });
  await phone.fill("234567");
  await submit.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "Already scanned? Choose “Use my authenticator”. Otherwise, choose “No, help me get started”.",
    );
  await page.getByRole("button", { name: /No, help me get started/ }).click();
  await page.getByLabelText("ID number (ת״ז)", { exact: true }).fill("123456789");
  await page.getByRole("button", { name: "Open HUJI and fill details" }).click();
  await page.getByText("Replace imported PIN (optional)").click();
  await page.getByLabelText("Fixed HUJI PIN").fill("9876");
  await page.getByLabelText("Current code from your authenticator").fill("123456");
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect.element(page.getByText("Automatic sign-in is ready")).toBeVisible();
  expect(browser.saved.at(-1)).toMatchObject({
    hujiSetup: { sealed: "synthetic-capture", pin: "9876", id: "123456789", sample: "123456" },
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await guide.click();
  await page.getByRole("button", { name: /Use my authenticator/ }).click();
  await page.getByRole("button", { name: /Enter setup key/ }).click();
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
  await expect.element(page.getByText("Automatic sign-in is ready")).toBeVisible();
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
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(page.getByText("Automatic sign-in is ready")).not.toBeInTheDocument();
  await screen.rerender(dialog(8));
  await method.selectOptions("60");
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
});

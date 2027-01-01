import {
  ConnectorId,
  type ConnectorSummary,
  type DiscoverEntry,
  ExtensionsError,
} from "@t3tools/contracts/scient/extensions";
import {
  AccountId,
  type AccountsSnapshot,
  type AccountSummary,
  defaultAccountControls,
} from "@t3tools/contracts/scient/accounts";
import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render as renderScreen, type Screen } from "../../../test/render";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const state = vi.hoisted(() => ({
  update: vi.fn(),
  add: vi.fn(),
  importable: vi.fn(),
  inspect: vi.fn(),
  install: vi.fn(),
  skillsInspect: vi.fn(),
  skillsAdd: vi.fn(),
  skillsUndo: vi.fn(),
  skillsImportable: vi.fn(),
  startChat: vi.fn(),
  test: vi.fn(),
  startSignIn: vi.fn(),
  githubSignIn: { start: vi.fn(), wait: vi.fn(), cancel: vi.fn() },
  openInBrowser: vi.fn(),
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  accountsAvailable: false,
  accountsPending: false,
  accounts: [] as AccountSummary[],
  managedElsewhere: [] as NonNullable<AccountsSnapshot["managedElsewhere"]>,
  externalIdentities: null as ReadonlyArray<
    NonNullable<AccountsSnapshot["managedElsewhere"]>[number]
  > | null,
  externalIdentitiesPending: false,
  externalIdentitiesComplete: true,
  externalIdentitiesRefresh: vi.fn(),
  externalIdentitiesAtom: null as unknown,
  projects: [] as Array<{
    readonly id: string;
    readonly title: string;
    readonly environmentId: string;
    readonly isScratch?: boolean;
  }>,
  onAdded: vi.fn(),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => {
    if (atom === null) {
      return { isSuccess: false, isPending: false, data: null, refresh: vi.fn() };
    }
    if (state.externalIdentitiesAtom !== null && atom === state.externalIdentitiesAtom) {
      return {
        isSuccess: state.externalIdentities !== null,
        isPending: state.externalIdentitiesPending,
        data:
          state.externalIdentities === null
            ? null
            : {
                identities: state.externalIdentities,
                complete: state.externalIdentitiesComplete,
              },
        refresh: state.externalIdentitiesRefresh,
      };
    }
    return {
      isSuccess: state.accountsAvailable,
      isPending: state.accountsPending,
      data: { accounts: state.accounts, managedElsewhere: state.managedElsewhere },
      refresh: vi.fn(),
    };
  },
}));
vi.mock("./extensionsState", () => ({
  addConnector: "add",
  inspectLocalBundle: "inspect",
  installScientPlugin: "install",
  listImportableConnectors: "importable",
  testConnector: "test",
  updateConnector: "update",
  startConnectorSignIn: "start-sign-in",
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
}));
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useProjects: () => state.projects,
}));
vi.mock("../skills/scientSkillsState", () => ({
  inspectPersonalSkills: "skills-inspect",
  addPersonalSkills: "skills-add",
  undoPersonalSkill: "skills-undo",
  listImportableSkills: "skills-importable",
}));
vi.mock("./connectorAgentChat", () => ({
  useConnectorAgentChat: () => undefined,
  MAKE_CONNECTOR_PROMPT: "",
  fixConnectorPrompt: () => "",
  improveConnectorPrompt: () => "",
}));
vi.mock("../accounts/useSignIn", () => ({ useSignIn: () => async () => false }));
vi.mock("../skills/skillAgentChat", () => ({
  useSkillAgentChat: () => state.startChat,
  finishSkillPrompt: (candidate: { readonly name?: string }, source: string) =>
    `finish ${candidate.name ?? "notes"} from ${source}`,
}));
vi.mock("../../state/sourceControl", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    sourceControlEnvironment: {
      startSignIn: { name: "github-start", permissionAtom: () => allowed },
      waitForSignIn: { name: "github-wait" },
      cancelSignIn: { name: "github-cancel" },
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string | { readonly name: string }) =>
    command === "add"
      ? state.add
      : command === "importable"
        ? state.importable
        : command === "skills-inspect"
          ? state.skillsInspect
          : command === "skills-add"
            ? state.skillsAdd
            : command === "skills-undo"
              ? state.skillsUndo
              : command === "skills-importable"
                ? state.skillsImportable
                : command === "inspect"
                  ? state.inspect
                  : command === "install"
                    ? state.install
                    : command === "test"
                      ? state.test
                      : command === "start-sign-in"
                        ? state.startSignIn
                        : typeof command === "object" && command.name === "github-start"
                          ? state.githubSignIn.start
                          : typeof command === "object" && command.name === "github-wait"
                            ? state.githubSignIn.wait
                            : command === "update"
                              ? state.update
                              : state.githubSignIn.cancel,
}));
vi.mock("../accounts/useAccountBrowser", () => ({ useAccountBrowser: () => state.openInBrowser }));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));
vi.mock("../../components/chat/providerIconUtils", () => ({ AVAILABLE_PROVIDER_OPTIONS: [] }));

import { accountsState } from "../accounts/accountsState";
import { AddAgentServerDialog } from "./AddAgentServerDialog";
import { LocalSetupDialog } from "./LocalSetupFields";
import { AddConnectorDialog } from "./AddConnectorDialog";
import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";

const environmentId = EnvironmentId.make("local");

const connector: ConnectorSummary = {
  connectorId: ConnectorId.make("con_linear0001"),
  serverName: "linear",
  displayName: "Linear",
  url: "https://mcp.linear.app/mcp",
  source: { type: "url" },
  auth: { type: "oauth", usesOwnClient: false },
  status: "needs-auth",
  authRevision: 0,
  enabled: true,
  availability: { type: "all-projects" },
  createdAt: "2026-10-21T00:00:00.000Z",
  updatedAt: "2026-10-21T00:00:00.000Z",
};

function setup() {
  state.accountsAvailable = false;
  state.accountsPending = false;
  state.accounts = [];
  state.managedElsewhere = [];
  state.externalIdentities = null;
  state.externalIdentitiesPending = false;
  state.externalIdentitiesComplete = true;
  state.externalIdentitiesRefresh.mockReset();
  state.externalIdentitiesAtom = accountsState.externalIdentities({ environmentId, input: {} });
  state.add.mockReset();
  // Mounting the local form lists importable servers; a test that asserts it was not asked
  // must not see an earlier test's call.
  state.importable.mockReset();
  state.test.mockReset();
  state.inspect.mockReset();
  state.install.mockReset();
  state.skillsAdd.mockReset();
  state.skillsUndo.mockReset();
  state.startChat.mockReset();
  // Nothing is a skill unless a test says so.
  state.skillsInspect.mockReset().mockResolvedValue({ _tag: "Success", value: { kind: "none" } });
  state.skillsImportable.mockReset().mockResolvedValue({ _tag: "Success", value: { skills: [] } });
  state.startSignIn.mockReset();
  state.githubSignIn.start.mockReset();
  state.githubSignIn.wait.mockReset();
  state.githubSignIn.cancel.mockReset();
  state.openInBrowser.mockReset().mockResolvedValue(true);
  state.toast.mockReset();
  state.onOpenChange.mockReset();
  state.onAdded.mockReset();
  state.projects = [];
  const stack = new AsyncDisposableStack();
  let screen: Screen | undefined;
  return {
    async render(
      entry: DiscoverEntry | null = null,
      agents?: ReadonlyArray<ProviderInstanceId>,
      anotherAccountOf?: ConnectorSummary,
    ) {
      const ui = (
        <AddConnectorDialog
          open
          onOpenChange={state.onOpenChange}
          environmentId={environmentId}
          entry={entry}
          callbackOrigin="http://127.0.0.1:3773"
          agents={agents}
          anotherAccountOf={anotherAccountOf}
          onAdded={state.onAdded}
        />
      );
      if (screen) await screen.rerender(ui);
      else screen = stack.use(await renderScreen(ui));
    },
    async reset() {
      await screen?.[Symbol.asyncDispose]();
      screen = undefined;
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const errorText = (id: string) => document.getElementById(`${id}-error`)?.textContent || null;
async function press(label: string) {
  await page.getByRole("button", { name: label, exact: true }).click();
}

async function submit() {
  await press("Add");
}

describe("AddConnectorDialog validation", () => {
  it("sends the entered key once and shows the server's rejection", async () => {
    await using fixture = setup();
    state.add.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(
        new ExtensionsError({ reason: "unreachable", message: "The server did not answer." }),
      ),
    });
    await fixture.render();
    await userEvent.fill(field<HTMLInputElement>("connector-url"), " https://api.example.com/mcp ");
    await userEvent.fill(field<HTMLInputElement>("connector-name"), "Example");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "api-key");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-strategy"), "header");
    await userEvent.fill(field<HTMLInputElement>("connector-header-name"), "X-API-Key");
    await userEvent.fill(field<HTMLInputElement>("connector-key"), " sk-123 ");
    await submit();

    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        target: { type: "url", url: "https://api.example.com/mcp" },
        displayName: "Example",
        credential: {
          type: "entered",
          strategy: "header",
          headerName: "X-API-Key",
          value: "sk-123",
        },
      },
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "The server did not answer. Enter the key again to retry.",
    );
    expect(field<HTMLInputElement>("connector-key").value).toBe("");
    expect(field<HTMLInputElement>("connector-header-name").value).toBe("X-API-Key");
    expect(state.onOpenChange).not.toHaveBeenCalled();
  });

  it("sends extra headers beside a sign-in, and clears the ones marked Key once sent", async () => {
    await using fixture = setup();
    state.add.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new ExtensionsError({ reason: "unreachable", message: "No answer." })),
    });
    await fixture.render();
    await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://api.example.com/mcp");
    await press("Add header");
    await page.getByLabelText("Header name").fill("X-Org");
    await submit();
    expect(errorText("connector-headers")).toBe("Enter a value for X-Org.");
    expect(state.add).not.toHaveBeenCalled();
    await page.getByLabelText("X-Org value").fill("acme");
    await press("Add header");
    await page.getByLabelText("Header name").nth(1).fill("X-Tenant-Key");
    await page.getByLabelText("X-Tenant-Key value").fill("t-1");
    await page.getByRole("checkbox", { name: "Key" }).nth(1).click();
    await submit();
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        target: { type: "url", url: "https://api.example.com/mcp" },
        headers: [
          { name: "X-Org", value: "acme", secret: false },
          { name: "X-Tenant-Key", value: "t-1", secret: true },
        ],
      },
    });
    await expect.element(page.getByLabelText("X-Org value")).toHaveValue("acme");
    await expect.element(page.getByLabelText("X-Tenant-Key value")).toHaveValue("");
  });

  it("shows why Scient's store is closed without telling the person to retry the key", async () => {
    await using fixture = setup();
    const away =
      "Scient Accounts opens only with the person at this computer. Try again once they're back.";
    state.add.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new ExtensionsError({ reason: "state-unavailable", message: away })),
    });
    await fixture.render();
    await fillApiKey("sk-away");
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(away);
    expect(field<HTMLInputElement>("connector-key").value).toBe("");
  });

  it("offers the address a typed server moved to, keeping the typed query, and adds nothing", async () => {
    await using fixture = setup();
    state.add.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(
        new ExtensionsError({
          reason: "unreachable",
          message: "Lab moved to https://mcp.example.com/mcp/.",
          movedTo: "https://mcp.example.com/mcp/",
        }),
      ),
    });
    await fixture.render();
    await userEvent.fill(
      field<HTMLInputElement>("connector-url"),
      "https://mcp.example.com/mcp?team=7",
    );
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Lab moved to https://mcp.example.com/mcp/.",
    );
    expect(state.add).toHaveBeenCalledOnce();

    await press("Use this address");
    expect(field<HTMLInputElement>("connector-url").value).toBe(
      "https://mcp.example.com/mcp/?team=7",
    );
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(state.add).toHaveBeenCalledOnce();
    expect(state.onOpenChange).not.toHaveBeenCalled();
  });

  async function fillApiKey(key: string) {
    await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://api.example.com/mcp");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "api-key");
    await userEvent.fill(field<HTMLInputElement>("connector-key"), key);
  }

  it("clears the key from the form while the request is pending", async () => {
    await using fixture = setup();
    const pending = Promise.withResolvers<unknown>();
    state.add.mockReturnValueOnce(pending.promise);
    await fixture.render();
    await fillApiKey("sk-pending");
    await submit();
    expect(state.add.mock.calls[0]?.[0].input.credential.value).toBe("sk-pending");
    expect(field<HTMLInputElement>("connector-key").value).toBe("");
    expect(errorText("connector-key")).toBeNull();
    await act(async () =>
      pending.resolve({ _tag: "Success", value: { connector, nextStep: "ready" } }),
    );
    expect(state.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("drops a typed key or client secret when its mode or section is left", async () => {
    await using fixture = setup();
    await fixture.render();
    await fillApiKey("sk-abandoned");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "automatic");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "api-key");
    expect(field<HTMLInputElement>("connector-key").value).toBe("");

    await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "automatic");
    await press("Advanced");
    await userEvent.fill(field<HTMLInputElement>("connector-client-secret"), "client-secret");
    await press("Advanced");
    await press("Advanced");
    expect(field<HTMLInputElement>("connector-client-secret").value).toBe("");
  });
});

it("binds a matching account without retaining the entered key and blocks a changed origin", async () => {
  await using fixture = setup();
  const accountId = AccountId.make("acc_synthetic01");
  state.accountsAvailable = true;
  state.add.mockResolvedValue({ _tag: "Success", value: { connector, nextStep: "ready" } });
  state.accounts = [
    {
      accountId,
      name: "Synthetic API",
      details: { kind: "api-key", sites: ["example.com"], auth: { type: "bearer" } },
      secrets: { token: { source: { type: "scient" } } },
      controls: defaultAccountControls("api-key"),
      status: "ready",
      createdAt: "2026-10-26T00:00:00.000Z",
      updatedAt: "2026-10-26T00:00:00.000Z",
    },
  ];
  await fixture.render();
  await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://api.example.com/mcp");
  await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "api-key");
  await userEvent.fill(
    field<HTMLInputElement>("connector-key"),
    crypto.getRandomValues(new Uint32Array(8)).join("-"),
  );
  await userEvent.selectOptions(field<HTMLSelectElement>("connector-account"), accountId);
  await userEvent.selectOptions(field<HTMLSelectElement>("connector-account"), "");
  expect(field<HTMLInputElement>("connector-key").value).toBe("");
  await userEvent.selectOptions(field<HTMLSelectElement>("connector-account"), accountId);
  await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://example.net/mcp");
  await submit();
  expect(state.add).not.toHaveBeenCalled();
  await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://api.example.com/mcp");
  await submit();
  const input = state.add.mock.calls[0]?.[0].input;
  expect(input.credential).toEqual({
    type: "bound",
    strategy: "bearer",
    secretRef: `account:${accountId}:token`,
  });
  await fixture.reset();
  state.accountsAvailable = false;
  await fixture.render();
  await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://api.example.com/mcp");
  await userEvent.selectOptions(field<HTMLSelectElement>("connector-auth"), "api-key");
  expect(document.getElementById("connector-account")).toBeNull();
});

const curatedEntry = (extra: Partial<DiscoverEntry>): DiscoverEntry => ({
  name: "scient.curated/test",
  version: "1",
  title: "Test service",
  categories: ["data"],
  remotes: [{ type: "streamable-http", url: "https://api.example.com/mcp", requiresInput: false }],
  installable: true,
  ...extra,
});

describe("curated connector setup", () => {
  it("requires a registered OAuth client and clears its secret after submission", async () => {
    await using fixture = setup();
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector, nextStep: "sign-in-required" },
    });
    await fixture.render(curatedEntry({ oauthClientRequired: true }));
    await submit();
    expect(state.add).not.toHaveBeenCalled();
    await userEvent.fill(field<HTMLInputElement>("connector-client-id"), "synthetic-client");
    await userEvent.fill(field<HTMLInputElement>("connector-client-secret"), "synthetic-secret");
    await submit();
    expect(state.add.mock.calls[0]?.[0].input.oauthClient).toEqual({
      clientId: "synthetic-client",
      clientSecret: "synthetic-secret",
    });
    expect(document.body.textContent).toContain("Sign in to Linear");
  });

  it("sends a preconfigured key through credentials and clears it after failure", async () => {
    await using fixture = setup();
    state.add.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new ExtensionsError({ reason: "unreachable", message: "Try again" })),
    });
    await fixture.render(
      curatedEntry({
        apiKey: {
          strategy: "header",
          headerName: "X-API-Key",
          fieldLabel: "Data Commons API key",
          helpUrl: "https://apikeys.datacommons.org",
        },
      }),
    );
    await submit();
    expect(state.add).not.toHaveBeenCalled();
    await page.getByLabelText("Data Commons API key", { exact: true }).fill("synthetic-key");
    await submit();
    expect(state.add.mock.calls[0]?.[0].input).toMatchObject({
      target: { type: "catalog", name: "scient.curated/test", url: "https://api.example.com/mcp" },
      credential: {
        type: "entered",
        value: "synthetic-key",
        strategy: "header",
        headerName: "X-API-Key",
      },
    });
    expect(field<HTMLInputElement>("connector-key").value).toBe("");
  });
});

describe("GitHub with Source Control's account", () => {
  const githubEntry: DiscoverEntry = {
    name: "io.github.github/github-mcp-server",
    version: "2.0.2",
    title: "GitHub",
    remotes: [
      { type: "streamable-http", url: "https://api.githubcopilot.com/mcp/", requiresInput: false },
    ],
    installable: true,
    categories: [],
  };
  const login = (name: string, via: "gh" | "app" | "token") => ({
    kind: "github" as const,
    id: `github.com:${name}`,
    name,
    detail: "github.com",
    href: "/settings/source-control" as const,
    via,
  });
  const githubConnector: ConnectorSummary = {
    ...connector,
    connectorId: ConnectorId.make("con_github0001"),
    displayName: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    auth: { type: "source-control", host: "github.com", account: "octo" },
    status: "connected",
  };
  const signInInput = { provider: SourceControlProviderKind.make("github"), host: "github.com" };

  it("connects as Source Control's own login, or the one picked, and sends no secret", async () => {
    await using fixture = setup();
    state.managedElsewhere = [login("octo", "app"), login("second", "gh")];
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: githubConnector, nextStep: "ready" },
    });
    await fixture.render(githubEntry);
    await expect.element(page.getByRole("button", { name: "Connect as octo" })).toBeVisible();
    // The app sign-in reaches only where it is installed; gh's own login is not limited so.
    const install = page.getByRole("link", { name: "Install on an organization" });
    await expect.element(install).toBeVisible();
    await userEvent.selectOptions(field<HTMLSelectElement>("github-account"), "second");
    await expect.element(install).not.toBeInTheDocument();
    await press("Connect as second");
    const sent = state.add.mock.calls[0]?.[0];
    expect(sent.input.credential).toEqual({ type: "source-control", account: "second" });
    expect(JSON.stringify(sent)).not.toContain("clientSecret");
    expect(sent.input).not.toHaveProperty("oauthClient");
    expect(state.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("ends the device sign-in when the dialog closes, so a late approval connects nothing", async () => {
    await using fixture = setup();
    const lateApproval = Promise.withResolvers<unknown>();
    state.githubSignIn.start.mockResolvedValue({
      _tag: "Success",
      value: {
        userCode: "WDJB-MJHT",
        verificationUri: "https://github.com/login/device",
        expiresAt: Date.now() + 900_000,
      },
    });
    state.githubSignIn.wait.mockReturnValueOnce(lateApproval.promise);
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: githubConnector, nextStep: "ready" },
    });
    await fixture.render(githubEntry);
    await press("Sign in with GitHub");
    await expect.element(page.getByText("WDJB-MJHT")).toBeVisible();
    await fixture.reset();
    expect(state.githubSignIn.cancel).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: signInInput,
    });
    await act(async () => lateApproval.resolve({ _tag: "Success", value: { account: "octo" } }));
    expect(state.add).not.toHaveBeenCalled();

    state.githubSignIn.wait.mockResolvedValueOnce({ _tag: "Success", value: { account: "octo" } });
    await fixture.render(githubEntry);
    await press("Sign in with GitHub");
    await vi.waitFor(() =>
      expect(state.add.mock.calls[0]?.[0].input.credential).toEqual({
        type: "source-control",
        account: "octo",
      }),
    );
  });
});

describe("local connectors", () => {
  const ready = () => {
    state.add.mockResolvedValue({ _tag: "Success", value: { connector, nextStep: "ready" } });
    state.importable.mockResolvedValue({ _tag: "Success", value: { servers: [] } });
    state.test.mockResolvedValue({
      _tag: "Success",
      value: {
        connectorId: connector.connectorId,
        outcome: "ok",
        checkedAt: connector.updatedAt,
        tools: [{ name: "search" }],
      },
    });
  };

  it("runs a typed command under Advanced, split like a shell, keeping Windows backslashes", async () => {
    await using _mocks = setup();
    ready();
    await using _screen = await renderScreen(
      <AddLocalConnectorDialog
        open
        onOpenChange={state.onOpenChange}
        environmentId={environmentId}
        entry={null}
      />,
    );
    await page.getByRole("button", { name: "Run a command…" }).click();
    await userEvent.fill(
      page.getByLabelText("Command"),
      String.raw`C:\Tools\server.exe "My Notes" --port 3`,
    );
    await submit();
    expect(state.add).toHaveBeenCalledWith({
      environmentId,
      input: {
        target: {
          type: "local-command",
          command: String.raw`C:\Tools\server.exe`,
          args: ["My Notes", "--port", "3"],
          environment: [],
        },
      },
    });
  });

  it("adds a registry package once, however Enter is pressed while it is checked", async () => {
    await using _mocks = setup();
    ready();
    const entry = {
      name: "io.example/notes",
      title: "Notes",
      version: "1.0.0",
      remotes: [],
      installable: true,
      localPackage: {
        runner: "npx",
        identifier: "notes-mcp",
        version: "1.0.0",
        args: [],
        environment: [{ name: "NOTES_FOLDER", required: false, secret: false }],
      },
    } as unknown as DiscoverEntry;
    await using _screen = await renderScreen(
      <AddLocalConnectorDialog
        open
        onOpenChange={state.onOpenChange}
        environmentId={environmentId}
        entry={entry}
      />,
    );
    await page.getByLabelText("Name (optional)").click();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Ready: 1 tool")).toBeVisible();
    // The package's own form stays mounted for its entry, so the check must not leave it usable:
    // no field is left to press Enter in, and the form itself takes no second submission.
    await userEvent.keyboard("{Enter}");
    expect(document.getElementById("local-name")).toBeNull();
    await act(async () => document.querySelector("form")!.requestSubmit());
    expect(state.add).toHaveBeenCalledOnce();
  });

  it("starts the next item without the project chosen for the one left with Back", async () => {
    await using _mocks = setup();
    ready();
    state.projects = [{ id: "project-lab", title: "Lab", environmentId: "local" }];
    const server = {
      source: "claude-desktop",
      sourceLabel: "Claude Desktop",
      name: "notes",
      commandLine: "uvx notes",
      keys: [],
    };
    state.importable.mockResolvedValue({ _tag: "Success", value: { servers: [server] } });
    await using _screen = await renderScreen(
      <AddLocalConnectorDialog
        open
        onOpenChange={state.onOpenChange}
        environmentId={environmentId}
        entry={null}
      />,
    );
    await press("Run a command…");
    await userEvent.fill(field<HTMLInputElement>("local-name"), "Lab notes");
    await userEvent.selectOptions(field<HTMLSelectElement>("local-project"), "project-lab");
    await press("Back");
    // The command's own name and project wait with it.
    await press("Run a command…");
    expect(field<HTMLInputElement>("local-name").value).toBe("Lab notes");
    expect(field<HTMLSelectElement>("local-project").value).toBe("project-lab");
    await press("Back");
    // An imported server shows no project field, so a kept choice would limit it unseen.
    await press("From your other apps · 1");
    await press("Add notes from Claude Desktop");
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { target: { type: "local-import", source: "claude-desktop", name: "notes" } },
    });
  });
});

describe("AddConnectorDialog accounts and projects", () => {
  const lab = ProjectId.make("project-lab");
  const projects = [
    { id: lab, title: "Lab", environmentId: "local" },
    { id: "project-scratch", title: "Scratch", environmentId: "local", isScratch: true },
    { id: "project-other", title: "Elsewhere", environmentId: "remote" },
  ];

  it("adds for one project of this environment, or every project by default", async () => {
    await using fixture = setup();
    state.projects = projects;
    state.add.mockResolvedValue({ _tag: "Success", value: { connector, nextStep: "ready" } });
    await fixture.render();
    const select = field<HTMLSelectElement>("connector-project");
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All projects",
      "Lab",
    ]);
    await userEvent.fill(field<HTMLInputElement>("connector-url"), "https://mcp.example.com/mcp");
    await userEvent.selectOptions(select, lab);
    await submit();
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { target: { type: "url", url: "https://mcp.example.com/mcp" }, projectId: lab },
    });
    expect(state.onAdded).toHaveBeenCalledExactlyOnceWith(connector);
  });

  it("adds another account on the same address, named, with nothing of the first one's sign-in", async () => {
    await using fixture = setup();
    state.projects = projects;
    const work: ConnectorSummary = {
      ...connector,
      connectorId: ConnectorId.make("con_linear0002"),
      serverName: "linear-work",
      accountLabel: "Work",
    };
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: work, nextStep: "sign-in-required" },
    });
    await fixture.render(null, undefined, {
      ...connector,
      status: "connected",
      auth: { type: "oauth", usesOwnClient: true },
    });

    expect(page.getByRole("heading", { name: "Add another account" })).toBeVisible();
    // The address is the first account's; there is no other name to give.
    expect(field("connector-url")).toBeNull();
    expect(field("connector-name")).toBeNull();
    expect(field<HTMLInputElement>("connector-client-id")).toBeNull();

    await press("Add account");
    expect(state.add).not.toHaveBeenCalled();
    expect(errorText("connector-account-label")).toBe("Enter an account name.");
    expect(document.activeElement?.id).toBe("connector-account-label");

    await userEvent.fill(field<HTMLInputElement>("connector-account-label"), " Work ");
    await userEvent.selectOptions(field<HTMLSelectElement>("connector-project"), lab);
    await press("Add account");
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        target: { type: "url", url: connector.url },
        displayName: "Linear",
        projectId: lab,
        accountLabel: "Work",
      },
    });

    await press("Later");
    expect(state.onOpenChange).toHaveBeenCalledWith(false);
    expect(state.onAdded).toHaveBeenCalledExactlyOnceWith(work);
  });
});

describe("AddAgentServerDialog", () => {
  const server = (transport: AgentMcpServer["transport"]): AgentMcpServer => ({
    name: "tracker",
    valuesToEnter: [],
    dropped: [],
    sources: [],
    ...(transport === undefined ? {} : { transport }),
  });
  const open = (transport: AgentMcpServer["transport"]) =>
    renderScreen(
      <AddAgentServerDialog
        environmentId={environmentId}
        server={server(transport)}
        onClose={state.onOpenChange}
      />,
    );

  it("asks again for the agent's keys and variables, and adds its command as a connector", async () => {
    await using _fixture = setup();
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: { ...connector, status: "connected" }, nextStep: "ready" },
    });
    state.test.mockResolvedValue({ _tag: "Success", value: { outcome: "ok", tools: [] } });
    await using _screen = await open({
      type: "stdio",
      command: "uvx",
      args: ["tracker mcp", "--read-only"],
      env: [
        { name: "TRACKER_KEY", value: "${TRACKER_KEY}", sensitive: false },
        { name: "REGION", value: "eu", sensitive: false },
      ],
    });
    await expect.element(page.getByLabelText("TRACKER_KEY value")).toHaveValue("");
    await page.getByLabelText("TRACKER_KEY value").fill("t-1");
    await submit();
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        target: {
          type: "local-command",
          command: "uvx",
          args: ["tracker mcp", "--read-only"],
          environment: [
            { name: "TRACKER_KEY", value: "t-1", secret: true },
            { name: "REGION", value: "eu", secret: false },
          ],
        },
        displayName: "tracker",
      },
    });
  });

  it("asks for an agent's Authorization header as the connector's key", async () => {
    await using _fixture = setup();
    await using _screen = await open({
      type: "http",
      url: "https://api.example.com/mcp",
      headers: [
        { name: "Authorization", value: "Bearer ${EXAMPLE_KEY}", sensitive: false },
        { name: "X-Org", value: "acme", sensitive: false },
      ],
    });
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: { ...connector, status: "connected" }, nextStep: "ready" },
    });
    await userEvent.fill(field<HTMLInputElement>("connector-key"), "sk-1");
    await submit();
    expect(state.add).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        target: { type: "url", url: "https://api.example.com/mcp" },
        displayName: "tracker",
        headers: [{ name: "X-Org", value: "acme", secret: false }],
        credential: { type: "entered", strategy: "bearer", value: "sk-1" },
      },
    });
  });

  it("offers an added address its sign-in", async () => {
    await using _fixture = setup();
    state.add.mockResolvedValue({
      _tag: "Success",
      value: { connector, nextStep: "sign-in-required" },
    });
    await using _screen = await open({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [],
    });
    expect(field<HTMLInputElement>("connector-url").value).toBe("https://mcp.linear.app/mcp");
    await submit();
    await expect.element(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  });
});

it("chooses when a local connector starts", async () => {
  state.update.mockResolvedValueOnce({ _tag: "Success" });
  await using _screen = await renderScreen(
    <LocalSetupDialog
      connector={{
        ...connector,
        displayName: "Notebook watcher",
        local: {
          kind: "bundle",
          directory: "/tmp/test",
          owned: true,
          running: 0,
          canUndo: false,
          missing: [],
          setup: [],
        },
      }}
      environmentId={environmentId}
      onClose={() => {}}
    />,
  );
  await expect.element(page.getByRole("button", { name: "Save" })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Start with every chat" });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await page.getByRole("button", { name: "Save" }).click();
  expect(state.update).toHaveBeenCalledWith({
    environmentId,
    input: {
      connectorId: connector.connectorId,
      localSetup: { startWithEveryChat: true, settings: {}, keys: {} },
    },
  });
});

import { render } from "../../../test/render";
import "../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderConnectionOperation,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const { requestFeedback, museAuth } = vi.hoisted(() => ({
  requestFeedback: vi.fn(),
  museAuth: { current: null as ProviderAuthState | null },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: vi.fn() }),
}));
vi.mock("./useProviderLifecycleController", () => ({
  useProviderLifecycleController: (input: {
    environmentId: EnvironmentId;
    provider: ServerProvider;
  }) => ({
    signInKey: { environmentId: input.environmentId, instanceId: input.provider.instanceId },
  }),
}));
// Report needs the desktop feedback bridge.
vi.mock("../feedback/FeedbackDialog", () => ({ feedbackAvailable: () => true }));
vi.mock(import("../feedback/feedbackStore"), async (original) => ({
  ...(await original()),
  requestFeedback,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: museAuth.current, error: null })) as never,
}));
vi.mock("./useProviderEnableAction", () => ({
  useProviderEnableAction: () => ({ access: "granted" }),
}));

import { AssistedProviderSetupHost } from "./AssistedProviderSetupHost";

const failed = (
  overrides: Partial<ProviderConnectionOperation> & Pick<ProviderConnectionOperation, "method">,
): ProviderConnectionOperation => ({
  operationId: "connect-1",
  status: "failed",
  startedAt: "2026-12-09T00:00:00.000Z",
  finishedAt: "2026-12-09T00:00:01.000Z",
  message: "The sign-in was refused.",
  ...overrides,
});

const base = {
  enabled: true,
  installed: true,
  version: "1.0.0",
  checkedAt: "2026-12-09T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
} satisfies Partial<ServerProvider>;

const codex: ServerProvider = {
  ...base,
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  status: "error",
  auth: { status: "unauthenticated" },
  connection: {
    methods: ["codex_browser"],
    canDisconnect: false,
    operation: failed({ method: "codex_browser", message: "Codex refused the sign-in." }),
  },
};

const scientAgent: ServerProvider = {
  ...base,
  instanceId: ProviderInstanceId.make("scient"),
  driver: ProviderDriverKind.make("scient"),
  displayName: "Scient Agent",
  status: "ready",
  auth: { status: "unknown", required: false },
  connection: {
    methods: [],
    canDisconnect: false,
    operation: null,
    accountOperation: failed({
      method: "scient_agent_account",
      account: "anthropic",
      message: "Anthropic refused the sign-in.",
    }),
    accounts: [
      {
        id: "anthropic",
        name: "Anthropic",
        kind: "account",
        connected: false,
        canDisconnect: false,
      },
    ],
  },
};

const host = (provider: ServerProvider, surface: "composer" | "management") => (
  <div className="w-[420px] bg-popover p-4 text-foreground">
    {surface === "management" ? (
      <AssistedProviderSetupHost
        accountActionDisabled={false}
        displayName={provider.displayName ?? ""}
        environmentId={EnvironmentId.make("local")}
        managedRuntimePresentedExternally
        onAccountActionPendingChange={() => {}}
        onRepairSucceeded={() => {}}
        provider={provider}
        surface="management"
      />
    ) : (
      <AssistedProviderSetupHost
        displayName={provider.displayName ?? ""}
        environmentId={EnvironmentId.make("local")}
        provider={provider}
        surface="composer"
      />
    )}
  </div>
);

describe("Report on a failed sign-in in the setup dialog", () => {
  it("reports Codex's failed sign-in with its closed code", async () => {
    requestFeedback.mockClear();
    await using screen = await render(host(codex, "management"), { router: false });
    await expect.element(screen.getByText("Codex refused the sign-in.")).toBeVisible();
    await screen.getByRole("button", { name: "Report" }).click();
    expect(requestFeedback).toHaveBeenCalledWith({
      source: "turn-error",
      error: { message: "Codex refused the sign-in.", code: "codex/sign-in-failed" },
    });
  });

  it("leaves Codex's failed sign-in in the composer to the banner's Report", async () => {
    await using screen = await render(host(codex, "composer"), { router: false });
    await expect.element(screen.getByText("Codex refused the sign-in.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Report" })).not.toBeInTheDocument();
  });

  it("reports a Scient Agent account's failed sign-in", async () => {
    requestFeedback.mockClear();
    await using screen = await render(host(scientAgent, "management"), { router: false });
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Anthropic: Anthropic refused the sign-in.");
    await screen.getByRole("button", { name: "Report" }).click();
    expect(requestFeedback).toHaveBeenCalledWith({
      source: "turn-error",
      error: { message: "Anthropic refused the sign-in.", code: "scient/sign-in-failed" },
    });
  });
});

const signedIn = (driver: string, methods: ProviderConnectionOperation["method"][]) =>
  ({
    ...base,
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    displayName: driver,
    status: "ready",
    auth: { status: "authenticated", required: true },
    connection: { methods, canDisconnect: true, operation: null },
  }) satisfies ServerProvider;

/** What the server publishes once the provider refused a sign-in it had accepted. */
const refused = (
  provider: ServerProvider,
  message: string,
  status: ServerProvider["status"] = "warning",
): ServerProvider => ({
  ...provider,
  status,
  auth: { ...provider.auth, status: "unauthenticated", rejected: true },
  message,
});

const signInFailed = (
  provider: ServerProvider,
  operation: ProviderConnectionOperation,
): ServerProvider => ({
  ...provider,
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  connection: { ...provider.connection!, operation },
});

const claude = signedIn("claudeAgent", ["claude_subscription"]);
const droid = signedIn("droid", ["droid_device_pairing"]);

describe("Report on every provider's sign-in failure", () => {
  it.each([
    {
      name: "Codex's refused sign-in, in the composer the Reconnect opens",
      provider: refused(signedIn("codex", ["codex_browser"]), "Codex sign-in expired."),
      surface: "composer",
      report: { message: "Codex sign-in expired.", code: "codex/sign-in-expired" },
    },
    {
      name: "Claude's refused sign-in",
      provider: refused(claude, "Claude authentication expired. Sign in again."),
      surface: "management",
      report: {
        message: "Claude authentication expired. Sign in again.",
        code: "claudeAgent/sign-in-expired",
      },
    },
    {
      // Claude reports a plain sign-out as a warning too; only `rejected` says it was refused.
      name: "Claude signed out",
      provider: {
        ...claude,
        status: "warning",
        auth: { status: "unauthenticated", required: true },
        message: "Claude is not signed in.",
      },
      surface: "management",
      report: null,
    },
    {
      name: "Antigravity's session start after a finished sign-in",
      provider: signInFailed(
        signedIn("antigravity", ["antigravity_google"]),
        failed({
          method: "antigravity_google",
          message: "Antigravity exited.",
          failedAfterSignIn: true,
        }),
      ),
      surface: "management",
      report: {
        message: "Antigravity exited.",
        code: "antigravity/sign-in-failed-after-sign-in",
      },
    },
    {
      name: "Antigravity's refused account",
      provider: refused(
        signedIn("antigravity", ["antigravity_google"]),
        "Sign in with Google to use Antigravity.",
      ),
      surface: "composer",
      report: {
        message: "Sign in with Google to use Antigravity.",
        code: "antigravity/sign-in-expired",
      },
    },
    {
      name: "Cursor's 401, which it reports as an error",
      provider: refused(
        signedIn("cursor", ["cursor_browser"]),
        "Cursor sign-in expired or was rejected.",
        "error",
      ),
      surface: "management",
      report: {
        message: "Cursor sign-in expired or was rejected.",
        code: "cursor/sign-in-expired",
      },
    },
    {
      name: "Grok's failed sign-in",
      provider: signInFailed(
        signedIn("grok", ["grok_account"]),
        failed({ method: "grok_account", message: "Grok refused the sign-in." }),
      ),
      surface: "management",
      report: { message: "Grok refused the sign-in.", code: "grok/sign-in-failed" },
    },
    {
      name: "Droid's failed pairing",
      provider: signInFailed(
        droid,
        failed({ method: "droid_device_pairing", message: "Pairing expired." }),
      ),
      surface: "management",
      report: { message: "Pairing expired.", code: "droid/sign-in-failed" },
    },
    {
      name: "Droid's refused API key, which has no sign-in to repeat",
      provider: refused(
        { ...droid, connection: { ...droid.connection, methods: [] } },
        "Factory rejected FACTORY_API_KEY: 401.",
      ),
      surface: "management",
      report: { message: "Factory rejected FACTORY_API_KEY: 401.", code: "droid/sign-in-expired" },
    },
  ] as const)("$name", async ({ provider, surface, report }) => {
    requestFeedback.mockClear();
    await using screen = await render(host(provider, surface), { router: false });
    if (report === null) {
      await expect.element(screen.getByText("Sign in required")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Report" })).not.toBeInTheDocument();
      return;
    }
    await screen.getByRole("button", { name: "Report" }).click();
    expect(requestFeedback).toHaveBeenCalledWith({ source: "turn-error", error: report });
  });

  it("reports Muse's failed sign-in flow, which no banner shows", async () => {
    requestFeedback.mockClear();
    museAuth.current = {
      instanceId: ProviderInstanceId.make("muse"),
      phase: "failed",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: "Meta refused the sign-in.",
      methods: [{ id: "muse_device", name: "Meta account", description: null, type: "agent" }],
    } as ProviderAuthState;
    const muse: ServerProvider = {
      ...base,
      instanceId: ProviderInstanceId.make("muse"),
      driver: ProviderDriverKind.make("muse"),
      displayName: "Muse",
      status: "ready",
      auth: { status: "unknown" },
    };
    await using screen = await render(host(muse, "composer"), { router: false });
    await expect.element(screen.getByText("Meta refused the sign-in.")).toBeVisible();
    await screen.getByRole("button", { name: "Report" }).click();
    expect(requestFeedback).toHaveBeenCalledWith({
      source: "turn-error",
      error: { message: "Meta refused the sign-in.", code: "muse/sign-in-failed" },
    });
    museAuth.current = null;
  });
});

import { render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";

const { requestFeedback } = vi.hoisted(() => ({ requestFeedback: vi.fn() }));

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

  // Cursor publishes a refused key as `error`, and the banner hides while sign-in is needed.
  it("reports Cursor's refused sign-in in the composer", async () => {
    requestFeedback.mockClear();
    const message = "Cursor SDK authentication failed. Check CURSOR_API_KEY.";
    const cursor: ServerProvider = {
      ...base,
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      displayName: "Cursor",
      status: "error",
      auth: { status: "unauthenticated", rejected: true },
      message,
      connection: { methods: ["cursor_browser"], canDisconnect: false, operation: null },
    };
    await using screen = await render(host(cursor, "composer"), { router: false });
    await expect.element(screen.getByText(message)).toBeVisible();
    await screen.getByRole("button", { name: "Report" }).click();
    expect(requestFeedback).toHaveBeenCalledWith({
      source: "turn-error",
      error: { message, code: "cursor/sign-in-expired" },
    });
  });
});

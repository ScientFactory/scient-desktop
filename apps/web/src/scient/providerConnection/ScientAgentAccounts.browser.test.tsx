import { render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderConnectionAccount,
  ProviderConnectionOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

const SIGN_IN_FAILURE =
  "Provider 'kimi-code' requires interactive prompts which are not supported in RPC mode. Use the terminal UI to log in.";

vi.mock("../../state/server", () => ({
  serverEnvironment: { startProviderConnection: "start" },
}));
vi.mock("../../state/use-atom-command", () => ({
  // Every command fails the way the server rejects a sign-in it could not start.
  useAtomCommand: () => async () =>
    AsyncResult.failure(Cause.fail({ _tag: "ProviderConnectionError", message: SIGN_IN_FAILURE })),
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: vi.fn() }),
}));

import { ScientAgentAccounts } from "./ScientAgentAccounts";

const account = (id: string, name: string): ProviderConnectionAccount => ({
  id,
  name,
  kind: "account",
  connected: false,
  canDisconnect: false,
});

const accounts = [
  account("openai-codex", "ChatGPT Plus/Pro (Codex)"),
  account("anthropic", "Anthropic (Claude Pro/Max)"),
  account("zai", "Z.AI"),
  account("kimi-code", "Kimi Code"),
  account("openrouter", "OpenRouter"),
  account("github-copilot", "GitHub Copilot"),
  account("cursor", "Cursor (Claude, GPT, etc.)"),
  account("devin", "Devin"),
];

const provider = (
  operation: ProviderConnectionOperation | null,
  listed: ReadonlyArray<ProviderConnectionAccount> = accounts,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make("scient"),
  driver: ProviderDriverKind.make("scient"),
  displayName: "Scient",
  enabled: true,
  installed: true,
  version: "0.1.13",
  status: "ready",
  auth: { status: "unknown", required: false },
  checkedAt: "2026-11-20T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: [],
    canDisconnect: false,
    operation: null,
    accountOperation: operation,
    accounts: listed,
  },
});

const failedOperation: ProviderConnectionOperation = {
  operationId: "connect-1",
  method: "scient_agent_account",
  status: "failed",
  startedAt: "2026-11-20T00:00:00.000Z",
  finishedAt: "2026-11-20T00:00:01.000Z",
  message: SIGN_IN_FAILURE,
  account: "kimi-code",
};

const ui = (
  operation: ProviderConnectionOperation | null,
  listed: ReadonlyArray<ProviderConnectionAccount> = accounts,
) => (
  <div className="w-[420px] bg-popover p-4 text-foreground">
    <ScientAgentAccounts
      environmentId={EnvironmentId.make("local")}
      provider={provider(operation, listed)}
    />
  </div>
);

describe("ScientAgentAccounts in a browser", () => {
  it("does not take another account's failure for the failed sign-in", async () => {
    const signedIn = [
      {
        ...account("anthropic", "Anthropic (Claude Pro/Max)"),
        connected: true,
        canDisconnect: true,
      },
      ...accounts.filter((entry) => entry.id !== "anthropic"),
    ];
    await using screen = await render(ui(failedOperation, signedIn), { router: false });
    // Signing out of Anthropic fails with the same text the Kimi Code sign-in failed with.
    await screen.getByRole("button", { name: "Sign out" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent(SIGN_IN_FAILURE);
    await expect.element(screen.getByRole("alert")).not.toHaveTextContent("Kimi Code");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(`Kimi Code: ${SIGN_IN_FAILURE}`);
  });
});

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderConnectionAccount,
  ProviderConnectionOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {},
  providersByEnvironmentIgnoringCheckedAtAtom: {},
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: vi.fn() }),
}));
vi.mock("../../localApi", () => ({ ensureLocalApi: vi.fn() }));

import { ScientAgentAccounts } from "./ScientAgentAccounts";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const entry = (
  id: string,
  overrides: Partial<ProviderConnectionAccount> = {},
): ProviderConnectionAccount => ({
  id,
  name: id,
  kind: "account",
  connected: false,
  canDisconnect: false,
  ...overrides,
});

const accounts = [
  entry("openai-codex", { name: "ChatGPT Plus/Pro" }),
  entry("anthropic", { name: "Anthropic", connected: true, canDisconnect: true }),
  entry("deepseek", { name: "DeepSeek", kind: "key" }),
  entry("openrouter", { name: "OpenRouter", kind: "key", connected: true }),
];

const operation = (
  overrides: Partial<ProviderConnectionOperation> = {},
): ProviderConnectionOperation => ({
  operationId: "connect-1",
  method: "scient_agent_account",
  status: "waiting_for_browser",
  startedAt: "2026-10-02T00:00:00.000Z",
  finishedAt: null,
  message: "Finish signing in securely in your browser.",
  account: "openai-codex",
  ...overrides,
});

const provider = (
  current: ProviderConnectionOperation | null = null,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make("scient"),
  driver: ProviderDriverKind.make("scient"),
  enabled: true,
  installed: true,
  version: "0.1.0",
  status: "ready",
  auth: { status: "unknown", required: false },
  checkedAt: "2026-10-02T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: [],
    canDisconnect: false,
    operation: null,
    accountOperation: current,
    accounts,
  },
  ...overrides,
});

const render = (value: ServerProvider) =>
  renderToStaticMarkup(
    <ScientAgentAccounts environmentId={EnvironmentId.make("local")} provider={value} />,
  );

describe("ScientAgentAccounts", () => {
  it("keeps a running sign-in and its Cancel when the list could not be read", () => {
    const markup = render(
      provider(null, {
        connection: {
          methods: [],
          canDisconnect: false,
          operation: null,
          accountOperation: operation({ acceptsAuthorizationCode: true }),
        },
      }),
    );
    expect(markup).toContain("Signing in to the account");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("<form");
    // Without the list there is no telling a key from a code: the answer stays hidden.
    expect(markup).toContain('type="password"');
    expect(markup).not.toContain('type="text"');
    expect(markup).not.toContain("Search accounts and keys");
  });

  it("asks for a key in the agent's words and hides what is typed", () => {
    const markup = render(
      provider(
        operation({
          account: "deepseek",
          acceptsAuthorizationCode: true,
          instructions: "Paste your DeepSeek API key",
        }),
      ),
    );
    expect(markup).toContain("Signing in to DeepSeek");
    expect(markup).toContain("Paste your DeepSeek API key");
    expect(markup).toContain('type="password"');
  });
});

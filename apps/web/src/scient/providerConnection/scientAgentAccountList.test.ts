import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionAccount } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  scientAgentAccountOperation,
  scientAgentAccounts,
  scientAgentAccountSections,
  scientAgentAnswerFor,
  scientAgentAnswerInput,
  scientAgentSignedOutAccount,
} from "./scientAgentAccountList";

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
  entry("openai-codex", { name: "ChatGPT Plus/Pro (Codex Subscription)" }),
  entry("anthropic", { name: "Anthropic (Claude Pro/Max)", connected: true, canDisconnect: true }),
  entry("deepseek", { name: "DeepSeek", kind: "key" }),
  entry("openrouter", { name: "OpenRouter", kind: "key", connected: true }),
  entry("github-copilot", { name: "GitHub Copilot" }),
];

const ids = (list: ReadonlyArray<ProviderConnectionAccount>) => list.map((account) => account.id);

describe("scientAgentAccountSections", () => {
  it("shows an account once when two entries sign in to it", () => {
    const chatgpt = entry("openai-codex", { name: "ChatGPT Plus/Pro (Codex Subscription)" });
    const device = entry("openai-codex-device", {
      name: "ChatGPT Plus/Pro (Codex, headless/device)",
      sameAccountAs: "openai-codex",
    });
    const signedIn = { connected: true, canDisconnect: true };
    // Signed in: one row among the user's own, and no second way offered.
    const connected = scientAgentAccountSections(
      [
        { ...chatgpt, ...signedIn },
        { ...device, ...signedIn },
      ],
      "",
    );
    expect(ids(connected.yours)).toEqual(["openai-codex"]);
    expect(ids(connected.accounts)).toEqual([]);
    // Signed out: both ways to sign in are offered.
    expect(ids(scientAgentAccountSections([chatgpt, device], "").accounts)).toEqual([
      "openai-codex",
      "openai-codex-device",
    ]);
  });

  it("keeps a stored sign-in that no longer works among the user's own", () => {
    const sections = scientAgentAccountSections(
      [entry("openai-codex", { canDisconnect: true }), entry("github-copilot")],
      "",
    );
    expect(ids(sections.yours)).toEqual(["openai-codex"]);
    expect(ids(sections.accounts)).toEqual(["github-copilot"]);
  });
});

const running = (operationId: string, account: string, questionId = "question-1") => ({
  operationId,
  method: "scient_agent_account" as const,
  status: "waiting_for_browser" as const,
  startedAt: "2026-10-02T00:00:00.000Z",
  finishedAt: null,
  message: "Finish signing in securely in your browser.",
  account,
  acceptsAuthorizationCode: true,
  questionId,
});

describe("scientAgentAnswerFor", () => {
  const draft = {
    operationId: "connect-1",
    questionId: "question-1",
    value: "sk-typed-for-deepseek",
  };

  it("keeps what was typed for the sign-in it was typed for", () => {
    expect(scientAgentAnswerFor(draft, running("connect-1", "deepseek"))).toBe(
      "sk-typed-for-deepseek",
    );
  });

  it("drops it when another sign-in replaced that one, or none is running", () => {
    expect(scientAgentAnswerFor(draft, running("connect-2", "openrouter"))).toBe("");
    expect(scientAgentAnswerFor(draft, null)).toBe("");
  });

  it("drops it when the agent moved on to its next question", () => {
    expect(
      scientAgentAnswerFor(draft, running("connect-1", "cloudflare-ai-gateway", "question-2")),
    ).toBe("");
  });
});

describe("scientAgentAnswerInput", () => {
  const instanceId = ProviderInstanceId.make("scient");

  it("names the question the answer was typed for", () => {
    expect(
      scientAgentAnswerInput(
        instanceId,
        running("connect-1", "cloudflare-ai-gateway", "question-2"),
        "0123456789abcdef0123456789abcdef",
      ),
    ).toEqual({
      instanceId,
      operationId: "connect-1",
      authorizationCode: "0123456789abcdef0123456789abcdef",
      questionId: "question-2",
    });
  });
});

describe("scientAgentAccounts and scientAgentAccountOperation", () => {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("scient"),
    driver: ProviderDriverKind.make("scient"),
    enabled: true,
    installed: true,
    version: "0.1.0",
    status: "warning",
    auth: { status: "unknown", required: false },
    checkedAt: "2026-10-02T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: [],
      canDisconnect: false,
      operation: null,
      accounts,
    },
  };

  it("keeps an account sign-in in view when the list could not be read", () => {
    const operation = {
      operationId: "connect-1",
      method: "scient_agent_account" as const,
      status: "waiting_for_browser" as const,
      startedAt: "2026-10-02T00:00:00.000Z",
      finishedAt: null,
      message: "Finish signing in securely in your browser.",
      account: "openai-codex",
    };
    const withoutList = {
      ...provider,
      connection: {
        methods: [],
        canDisconnect: false,
        operation: null,
        accountOperation: operation,
      },
    };
    expect(scientAgentAccounts(withoutList)).toBeUndefined();
    expect(scientAgentAccountOperation(withoutList)).toBe(operation);
    expect(scientAgentAccountOperation(provider)).toBeNull();
  });
});

describe("scientAgentSignedOutAccount", () => {
  const withAccounts = (list: ReadonlyArray<ProviderConnectionAccount>): ServerProvider => ({
    instanceId: ProviderInstanceId.make("scient"),
    driver: ProviderDriverKind.make("scient"),
    enabled: true,
    installed: true,
    version: "0.1.6",
    status: "ready",
    auth: { status: "unknown", required: false },
    checkedAt: "2026-11-13T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: { methods: [], canDisconnect: false, operation: null, accounts: list },
  });

  it("names the selected model's account once its sign-in has ended", () => {
    const provider = withAccounts(accounts);
    expect(scientAgentSignedOutAccount(provider, "openai-codex/gpt-6-luna")?.id).toBe(
      "openai-codex",
    );
    expect(scientAgentSignedOutAccount(provider, "anthropic/claude-opus-5-5")).toBeUndefined();
    // The agent lists local servers as accounts whose key is optional.
    const ollama = entry("ollama", { name: "Ollama (Local OpenAI-compatible)", kind: "key" });
    expect(
      scientAgentSignedOutAccount(
        withAccounts([{ ...ollama, signInOptional: true }]),
        "ollama/qwen3:4b",
      ),
    ).toBeUndefined();
    expect(scientAgentSignedOutAccount(withAccounts([ollama]), "ollama/qwen3:4b")?.id).toBe(
      "ollama",
    );
    // A custom model, or Scient Agent's sibling Oh My Pi, has no account here.
    expect(scientAgentSignedOutAccount(provider, "ollama/qwen")).toBeUndefined();
    expect(
      scientAgentSignedOutAccount(
        { ...provider, driver: ProviderDriverKind.make("omp") },
        "openai-codex/gpt-6-luna",
      ),
    ).toBeUndefined();
  });
});

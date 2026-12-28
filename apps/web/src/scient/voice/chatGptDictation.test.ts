import { ChatGptDictationError, DictationError } from "@t3tools/contracts/scient/chatGptDictation";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderConnectionAccount } from "@t3tools/contracts/providerLifecycle";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  chatGptDictationReadiness,
  chatGptDictationUnavailableMessage,
  chatGptDictationWait,
  makeDictationTranscriber,
  resolveChatGptConnection,
} from "./chatGptDictation.ts";
import { LastingDictationError, needsChatGptSignIn } from "./dictationPieces.ts";

const scientAgent = (
  id: string,
  accounts: ReadonlyArray<Partial<ProviderConnectionAccount> & { id: string }>,
  enabled = true,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make("scient"),
  enabled,
  installed: true,
  version: "0.1.9",
  status: "ready",
  auth: { status: "unknown", required: false },
  checkedAt: "2026-11-14T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: [],
    canDisconnect: false,
    operation: null,
    accounts: accounts.map((account) => ({
      name: account.id,
      kind: "account",
      connected: false,
      canDisconnect: false,
      ...account,
    })),
  },
});

const codex = (id: string, authType: string | undefined, enabled = true): ServerProvider => ({
  ...scientAgent(id, [], enabled),
  driver: ProviderDriverKind.make("codex"),
  version: "0.169.0",
  auth:
    authType === undefined
      ? { status: "unauthenticated", required: true }
      : { status: "authenticated", type: authType },
});

const automaticInstance = (providers: readonly ServerProvider[]) => {
  const { ready, selected } = resolveChatGptConnection(providers);
  return ready ? (selected?.instanceId ?? null) : null;
};

describe("a ChatGPT sign-in that is not ready", () => {
  const wait = (providers: readonly ServerProvider[] | undefined, pinned: string | null = null) => {
    const pin = pinned === null ? null : ProviderInstanceId.make(pinned);
    return chatGptDictationWait(providers, pin, resolveChatGptConnection(providers ?? [], pin));
  };
  const checking = (provider: ServerProvider): ServerProvider => ({
    ...provider,
    probePending: true,
  });

  it("is still being checked until its providers and their sign-ins are known", () => {
    expect(wait(undefined)).toBe("pending");
    expect(wait([checking(codex("codex", undefined))])).toBe("pending");
    expect(wait([{ ...codex("codex", undefined), auth: { status: "unknown" } }])).toBe("pending");
    const { connection: _accounts, ...unlisted } = scientAgent("agent", []);
    expect(wait([unlisted])).toBe("pending");
  });

  it("is signed out once every sign-in is known, and ready needs no wait", () => {
    expect(wait([])).toBeNull();
    expect(wait([codex("codex", undefined), scientAgent("agent", [])])).toBeNull();
    expect(wait([codex("codex", "chatgpt")])).toBeNull();
  });

  it("names a pinned connection that is gone, apart from one that is signed out", () => {
    expect(wait([codex("codex", "chatgpt")], "removed")).toBe("pin-missing");
    expect(wait([codex("codex", undefined)], "codex")).toBeNull();
    expect(wait([checking(codex("codex", undefined))], "codex")).toBe("pending");
  });
});

describe("the ChatGPT connections a dictation was started for", () => {
  const readiness = (
    providers: readonly ServerProvider[] | undefined,
    eligible: readonly string[] | null,
  ) =>
    chatGptDictationReadiness(providers, {
      eligible: eligible === null ? null : eligible.map((id) => ProviderInstanceId.make(id)),
      active: null,
    });
  const unknown = (id: string): ServerProvider => ({
    ...codex(id, undefined),
    auth: { status: "unknown" },
  });
  const signedOut = { kind: "signed-out", reason: "signed-out" };

  it("sends only to the pinned connection, once its own sign-in is ready", () => {
    expect(readiness(undefined, ["a"])).toEqual({ kind: "pending" });
    expect(readiness([unknown("a"), codex("b", "chatgpt")], ["a"])).toEqual({ kind: "pending" });
    expect(readiness([codex("a", "chatgpt"), codex("b", "chatgpt")], ["a"])).toEqual({
      kind: "ready",
      instanceId: "a",
    });
    expect(readiness([codex("a", undefined), codex("b", "chatgpt")], ["a"])).toEqual({
      ...signedOut,
      message: chatGptDictationUnavailableMessage([]),
    });
    expect(readiness([codex("b", "chatgpt")], ["a"])).toMatchObject(signedOut);
  });

  it("picks among the connections automatic could choose at the press, never one added later", () => {
    expect(readiness([unknown("a"), unknown("b")], ["a", "b"])).toEqual({ kind: "pending" });
    expect(readiness([unknown("a"), codex("b", "chatgpt")], ["a", "b"])).toEqual({
      kind: "ready",
      instanceId: "b",
    });
    // A and B were replaced by C, which is signed in.
    expect(readiness([codex("c", "chatgpt")], ["a", "b"])).toMatchObject(signedOut);
    expect(readiness([unknown("a"), codex("c", "chatgpt")], ["a", "b"])).toEqual({
      kind: "pending",
    });
    expect(readiness([codex("a", undefined), codex("b", undefined)], ["a", "b"])).toMatchObject(
      signedOut,
    );
    // Not listed yet at the press: nothing can be chosen until they are.
    expect(readiness([codex("c", "chatgpt")], null)).toEqual({ kind: "pending" });
  });

  it("asks for an update when the only connection signed in is too old to dictate", () => {
    const old: ServerProvider = {
      ...scientAgent("agent", [{ id: "openai-codex", connected: true }]),
      version: "0.1.8",
    };
    expect(readiness([old], ["agent"])).toMatchObject({
      kind: "signed-out",
      reason: "update-required",
    });
  });
});

describe("automatic ChatGPT dictation", () => {
  it("picks the enabled Scient Agent signed in to ChatGPT", () => {
    expect(
      automaticInstance([
        scientAgent("off", [{ id: "openai-codex", connected: true }], false),
        scientAgent("claude-only", [{ id: "anthropic", connected: true }]),
        scientAgent("chatgpt", [{ id: "openai-codex", connected: true }]),
      ]),
    ).toBe("chatgpt");
  });

  it("counts a sign-in to the same ChatGPT account under another entry", () => {
    expect(
      automaticInstance([
        scientAgent("scient", [
          { id: "openai-codex-alt", connected: true, sameAccountAs: "openai-codex" },
        ]),
      ]),
    ).toBe("scient");
  });

  it("finds none without a ChatGPT sign-in", () => {
    expect(
      automaticInstance([
        scientAgent("scient", [{ id: "openai-codex" }]),
        codex("codex-key", "apiKey"),
        codex("codex-signed-out", undefined),
        codex("codex-off", "chatgpt", false),
      ]),
    ).toBeNull();
    expect(automaticInstance([])).toBeNull();
  });

  it("never offers an agent too old to dictate, and asks for its update instead", () => {
    const outdated = {
      ...scientAgent("scient", [{ id: "openai-codex", connected: true }]),
      version: "0.1.8",
    };
    expect(automaticInstance([outdated])).toBeNull();
    const fallback = codex("codex", "chatgpt");
    expect(resolveChatGptConnection([outdated, fallback], null, outdated.instanceId).selected).toBe(
      fallback,
    );
    expect(chatGptDictationUnavailableMessage([outdated])).toBe(
      "Update Scient Agent to dictate with ChatGPT.",
    );
    expect(chatGptDictationUnavailableMessage([])).toBe(
      "Sign in to ChatGPT in Scient Agent or Codex to dictate with ChatGPT.",
    );
  });
});

it("uses the active chat's eligible connection, with Codex as the automatic default", () => {
  const agent = scientAgent("scient", [{ id: "openai-codex", connected: true }]);
  const first = codex("codex", "chatgpt");
  const second = codex("second-codex", "chatgpt");
  const providers = [agent, second, first];
  expect(resolveChatGptConnection(providers).selected).toBe(first);
  expect(resolveChatGptConnection(providers, null, agent.instanceId).selected).toBe(agent);
  expect(resolveChatGptConnection(providers, null, second.instanceId).selected).toBe(second);
  expect(
    resolveChatGptConnection(providers, null, ProviderInstanceId.make("claude")).selected,
  ).toBe(first);
  const reauth = codex("second-codex", undefined);
  expect(resolveChatGptConnection([agent, first, reauth], null, reauth.instanceId).selected).toBe(
    first,
  );
  expect(resolveChatGptConnection([agent, reauth], null, reauth.instanceId).selected).toBe(agent);
});

it("keeps a connection the user selected explicitly, even if it needs a new sign-in", () => {
  const first = codex("first", "chatgpt");
  const reauth = codex("second", undefined);
  expect(
    resolveChatGptConnection([first, reauth], reauth.instanceId, first.instanceId),
  ).toMatchObject({
    ready: false,
    selected: reauth,
  });
});

describe("ChatGPT dictation repair", () => {
  it("names the agent to sign in again, and nothing when an update is what it needs", () => {
    const signedOut = codex("codex", undefined);
    expect(resolveChatGptConnection([signedOut]).signInNeeded).toBe(signedOut);
    expect(resolveChatGptConnection([codex("codex", "chatgpt")]).signInNeeded).toBeUndefined();
    const outdated = {
      ...scientAgent("scient", [{ id: "openai-codex", connected: true }]),
      version: "0.0.1",
    };
    expect(resolveChatGptConnection([outdated]).signInNeeded).toBeUndefined();
  });
});

describe("dictation refusals", () => {
  const refusing = (error: Error) =>
    makeDictationTranscriber(
      async () => AsyncResult.failure(Cause.fail(error)),
      EnvironmentId.make("environment-local"),
      { kind: "chatgpt", instanceId: ProviderInstanceId.make("codex") },
    ).transcribe({ audioBase64: "", mimeType: "audio/wav", sampleRateHz: 16_000, durationMs: 0 });

  it.each([
    new DictationError({ reason: "rate-limited" }),
    new DictationError({ reason: "key-rejected" }),
    new ChatGptDictationError({ reason: "signed-out" }),
  ])("marks $reason as lasting, so the audio is not sent again on its own", async (error) => {
    await expect(refusing(error)).rejects.toBeInstanceOf(LastingDictationError);
    await expect(refusing(error)).rejects.toThrow(error.message);
  });

  it("keeps a sign-in refusal's reason, so it reads like a sign-out seen before sending", async () => {
    const signedOut = await refusing(new ChatGptDictationError({ reason: "signed-out" })).catch(
      (caught: unknown) => caught,
    );
    expect(needsChatGptSignIn(signedOut)).toBe(true);
    const keyRejected = await refusing(new DictationError({ reason: "key-rejected" })).catch(
      (caught: unknown) => caught,
    );
    expect(needsChatGptSignIn(keyRejected)).toBe(false);
  });

  it.each([
    new DictationError({ reason: "cloud-unavailable" }),
    new ChatGptDictationError({ reason: "unavailable" }),
  ])("lets $reason be tried again", async (error) => {
    const failure = await refusing(error).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(LastingDictationError);
    expect((failure as Error).message).toBe(error.message);
  });
});

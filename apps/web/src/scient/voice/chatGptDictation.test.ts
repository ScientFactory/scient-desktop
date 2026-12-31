import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionAccount } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChatGptDictationError } from "@t3tools/contracts/scient/chatGptDictation";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  chatGptDictationRoutes,
  chatGptDictationUnavailableMessage,
  makeDictationTranscriber,
  makeSwitchingTranscriber,
  resolveChatGptConnection,
} from "./chatGptDictation.ts";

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
    expect(chatGptDictationUnavailableMessage([outdated], mSource)).toBe(
      "Update Scient Agent to dictate with ChatGPT.",
    );
    expect(chatGptDictationUnavailableMessage([], mSource)).toBe(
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

describe("dictating in a chat on another computer", () => {
  const mac = EnvironmentId.make("mac");
  const remote = EnvironmentId.make("remote");
  const routes = (
    providers: { mac?: readonly ServerProvider[]; remote?: readonly ServerProvider[] },
    options: {
      pinned?: string;
      active?: string;
      environmentId?: EnvironmentId;
      thisComputer?: EnvironmentId | null | undefined;
      connected?: boolean;
    } = {},
  ) =>
    chatGptDictationRoutes({
      localEnvironmentId: "thisComputer" in options ? options.thisComputer : mac,
      environmentId: options.environmentId ?? remote,
      environmentConnected: options.connected ?? true,
      readProviders: (id) => (id === mac ? providers.mac : providers.remote),
      pinned: options.pinned ? ProviderInstanceId.make(options.pinned) : null,
      active: options.active ? ProviderInstanceId.make(options.active) : undefined,
    }).map((route) => `${route.environmentId}/${route.instanceId}`);
  const signedIn = codex("codex", "chatgpt");
  const agent = scientAgent("scient", [{ id: "openai-codex", connected: true }]);

  it("tries this computer first, then the chat's", () => {
    expect(routes({ mac: [signedIn], remote: [signedIn] })).toEqual(["mac/codex", "remote/codex"]);
    expect(routes({ mac: [codex("codex", undefined)], remote: [signedIn] })).toEqual([
      "remote/codex",
    ]);
    expect(routes({ mac: [signedIn] })).toEqual(["mac/codex"]);
    expect(routes({ mac: [signedIn] }, { environmentId: mac })).toEqual(["mac/codex"]);
  });

  it("leaves out the chat's computer once it disconnects, though its list stays", () => {
    const both = { mac: [signedIn], remote: [signedIn] };
    expect(routes(both, { connected: false })).toEqual(["mac/codex"]);
    expect(routes({ remote: [signedIn] }, { connected: false })).toEqual([]);
    // A chat on this computer keeps its only one.
    expect(routes(both, { connected: false, environmentId: mac })).toEqual(["mac/codex"]);
  });

  it("applies the chat's active provider only on the chat's computer", () => {
    expect(
      routes({ mac: [signedIn, agent], remote: [signedIn, agent] }, { active: "scient" }),
    ).toEqual(["mac/codex", "remote/scient"]);
  });

  it("never leaves a connection the user picked, even signed out", () => {
    expect(routes({ mac: [signedIn], remote: [signedIn] }, { pinned: "codex" })).toEqual([
      "mac/codex",
    ]);
    expect(
      routes({ mac: [codex("codex", undefined)], remote: [signedIn] }, { pinned: "codex" }),
    ).toEqual([]);
    // Its namesake on the chat's computer is another account, even before this list arrives.
    expect(
      routes({ mac: [codex("codex", "chatgpt", false)], remote: [signedIn] }, { pinned: "codex" }),
    ).toEqual([]);
    expect(routes({ remote: [signedIn] }, { pinned: "codex" })).toEqual([]);
    expect(
      routes({ mac: [signedIn], remote: [codex("lab", "chatgpt")] }, { pinned: "lab" }),
    ).toEqual(["remote/lab"]);
  });

  it("holds a picked connection until it knows which computer this is", () => {
    const providers = { remote: [signedIn] };
    expect(routes(providers, { pinned: "codex", thisComputer: undefined })).toEqual([]);
    // With no service on this computer, the chat's is the only one the pick can mean.
    expect(routes(providers, { pinned: "codex", thisComputer: null })).toEqual(["remote/codex"]);
    expect(routes(providers, { thisComputer: undefined })).toEqual(["remote/codex"]);
  });

  it("does not ask for a sign-in that is still being checked", () => {
    const checking: ServerProvider = {
      ...codex("codex", undefined),
      auth: { status: "unknown" },
      probePending: true,
    };
    expect(chatGptDictationUnavailableMessage([codex("off", undefined), checking], mSource)).toBe(
      "Couldn't confirm your ChatGPT sign-in yet. Try again in a moment.",
    );
  });

  const request = {
    requestId: "request",
    audioBase64: "clip",
    mimeType: "audio/wav",
    sampleRateHz: 24_000,
    durationMs: 1_000,
  } as const;
  const failure = (reason: ChatGptDictationError["reason"]) => {
    const error = new ChatGptDictationError({ reason });
    return new Error(error.message, { cause: error });
  };
  const switching = (attempts: Record<string, () => Promise<{ text: string }>>) => {
    const tried: string[] = [];
    const transcriber = makeSwitchingTranscriber(
      () =>
        [mac, remote].map((environmentId) => ({
          environmentId,
          instanceId: ProviderInstanceId.make("codex"),
        })),
      ({ environmentId }) => ({
        transcribe: async (sent) => {
          tried.push(`${environmentId}:${sent.audioBase64}`);
          return attempts[environmentId]!();
        },
      }),
      async () => "unavailable",
    );
    return { tried, transcriber };
  };

  it.each(["signed-out", "unavailable", "agent-unavailable"] as const)(
    "sends the same recording to the chat's computer after %s",
    async (reason) => {
      const { tried, transcriber } = switching({
        mac: () => Promise.reject(failure(reason)),
        remote: async () => ({ text: "from the lab" }),
      });
      await expect(transcriber.transcribe(request)).resolves.toEqual({ text: "from the lab" });
      expect(tried).toEqual(["mac:clip", "remote:clip"]);
    },
  );

  it("switches after losing the connection to this computer's service", async () => {
    const { tried, transcriber } = switching({
      mac: () => Promise.reject(new Error("not connected", { cause: { reason: "connection" } })),
      remote: async () => ({ text: "from the lab" }),
    });
    await expect(transcriber.transcribe(request)).resolves.toEqual({ text: "from the lab" });
    expect(tried).toEqual(["mac:clip", "remote:clip"]);
  });

  it.each([
    [
      "a client defect",
      new RpcClientError.RpcClientDefect({ message: "Unexpected reply", cause: "bad frame" }),
      [mac],
    ],
    ["a lost socket", new Socket.SocketReadError({ cause: "gone" }), [mac, remote]],
  ])("after %s, sends the recording only where it should go", async (_name, reason, computers) => {
    const tried: EnvironmentId[] = [];
    const instanceId = ProviderInstanceId.make("codex");
    const transcriber = makeSwitchingTranscriber(
      () => [mac, remote].map((environmentId) => ({ environmentId, instanceId })),
      ({ environmentId }) =>
        makeDictationTranscriber(
          async (target) => {
            tried.push(target.environmentId);
            return AsyncResult.failure(Cause.fail(new RpcClientError.RpcClientError({ reason })));
          },
          environmentId,
          { kind: "chatgpt", instanceId },
        ),
      async () => "unavailable",
    );
    await expect(transcriber.transcribe(request)).rejects.toThrow();
    expect(tried).toEqual(computers);
  });

  it("does not resend a recording after a failure it cannot name", async () => {
    const { tried, transcriber } = switching({
      mac: () => Promise.reject(new Error("This connection requires orchestration:operate.")),
    });
    await expect(transcriber.transcribe(request)).rejects.toThrow("requires");
    expect(tried).toEqual(["mac:clip"]);
  });

  it.each(["invalid-audio", "rate-limited", "update-required"] as const)(
    "does not resend a recording after %s",
    async (reason) => {
      const { tried, transcriber } = switching({ mac: () => Promise.reject(failure(reason)) });
      await expect(transcriber.transcribe(request)).rejects.toThrow(failure(reason).message);
      expect(tried).toEqual(["mac:clip"]);
    },
  );

  it("reports this computer's failure when both fail", async () => {
    const { transcriber } = switching({
      mac: () => Promise.reject(failure("signed-out")),
      remote: () => Promise.reject(failure("unavailable")),
    });
    await expect(transcriber.transcribe(request)).rejects.toThrow(failure("signed-out").message);
  });

  it("does not switch once the user cancels", async () => {
    const abort = new AbortController();
    const { tried, transcriber } = switching({
      mac: () => {
        abort.abort();
        return Promise.reject(new Error("cancelled"));
      },
    });
    await expect(transcriber.transcribe(request, abort.signal)).rejects.toThrow("cancelled");
    expect(tried).toEqual(["mac:clip"]);
  });

  it("switches when this computer does not answer in time, allowing longer for long clips", async () => {
    const limits: number[] = [];
    const late = new AbortController();
    using _timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return late.signal;
    });
    const transcriber = makeSwitchingTranscriber(
      () =>
        [mac, remote].map((environmentId) => ({
          environmentId,
          instanceId: ProviderInstanceId.make("codex"),
        })),
      ({ environmentId }) => ({
        transcribe: (_request, signal) =>
          environmentId === remote
            ? Promise.resolve({ text: "from the lab" })
            : new Promise((_resolve, reject) => {
                signal!.addEventListener("abort", () => reject(new Error("no answer")));
                late.abort();
              }),
      }),
      async () => "unavailable",
    );
    await expect(transcriber.transcribe({ ...request, durationMs: 60_000 })).resolves.toEqual({
      text: "from the lab",
    });
    // One limit: the last computer keeps the service's own.
    expect(limits).toEqual([20_000]);
  });
});

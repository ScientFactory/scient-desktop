import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { BUILT_IN_SKILL_RELEASES } from "../scient/skills/BuiltInSkillReleases.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("environment-1");
const requestedCapabilities = new Set(["preview", "sources:read", "sources:write"] as const);
const baseCapabilities = ["orchestration", "worktree", "pull-requests", "issues"] as const;
const issuedCapabilities = new Set([...baseCapabilities, ...requestedCapabilities]);
const makeFakeHttpServer = (hostname: string, port = 43123) =>
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe(hostname, port),
    serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
  });
const fakeHttpServer = makeFakeHttpServer("127.0.0.1");
const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(environmentId),
  getDescriptor: Effect.die("unused"),
});

// Without `now`, the registry reads the Effect Clock (TestClock in these tests).
const makeRegistry = (now: (() => number) | undefined, httpServer = fakeHttpServer) =>
  McpSessionRegistry.__testing
    .make({
      ...(now ? { now } : {}),
      livenessWindowMs: 100,
    })
    .pipe(
      Effect.provideService(HttpServer.HttpServer, httpServer),
      Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

it.effect("stores only a token hash, resolves the bearer token, and revokes by thread", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-1");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: requestedCapabilities,
    });
    expect(issued.config.endpoint).toBe("http://127.0.0.1:43123/mcp");
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect(token.length).toBeGreaterThan(20);
    expect(issued.config.capabilities).toEqual(issuedCapabilities);

    const resolved = yield* registry.resolve(token);
    expect(resolved?.thread.threadId).toBe(threadId);
    expect(resolved?.capabilities).toEqual(issuedCapabilities);

    // Provider awareness receives a separate snapshot; mutating it cannot
    // widen or narrow the authorization attached to the bearer token.
    (issued.config.capabilities as Set<string>).clear();
    expect((yield* registry.resolve(token))?.capabilities).toEqual(issuedCapabilities);

    yield* registry.revokeThread(threadId);
    expect(yield* registry.resolve(token)).toBeUndefined();

    timestamp += 2_000;
  }),
);

it.effect("adds only the base capabilities, and keeps a copy of the requested ones", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const requested = new Set(["sources:read"] as const);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-narrow-capabilities"),
      providerInstanceId: ProviderInstanceId.make("opencode"),
      capabilities: requested,
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    requested.clear();
    expect(issued.config.capabilities).toEqual(new Set([...baseCapabilities, "sources:read"]));
    expect((yield* registry.resolve(token))?.capabilities).toEqual(
      new Set([...baseCapabilities, "sources:read"]),
    );
  }),
);

it.effect("snapshots and returns an isolated exact skill scope", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const release = BUILT_IN_SKILL_RELEASES[0]!;
    const releaseKey = `${release.id}@${release.version}#${release.digest}`;
    const requestedReleases = new Map([[releaseKey, release]]);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-skill-scope"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["skills:read"]),
      skillScope: {
        catalog: { status: "complete", digest: `sha256:${"d".repeat(64)}` },
        releases: requestedReleases,
        skills: [
          {
            releaseKey,
            id: release.id,
            name: release.name,
            description: release.description,
            origin: release.origin,
            activationScope: "user",
            invocationPolicy: "automatic",
          },
        ],
      },
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    requestedReleases.clear();
    const first = yield* registry.resolve(token);
    expect(first?.skillScope).toEqual({
      catalog: { status: "complete", digest: `sha256:${"d".repeat(64)}` },
      releases: new Map([[releaseKey, release]]),
      skills: [
        {
          releaseKey,
          id: release.id,
          name: release.name,
          description: release.description,
          origin: release.origin,
          activationScope: "user",
          invocationPolicy: "automatic",
        },
      ],
    });
    if (!first?.skillScope) throw new Error("Expected the issued skill scope to resolve.");

    (first.skillScope.releases as Map<string, typeof release>).clear();
    expect((yield* registry.resolve(token))?.skillScope?.releases).toEqual(
      new Map([[releaseKey, release]]),
    );
  }),
);

it.effect("atomically replaces only the target thread's exact skill scope", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const release = BUILT_IN_SKILL_RELEASES[1]!;
    const releaseKey = `${release.id}@${release.version}#${release.digest}`;
    const threadId = ThreadId.make("thread-dynamic-skill-scope");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["skills:read"]),
      skillScope: { catalog: { status: "pending" }, releases: new Map(), skills: [] },
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect((yield* registry.resolve(token))?.skillScope?.catalog).toEqual({ status: "pending" });
    const replacement = {
      catalog: { status: "complete" as const, digest: `sha256:${"e".repeat(64)}` },
      releases: new Map([[releaseKey, release]]),
      skills: [
        {
          releaseKey,
          id: release.id,
          name: release.name,
          description: release.description,
          origin: release.origin,
          activationScope: "user" as const,
          invocationPolicy: "automatic" as const,
        },
      ],
    };

    yield* registry.replaceSkillScope(threadId, replacement);
    replacement.releases.clear();
    replacement.skills[0]!.name = "mutated";

    expect((yield* registry.resolve(token))?.skillScope).toEqual({
      catalog: { status: "complete", digest: `sha256:${"e".repeat(64)}` },
      releases: new Map([[releaseKey, release]]),
      skills: [
        {
          releaseKey,
          id: release.id,
          name: release.name,
          description: release.description,
          origin: release.origin,
          activationScope: "user",
          invocationPolicy: "automatic",
        },
      ],
    });
  }),
);

it.effect("always grants pull-requests and gates browser and device access independently", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const withPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const withoutPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-no-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    const withDevice = yield* registry.issue({
      threadId: ThreadId.make("thread-device"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    const capabilitiesOf = (issued: typeof withPreview) =>
      registry
        .resolve(issued.config.authorizationHeader.replace(/^Bearer\s+/, ""))
        .pipe(Effect.map((scope) => [...(scope?.capabilities ?? [])].sort()));

    expect(yield* capabilitiesOf(withPreview)).toEqual([
      "issues",
      "orchestration",
      "preview",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withoutPreview)).toEqual([
      "issues",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withDevice)).toEqual([
      "device",
      "issues",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
  }),
);

// regression: #3114 use bound host for MCP endpoint
it.effect("builds MCP endpoints from the bound server host", () =>
  Effect.gen(function* () {
    const cases = [
      ["100.64.0.40", "http://100.64.0.40:43123/mcp"],
      ["0.0.0.0", "http://127.0.0.1:43123/mcp"],
      ["::", "http://127.0.0.1:43123/mcp"],
      ["::1", "http://[::1]:43123/mcp"],
      ["127.0.0.1", "http://127.0.0.1:43123/mcp"],
    ] as const;

    for (const [hostname, expectedEndpoint] of cases) {
      const registry = yield* makeRegistry(() => 1_000, makeFakeHttpServer(hostname));
      const issued = yield* registry.issue({
        threadId: ThreadId.make(`thread-${hostname}`),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: requestedCapabilities,
      });
      expect(issued.config.endpoint).toBe(expectedEndpoint);
    }
  }),
);

// SCIENT-FORK:START — Scient Extensions connectors.
it.effect("binds the delivered connector set and derives proxy URLs from the bound host", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000, makeFakeHttpServer("::1"));
    const connectors = [
      { connectorId: "con_linear0001", serverName: "linear", displayName: "Linear" },
      { connectorId: "con_notion0001", serverName: "notion", displayName: "Notion" },
    ];
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-connectors"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: requestedCapabilities,
      connectors,
    });
    expect(issued.config.connectors).toEqual([
      { ...connectors[0], url: "http://[::1]:43123/mcp/connectors/con_linear0001" },
      { ...connectors[1], url: "http://[::1]:43123/mcp/connectors/con_notion0001" },
    ]);
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    // Neither the request nor the provider-facing copy can widen the bound set.
    connectors.push({ connectorId: "con_widened01", serverName: "widened", displayName: "W" });
    const resolved = yield* registry.resolve(token);
    const boundIds = resolved?.connectorIds;
    expect(boundIds).toEqual(new Set(["con_linear0001", "con_notion0001"]));
    (boundIds as Set<string>).add("con_widened01");
    expect((yield* registry.resolve(token))?.connectorIds).toEqual(
      new Set(["con_linear0001", "con_notion0001"]),
    );

    const withoutConnectors = yield* registry.issue({
      threadId: ThreadId.make("thread-no-connectors"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: requestedCapabilities,
    });
    expect(withoutConnectors.config.connectors).toEqual([]);
    expect(
      (yield* registry.resolve(
        withoutConnectors.config.authorizationHeader.replace(/^Bearer\s+/, ""),
      ))?.connectorIds,
    ).toEqual(new Set());
  }),
);

it("places connector proxy URLs beside the MCP endpoint and escapes the id", () => {
  expect(McpSessionRegistry.connectorProxyUrl("http://127.0.0.1:43123/mcp", "con_a/b?c")).toBe(
    "http://127.0.0.1:43123/mcp/connectors/con_a%2Fb%3Fc",
  );
});
// SCIENT-FORK:END

it.effect("expires credentials once their session stops showing signs of life", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-2"),
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: requestedCapabilities,
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
    // Once a request found it expired, clocks moving back don't bring it back; a provider turn does.
    timestamp = 1_000;
    expect(yield* registry.resolve(token)).toBeUndefined();
    yield* registry.touch(ThreadId.make("thread-2"));
    expect((yield* registry.resolve(token))?.thread.threadId).toBe("thread-2");
  }),
);

it.effect("a backward wall clock step neither extends nor revives credentials", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(undefined);
    const issueToken = (threadId: string) =>
      registry
        .issue({
          threadId: ThreadId.make(threadId),
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview"]),
        })
        .pipe(Effect.map((issued) => issued.config.authorizationHeader.replace(/^Bearer\s+/, "")));

    yield* TestClock.setTime(10_000);
    const extended = yield* issueToken("thread-extended");
    // setTime backwards moves wall time only; adjust moves both clocks.
    yield* TestClock.setTime(1_000);
    yield* TestClock.adjust(101);
    expect(yield* registry.resolve(extended)).toBeUndefined();

    const revived = yield* issueToken("thread-revived");
    yield* TestClock.adjust(101);
    expect(yield* registry.resolve(revived)).toBeUndefined();
    const active = yield* issueToken("thread-active");
    yield* TestClock.setTime(0);
    expect(yield* registry.resolve(revived)).toBeUndefined();
    expect((yield* registry.resolve(active))?.thread.threadId).toBe("thread-active");
  }),
);

it.effect("keeps a credential alive across turns that never touch an MCP tool", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-3");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: requestedCapabilities,
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    for (let turn = 0; turn < 10; turn += 1) {
      timestamp += 99;
      yield* registry.touch(threadId);
    }

    expect((yield* registry.resolve(token))?.thread.threadId).toBe(threadId);
  }),
);

it.effect("does not keep credentials of other threads alive", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-4"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: requestedCapabilities,
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    timestamp += 99;
    yield* registry.touch(ThreadId.make("thread-unrelated"));
    timestamp += 2;

    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect("only a trusted touch restores an expired token with its original scope", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-idle");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const scope = yield* registry.resolve(token);
    expect(scope).toBeDefined();

    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
    const otherThreadId = ThreadId.make("thread-active");
    const other = yield* registry.issue({
      threadId: otherThreadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    yield* registry.touch(otherThreadId);
    expect(
      (yield* registry.resolve(other.config.authorizationHeader.replace(/^Bearer\s+/, "")))?.thread
        .threadId,
    ).toBe(otherThreadId);
    expect(yield* registry.resolve("unknown-token")).toBeUndefined();
    expect(yield* registry.resolve(token)).toBeUndefined();

    yield* registry.touch(threadId);
    expect(yield* registry.resolve(token)).toEqual(scope);
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect.each(["provider-session", "thread", "all"] as const)(
  "never restores an expired token after %s revocation",
  (revocation) =>
    Effect.gen(function* () {
      let timestamp = 1_000;
      const registry = yield* makeRegistry(() => timestamp);
      const threadId = ThreadId.make("thread-revoked");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

      timestamp += 101;
      yield* {
        "provider-session": registry.revokeProviderSession(issued.config.providerSessionId),
        thread: registry.revokeThread(threadId),
        all: registry.revokeAll,
      }[revocation];
      yield* registry.touch(threadId);
      expect(yield* registry.resolve(token)).toBeUndefined();
    }),
);

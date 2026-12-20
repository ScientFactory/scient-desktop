import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { BUILT_IN_SKILL_RELEASES } from "../scient/skills/BuiltInSkillReleases.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { __testing } from "./McpSessionRegistry.ts";

const requestedCapabilities = new Set(["preview", "sources:read", "sources:write"] as const);
const baseCapabilities = ["orchestration", "worktree", "pull-requests", "issues"] as const;
const makeFakeHttpServer = (hostname: string, port = 43123) =>
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe(hostname, port),
    serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
  });
const makeRegistry = (now: () => number, httpServer = makeFakeHttpServer("127.0.0.1")) =>
  __testing.make({ now, livenessWindowMs: 100 }).pipe(
    Effect.provideService(HttpServer.HttpServer, httpServer),
    Effect.provideService(
      ServerEnvironment,
      ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

it.effect(
  "releases session cache owners on expiry, exact, thread and global revocation; observers are scoped",
  () =>
    Effect.gen(function* () {
      let now = 1000;
      const registry = yield* __testing.make({ now: () => now, livenessWindowMs: 100 }).pipe(
        Effect.provideService(
          HttpServer.HttpServer,
          HttpServer.HttpServer.of({
            address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
            serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
          }),
        ),
        Effect.provideService(
          ServerEnvironment,
          ServerEnvironment.of({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("synthetic")),
            getDescriptor: Effect.die("unused"),
          }),
        ),
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const revoked: string[] = [];
      const reasons: string[] = [];
      yield* registry.onRevoke!((id, reason) =>
        Effect.sync(() => {
          revoked.push(id);
          reasons.push(reason);
        }),
      );
      const threadId = ThreadId.make("synthetic-thread");
      const input = {
        threadId,
        providerInstanceId: ProviderInstanceId.make("synthetic-agent"),
        capabilities: new Set<never>(),
      };
      const expiring = yield* registry.issue(input);
      now += 101;
      expect(yield* registry.resolve(expiring.config.authorizationHeader.slice(7))).toBeUndefined();
      expect(revoked).toEqual([expiring.config.providerSessionId]);
      expect(reasons).toEqual(["expired"]);
      const exact = yield* registry.issue(input);
      yield* registry.revokeProviderSession(exact.config.providerSessionId);
      const byThread = yield* registry.issue(input);
      yield* registry.revokeThread(threadId);
      const all = yield* registry.issue(input);
      yield* registry.revokeAll;
      expect(new Set(revoked)).toEqual(
        new Set([expiring, exact, byThread, all].map((value) => value.config.providerSessionId)),
      );
      expect(reasons.slice(1).every((reason) => reason === "revoked")).toBe(true);
      let scoped = 0;
      yield* Effect.scoped(
        registry.onRevoke!(() =>
          Effect.sync(() => {
            scoped++;
          }),
        ),
      );
      yield* registry.issue(input);
      yield* registry.revokeAll;
      expect(scoped).toBe(0);
    }),
);

// An issued credential keeps its own copy of every grant it was issued with.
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
    // Provider awareness gets its own copy; changing it cannot change the bearer's grants.
    (issued.config.capabilities as Set<string>).clear();
    const first = yield* registry.resolve(token);
    expect(first?.capabilities).toEqual(new Set([...baseCapabilities, "sources:read"]));
    (first!.capabilities as Set<string>).clear();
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

// Scient Extensions connectors.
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

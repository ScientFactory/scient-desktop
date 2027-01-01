import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { assert, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as ServerSettingsService from "../serverSettings.ts";
import { ProjectId } from "@t3tools/contracts/baseSchemas";

import * as ProjectService from "../project/ProjectService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import { isSshRemoteUrl } from "@t3tools/shared/sourceControl";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";
import * as PullRequestService from "./PullRequestService.ts";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";

function project(input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repository?: string;
  readonly provider?: string;
  readonly host?: string;
  readonly remoteUrl?: string;
}): OrchestrationProjectShell {
  const host = input.host ?? (input.provider === "gitlab" ? "gitlab.com" : "github.com");
  return {
    id: input.id as ProjectId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    ...(input.repository
      ? {
          repositoryIdentity: {
            canonicalKey: `${host}/${input.repository}`,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: input.remoteUrl ?? `https://${host}/${input.repository}.git`,
            },
            provider: SourceControlProviderKind.make(input.provider ?? "github"),
            displayName: input.repository,
          },
        }
      : {}),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

const requestFailed = new PullRequestProviderError({
  provider: SourceControlProviderKind.make("github"),
  operation: "listChangeRequests",
  reason: "failed",
  detail: "HTTP 404",
});

/** A host whose SSH remotes name an alias, so discovery says which server serves them. */
const sshAliasHost = {
  resolveRemoteWebHost: ({ cwd, context, resolveContext }) =>
    isSshRemoteUrl(context.remoteUrl)
      ? resolveContext({
          cwd,
          context: {
            ...context,
            provider: { kind: SourceControlProviderKind.make("unknown"), name: "", baseUrl: "" },
          },
        }).pipe(
          Effect.map((resolved) =>
            resolved === null || resolved.provider.kind === "unknown"
              ? null
              : new URL(resolved.provider.baseUrl).host,
          ),
        )
      : Effect.succeed(null),
} as SourceControlProvider["Service"];

function makeService(input: {
  readonly settings?: ServerSettings;
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly providers: ReadonlyArray<PullRequestProviderApi>;
  readonly resolveHandle?: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]["resolveHandle"];
  readonly resolveRepositoryIdentity?: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"]["resolve"];
  readonly onProjectRead?: () => void;
  readonly onListShells?: () => void;
  readonly topologyRevision?: () => number;
  readonly onReadCacheInvalidate?: (scope: string) => Effect.Effect<void>;
}) {
  // Build in the test scope; per-call Effect.provide would close the marks database on service acquisition.
  return Effect.flatMap(
    Layer.build(
      Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(ServerSettingsService.ServerSettingsService)({
          getSettings: Effect.succeed(input.settings ?? DEFAULT_SERVER_SETTINGS),
          // Settings stay fixed in these tests, so the account-change listener sees no changes.
          subscribeChanges: Effect.succeed(Stream.empty),
        }),
        Layer.succeed(
          PullRequestProviderRegistry.PullRequestProviderRegistry,
          PullRequestProviderRegistry.fromProviders(input.providers),
        ),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => Effect.undefined,
          resolveHandle:
            input.resolveHandle ?? (() => Effect.die("Unexpected provider refinement")),
          get: (kind) =>
            Effect.succeed(
              kind === "forgejo" ? sshAliasHost : ({} as SourceControlProvider["Service"]),
            ),
        }),
        Layer.mock(ProjectService.ProjectService)({
          listShells: (options) =>
            Effect.sync(() => {
              input.onProjectRead?.();
              input.onListShells?.();
              return input.projects.filter(
                (project) => options?.projectIds?.includes(project.id) ?? true,
              );
            }),
          getShell: (projectId) =>
            Effect.sync(() => {
              input.onProjectRead?.();
              return Option.fromNullishOr(input.projects.find((p) => p.id === projectId));
            }),
          topologyRevision: Effect.sync(() => input.topologyRevision?.() ?? 0),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
          resolve: input.resolveRepositoryIdentity ?? (() => Effect.succeed(null)),
        }),
        SourceControlRateLimit.layer,
        PullRequestFilesViewed.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        Layer.effect(
          PullRequestReadCache.PullRequestReadCache,
          PullRequestReadCache.make.pipe(
            Effect.map((cache) =>
              input.onReadCacheInvalidate === undefined
                ? cache
                : {
                    ...cache,
                    invalidate: (scope) =>
                      input.onReadCacheInvalidate!(scope).pipe(
                        Effect.andThen(cache.invalidate(scope)),
                      ),
                  },
            ),
          ),
        ).pipe(
          Layer.provide(KeyValueStore.layerMemory),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
    (context) =>
      Layer.build(PullRequestService.layer).pipe(
        Effect.map((built) => Context.get(built, PullRequestService.PullRequestService)),
        Effect.provideContext(context),
      ),
  );
}

// regression: 087611cf4b3 a failed repository's private error detail never reaches filter options.
it.effect("keeps healthy author options and marks a failed repository as incomplete", () =>
  Effect.gen(function* () {
    const provider = SourceControlProviderKind.make("github");
    const authFailure = new PullRequestProviderError({
      provider,
      operation: "searchRepositoryAuthors",
      reason: "unauthenticated",
      detail: "Private authentication detail",
    });
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "healthy", workspaceRoot: "/a", repository: "acme/healthy" }),
        project({ id: "p2", title: "broken", workspaceRoot: "/b", repository: "acme/broken" }),
      ],
      providers: [
        fakePullRequestProvider(provider, {
          searchRepositoryAuthors: ({ repository }) =>
            repository === "acme/broken"
              ? Effect.fail(authFailure)
              : Effect.succeed({
                  items: [{ login: "theo", name: "Theo", avatarUrl: null }],
                  truncated: false,
                }),
        }),
      ],
    });

    const result = yield* service.filterOptions({ kind: "authors", query: "theo" });

    assert.deepStrictEqual(
      result.authors.map((author) => author.login),
      ["theo"],
    );
    assert.strictEqual(result.truncated, false);
    const partialFailure = result.partialFailure;
    assert.ok(partialFailure);
    assert.strictEqual(partialFailure.includes("Private authentication detail"), false);
  }),
);
it.effect.each(["labels", "authors"] as const)(
  "prefers unusable-host guidance when every %s option search fails",
  (kind) =>
    Effect.gen(function* () {
      const provider = SourceControlProviderKind.make("github");
      const authFailure = new PullRequestProviderError({
        provider,
        operation: kind === "labels" ? "listRepositoryLabels" : "searchRepositoryAuthors",
        reason: "unauthenticated",
        detail: "Private authentication detail",
      });
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "broken", workspaceRoot: "/a", repository: "acme/broken" }),
          project({
            id: "p2",
            title: "unavailable",
            workspaceRoot: "/b",
            repository: "acme/unavailable",
          }),
        ],
        providers: [
          fakePullRequestProvider(provider, {
            listRepositoryLabels: ({ repository }) =>
              Effect.fail(repository === "acme/broken" ? requestFailed : authFailure),
            searchRepositoryAuthors: ({ repository }) =>
              Effect.fail(repository === "acme/broken" ? requestFailed : authFailure),
          }),
        ],
      });

      const error = yield* Effect.flip(service.filterOptions({ kind }));

      expect(error).toMatchObject({
        _tag: "PullRequestUnavailableError",
        reason: "cli-unauthenticated",
      });
      expect(error.message).not.toContain("Private authentication detail");
    }),
);

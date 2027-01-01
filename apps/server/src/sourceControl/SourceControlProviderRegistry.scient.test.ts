import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type {
  SourceControlCliDiscoverySpec,
  SourceControlProviderDiscoverySpec,
} from "@t3tools/source-control-core/server/discovery";
import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { fakeSourceControlProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";

import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import type * as VcsDriver from "../vcs/VcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
const kind = SourceControlProviderKind.make;

const linkSubject = (host: string) => () =>
  Effect.succeed({ title: `${host} subject`, body: null });

/** Only GitHub and GitLab read linked subjects, as in production. */
const PROVIDERS = [
  fakeSourceControlProvider("github", { resolveLink: linkSubject("github") }),
  fakeSourceControlProvider("gitlab", { resolveLink: linkSubject("gitlab") }),
  fakeSourceControlProvider("forgejo"),
  fakeSourceControlProvider("bitbucket"),
  fakeSourceControlProvider("azure-devops"),
];

/** A host CLI that claims every server it is signed in to, as `glab` does. */
const claimingCli = (claims: string): SourceControlCliDiscoverySpec => ({
  type: "cli",
  kind: kind(claims),
  label: claims,
  installHint: `Install ${claims}.`,
  executable: `${claims}-cli`,
  versionArgs: ["--version"],
  authArgs: ["auth", "status"],
  remoteRefinementArgs: ({ provider }) => ["auth", "status", "--hostname", provider.name],
  parseAuth: () => ({
    status: "unknown",
    account: Option.none(),
    host: Option.none(),
    detail: Option.none(),
  }),
  refineUnknownRemote: ({ context, auth }) =>
    auth.stdout.includes(`Logged in to ${context.provider.name}`)
      ? { kind: kind(claims), name: `${claims} Self-Hosted`, baseUrl: context.provider.baseUrl }
      : null,
});

const onPath = (command: string) => `/usr/bin/${command}`;

function makeRegistry(input: {
  readonly remotes: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
  readonly discovery?: ReadonlyArray<SourceControlProviderDiscoverySpec>;
  readonly run?: SourceControlHost.SourceControlHost["Service"]["process"]["run"];
  readonly settings?: Partial<ServerSettings.ServerSettingsService["Service"]>;
}) {
  const driver = {
    listRemotes: () =>
      Effect.succeed({
        remotes: input.remotes.map((remote) => ({
          ...remote,
          pushUrl: Option.none(),
          isPrimary: remote.name === "origin",
        })),
        freshness: {
          source: "live-local" as const,
          observedAt: TEST_EPOCH,
          expiresAt: Option.none(),
        },
      }),
  } satisfies Partial<VcsDriver.VcsDriver["Service"]>;

  const discovery = input.discovery ?? [claimingCli("gitlab")];
  return SourceControlProviderRegistry.makeWithProviders(
    PROVIDERS.map((provider) => ({
      kind: provider.kind,
      provider,
      discovery: discovery.find((spec) => spec.kind === provider.kind) ?? {
        type: "api",
        kind: provider.kind,
        label: provider.kind,
        installHint: "unused",
        probeAuth: Effect.succeed({
          status: "unknown",
          account: Option.none(),
          host: Option.none(),
          detail: Option.none(),
        }),
      },
    })),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
          resolve: () =>
            Effect.succeed({
              kind: "git",
              repository: {
                kind: "git",
                rootPath: "/repo",
                metadataPath: null,
                freshness: {
                  source: "live-local" as const,
                  observedAt: TEST_EPOCH,
                  expiresAt: Option.none(),
                },
              },
              driver: driver as unknown as VcsDriver.VcsDriver["Service"],
            }),
        }),
        TestSourceControlHost.layer({
          process: {
            run: input.run ?? (() => Effect.succeed(TestSourceControlHost.processOutput(""))),
          },
        }),
        input.settings
          ? Layer.mock(ServerSettings.ServerSettingsService)(input.settings)
          : ServerSettings.ServerSettingsService.layerTest(),
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3-source-control-registry-test-",
        }).pipe(Layer.provide(NodeServices.layer)),
      ),
    ),
  );
}

const resolveUnknown = (
  registry: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
  repository: string,
) =>
  registry.resolveHandle({
    cwd: `/${repository}`,
    context: {
      provider: {
        kind: kind("unknown"),
        name: "git.example.internal",
        baseUrl: "https://git.example.internal",
      },
      remoteName: "origin",
      remoteUrl: `git@Git.Example.Internal:team/${repository}.git`,
    },
  });

it.effect("keeps a newer single-forge observation over a slower aggregate discovery", () =>
  Effect.gen(function* () {
    let signedIn = true;
    const aggregateAskedGitlab = yield* Deferred.make<void>();
    const forgejoAnswers = yield* Deferred.make<void>();
    const registry = yield* makeRegistry({
      remotes: [],
      discovery: [
        {
          ...claimingCli("gitlab"),
          parseAuth: ({ stdout }) => ({
            status: stdout.includes("Logged in") ? "authenticated" : "unauthenticated",
            account: Option.none(),
            host: Option.none(),
            detail: Option.none(),
          }),
        },
        claimingCli("forgejo"),
      ],
      run: ({ command, args }) => {
        const output = TestSourceControlHost.processOutput(
          signedIn && command === "gitlab-cli"
            ? "  ✓ Logged in to git.example.internal as user\n"
            : "",
        );
        if (command === "forgejo-cli" && args.includes("--version")) {
          return Deferred.await(forgejoAnswers).pipe(Effect.as(output));
        }
        if (command === "gitlab-cli" && !args.includes("--version")) {
          return Deferred.succeed(aggregateAskedGitlab, undefined).pipe(Effect.as(output));
        }
        return Effect.succeed(output);
      },
    });
    // The aggregate sees gitlab signed in, then waits on forgejo.
    const aggregate = yield* registry.discover.pipe(Effect.forkChild);
    yield* Deferred.await(aggregateAskedGitlab);

    signedIn = false;
    yield* registry.discoverProvider(kind("gitlab"));
    yield* Deferred.succeed(forgejoAnswers, undefined);
    yield* Fiber.join(aggregate);
    assert.strictEqual((yield* resolveUnknown(registry, "a")).provider.kind, "unknown");

    signedIn = true;
    yield* registry.discoverProvider(kind("gitlab"));
    assert.strictEqual((yield* resolveUnknown(registry, "b")).provider.kind, "gitlab");
  }).pipe(Effect.provideService(SpawnExecutableResolution, onPath)),
);

it.effect("re-asks unknown remotes cached before a forge's first discovery", () =>
  Effect.gen(function* () {
    let signedIn = false;
    const registry = yield* makeRegistry({
      remotes: [],
      run: () =>
        Effect.succeed(
          TestSourceControlHost.processOutput(
            signedIn ? "  ✓ Logged in to git.example.internal as user\n" : "",
          ),
        ),
    });
    assert.strictEqual((yield* resolveUnknown(registry, "a")).provider.kind, "unknown");

    signedIn = true;
    yield* registry.discoverProvider(kind("gitlab"));
    assert.strictEqual((yield* resolveUnknown(registry, "b")).provider.kind, "gitlab");
  }).pipe(Effect.provideService(SpawnExecutableResolution, onPath)),
);

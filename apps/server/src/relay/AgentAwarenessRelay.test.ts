import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ClientActivityLease } from "@t3tools/contracts/background";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RpcClientId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  RelayAgentActivityPublishProofPayload,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import {
  RELAY_ACTIVITY_PUBLISH_TYP,
  RelayJwtError,
  verifyRelayJwt,
} from "@t3tools/shared/relayJwt";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import {
  isAgentActivityPublishingEnabledValue,
  AGENT_ACTIVITY_PENDING_REMOVALS_SECRET,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
// SCIENT-FORK:START — Scient Accounts: what Accounts says waits for the person.
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
// SCIENT-FORK:END
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";

const THREAD_ID = ThreadId.make("relay-thread");
const SECOND_THREAD_ID = ThreadId.make("relay-thread-2");
const PROJECT_ID = ProjectId.make("relay-project");
const NOW = "2026-09-04T12:00:00.000Z";
const ENVIRONMENT_ID = EnvironmentId.make("relay-environment");
const RELAY_URL = "https://relay.example.test";

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const CHILD_THREAD_ID = ThreadId.make("relay-child-thread");

function waitingChild(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return shell({
    id: CHILD_THREAD_ID,
    title: "Child",
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: THREAD_ID,
      relationshipToParent: "subagent",
    },
    createdBy: "agent",
    creationSource: "mcp",
    activityRunStatus: "running",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("child-request"),
      kind: "command",
      createdAt: DateTime.makeUnsafe(NOW),
    },
    ...overrides,
  });
}

const PublishPayload = Schema.Struct({
  state: Schema.NullOr(RelayAgentActivityState),
  proof: Schema.String,
});
const decodePublishPayload = Schema.decodeUnknownSync(Schema.fromJsonString(PublishPayload));
const EnvironmentKeyPairJson = Schema.fromJsonString(
  Schema.Struct({ privateKey: Schema.String, publicKey: Schema.String }),
);
const decodeEnvironmentKeyPair = Schema.decodeUnknownOption(EnvironmentKeyPairJson);
const unused = () => Effect.die("Unexpected test dependency call");

describe("startup agent activity", () => {
  it("publishes active work and only terminal runs completed after startup", () => {
    const startedAt = DateTime.toEpochMillis(DateTime.makeUnsafe(NOW));
    const oldCompleted = ThreadId.make("old-completed");
    const newCompleted = ThreadId.make("new-completed");
    const oldFailed = ThreadId.make("old-failed");
    const newFailed = ThreadId.make("new-failed");
    const ids = AgentAwarenessRelay.resolveAgentAwarenessRelayActiveThreadIds({
      environmentId: EnvironmentId.make("relay-env"),
      startedAt,
      projects: [{ id: PROJECT_ID, title: "Project" }],
      threads: [
        shell(),
        shell({
          id: oldCompleted,
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T11:59:00.000Z"),
        }),
        shell({
          id: newCompleted,
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:00:01.000Z"),
        }),
        shell({
          id: oldFailed,
          status: "failed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T11:59:00.000Z"),
        }),
        shell({
          id: newFailed,
          status: "failed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:00:01.000Z"),
        }),
        shell({ id: ThreadId.make("idle"), status: "idle" }),
        shell({ id: ThreadId.make("missing-project"), projectId: ProjectId.make("missing") }),
      ],
    });
    assert.deepStrictEqual(ids, [THREAD_ID, newCompleted, newFailed]);
  });
});

const makeTestRelay = Effect.fnUntraced(function* (
  options: {
    // SCIENT-FORK:START — Scient Accounts: a relay answer can be held, as a slow relay holds it.
    readonly respond?: (
      attempt: number,
      state: RelayAgentActivityState | null,
    ) => Response | Promise<Response> | undefined;
    // SCIENT-FORK:END
    readonly failSecretRead?: (name: string) => boolean;
    readonly linked?: boolean;
    readonly readShell?: (threadId: ThreadId) => Effect.Effect<OrchestrationV2ThreadShell | null>;
    /** Serves the project from this source instead of the default project. */
    readonly readProject?: (projectId: ProjectId) => Option.Option<Project>;
    readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent>;
    readonly catchUpThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
    // SCIENT-FORK:START — Scient Accounts: what Accounts says waits for the person.
    readonly accounts?: AccountsService["Service"];
    /** Runs after a secret's value is read and before it is returned, as a slow store does. */
    readonly beforeSecretReturns?: (name: string) => Effect.Effect<void>;
    // SCIENT-FORK:END
    readonly secretValues?: Map<string, Uint8Array>;
    readonly sharedSecrets?: ServerSecretStore.ServerSecretStore["Service"];
    readonly leases?: Ref.Ref<ReadonlyArray<ClientActivityLease>>;
    readonly holdPhoneAlerts?: boolean;
  } = {},
) {
  const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const values =
    options.secretValues ??
    new Map<string, Uint8Array>(
      options.linked === false
        ? []
        : [
            [PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true")],
            [RELAY_URL_SECRET, new TextEncoder().encode("https://relay.example.test")],
            [RELAY_ISSUER_SECRET, new TextEncoder().encode("https://relay.example.test")],
            [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-1")],
          ],
    );
  const secretReads: string[] = [];
  const sharedSecrets = options.sharedSecrets;
  const secrets =
    sharedSecrets === undefined
      ? ServerSecretStore.ServerSecretStore.of({
          get: (name) =>
            Effect.suspend(() => {
              secretReads.push(name);
              if (options.failSecretRead?.(name)) {
                return Effect.fail(
                  new ServerSecretStore.SecretStoreReadError({
                    resource: name,
                    cause: "temporary read failure",
                  }),
                );
              }
              // SCIENT-FORK:START — Scient Accounts: a read can return its value after a relink.
              const value = Option.fromUndefinedOr(values.get(name));
              return (options.beforeSecretReturns?.(name) ?? Effect.void).pipe(Effect.as(value));
              // SCIENT-FORK:END
            }),
          create: (name, value) => Effect.sync(() => void values.set(name, value)),
          set: (name, value) => Effect.sync(() => void values.set(name, value)),
          remove: (name) => Effect.sync(() => void values.delete(name)),
          getOrCreateRandom: unused,
        })
      : ServerSecretStore.ServerSecretStore.of({
          ...sharedSecrets,
          get: (name) =>
            Effect.sync(() => {
              secretReads.push(name);
            }).pipe(Effect.andThen(sharedSecrets.get(name))),
        });
  const currentShell = yield* Ref.make<OrchestrationV2ThreadShell | null>(shell());
  const shellReads: ThreadId[] = [];
  const catchUp = { activitySnapshotReads: 0 };
  const threads: AgentAwarenessRelay.AgentAwarenessSource["threads"] = {
    getAgentAwarenessSnapshot: (threadId) =>
      threadId === undefined
        ? Effect.sync(() => {
            catchUp.activitySnapshotReads += 1;
            return { threads: options.catchUpThreads ?? [] };
          })
        : Effect.sync(() => shellReads.push(threadId)).pipe(
            Effect.andThen(options.readShell?.(threadId) ?? Ref.get(currentShell)),
            Effect.map((thread) => ({ threads: thread === null ? [] : [thread] })),
          ),
    streamReactorEvents: () => options.domainEvents ?? Stream.empty,
  };
  const publications: Array<{
    readonly url: string;
    readonly authorization: string | null;
    readonly state: RelayAgentActivityState | null;
    readonly proof: string;
  }> = [];
  const fetch: typeof globalThis.fetch = Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const body = init?.body;
      if (typeof body !== "string" && !(body instanceof Uint8Array)) {
        return Promise.reject(new Error("Expected a serialized activity publish payload"));
      }
      const payload = decodePublishPayload(
        typeof body === "string" ? body : new TextDecoder().decode(body),
      );
      publications.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        state: payload.state,
        proof: payload.proof,
      });
      try {
        return Promise.resolve(
          options.respond?.(publications.length, payload.state) ??
            Response.json({ ok: true, deliveries: [] }),
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    { preconnect: () => {} },
  );
  const currentProject = yield* Ref.make<Project>({
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace",
    defaultModelSelection: null,
    scripts: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  });
  const projects: AgentAwarenessRelay.AgentAwarenessSource["projects"] = {
    snapshot: Ref.get(currentProject).pipe(
      Effect.map((project) => ({ projects: [project], updatedAt: NOW })),
    ),
    getById: (projectId) =>
      options.readProject === undefined
        ? Ref.get(currentProject).pipe(Effect.asSome)
        : Effect.succeed(options.readProject(projectId)),
  };
  const relay = yield* AgentAwarenessRelay.makeWithSource({
    threads,
    projects,
    clientLeases: options.leases === undefined ? Effect.succeed([]) : Ref.get(options.leases),
    holdPhoneAlerts: Effect.succeed(options.holdPhoneAlerts ?? true),
  }).pipe(
    Effect.provide(EnvironmentKeys.layer),
    Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
    Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
    }),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provide(layerPlatform),
    // SCIENT-FORK:START — Scient Accounts: what Accounts says waits for the person.
    (effect) =>
      options.accounts === undefined
        ? effect
        : Effect.provideService(effect, AccountsService, options.accounts),
    // SCIENT-FORK:END
  );
  // The relay generates and persists its own signing key pair; read it back so a
  // test can verify the proof it attaches to a publish.
  const keyPairBytes = yield* secrets
    .get("cloud-link-ed25519-key-pair")
    .pipe(Effect.map((bytes) => Option.map(bytes, (value) => new TextDecoder().decode(value))));
  const keyPair = yield* Option.match(Option.flatMap(keyPairBytes, decodeEnvironmentKeyPair), {
    onNone: () => Effect.die("The relay did not persist an environment signing key pair"),
    onSome: Effect.succeed,
  });
  return {
    relay,
    secrets,
    secretValues: values,
    secretReads,
    currentShell,
    currentProject,
    shellReads,
    publications,
    catchUp,
    keyPair,
  };
});

describe("AgentAwarenessRelay", () => {
  it("requires an explicit opt-in before publishing agent activity", () => {
    assert.isFalse(isAgentActivityPublishingEnabledValue(null));
    assert.isFalse(isAgentActivityPublishingEnabledValue("false"));
    assert.isFalse(isAgentActivityPublishingEnabledValue("TRUE"));
    assert.isTrue(isAgentActivityPublishingEnabledValue("true"));
  });

  it.effect("signs the publish proof over the published state and rejects tampering", () =>
    Effect.gen(function* () {
      const { relay, keyPair, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      const proof = publications[0]?.proof;
      assert.isDefined(proof);
      const verify = (token: string) =>
        verifyRelayJwt(RelayAgentActivityPublishProofPayload, {
          publicKey: keyPair.publicKey,
          token,
          typ: RELAY_ACTIVITY_PUBLISH_TYP,
          issuer: `t3-env:${ENVIRONMENT_ID}`,
          audience: RELAY_URL,
        }).pipe(Effect.provide(NodeCrypto.layerSignature));

      const payload = yield* verify(proof!);
      assert.deepEqual(payload.environmentId, ENVIRONMENT_ID);
      assert.deepEqual(payload.threadId, THREAD_ID);
      assert.deepEqual(payload.state, publications[0]?.state);

      const [header, body, signature = ""] = proof!.split(".");
      const corrupted = `${signature.startsWith("a") ? "b" : "a"}${signature.slice(1)}`;
      const rejection = yield* verify(`${header}.${body}.${corrupted}`).pipe(Effect.flip);
      assert.instanceOf(rejection, RelayJwtError);
    }),
  );

  it.effect.each(["command", "user_input"] as const)(
    "publishes a second top-level %s wait that replaces the first",
    (kind) =>
      Effect.gen(function* () {
        const { relay, currentShell, publications } = yield* makeTestRelay();
        const waitOn = (id: string, at: string) => {
          const time = DateTime.makeUnsafe(at);
          return Ref.set(
            currentShell,
            shell({
              updatedAt: time,
              pendingRuntimeRequest: { id: RuntimeRequestId.make(id), kind, createdAt: time },
            }),
          );
        };
        yield* waitOn("request-a", NOW);
        yield* relay.publishThread(THREAD_ID);
        yield* relay.publishThread(THREAD_ID);
        assert.equal(publications.length, 1);

        yield* waitOn("request-b", "2026-09-04T12:01:00.000Z");
        yield* relay.publishThread(THREAD_ID);
        assert.equal(publications.length, 2);
        assert.equal(publications[1]?.state?.updatedAt, "2026-09-04T12:01:00.000Z");
      }),
  );

  it.effect("publishes the parent as needing approval while its subagent waits", () =>
    Effect.gen(function* () {
      const shells = yield* Ref.make(
        new Map<ThreadId, OrchestrationV2ThreadShell>([
          [THREAD_ID, shell({ status: "running" })],
          [CHILD_THREAD_ID, waitingChild({ pendingRuntimeRequest: null })],
        ]),
      );
      const setShell = (next: OrchestrationV2ThreadShell) =>
        Ref.update(shells, (current) => new Map(current).set(next.id, next));
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) =>
          Ref.get(shells).pipe(Effect.map((current) => current.get(threadId) ?? null)),
      });
      yield* relay.publishThread(THREAD_ID);
      yield* setShell(shell({ status: "completed" }));
      yield* setShell(waitingChild());
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.equal(publications.length, 2);
      assert.isTrue(publications[1]?.url.includes(`/threads/${THREAD_ID}/`) ?? false);
      assert.equal(publications[1]?.state?.phase, "waiting_for_approval");

      // A rename keeps the same request's alert time, so the phone doesn't re-alert.
      yield* setShell(
        shell({
          status: "completed",
          title: "Renamed thread",
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:01:00.000Z"),
        }),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 3);
      assert.equal(publications[2]?.state?.threadTitle, "Renamed thread");
      assert.equal(publications[2]?.state?.updatedAt, publications[1]?.state?.updatedAt);

      // A second child's approval temporarily takes over the parent's alert.
      const later = DateTime.makeUnsafe("2026-09-04T12:02:00.000Z");
      const sibling = waitingChild({
        id: SECOND_THREAD_ID,
        updatedAt: later,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("sibling-request"),
          kind: "command",
          createdAt: later,
        },
      });
      yield* setShell(sibling);
      yield* relay.publishThread(SECOND_THREAD_ID);
      assert.equal(publications[3]?.state?.updatedAt, DateTime.formatIso(later));
      yield* setShell({ ...sibling, activityRunStatus: null, pendingRuntimeRequest: null });
      yield* relay.publishThread(SECOND_THREAD_ID);
      assert.equal(publications[4]?.state?.phase, "waiting_for_approval");
      assert.equal(publications[4]?.state?.updatedAt, publications[1]?.state?.updatedAt);

      yield* setShell(waitingChild({ pendingRuntimeRequest: null }));
      yield* relay.publishThread(CHILD_THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 6);
      assert.equal(publications[5]?.state?.phase, "completed");
    }),
  );

  it.effect("alerts once while a finished subagent waits on the user to act", () =>
    Effect.gen(function* () {
      const login = { taskId: "login", kind: "command" as const, awaited: true as const };
      const shells = yield* Ref.make(
        new Map<ThreadId, OrchestrationV2ThreadShell>([
          [
            THREAD_ID,
            shell({
              status: "completed",
              pendingBackgroundTasks: [
                { taskId: "child", kind: "subagent", childThreadId: CHILD_THREAD_ID },
              ],
            }),
          ],
          [CHILD_THREAD_ID, waitingChild({ activityRunStatus: null, pendingRuntimeRequest: null })],
        ]),
      );
      const setChild = (overrides: Partial<OrchestrationV2ThreadShell>) =>
        Ref.update(shells, (current) =>
          new Map(current).set(
            CHILD_THREAD_ID,
            waitingChild({ activityRunStatus: null, pendingRuntimeRequest: null, ...overrides }),
          ),
        );
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) =>
          Ref.get(shells).pipe(Effect.map((current) => current.get(threadId) ?? null)),
      });
      yield* relay.publishThread(THREAD_ID);
      yield* setChild({ pendingBackgroundTasks: [{ ...login, needsUserAction: true }] });
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running", "waiting_for_input"],
      );

      // Roster churn on the same wait does not alert again.
      yield* setChild({
        pendingBackgroundTasks: [
          { ...login, needsUserAction: true },
          { taskId: "dev", kind: "command" },
        ],
        updatedAt: DateTime.makeUnsafe("2026-09-04T12:01:00.000Z"),
      });
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.equal(publications.length, 2);

      // A newer mark behind the first one in the roster is a new wait and alerts again.
      yield* setChild({
        pendingBackgroundTasks: [
          { ...login, needsUserAction: true, needsUserActionAt: "2026-09-04T12:00:10.000Z" },
          {
            taskId: "dev",
            kind: "command",
            awaited: true,
            needsUserAction: true,
            needsUserActionAt: "2026-09-04T12:00:20.000Z",
          },
        ],
        updatedAt: DateTime.makeUnsafe("2026-09-04T12:02:00.000Z"),
      });
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.equal(publications.length, 3);
      assert.equal(publications[2]?.state?.phase, "waiting_for_input");
      assert.equal(publications[2]?.state?.updatedAt, "2026-09-04T12:02:00.000Z");

      yield* setChild({ pendingBackgroundTasks: [] });
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.equal(publications.length, 4);
      assert.equal(publications[3]?.state?.phase, "running");
    }),
  );

  it.effect("publishes the parent as needing input when its subagent raises a secret card", () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe(NOW);
      const child = waitingChild({
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("child-secret-card"),
          kind: "user_input",
          createdAt: now,
          blocking: true,
          userOnly: true,
        },
      });
      const parent = shell({ status: "completed" });
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const pulls = yield* Queue.unbounded<void>();
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) => Effect.succeed(threadId === child.id ? child : parent),
        domainEvents: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
        ),
      });
      yield* relay.start();
      yield* Queue.take(pulls);
      const runId = RunId.make("run:child-secret-card");
      // Recording a secret card emits only this event for the child.
      yield* Queue.offer(events, {
        id: EventId.make("event:child-secret-card"),
        type: "turn-item.updated",
        threadId: CHILD_THREAD_ID,
        runId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("child-secret-card"),
          threadId: CHILD_THREAD_ID,
          runId,
          nodeId: NodeId.make("node:child-secret-card"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "SMS code",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "secret_request",
          label: "SMS code",
          reason: "The agent needs the code.",
          secretStatus: "pending",
        },
      });
      yield* Queue.take(pulls);
      yield* relay.drain;
      assert.equal(publications.length, 1);
      assert.isTrue(publications[0]?.url.includes(`/threads/${THREAD_ID}/`) ?? false);
      assert.equal(publications[0]?.state?.phase, "waiting_for_input");
    }),
  );

  it.effect("reads a tool completion only when it can end background work", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const pulls = yield* Queue.unbounded<void>();
      const { relay, shellReads, currentShell, publications } = yield* makeTestRelay({
        domainEvents: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
        ),
      });
      yield* relay.start();
      yield* Queue.take(pulls);
      const send = (event: OrchestrationV2DomainEvent) =>
        Queue.offer(events, event).pipe(
          Effect.andThen(Queue.take(pulls)),
          Effect.andThen(relay.drain),
        );
      const now = yield* DateTime.now;
      const runId = RunId.make("run:foreground");
      const base = { threadId: THREAD_ID, occurredAt: now };
      const tool = {
        ...base,
        id: EventId.make("event:command"),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make("command"),
          type: "command_execution",
          threadId: THREAD_ID,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          title: null,
          input: "pwd",
          status: "completed",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        },
      } satisfies OrchestrationV2DomainEvent;
      const run = {
        ...base,
        id: EventId.make("event:running"),
        type: "run.updated",
        payload: {
          id: runId,
          threadId: THREAD_ID,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: shell().modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:run"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      } satisfies OrchestrationV2DomainEvent;
      yield* send(tool);
      assert.lengthOf(shellReads, 1);
      yield* send(run);
      yield* send(tool);
      assert.lengthOf(shellReads, 2);
      yield* send({ ...run, payload: { ...run.payload, status: "completed", completedAt: now } });
      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* send(tool);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.at(-1)?.state?.phase, "completed");
    }),
  );

  it.effect("coalesces queued updates and reruns a thread dirtied during publishing", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const rerunStarted = yield* Deferred.make<void>();
      const releaseRerun = yield* Deferred.make<void>();
      const processed: Array<{ threadId: ThreadId; revision: number }> = [];
      let revision = 1;
      const worker = yield* AgentAwarenessRelay.makeAgentAwarenessPublishWorker((threadId) =>
        Effect.gen(function* () {
          const currentRevision = revision;
          const index = processed.length;
          processed.push({ threadId, revision: currentRevision });
          if (index === 0) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          } else if (threadId === THREAD_ID) {
            yield* Deferred.succeed(rerunStarted, undefined);
            yield* Deferred.await(releaseRerun);
          }
        }),
      );
      yield* worker.enqueue(THREAD_ID);
      yield* Deferred.await(started);
      revision = 2;
      for (let i = 0; i < 100; i++) {
        yield* worker.enqueue(SECOND_THREAD_ID);
        yield* worker.enqueue(THREAD_ID);
      }
      const drained = yield* Deferred.make<void>();
      const draining = yield* worker.drain.pipe(
        Effect.andThen(Deferred.succeed(drained, undefined)),
        Effect.forkChild,
      );
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(rerunStarted);
      assert.isFalse(yield* Deferred.isDone(drained));
      yield* Deferred.succeed(releaseRerun, undefined);
      yield* Fiber.join(draining);
      assert.deepEqual(processed, [
        { threadId: THREAD_ID, revision: 1 },
        { threadId: SECOND_THREAD_ID, revision: 2 },
        { threadId: THREAD_ID, revision: 2 },
      ]);
    }),
  );

  it.effect("deduplicates state and republishes title changes", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(
        currentShell,
        shell({ updatedAt: DateTime.makeUnsafe("2026-09-04T13:00:00Z") }),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 1);
      yield* Ref.set(currentShell, shell({ title: "Renamed thread" }));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);
      assert.equal(publications[1]?.state?.threadTitle, "Renamed thread");
    }),
  );

  it.effect(
    "re-publishes a long running thread every few minutes so its card never goes stale",
    () =>
      Effect.gen(function* () {
        const { relay, publications } = yield* makeTestRelay({
          respond: (attempt) =>
            attempt === 3
              ? new Response("unavailable", { status: 503 })
              : Response.json({ ok: true, deliveries: [] }),
        });
        yield* relay.start();
        yield* relay.publishThread(THREAD_ID);
        assert.equal(publications.length, 1);

        yield* TestClock.adjust("3 minutes");
        yield* relay.drain;
        assert.equal(publications.length, 1);

        yield* TestClock.adjust("1 minute");
        yield* relay.drain;
        assert.equal(publications.length, 2);
        assert.equal(publications[1]?.state?.phase, "running");
        assert.notEqual(publications[1]?.state?.updatedAt, publications[0]?.state?.updatedAt);

        // A heartbeat the relay rejects is retried, not left for the next sweep.
        yield* TestClock.adjust("4 minutes");
        yield* relay.drain;
        assert.equal(publications.length, 3);
        yield* TestClock.adjust("1 second");
        yield* relay.drain;
        assert.equal(publications.length, 4);
        assert.equal(publications[3]?.state?.phase, "running");
      }),
  );

  it.effect(
    "re-reads a waiting thread without repeating its alert, so renames still reach it",
    () =>
      Effect.gen(function* () {
        const { relay, currentShell, currentProject, publications } = yield* makeTestRelay();
        yield* relay.start();
        yield* Ref.set(
          currentShell,
          shell({
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("parent-request"),
              kind: "command",
              createdAt: DateTime.makeUnsafe(NOW),
            },
          }),
        );
        yield* relay.publishThread(THREAD_ID);
        assert.equal(publications[0]?.state?.phase, "waiting_for_approval");
        const before = publications.length;
        // A model pick moves the thread's time without changing the wait.
        yield* Ref.update(currentShell, (thread) =>
          thread === null
            ? null
            : {
                ...thread,
                modelSelection: { ...thread.modelSelection, model: "new-model" },
                updatedAt: DateTime.makeUnsafe("2026-09-04T12:00:00.013Z"),
              },
        );
        yield* TestClock.adjust("12 minutes");
        yield* relay.drain;
        assert.equal(publications.length, before);

        // A project rename emits no thread event; the sweep picks it up with the wait's own time.
        yield* Ref.update(currentProject, (project) => ({ ...project, title: "Renamed project" }));
        yield* TestClock.adjust("4 minutes");
        yield* relay.drain;
        assert.equal(publications.length, before + 1);
        assert.equal(publications[before]?.state?.projectTitle, "Renamed project");
        assert.equal(publications[before]?.state?.updatedAt, publications[0]?.state?.updatedAt);
      }),
  );

  it.effect("publishes a tombstone when a completed thread is settled through a domain event", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const pulls = yield* Queue.unbounded<void>();
      const { relay, currentShell, publications } = yield* makeTestRelay({
        domainEvents: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
        ),
      });
      yield* relay.start();
      yield* Queue.take(pulls);
      yield* relay.publishThread(THREAD_ID);
      const terminal = shell({ status: "completed" });
      yield* Ref.set(currentShell, terminal);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications[1]?.state?.phase, "completed");

      const now = yield* DateTime.now;
      const settled = {
        ...terminal,
        settledOverride: "settled" as const,
        settledAt: now,
        lastVisitedAt: null,
      };
      yield* Ref.set(currentShell, settled);
      yield* Queue.offer(events, {
        id: EventId.make("event:settled"),
        type: "thread.settled",
        threadId: THREAD_ID,
        occurredAt: now,
        payload: settled,
      });
      yield* Queue.take(pulls);
      yield* relay.drain;
      assert.equal(publications.length, 2);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 3);
      assert.equal(publications[2]?.state, null);
    }),
  );

  it.effect("holds a completion through a continuation gap, then publishes it once", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell());
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running"],
      );

      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 1);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running", "completed"],
      );
    }),
  );

  it.effect("publishes a side chat's result but not its running state", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      const sideChat = (overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
        shell({
          lineage: {
            rootThreadId: SECOND_THREAD_ID,
            parentThreadId: SECOND_THREAD_ID,
            relationshipToParent: "fork",
            sideChat: true,
          },
          ...overrides,
        });
      const latestRunCompletedAt = DateTime.makeUnsafe(NOW);
      const publish = Effect.fnUntraced(function* (next: OrchestrationV2ThreadShell) {
        yield* Ref.set(currentShell, next);
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
      });
      const completed = sideChat({ status: "completed", latestRunCompletedAt });
      const resumed = sideChat({ activeRunId: RunId.make("next-run") });
      const resumeDuringHold = Effect.gen(function* () {
        yield* Ref.set(currentShell, completed);
        yield* relay.publishThread(THREAD_ID);
        yield* publish(resumed);
      });
      yield* publish(sideChat());
      // The relay never saw a result that is still held, so its next run has nothing to clear.
      yield* resumeDuringHold;
      assert.equal(publications.length, 0);
      yield* publish(completed);
      // Its next run clears the result at once, so even a quick one alerts again.
      yield* Ref.set(currentShell, resumed);
      yield* relay.publishThread(THREAD_ID);
      yield* resumeDuringHold;
      yield* publish(sideChat({ status: "failed", latestRunCompletedAt }));
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["completed", null, "failed"],
      );
    }),
  );

  it.effect("still publishes a completion when the thread settles during the hold", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      const completed = shell({ status: "completed" });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt: yield* DateTime.now,
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed"],
      );

      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", null],
      );
    }),
  );

  it.effect("retries a failed completion even after the thread settles", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay({
        respond: (attempt) =>
          attempt === 2
            ? new Response("unavailable", { status: 503 })
            : Response.json({ ok: true, deliveries: [] }),
      });
      yield* relay.publishThread(THREAD_ID);
      const completed = shell({ status: "completed" });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt: yield* DateTime.now,
        lastVisitedAt: null,
      });
      yield* TestClock.adjust("1 second");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", "completed"],
      );

      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.at(-1)?.state ?? null, null);
    }),
  );

  it.effect("stops publishing after the relay rejects the link until it is relinked", () =>
    Effect.gen(function* () {
      let rejectLink = true;
      const { relay, secrets, publications } = yield* makeTestRelay({
        respond: () =>
          rejectLink
            ? Response.json(
                {
                  _tag: "RelayAuthInvalidError",
                  code: "auth_invalid",
                  reason: "not_authorized",
                  traceId: "trace",
                },
                { status: 401 },
              )
            : Response.json({ ok: true, deliveries: [] }),
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("10 minutes");
      yield* relay.publishThread(THREAD_ID);
      yield* relay.drain;
      assert.equal(publications.length, 1);

      rejectLink = false;
      yield* secrets.set(
        RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
        new TextEncoder().encode("credential-2"),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);
    }),
  );

  it.effect.each(["completed", "failed"] as const)(
    "alerts once per %s run when the thread's model changes",
    (status) =>
      Effect.gen(function* () {
        const { relay, currentShell, publications } = yield* makeTestRelay();
        const publish = Effect.fnUntraced(function* (thread: OrchestrationV2ThreadShell) {
          yield* Ref.set(currentShell, thread);
          yield* relay.publishThread(THREAD_ID);
          yield* TestClock.adjust("5 seconds");
          yield* relay.drain;
        });
        yield* relay.publishThread(THREAD_ID);
        const finished = shell({ status, latestRunId: RunId.make("first") });
        yield* publish(finished);
        const switched = {
          ...finished,
          modelSelection: { ...finished.modelSelection, model: "new-model" },
        };
        yield* publish(switched);
        const results = () => publications.filter((p) => p.state?.phase === status);
        assert.equal(results().length, 1);

        // The next run can finish before the relay observes its running phase.
        yield* publish({ ...switched, latestRunId: RunId.make("second") });
        assert.equal(results().length, 2);
        assert.equal(results()[1]?.state?.modelTitle, "new-model");
      }),
  );

  it.effect("pauses all publishing for the relay's retry-after, then publishes once", () =>
    Effect.gen(function* () {
      let rateLimited = false;
      const { relay, currentShell, publications } = yield* makeTestRelay({
        respond: () =>
          rateLimited
            ? Response.json(
                {
                  _tag: "RelayAgentActivityPublishRateLimitedError",
                  code: "agent_activity_publish_rate_limited",
                  retryAfterSeconds: 60,
                  traceId: "trace",
                },
                { status: 429 },
              )
            : Response.json({ ok: true, deliveries: [] }),
      });
      const completed = (id: string, at: DateTime.Utc) =>
        shell({
          status: "completed",
          latestRunId: RunId.make(id),
          latestRunCompletedAt: at,
          updatedAt: at,
        });
      const first = DateTime.makeUnsafe(NOW);
      yield* Ref.set(currentShell, completed("first", first));
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications[0]?.state?.phase, "completed");

      rateLimited = true;
      yield* Ref.set(currentShell, shell({ latestRunId: RunId.make("next") }));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);

      // The relay never saw the next run start. Its completion still needs to reach the relay.
      rateLimited = false;
      yield* TestClock.adjust("30 seconds");
      const next = DateTime.add(first, { seconds: 35 });
      yield* Ref.set(currentShell, completed("next", next));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);

      yield* TestClock.adjust("30 seconds");
      yield* relay.drain;
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 3);
      assert.include(publications[2]?.state, {
        phase: "completed",
        updatedAt: DateTime.formatIso(next),
      });
    }),
  );
});

it.effect("sends a deleted thread's failed removal after a restart", () =>
  Effect.gen(function* () {
    let relayReachable = true;
    const respond = () =>
      relayReachable
        ? Response.json({ ok: true, deliveries: [] })
        : new Response("unavailable", { status: 503 });
    const sharedConfigContext = yield* Layer.build(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3code-agent-awareness-restart-test-",
      }).pipe(Layer.provide(NodeServices.layer)),
    );
    const sharedSecrets = yield* ServerSecretStore.ServerSecretStore.pipe(
      Effect.provide(
        ServerSecretStore.layer.pipe(
          Layer.provide(Layer.succeedContext(sharedConfigContext)),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
    yield* sharedSecrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true"));
    yield* sharedSecrets.set(
      RELAY_URL_SECRET,
      new TextEncoder().encode("https://relay.example.test"),
    );
    yield* sharedSecrets.set(
      RELAY_ISSUER_SECRET,
      new TextEncoder().encode("https://relay.example.test"),
    );
    yield* sharedSecrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-1"),
    );
    // The first server's scope closes like a process exit, dropping its timers.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const before = yield* makeTestRelay({ respond, sharedSecrets });
        yield* before.relay.publishThread(THREAD_ID);
        relayReachable = false;
        yield* Ref.set(before.currentShell, null);
        yield* before.relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* before.relay.drain;
        assert.deepEqual(
          before.publications.map((publication) => publication.state?.phase ?? null),
          ["running", null],
        );
      }),
    );

    relayReachable = true;
    const after = yield* makeTestRelay({ respond, sharedSecrets });
    yield* Ref.set(after.currentShell, null);
    yield* after.relay.start();
    yield* TestClock.adjust("1 second");
    yield* after.relay.drain;
    yield* TestClock.adjust("5 seconds");
    yield* after.relay.drain;
    assert.deepEqual(
      after.publications.map((publication) => publication.state),
      [null],
    );

    const again = yield* makeTestRelay({ respond, sharedSecrets });
    yield* Ref.set(again.currentShell, null);
    yield* again.relay.start();
    yield* TestClock.adjust("6 seconds");
    yield* again.relay.drain;
    assert.equal(again.publications.length, 0);
  }),
);

it.effect.each([
  { removal: "rate limited", status: 429 },
  { removal: "failed", status: 503 },
  { removal: "unconfirmed", status: null },
] as const)("does not send an unlinked link's $removal removal to the next link", ({ status }) =>
  Effect.gen(function* () {
    let relayAccepts = true;
    const { relay, secrets, currentShell, publications } = yield* makeTestRelay({
      respond: () =>
        relayAccepts
          ? Response.json({ ok: true, deliveries: [] })
          : status === 429
            ? Response.json(
                {
                  _tag: "RelayAgentActivityPublishRateLimitedError",
                  code: "agent_activity_publish_rate_limited",
                  retryAfterSeconds: 60,
                  traceId: "trace",
                },
                { status },
              )
            : new Response("unavailable", { status: 503 }),
    });
    yield* relay.publishThread(THREAD_ID);
    relayAccepts = false;
    yield* Ref.set(currentShell, null);
    yield* relay.publishThread(THREAD_ID);
    if (status !== null) {
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
    }
    assert.deepEqual(
      publications.map((publication) => publication.state?.phase ?? null),
      status === null ? ["running"] : ["running", null],
    );

    yield* secrets.remove(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
    yield* relay.forgetLink;
    assert.isTrue(Option.isNone(yield* secrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET)));
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    relayAccepts = true;
    yield* relay.start();
    // Past the catch-up, the rate limit, every retry delay and the confirmation that follows.
    for (const step of ["1 second", "60 seconds", "5 seconds"] as const) {
      yield* TestClock.adjust(step);
      yield* relay.drain;
    }
    assert.equal(publications.length, status === null ? 1 : 2);
    assert.isTrue(Option.isNone(yield* secrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET)));
  }),
);

it.effect.each([429, 503] as const)(
  "forgets the link without waiting for a publish the relay answers later with %i",
  (status) =>
    Effect.gen(function* () {
      let answer = (_response: Response) => {};
      let reached = () => {};
      const held = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const { relay, secrets, currentShell, publications } = yield* makeTestRelay({
        respond: (attempt) => {
          if (attempt !== 2) return Response.json({ ok: true, deliveries: [] });
          reached();
          return new Promise<Response>((resolve) => {
            answer = resolve;
          });
        },
      });
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, null);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* Effect.promise(() => held);

      yield* secrets.remove(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
      yield* relay.forgetLink;
      yield* secrets.set(
        RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
        new TextEncoder().encode("credential-2"),
      );
      answer(
        status === 429
          ? Response.json(
              {
                _tag: "RelayAgentActivityPublishRateLimitedError",
                code: "agent_activity_publish_rate_limited",
                retryAfterSeconds: 60,
                traceId: "trace",
              },
              { status },
            )
          : new Response("unavailable", { status }),
      );
      yield* relay.drain;
      yield* relay.start();
      for (const step of ["1 second", "60 seconds", "5 seconds"] as const) {
        yield* TestClock.adjust(step);
        yield* relay.drain;
      }
      assert.equal(publications.length, 2);
      assert.isTrue(Option.isNone(yield* secrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET)));
    }),
);

const makeSharedSecrets = Effect.fnUntraced(function* () {
  const config = yield* Layer.build(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3code-phone-alert-hold-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  );
  const secrets = yield* ServerSecretStore.ServerSecretStore.pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(Layer.succeedContext(config)),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
  for (const [name, value] of [
    [PUBLISH_AGENT_ACTIVITY_SECRET, "true"],
    [RELAY_URL_SECRET, "https://relay.example.test"],
    [RELAY_ISSUER_SECRET, "https://relay.example.test"],
    [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "credential-1"],
  ] as const) {
    yield* secrets.set(name, new TextEncoder().encode(value));
  }
  return secrets;
});

describe("phone alert hold", () => {
  const computer = (at: DateTime.Utc): ClientActivityLease => ({
    sessionId: AuthSessionId.make("session"),
    rpcClientId: RpcClientId.make(1),
    clientId: "client",
    clientKind: "web",
    visible: true,
    focused: false,
    recentlyInteracted: true,
    scopes: [],
    updatedAt: at,
    expiresAt: DateTime.add(at, { minutes: 2 }),
  });

  const finished = (
    runId: string,
    at: DateTime.Utc,
    overrides: Partial<OrchestrationV2ThreadShell> = {},
  ) =>
    shell({
      status: "completed",
      latestRunId: RunId.make(runId),
      latestRunCompletedAt: at,
      updatedAt: at,
      ...overrides,
    });

  const inBackground: Partial<OrchestrationV2ThreadShell> = {
    pendingBackgroundTasks: [{ taskId: "build", kind: "background_task" }],
  };

  /** A relay with someone at a computer, and a thread whose card shows Working. */
  const atDesk = Effect.fnUntraced(function* (
    options: {
      readonly lease?: Partial<ClientActivityLease>;
      readonly holdPhoneAlerts?: boolean;
      readonly sharedSecrets?: ServerSecretStore.ServerSecretStore["Service"];
    } = {},
  ) {
    yield* TestClock.adjust("1 hour");
    const leases = yield* Ref.make<ReadonlyArray<ClientActivityLease>>([
      { ...computer(yield* DateTime.now), ...options.lease },
    ]);
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const pulls = yield* Queue.unbounded<void>();
    const fixture = yield* makeTestRelay({
      ...(options.sharedSecrets ? { sharedSecrets: options.sharedSecrets } : {}),
      holdPhoneAlerts: options.holdPhoneAlerts ?? true,
      leases,
      domainEvents: Stream.fromEffectRepeat(
        Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
      ),
    });
    const { relay, currentShell, publications } = fixture;
    yield* relay.start();
    yield* Queue.take(pulls);
    yield* Ref.set(currentShell, shell({ latestRunId: RunId.make("run-1") }));
    yield* relay.publishThread(THREAD_ID);
    yield* TestClock.adjust("1 second");
    return {
      ...fixture,
      leases,
      send: (event: OrchestrationV2DomainEvent) =>
        Queue.offer(events, event).pipe(
          Effect.andThen(Queue.take(pulls)),
          Effect.andThen(relay.drain),
        ),
      show: (next: OrchestrationV2ThreadShell) =>
        Ref.set(currentShell, next).pipe(Effect.andThen(relay.publishThread(THREAD_ID))),
      pass: (duration: Parameters<typeof TestClock.adjust>[0]) =>
        TestClock.adjust(duration).pipe(Effect.andThen(relay.drain)),
      phases: () => publications.map((publication) => publication.state?.phase ?? null),
    };
  });

  const visit = (at: DateTime.Utc) =>
    ({
      id: EventId.make("event:visit"),
      type: "thread.visit-recorded",
      threadId: THREAD_ID,
      occurredAt: at,
      payload: { lastVisitedAt: at },
    }) satisfies OrchestrationV2DomainEvent;

  const userMessage = (creationSource: "mobile" | "web", at: DateTime.Utc) =>
    ({
      id: EventId.make(`event:${creationSource}-message`),
      type: "turn-item.updated",
      threadId: THREAD_ID,
      runId: RunId.make("run-1"),
      occurredAt: at,
      payload: {
        id: TurnItemId.make(`${creationSource}-message`),
        threadId: THREAD_ID,
        runId: RunId.make("run-1"),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "user_message",
        messageId: MessageId.make(`${creationSource}-message`),
        inputIntent: "turn_start",
        text: "Go",
        attachments: [],
        createdBy: "user",
        creationSource,
      },
    }) satisfies OrchestrationV2DomainEvent;

  it.effect("alerts two minutes after an unread result, stamped when it goes out", () =>
    Effect.gen(function* () {
      const { show, pass, phases, publications } = yield* atDesk();
      const completedAt = yield* DateTime.now;
      yield* show(finished("run-1", completedAt));
      yield* pass("119 seconds");
      assert.deepEqual(phases(), ["running"]);
      yield* pass("1 second");
      assert.deepEqual(phases(), ["running", "completed"]);
      assert.equal(
        publications[1]?.state?.updatedAt,
        DateTime.formatIso(DateTime.add(completedAt, { minutes: 2 })),
      );
      yield* pass("10 minutes");
      assert.deepEqual(phases(), ["running", "completed"]);
    }),
  );

  it.effect("drops the alert once the thread is read, and for every later update to it", () =>
    Effect.gen(function* () {
      const { show, pass, phases, send, currentShell } = yield* atDesk();
      const completedAt = yield* DateTime.now;
      yield* show(finished("run-1", completedAt));
      yield* pass("30 seconds");
      yield* Ref.set(currentShell, finished("run-1", completedAt, { lastVisitedAt: completedAt }));
      yield* send(visit(completedAt));
      assert.deepEqual(phases(), ["running", null]);

      // A rename after marking it unread is not a new result.
      yield* show(finished("run-1", completedAt, { title: "Renamed" }));
      yield* pass("10 minutes");
      assert.deepEqual(phases(), ["running", null]);
    }),
  );

  it.effect("drops the alert for a thread already read when the turn is confirmed", () =>
    Effect.gen(function* () {
      const { show, pass, phases } = yield* atDesk();
      const completedAt = yield* DateTime.now;
      // Clients hold back the visit for an update right after the turn.
      yield* pass("6 seconds");
      yield* show(
        finished("run-1", completedAt, {
          lastVisitedAt: completedAt,
          updatedAt: yield* DateTime.now,
        }),
      );
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", null]);
    }),
  );

  it.effect("ignores a glance from before background work delivered the result", () =>
    Effect.gen(function* () {
      const { show, pass, phases } = yield* atDesk();
      const runEndedAt = yield* DateTime.now;
      const glanced = { lastVisitedAt: DateTime.add(runEndedAt, { seconds: 1 }) };
      yield* show(finished("run-1", runEndedAt, { ...glanced, ...inBackground }));
      yield* pass("2 seconds");
      yield* show(finished("run-1", runEndedAt, { ...glanced, updatedAt: yield* DateTime.now }));
      yield* pass("119 seconds");
      assert.deepEqual(phases(), ["running"]);
      yield* pass("1 second");
      assert.deepEqual(phases(), ["running", "completed"]);
    }),
  );

  it.effect.each([
    { case: "the switch is off", options: { holdPhoneAlerts: false } },
    { case: "only a phone is in use", options: { lease: { clientKind: "mobile" } } },
    { case: "the computer has had no input", options: { lease: { recentlyInteracted: false } } },
  ] as const)("alerts at once when $case", ({ options }) =>
    Effect.gen(function* () {
      const { show, pass, phases } = yield* atDesk(options);
      const completedAt = yield* DateTime.now;
      yield* show(finished("run-1", completedAt, { lastVisitedAt: completedAt }));
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", "completed"]);
    }),
  );

  it.effect("alerts at once for failures and waits", () =>
    Effect.gen(function* () {
      const { show, phases } = yield* atDesk();
      const at = yield* DateTime.now;
      yield* show(
        shell({
          latestRunId: RunId.make("run-1"),
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("approval"),
            kind: "command",
            createdAt: at,
          },
        }),
      );
      yield* show(finished("run-1", at, { status: "failed" }));
      assert.deepEqual(phases(), ["running", "waiting_for_approval", "failed"]);
    }),
  );

  it.effect("treats a message from a phone as leaving the computer until it is used again", () =>
    Effect.gen(function* () {
      const { show, pass, phases, send, leases } = yield* atDesk();
      const messageAt = yield* DateTime.now;
      yield* send(userMessage("mobile", messageAt));
      // The report's two-minute window still covers input from before the message.
      yield* pass("75 seconds");
      yield* Ref.set(leases, [computer(yield* DateTime.now)]);
      yield* show(finished("run-1", yield* DateTime.now));
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", "completed"]);

      yield* pass("75 seconds");
      yield* Ref.set(leases, [computer(yield* DateTime.now)]);
      yield* show(finished("run-2", yield* DateTime.now));
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", "completed"]);
      yield* pass("115 seconds");
      assert.deepEqual(phases(), ["running", "completed", "completed"]);
    }),
  );

  it.effect("still alerts for a held result when the next turn says nothing", () =>
    Effect.gen(function* () {
      const { show, pass, phases, publications } = yield* atDesk();
      const completedAt = yield* DateTime.now;
      yield* show(finished("run-1", completedAt));
      yield* pass("30 seconds");
      yield* show(shell({ latestRunId: RunId.make("run-2"), title: "Checking" }));
      yield* pass("10 seconds");
      const quietAt = yield* DateTime.now;
      const quiet = finished("run-2", quietAt, { latestRunQuiet: true });
      yield* show(quiet);
      // The server settles the thread as soon as a quiet check ends.
      yield* show({ ...quiet, settledOverride: "settled" });
      yield* pass("79 seconds");
      assert.deepEqual(phases(), ["running", "running"]);
      yield* pass("1 second");
      assert.deepEqual(phases(), ["running", "running", "completed"]);
      assert.equal(
        publications[2]?.state?.updatedAt,
        DateTime.formatIso(DateTime.add(completedAt, { minutes: 2 })),
      );
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", "running", "completed", null]);
    }),
  );

  it.effect("does not wait again for back-to-back turns nobody reads", () =>
    Effect.gen(function* () {
      const { show, pass, phases } = yield* atDesk();
      yield* show(finished("run-1", yield* DateTime.now));
      yield* pass("90 seconds");
      yield* show(shell({ latestRunId: RunId.make("run-2"), title: "Next" }));
      yield* pass("10 seconds");
      yield* show(finished("run-2", yield* DateTime.now));
      yield* pass("19 seconds");
      assert.deepEqual(phases(), ["running", "running"]);
      yield* pass("1 second");
      assert.deepEqual(phases(), ["running", "running", "completed"]);
    }),
  );

  it.effect("still alerts when an unread thread settles during the hold", () =>
    Effect.gen(function* () {
      const { show, pass, phases } = yield* atDesk();
      const completedAt = yield* DateTime.now;
      yield* show(finished("run-1", completedAt));
      yield* pass("30 seconds");
      yield* show(finished("run-1", completedAt, { settledOverride: "settled" }));
      yield* pass("90 seconds");
      assert.deepEqual(phases(), ["running", "completed"]);
      yield* pass("5 seconds");
      assert.deepEqual(phases(), ["running", "completed", null]);
    }),
  );

  it.effect("alerts for a background result of a run that ended before a restart", () =>
    Effect.gen(function* () {
      const runEndedAt = yield* DateTime.now;
      yield* TestClock.adjust("1 minute");
      const { relay, currentShell, publications } = yield* makeTestRelay();
      // The user read the run's own answer, then its background work outlived the restart.
      const ended = finished("run-1", runEndedAt, {
        lastVisitedAt: DateTime.add(runEndedAt, { seconds: 10 }),
      });
      yield* Ref.set(currentShell, { ...ended, ...inBackground });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("1 minute");
      yield* Ref.set(currentShell, { ...ended, updatedAt: yield* DateTime.now });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed"],
      );
    }),
  );

  it.effect.each([
    { outcome: "sends an unread", read: false, backgroundMinutes: 0 },
    { outcome: "drops a read", read: true, backgroundMinutes: 0 },
    { outcome: "sends an unread background", read: false, backgroundMinutes: 10 },
  ])("$outcome held result after a restart", ({ read, backgroundMinutes }) =>
    Effect.gen(function* () {
      const sharedSecrets = yield* makeSharedSecrets();
      let resultAt = yield* DateTime.now;
      // A background result lands long after its run ended and was glanced at.
      const result = (lastVisitedAt: DateTime.Utc | null) => {
        const runEndedAt = DateTime.subtract(resultAt, { minutes: backgroundMinutes });
        return finished("run-1", runEndedAt, {
          updatedAt: resultAt,
          lastVisitedAt: lastVisitedAt ?? (backgroundMinutes > 0 ? runEndedAt : null),
        });
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* atDesk({ sharedSecrets });
          resultAt = yield* DateTime.now;
          if (backgroundMinutes > 0) yield* before.show({ ...result(null), ...inBackground });
          yield* before.show(result(null));
          yield* before.pass("60 seconds");
          assert.deepEqual(before.phases(), ["running"]);
        }),
      );

      yield* TestClock.adjust("90 seconds");
      const after = yield* makeTestRelay({ sharedSecrets });
      yield* Ref.set(after.currentShell, result(read ? resultAt : null));
      yield* after.relay.start();
      for (const step of ["1 second", "5 seconds", "5 minutes"] as const) {
        yield* TestClock.adjust(step);
        yield* after.relay.drain;
      }
      assert.deepEqual(
        after.publications.map((publication) => publication.state?.updatedAt ?? null),
        [read ? null : DateTime.formatIso(DateTime.add(resultAt, { seconds: 156 }))],
      );
      assert.isTrue(
        Option.contains(
          Option.map(yield* sharedSecrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET), (bytes) =>
            new TextDecoder().decode(bytes),
          ),
          "[]",
        ),
      );
    }),
  );
});

const runTerminalRestartCase = (phase: "completed" | "failed") =>
  Effect.gen(function* () {
    let relayReachable = true;
    const respond = () =>
      relayReachable
        ? Response.json({ ok: true, deliveries: [] })
        : new Response("unavailable", { status: 503 });
    const sharedConfigContext = yield* Layer.build(
      ServerConfig.layerTest(process.cwd(), {
        prefix: `t3code-agent-awareness-${phase}-restart-test-`,
      }).pipe(Layer.provide(NodeServices.layer)),
    );
    const sharedSecrets = yield* ServerSecretStore.ServerSecretStore.pipe(
      Effect.provide(
        ServerSecretStore.layer.pipe(
          Layer.provide(Layer.succeedContext(sharedConfigContext)),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
    yield* sharedSecrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true"));
    yield* sharedSecrets.set(
      RELAY_URL_SECRET,
      new TextEncoder().encode("https://relay.example.test"),
    );
    yield* sharedSecrets.set(
      RELAY_ISSUER_SECRET,
      new TextEncoder().encode("https://relay.example.test"),
    );
    yield* sharedSecrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-1"),
    );
    const completedAt = yield* DateTime.now;
    const terminalShell = shell({
      status: phase,
      latestRunId: RunId.make("run-1"),
      latestRunCompletedAt: completedAt,
      updatedAt: completedAt,
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const before = yield* makeTestRelay({ respond, sharedSecrets });
        yield* before.relay.publishThread(THREAD_ID);
        relayReachable = false;
        yield* Ref.set(before.currentShell, terminalShell);
        yield* before.relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* before.relay.drain;
        assert.equal(before.publications[0]?.state?.phase, "running");
        assert.equal(before.publications.at(-1)?.state?.phase, phase);
      }),
    );

    // Ensure the restarted relay initializes with startedAt > completedAt so startup
    // cannot rely on terminalWorkSinceStart and must reconcile from persisted state.
    yield* TestClock.adjust("1 second");
    relayReachable = true;
    const after = yield* makeTestRelay({ respond, sharedSecrets });
    yield* Ref.set(after.currentShell, terminalShell);
    yield* after.relay.start();
    yield* TestClock.adjust("1 second");
    yield* after.relay.drain;
    yield* TestClock.adjust("5 seconds");
    yield* after.relay.drain;
    assert.deepEqual(
      after.publications.map((publication) => publication.state?.phase ?? null),
      [phase],
    );

    const again = yield* makeTestRelay({ respond, sharedSecrets });
    yield* Ref.set(again.currentShell, terminalShell);
    yield* again.relay.start();
    yield* TestClock.adjust("6 seconds");
    yield* again.relay.drain;
    assert.equal(again.publications.length, 0);
  });

it.effect("sends an unconfirmed completed update after a restart", () =>
  runTerminalRestartCase("completed"),
);

it.effect("sends an unconfirmed failed update after a restart", () =>
  runTerminalRestartCase("failed"),
);

it.effect("catches up after startup without polling after success", () =>
  Effect.gen(function* () {
    const { relay, secrets, secretReads, catchUp, publications } = yield* makeTestRelay({
      catchUpThreads: [shell()],
    });
    yield* relay.start();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 1);
    assert.equal(publications.length, 1);
    assert.include(publications[0]?.state, {
      threadId: THREAD_ID,
      projectTitle: "Project",
      threadTitle: "Thread",
      phase: "running",
    });

    yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("false"));
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 1);

    yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true"));
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 2);

    const readsBeforeIdle = secretReads.length;
    // Stay under the heartbeat interval: a running thread is re-published every few minutes.
    yield* TestClock.adjust("3 minutes");
    assert.equal(catchUp.activitySnapshotReads, 2);
    assert.equal(secretReads.length, readsBeforeIdle);

    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 3);
    assert.equal(publications.length, 2);
    assert.equal(publications[1]?.state?.threadId, THREAD_ID);
  }),
);

// SCIENT-FORK:START — Scient Accounts: a background sign-in's notice reaches the phone.
it.effect("pushes a background sign-in's notice, which has no chat, as needing approval", () =>
  Effect.gen(function* () {
    const renewal = ThreadId.make("scient-accounts-renewal");
    const sent = yield* Deferred.make<void>();
    const { relay, publications } = yield* makeTestRelay({
      readShell: (threadId) => (threadId === renewal ? Effect.succeed(null) : Effect.never),
      respond: () => {
        Deferred.doneUnsafe(sent, Effect.void);
        return undefined;
      },
      accounts: {
        snapshot: Effect.succeed({ approvals: [], handoffs: [], needsYou: [] }),
        changes: Stream.make({
          approvals: [],
          handoffs: [],
          needsYou: [
            {
              needId: "sign-in:acc_gov",
              name: "gov.il",
              detail: "Waiting for a code",
              accountId: "acc_gov",
              threadId: renewal,
            },
          ],
        }),
      } as unknown as AccountsService["Service"],
    });
    yield* Deferred.await(sent);
    yield* relay.drain;
    // regression: a thread with no shell published nothing, so a locked phone saw only the SMS.
    const pushed = publications.find((entry) => entry.state?.threadId === renewal);
    assert.equal(pushed?.state?.phase, "waiting_for_approval");
    assert.equal(pushed?.state?.detail, "gov.il: Waiting for a code");
  }),
);

it.effect(
  "pushes a code notice naming its site, unsent, even when the sign-in already worked",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const delivered: string[] = [];
      const acknowledged = yield* Deferred.make<void>();
      const text = "gov.il: That code is Scient signing in to gov.il";
      const { relay, publications } = yield* makeTestRelay({
        readShell: () => Effect.succeed(null),
        accounts: {
          snapshot: Effect.succeed({ approvals: [], handoffs: [], needsYou: [] }),
          // The sign-in finished before the relay took the notice.
          changes: Stream.make({
            approvals: [],
            handoffs: [],
            needsYou: [
              {
                needId: "sign-in:acc_gov",
                name: "gov.il",
                detail: "That code is Scient signing in to gov.il",
                accountId: "acc_gov",
                threadId: ThreadId.make("scient-accounts-renewal"),
              },
            ],
            codeNotices: [
              { noticeId: "n1", accountId: "acc_gov", text, at: NOW, settled: "signed-in" },
            ],
          }),
          codeNoticeDelivered: (noticeId: string) =>
            Effect.sync(() => void delivered.push(noticeId)).pipe(
              Effect.andThen(Deferred.succeed(acknowledged, undefined)),
              Effect.asVoid,
            ),
        } as unknown as AccountsService["Service"],
      });
      yield* Deferred.await(acknowledged);
      yield* relay.drain;
      const notice = publications.filter(
        (entry) => entry.state?.threadId === "scient-accounts-notice-n1",
      );
      // regression: the push named no site, and a quick sign-in could take it back unsent.
      assert.equal(notice[0]?.state?.phase, "waiting_for_approval");
      assert.equal(notice[0]?.state?.threadTitle, text);
      assert.deepEqual(delivered, ["n1"]);
      // The same words in Needs you aren't pushed twice.
      assert.isUndefined(
        publications.find((entry) => entry.state?.threadId === "scient-accounts-renewal"),
      );
    }),
);

it.effect(
  "keeps a notice's row unchanged through its outcome, then retires both after its time",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const cleared = yield* Queue.unbounded<string>();
      const settledApplied = yield* Deferred.make<void>();
      const outcomeSent = yield* Deferred.make<void>();
      const expiryScheduled = yield* Deferred.make<void>();
      const confirmations = yield* Queue.unbounded<void>();
      const text = "gov.il: That code is Scient signing in to gov.il";
      const notice = { noticeId: "n2", accountId: "acc_gov", text, at: NOW };
      const settled = {
        ...notice,
        delivered: true,
        settled: "signed-in",
        settledAt: "2026-09-04T12:00:03.000Z",
      };
      const { relay, publications } = yield* makeTestRelay({
        readShell: () => Effect.succeed(null),
        respond: (_attempt, state) => {
          if (state?.threadId === "scient-accounts-notice-n2-done") {
            Deferred.doneUnsafe(outcomeSent, Effect.void);
          }
          return undefined;
        },
        accounts: {
          snapshot: Effect.succeed({
            approvals: [],
            handoffs: [],
            needsYou: [],
            codeNotices: [notice],
          }),
          changes: Stream.make({
            approvals: [],
            handoffs: [],
            needsYou: [],
            codeNotices: [settled],
          }).pipe(Stream.ensuring(Deferred.succeed(settledApplied, undefined).pipe(Effect.asVoid))),
          codeNoticeDelivered: () => Effect.void,
          codeNoticeCleared: (noticeId: string, row: string) =>
            Queue.offer(cleared, `${noticeId}:${row}`).pipe(Effect.asVoid),
        } as unknown as AccountsService["Service"],
      }).pipe(
        Effect.updateService(Clock.Clock, (clock) =>
          observeSleeps(clock, {
            5_000: Queue.offer(confirmations, undefined),
            [30 * 60_000]: Deferred.succeed(expiryScheduled, undefined),
          }),
        ),
      );
      yield* Deferred.await(settledApplied);
      yield* Deferred.await(expiryScheduled);
      yield* Queue.take(confirmations);
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(outcomeSent);
      yield* relay.drain;
      // regression: the outcome replaced the notice's waiting phase, so a queued push was dropped.
      const noticeRows = publications.filter(
        (entry) => entry.state?.threadId === "scient-accounts-notice-n2",
      );
      assert.deepEqual(
        noticeRows.map((entry) => entry.state?.phase),
        ["waiting_for_approval"],
      );
      const outcome = publications.find(
        (entry) => entry.state?.threadId === "scient-accounts-notice-n2-done",
      );
      assert.equal(outcome?.state?.phase, "completed");
      assert.equal(outcome?.state?.threadTitle, `${text} · Signed in`);
      // Silent, so it adds no second alert, and dated as it settled.
      // regression: it was backdated three minutes past the relay's alert window instead.
      assert.equal(outcome?.state?.silent, true);
      assert.equal(outcome?.state?.updatedAt, "2026-09-04T12:00:03.000Z");
      // Its time is up: both rows go, then Accounts lets the notice go.
      yield* TestClock.adjust(30 * 60_000 - 5_000);
      yield* Queue.take(confirmations);
      yield* Queue.take(confirmations);
      yield* TestClock.adjust("5 seconds");
      const clearedRows = [yield* Queue.take(cleared), yield* Queue.take(cleared)];
      yield* relay.drain;
      assert.isTrue(
        publications.some(
          (entry) =>
            entry.state === null && entry.url.endsWith("/scient-accounts-notice-n2/agent-activity"),
        ),
      );
      // regression: only the notice row was acknowledged, so its outcome row's id could be lost.
      assert.deepEqual(clearedRows.toSorted(), ["n2:notice", "n2:settled"]);
    }),
);

it.effect("after a restart, retires a notice whose time ran out while it was down", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW) + 60 * 60 * 1000);
    const cleared = yield* Queue.unbounded<string>();
    const confirmations = yield* Queue.unbounded<void>();
    const old = {
      noticeId: "n3",
      accountId: "acc_gov",
      text: "gov.il: x",
      at: NOW,
      delivered: true,
    };
    yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({ approvals: [], handoffs: [], needsYou: [], codeNotices: [old] }),
        changes: Stream.empty,
        codeNoticeDelivered: () => Effect.void,
        codeNoticeCleared: (noticeId: string, row: string) =>
          Queue.offer(cleared, `${noticeId}:${row}`).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    }).pipe(
      Effect.updateService(Clock.Clock, (clock) =>
        observeSleeps(clock, { 5_000: Queue.offer(confirmations, undefined) }),
      ),
    );
    yield* Queue.take(confirmations);
    yield* Queue.take(confirmations);
    yield* TestClock.adjust("5 seconds");
    // regression: a row published before the restart stood on the phone until it expired there.
    assert.deepEqual([yield* Queue.take(cleared), yield* Queue.take(cleared)].toSorted(), [
      "n3:notice",
      "n3:settled",
    ]);
  }),
);

it.effect("publishes the notice rows standing again after a relink", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n4", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const acknowledged = yield* Queue.unbounded<void>();
    const catchUpScheduled = yield* Deferred.make<void>();
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        codeNoticeDelivered: () => Queue.offer(acknowledged, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    });
    yield* Queue.take(acknowledged);
    yield* relay.drain;
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    // The link's own catch-up, as after a relink.
    yield* relay
      .start()
      .pipe(
        Effect.updateService(Clock.Clock, (clock) =>
          observeSleeps(clock, { 1_000: Deferred.succeed(catchUpScheduled, undefined) }),
        ),
      );
    yield* Deferred.await(catchUpScheduled);
    yield* TestClock.adjust("1 second");
    yield* Queue.take(acknowledged);
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n4",
    );
    // regression: catch-up after a relink republished chats only, so the notice row was lost there.
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
  }),
);

// Signal only after the underlying test clock has registered the timer.
function observeSleeps(
  clock: Clock.Clock,
  signals: Readonly<Partial<Record<number, Effect.Effect<unknown>>>>,
): Clock.Clock {
  return {
    ...clock,
    sleep: (duration) => {
      const signal = signals[Duration.toMillis(duration)];
      const sleep = clock.sleep(duration);
      return signal === undefined
        ? sleep
        : sleep.pipe(
            Effect.forkChild({ startImmediately: true }),
            Effect.tap(signal),
            Effect.flatMap(Fiber.join),
          );
    },
  };
}

it.effect("retries a notice on its own queue, while the chats' queue is held up", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n5", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const chatReading = yield* Deferred.make<void>();
    const retryScheduled = yield* Deferred.make<void>();
    const delivered = yield* Deferred.make<void>();
    const { relay, publications } = yield* makeTestRelay({
      // A chat whose read never ends holds the ordinary queue.
      readShell: (threadId) =>
        threadId === THREAD_ID
          ? Deferred.succeed(chatReading, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed(null),
      // The notice's first try fails.
      respond: (attempt) =>
        attempt === 1
          ? new Response("unavailable", { status: 503 })
          : Response.json({ ok: true, deliveries: [] }),
      accounts: {
        snapshot: Effect.succeed({ approvals: [], handoffs: [], needsYou: [] }),
        changes: Stream.fromEffect(
          Deferred.await(chatReading).pipe(
            Effect.as({ approvals: [], handoffs: [], needsYou: [], codeNotices: [notice] }),
          ),
        ),
        codeNoticeDelivered: () => Deferred.succeed(delivered, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    }).pipe(
      Effect.updateService(Clock.Clock, (clock) =>
        observeSleeps(clock, { 1_000: Deferred.succeed(retryScheduled, undefined) }),
      ),
    );
    yield* relay.publishThread(THREAD_ID).pipe(Effect.forkChild);
    // The 503 must have scheduled the retry before advancing its clock.
    yield* Deferred.await(retryScheduled);
    assert.lengthOf(publications, 1);
    yield* TestClock.adjust("1 second");
    yield* Deferred.await(delivered);
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n5",
    );
    // regression: the retry went to the chats' queue and waited behind it.
    assert.equal(rows.length, 2);
  }),
);
const holdFirstResponse = Effect.gen(function* () {
  const sent = yield* Deferred.make<void>();
  const response = Promise.withResolvers<Response>();
  return {
    sent: Deferred.await(sent),
    release: Effect.sync(() => response.resolve(Response.json({ ok: true, deliveries: [] }))),
    respond: (attempt: number) => {
      if (attempt !== 1) return undefined;
      Deferred.doneUnsafe(sent, Effect.void);
      return response.promise;
    },
  };
});

it.effect("charges a late rejection to the link that sent it, not to a newer link", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n7", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const oldSent = yield* Deferred.make<void>();
    const relinked = yield* Deferred.make<void>();
    const noticeDelivered = yield* Deferred.make<void>();
    const rejection = Promise.withResolvers<Response>();
    const { relay, secrets, publications } = yield* makeTestRelay({
      // The chat's publish on the old link is answered only after the relink.
      respond: (attempt) => {
        if (attempt !== 1) return undefined;
        Deferred.doneUnsafe(oldSent, Effect.void);
        return rejection.promise;
      },
      accounts: {
        snapshot: Effect.succeed({ approvals: [], handoffs: [], needsYou: [] }),
        changes: Stream.fromEffect(
          Deferred.await(relinked).pipe(
            Effect.as({ approvals: [], handoffs: [], needsYou: [], codeNotices: [notice] }),
          ),
        ),
        codeNoticeDelivered: () => Deferred.succeed(noticeDelivered, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    });
    const chat = yield* relay.publishThread(THREAD_ID).pipe(Effect.forkChild);
    yield* Deferred.await(oldSent);
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    // The notice queue publishes on the new link while the old request is still out.
    yield* Deferred.succeed(relinked, undefined);
    yield* Deferred.await(noticeDelivered);
    rejection.resolve(
      Response.json(
        {
          _tag: "RelayAuthInvalidError",
          code: "auth_invalid",
          reason: "not_authorized",
          traceId: "trace",
        },
        { status: 401 },
      ),
    );
    yield* Fiber.join(chat);
    const before = publications.length;
    yield* relay.publishThread(THREAD_ID);
    yield* relay.drain;
    // regression: the old link's rejection was recorded against the new link, which then never published.
    assert.isAbove(publications.length, before);
  }),
);

it.effect("republishes the notice rows on a relink while the chats' catch-up is held", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n6", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const catchUpScheduled = yield* Deferred.make<void>();
    const chatReading = yield* Deferred.make<void>();
    const acknowledged = yield* Queue.unbounded<void>();
    const { relay, secrets, publications } = yield* makeTestRelay({
      // The chat the catch-up publishes never finishes reading, so that catch-up never ends.
      catchUpThreads: [shell()],
      readShell: (threadId) =>
        threadId === THREAD_ID
          ? Deferred.succeed(chatReading, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        codeNoticeDelivered: () => Queue.offer(acknowledged, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    });
    yield* Queue.take(acknowledged);
    yield* relay.drain;
    yield* relay
      .start()
      .pipe(
        Effect.updateService(Clock.Clock, (clock) =>
          observeSleeps(clock, { 1_000: Deferred.succeed(catchUpScheduled, undefined) }),
        ),
      );
    yield* Deferred.await(catchUpScheduled);
    yield* TestClock.adjust("1 second");
    yield* Deferred.await(chatReading);
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.requestCatchUp();
    yield* Queue.take(acknowledged);
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n6",
    );
    // regression: the notice rows went again only from the catch-up, which the chat held.
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
  }),
);

it.effect("doesn't let a notice's answer from the old relay stand for the new one", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n7", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const delivered: string[] = [];
    const acknowledged = yield* Deferred.make<void>();
    const oldRelay = yield* holdFirstResponse;
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      // The old relay takes its time over the notice row's first publish.
      respond: oldRelay.respond,
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        codeNoticeDelivered: (noticeId: string) =>
          Effect.sync(() => void delivered.push(noticeId)).pipe(
            Effect.andThen(Deferred.succeed(acknowledged, undefined)),
            Effect.asVoid,
          ),
      } as unknown as AccountsService["Service"],
    });
    yield* oldRelay.sent;
    assert.equal(publications.length, 1);
    // Relinked meanwhile: the chats' next publish moves to the new relay.
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.publishThread(THREAD_ID);
    // Then the old relay's answer comes, and the link's catch-up runs.
    yield* oldRelay.release;
    yield* relay.requestCatchUp();
    yield* Deferred.await(acknowledged);
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n7",
    );
    // regression: the old answer recorded the row as published, so the new relay never got it.
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
    // Acknowledged once, for the new relay's answer.
    assert.deepEqual(delivered, ["n7"]);
  }),
);
it.effect("acknowledges nothing for an old relay's answer that comes after the new link", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n8", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    /** How many publishes had gone out at each acknowledgement. */
    const delivered: number[] = [];
    const acknowledged = yield* Deferred.make<void>();
    const oldRelay = yield* holdFirstResponse;
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      respond: oldRelay.respond,
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        codeNoticeDelivered: () =>
          Effect.sync(() => void delivered.push(publications.length)).pipe(
            Effect.andThen(Deferred.succeed(acknowledged, undefined)),
            Effect.asVoid,
          ),
      } as unknown as AccountsService["Service"],
    });
    yield* oldRelay.sent;
    // The new link is committed while the old relay still holds the notice row's publish.
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.requestCatchUp();
    yield* oldRelay.release;
    yield* Deferred.await(acknowledged);
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n8",
    );
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
    // regression: no publish had read the new link yet, so the old answer was acknowledged.
    assert.deepEqual(delivered, [2]);
  }),
);

it.effect("lets no new link land while Accounts acknowledges a notice, and still reaches it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n9", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const writeStarted = yield* Deferred.make<void>();
    const acknowledging = yield* Deferred.make<void>();
    let acknowledgements = 0;
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // The first acknowledgement takes its time.
        codeNoticeDelivered: () =>
          ++acknowledgements === 1
            ? Deferred.succeed(writeStarted, undefined).pipe(
                Effect.andThen(Deferred.await(acknowledging)),
              )
            : Effect.void,
      } as unknown as AccountsService["Service"],
    });
    yield* Deferred.await(writeStarted);
    // With the old acknowledgement held, a chat's publish observes the new credential.
    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.publishThread(THREAD_ID);
    yield* Deferred.succeed(acknowledging, undefined);
    yield* relay.requestCatchUp();
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n9",
    );
    // regression: the old publish recorded its row after the reset, so nothing went to the new one.
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
  }),
);
it.effect("commits no acknowledgement from the old relay once the link changed under it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n10", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const linkWriting = yield* Deferred.make<void>();
    const linkWritten = yield* Deferred.make<void>();
    const resent = yield* Deferred.make<void>();
    const deadlines = yield* Queue.unbounded<void>();
    /** Acknowledgements Accounts wrote. */
    const committed: string[] = [];
    const oldRelay = yield* holdFirstResponse;
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      // The old relay takes the row, slowly; the new one refuses it for now.
      respond: (attempt) => {
        if (attempt === 2) Deferred.doneUnsafe(resent, Effect.void);
        return oldRelay.respond(attempt) ?? new Response("unavailable", { status: 503 });
      },
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // Accounts asks, inside its write, whether the link is still the one acknowledged.
        codeNoticeDelivered: (noticeId: string, current?: () => boolean) =>
          Effect.sync(() => void (current?.() !== false && committed.push(noticeId))),
      } as unknown as AccountsService["Service"],
    }).pipe(
      Effect.updateService(Clock.Clock, (clock) =>
        observeSleeps(clock, { 10_000: Queue.offer(deadlines, undefined) }),
      ),
    );
    yield* oldRelay.sent;
    yield* Queue.take(deadlines);
    assert.equal(publications.length, 1);
    // The new link is being written when the old relay's answer comes.
    const relinking = yield* relay
      .replacingLink(
        secrets
          .set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-2"))
          .pipe(
            Effect.andThen(Deferred.succeed(linkWriting, undefined)),
            Effect.andThen(Deferred.await(linkWritten)),
          ),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(linkWriting);
    yield* oldRelay.release;
    // The first deadline was the HTTP request. The second is the blocked acknowledgement.
    yield* Queue.take(deadlines);
    yield* Deferred.succeed(linkWritten, undefined);
    yield* Fiber.join(relinking);
    // The acknowledgement runs off the queue: wait for the row's publish on the new link.
    yield* Deferred.await(resent);
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n10",
    );
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
    // regression: the old acknowledgement committed after the relink, while the new relay refused.
    assert.deepEqual(committed, []);
  }),
);
it.effect("changes the link only after a notice acknowledgement's durable write", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n11", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const checked = yield* Deferred.make<void>();
    const writing = yield* Deferred.make<void>();
    /** What happened, in order: Accounts' check, its write landing, and the link change. */
    const events: string[] = [];
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // Accounts checks the link, then its write to disk takes its time.
        codeNoticeDelivered: (_noticeId: string, current?: () => boolean) =>
          Effect.suspend(() => {
            if (current?.() === false) return Effect.sync(() => void events.push("refused"));
            events.push("checked");
            return Deferred.succeed(checked, undefined).pipe(
              Effect.andThen(Deferred.await(writing)),
              Effect.andThen(Effect.sync(() => void events.push("written"))),
            );
          }),
      } as unknown as AccountsService["Service"],
    });
    yield* Deferred.await(checked);
    assert.deepEqual(events, ["checked"]);
    // The link changes while the acknowledgement is being written.
    const relinking = yield* relay
      .replacingLink(
        secrets
          .set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-2"))
          .pipe(Effect.andThen(Effect.sync(() => void events.push("relinked")))),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    // regression: the old acknowledgement's write landed after the relink, and survived it.
    assert.deepEqual(events, ["checked"]);
    yield* Deferred.succeed(writing, undefined);
    yield* Fiber.join(relinking);
    assert.deepEqual(events, ["checked", "written", "relinked"]);
    // The new link gets the row again, and its acknowledgement is its own.
    yield* relay.requestCatchUp();
    yield* relay.drain;
    const rows = publications.filter(
      (entry) => entry.state?.threadId === "scient-accounts-notice-n11",
    );
    assert.deepEqual(
      rows.map((entry) => entry.authorization),
      ["Bearer credential-1", "Bearer credential-2"],
    );
  }),
);
it.effect("never pairs a link read before a relink with the generation after it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n12", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const reading = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const written = yield* Deferred.make<void>();
    let held = false;
    /** The credential each acknowledgement was for: the newest publish's when Accounts wrote it. */
    const acknowledged: Array<string | null> = [];
    const { relay, secrets, publications } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      // The first read of the credential returns the old one only after the relink has run.
      beforeSecretReturns: (name) =>
        name === RELAY_ENVIRONMENT_CREDENTIAL_SECRET && !held
          ? Effect.sync(() => void (held = true)).pipe(
              Effect.andThen(Deferred.succeed(reading, undefined)),
              Effect.andThen(Deferred.await(answer)),
            )
          : Effect.void,
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        codeNoticeDelivered: (_noticeId: string, current?: () => boolean) =>
          Effect.sync(
            () =>
              void (
                current?.() !== false &&
                acknowledged.push(publications.at(-1)?.authorization ?? null)
              ),
          ).pipe(Effect.andThen(Deferred.succeed(written, undefined)), Effect.asVoid),
      } as unknown as AccountsService["Service"],
    });
    yield* Deferred.await(reading);
    const relinking = yield* relay
      .replacingLink(
        secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-2")),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    assert.isUndefined(relinking.pollUnsafe());
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(relinking);
    yield* Deferred.await(written);
    yield* relay.drain;
    // regression: the old credential, read across the relink, got the new generation, so its
    // answer acknowledged the notice for the new link.
    assert.deepEqual(acknowledged, ["Bearer credential-2"]);
  }),
);
it.effect("lets a stuck acknowledgement hold neither the next notice nor a chat", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const stuck = { noticeId: "n13", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const next = { noticeId: "n14", accountId: "acc_gov", text: "gov.il: y", at: NOW };
    const firstAcknowledgement = yield* Deferred.make<void>();
    const nextAcknowledgement = yield* Deferred.make<void>();
    const { relay, publications } = yield* makeTestRelay({
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [stuck, next],
        }),
        changes: Stream.empty,
        // Accounts never finishes the first acknowledgement.
        codeNoticeDelivered: (noticeId: string) =>
          noticeId === "n13"
            ? Deferred.succeed(firstAcknowledgement, undefined).pipe(Effect.andThen(Effect.never))
            : Deferred.succeed(nextAcknowledgement, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    });
    yield* Deferred.await(firstAcknowledgement);
    // A chat's publish finishes, though the first acknowledgement never does.
    yield* relay.publishThread(THREAD_ID);
    yield* Deferred.await(nextAcknowledgement);
    // regression: the notice queue and every link read waited on the stuck acknowledgement.
    assert.isTrue(
      publications.some((entry) => entry.state?.threadId === "scient-accounts-notice-n14"),
    );
    assert.isTrue(publications.some((entry) => entry.state?.threadId === THREAD_ID));
  }),
);
it.effect("lets a waiting link change go before link reads that come after it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n15", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const writeStarted = yield* Deferred.make<void>();
    const writing = yield* Deferred.make<void>();
    const relinkWaiting = yield* Deferred.make<void>();
    const chatReady = yield* Deferred.make<void>();
    let watchChat = false;
    const { relay, secrets, publications } = yield* makeTestRelay({
      beforeSecretReturns: (name) =>
        watchChat && name === PUBLISH_AGENT_ACTIVITY_SECRET
          ? Effect.sleep("1 millis")
          : Effect.void,
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // Accounts takes its time over the acknowledgement.
        codeNoticeDelivered: () =>
          Deferred.succeed(writeStarted, undefined).pipe(Effect.andThen(Deferred.await(writing))),
      } as unknown as AccountsService["Service"],
    }).pipe(
      Effect.updateService(Clock.Clock, (clock) =>
        observeSleeps(clock, { 1: Deferred.succeed(chatReady, undefined) }),
      ),
    );
    yield* Deferred.await(writeStarted);
    yield* relay.drain;
    const relinking = yield* relay
      .replacingLink(
        secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-2")),
      )
      .pipe(
        Effect.updateService(Clock.Clock, (clock) =>
          observeSleeps(clock, { 15_000: Deferred.succeed(relinkWaiting, undefined) }),
        ),
        Effect.forkChild,
      );
    yield* Deferred.await(relinkWaiting);
    // A chat's publish reads the link while the change waits for the acknowledgement.
    watchChat = true;
    const chats = yield* relay.publishThread(THREAD_ID).pipe(Effect.forkChild);
    yield* Deferred.await(chatReady);
    // Run the ready reader to its next suspension before releasing the write.
    yield* TestClock.adjust("1 millis");
    yield* Deferred.succeed(writing, undefined);
    yield* Fiber.join(relinking);
    yield* Fiber.join(chats);
    // regression: new readers overtook the waiting change, so the chat went to the old link.
    assert.deepEqual(
      publications
        .filter((entry) => entry.state?.threadId === THREAD_ID)
        .map((entry) => entry.authorization),
      ["Bearer credential-2"],
    );
  }),
);

it.effect("changes the link anyway once an acknowledgement is stuck past the bound", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n16", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const writeStarted = yield* Deferred.make<void>();
    const writeEnds = yield* Deferred.make<void>();
    const relinkWaiting = yield* Deferred.make<void>();
    const { relay, secrets } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // Accounts' write can't be interrupted, and doesn't end while the link changes.
        codeNoticeDelivered: () =>
          Deferred.succeed(writeStarted, undefined).pipe(
            Effect.andThen(Deferred.await(writeEnds)),
            Effect.uninterruptible,
          ),
      } as unknown as AccountsService["Service"],
    });
    yield* Effect.gen(function* () {
      yield* Deferred.await(writeStarted);
      const relinking = yield* relay
        .replacingLink(
          secrets.set(
            RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
            new TextEncoder().encode("credential-2"),
          ),
        )
        .pipe(
          Effect.updateService(Clock.Clock, (clock) =>
            observeSleeps(clock, { 15_000: Deferred.succeed(relinkWaiting, undefined) }),
          ),
          Effect.forkChild,
        );
      yield* Deferred.await(relinkWaiting);
      // regression: the change waited on Accounts' write for ever.
      yield* TestClock.adjust("15 seconds");
      yield* Fiber.join(relinking);
      assert.equal(
        new TextDecoder().decode(
          Option.getOrThrow(yield* secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET)),
        ),
        "credential-2",
      );
    }).pipe(Effect.ensuring(Deferred.succeed(writeEnds, undefined)));
  }),
);

it.effect("retries an acknowledgement Accounts couldn't write until it lands", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const notice = { noticeId: "n17", accountId: "acc_gov", text: "gov.il: x", at: NOW };
    const firstRetryScheduled = yield* Deferred.make<void>();
    const written = yield* Deferred.make<void>();
    let tries = 0;
    const { relay } = yield* makeTestRelay({
      readShell: () => Effect.succeed(null),
      accounts: {
        snapshot: Effect.succeed({
          approvals: [],
          handoffs: [],
          needsYou: [],
          codeNotices: [notice],
        }),
        changes: Stream.empty,
        // The write fails six times, more than the retry waits there are, then works.
        codeNoticeDelivered: () =>
          ++tries <= 6
            ? Effect.fail(new AccountsError({ reason: "unavailable", message: "Synthetic: disk." }))
            : Deferred.succeed(written, undefined).pipe(Effect.asVoid),
      } as unknown as AccountsService["Service"],
    }).pipe(
      Effect.updateService(Clock.Clock, (clock) =>
        observeSleeps(clock, { 1_000: Deferred.succeed(firstRetryScheduled, undefined) }),
      ),
    );
    yield* Deferred.await(firstRetryScheduled);
    yield* TestClock.adjust("23 minutes");
    yield* Deferred.await(written);
    // regression: write failures were swallowed as done, and the retries ran out.
    assert.equal(tries, 7);
    yield* relay.drain;
  }),
);
// SCIENT-FORK:END

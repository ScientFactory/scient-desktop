import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { initializeScientProject } from "@scientfactory/project-init";
import { skillReleaseKey, toSkillReleaseRef } from "@scientfactory/scient-skills";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { requireThreadScope, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import { scientInvocationForMcp } from "../../mcp/ScientMcpInvocation.ts";
import {
  listScientSkillsForInvocation,
  loadScientSkillForInvocation,
} from "../../mcp/toolkits/skills/handlers.ts";
import { formatScientCurrentInput as providerMessageTextWithAttachmentPaths } from "../../orchestration-v2/ScientCurrentInput.ts";
import { AcpProviderCapabilitiesV2 } from "@t3tools/provider-acp/server/adapter";
import { makeNativeSessionAdapterV2 } from "../../orchestration-v2/Adapters/NativeSessionAdapterV2.ts";
import { runDaemonWithOptions } from "../../orchestration-v2/EffectWorker.ts";
import {
  IdAllocatorV2,
  layer as idAllocatorLayer,
} from "@t3tools/provider-core/server/IdAllocator";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters as makeLayer } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { dispatchScientOperation } from "../operations/AgentOperationDispatcher.ts";
import {
  BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID,
  BUILT_IN_SKILL_RELEASES,
} from "./BuiltInSkillReleases.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScientSkillPolicy from "./ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "./ScientSkillRegistry.ts";
import * as ScientSkillSession from "./ScientSkillSession.ts";
import { prepareScientSkillTurn } from "./ScientSkillInvocation.ts";
import {
  enabledNativeSkillNamesFor,
  invalidateDeliveredSkillIndex,
  prepareScientV2SkillScope,
  prepareScientV2SkillScopeForSteer,
  validateScientV2SteerInput,
} from "./ScientV2SkillTurn.ts";

const registryLayer = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(
        HttpServer.HttpServer,
        HttpServer.HttpServer.of({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
          serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
        }),
      ),
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("empty-skill-scope-fixture")),
          getDescriptor: Effect.die("No environment descriptor needed"),
        }),
      ),
    ),
  ),
  Layer.provideMerge(McpProviderSessions.layer),
);
const emptyPolicy = { userSkills: [], projectSkills: [], trustedProjects: [] };
const emptyPlanner = ScientSkillSession.layer.pipe(
  Layer.provide(
    Layer.merge(
      ScientSkillRegistry.layerFromCatalog({ releases: [], diagnostics: [] }),
      ScientSkillPolicy.layerFromSnapshot(emptyPolicy),
    ),
  ),
);
const loadFor = Effect.fnUntraced(function* (scope: McpInvocationScope, name: string) {
  const threadScope = yield* requireThreadScope(scope, "skills.load");
  return yield* dispatchScientOperation("skills.load", loadScientSkillForInvocation({ name })).pipe(
    Effect.provideService(AgentInvocationContext, scientInvocationForMcp(threadScope)),
  );
});
const listFor = Effect.fnUntraced(function* (scope: McpInvocationScope) {
  const threadScope = yield* requireThreadScope(scope, "skills.list");
  return yield* dispatchScientOperation("skills.list", listScientSkillsForInvocation()).pipe(
    Effect.provideService(AgentInvocationContext, scientInvocationForMcp(threadScope)),
  );
});

// SCIENT-FORK: share the real native initial-open/ordinary-offer harness across skill policies.
it.live.each(
  (["codex", "cursor", "antigravity", "future-provider"] as const).map((driverName) => {
    const testName =
      driverName === "future-provider"
        ? "withholds initial skill authority for an injectable unknown driver on ordinary V2 native offers"
        : `replaces ${driverName} skills from nonempty to empty on ordinary V2 native offers`;

    return { caseTitle: testName, driverName, testName };
  }),
)("$caseTitle", ({ driverName, testName: _testName }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`empty-skills-${driverName}`);
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.promise(() => initializeScientProject({ root: cwd }));
      const skillPath = `${cwd}/.scient/skills/project-method`;
      yield* fs.makeDirectory(skillPath, { recursive: true });
      yield* fs.writeFileString(
        `${skillPath}/SKILL.md`,
        "---\nname: project-method\ndescription: Reviews bounded fixture evidence.\n---\n\n# Method\n\nPreserve the evidence.\n",
      );
      const allocator = yield* IdAllocatorV2;
      const registryContext = yield* Layer.build(registryLayer);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const mcpSessions = Context.get(registryContext, McpProviderSessions.McpProviderSessions);
      const issued = yield* Queue.unbounded<{
        request: McpSessionRegistry.McpCredentialRequest;
        config: McpProviderSession.McpProviderSessionConfig;
      }>();
      const observedRegistry = {
        ...registry,
        issue: (request: McpSessionRegistry.McpCredentialRequest) =>
          registry
            .issue(request)
            .pipe(
              Effect.tap((credential) =>
                Queue.offer(issued, { request, config: credential.config }),
              ),
            ),
      };
      const offered = yield* Queue.unbounded<{
        text: string;
        token: string;
        scope: McpInvocationScope;
      }>();
      const opened = yield* Queue.unbounded<{
        scope: McpInvocationScope;
        config: McpProviderSession.McpProviderSessionConfig;
      }>();
      const threadId = ThreadId.make(`empty-skills-${driverName}`);
      const instanceId = ProviderInstanceId.make(
        driverName === "future-provider" ? "future-provider_skills" : driverName,
      );
      const modelSelection = { instanceId, model: "empty-scope-fixture" };
      let opens = 0;
      const adapter = makeNativeSessionAdapterV2({
        instanceId,
        driver: ProviderDriverKind.make(driverName),
        mcpSessionInjection: true,
        capabilities: AcpProviderCapabilitiesV2,
        idAllocator: allocator,
        defaultCwd: cwd,
        continuations: { offer: () => Effect.die("No native continuation in this fixture") },
        open: (input, publish) =>
          Effect.gen(function* () {
            opens += 1;
            assert.isTrue(input.configureMcp);
            assert.equal(input.threadId, threadId);
            assert.equal(input.modelSelection.instanceId, instanceId);
            const config = yield* mcpSessions.read(input.threadId);
            assert.isDefined(config);
            const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");
            const initial = yield* registry.resolve(token);
            assert.isDefined(initial);
            yield* Queue.offer(opened, { scope: initial!, config: config! });
            return {
              nativeId: `empty-skills-native:${input.providerSessionId}`,
              nativeThreadKnown: true,
              resume: () => Effect.void,
              respond: () => Effect.die("No native question in this fixture"),
              interrupt: publish({ type: "terminal", status: "cancelled" }),
              send: (turn) =>
                Effect.gen(function* () {
                  const scope = yield* registry.resolve(token);
                  assert.isDefined(scope);
                  yield* Queue.offer(offered, {
                    text: yield* providerMessageTextWithAttachmentPaths({
                      ...turn.message,
                      attachmentsDir: cwd,
                    }).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
                    token,
                    scope: scope!,
                  });
                  yield* publish({ type: "terminal", status: "completed" });
                }),
            };
          }),
      });
      const serverSettingsLayer = ServerSettings.layerTest({
        enableAgentBrowserAccess: false,
        enableAgentDeviceAccess: false,
      }).pipe(Layer.orDie);
      const runtime = makeOrchestratorV2ReplayLayerWithRegistry(
        { name: `empty-skills-${driverName}`, runtimePolicyOverride: { cwd } },
        makeLayer([adapter]),
        {
          configureMcp: true,
          mcpSessionRegistryLayer: Layer.succeed(
            McpSessionRegistry.McpSessionRegistry,
            observedRegistry,
          ),
          mcpProviderSessionsLayer: Layer.succeed(
            McpProviderSessions.McpProviderSessions,
            mcpSessions,
          ),
          layerServerSettings: serverSettingsLayer,
          runEffectWorker: false,
        },
      ).pipe(Layer.provide(emptyPlanner), Layer.provide(serverSettingsLayer));
      yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const waitFor = Effect.fnUntraced(function* (
          predicate: (projection: OrchestrationV2ThreadProjection) => boolean,
        ) {
          const cursor = yield* orchestrator.getThreadEventSequence(threadId);
          const pull = yield* Stream.toPull(
            orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
          );
          const found = yield* Stream.concat(
            Stream.fromEffect(orchestrator.getThreadProjection(threadId)),
            Stream.fromPull(Effect.succeed(pull)).pipe(
              Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
            ),
          ).pipe(Stream.filter(predicate), Stream.runHead, Effect.timeout("10 seconds"));
          assert.isTrue(Option.isSome(found));
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create-${driverName}`),
          threadId,
          projectId: ProjectId.make(`project-${driverName}`),
          title: "Empty scope transition",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const dispatch = (label: string) =>
          orchestrator.dispatch({
            type: "message.dispatch" as const,
            commandId: CommandId.make(`dispatch-${driverName}-${label}`),
            threadId,
            messageId: MessageId.make(`message-${driverName}-${label}`),
            text:
              driverName === "future-provider" ? "Inspect this project." : `User request ${label}`,
            attachments: [],
            dispatchMode: { type: "start_immediately" as const },
            createdBy: "user" as const,
            creationSource: "web" as const,
          });
        yield* dispatch("first");
        const openedSession = yield* Queue.take(opened).pipe(Effect.timeout("10 seconds"));
        const initial = openedSession.scope;
        const issuance = yield* Queue.take(issued).pipe(Effect.timeout("10 seconds"));
        // V2 deliberately retains orchestration/worktree alongside the original tool policy.
        const genericCapabilities = [
          "orchestration",
          "worktree",
          "pull-requests",
          "issues",
          "documents:build",
          "compute",
          "transcription",
          "sources:read",
          "sources:write",
          "skills:write",
          "threads:read",
          // SCIENT-FORK:START — Scient Accounts: retain account grants during skill-scope changes.
          "accounts",
          // SCIENT-FORK:END
          // SCIENT-FORK:START — Scient WhatsApp: retain the WhatsApp grant during skill-scope changes.
          "whatsapp",
          // SCIENT-FORK:END
        ] as const;
        const expectedCapabilities = new Set([
          ...genericCapabilities,
          ...(driverName === "future-provider" ? [] : (["skills:read"] as const)),
        ]);
        assert.deepEqual(issuance.request.capabilities, expectedCapabilities);
        assert.deepEqual(issuance.config.capabilities, expectedCapabilities);
        assert.deepEqual(openedSession.config.capabilities, expectedCapabilities);
        assert.deepEqual(initial.capabilities, expectedCapabilities);
        assert.isFalse(issuance.request.browserToolsAvailable);
        assert.isUndefined(issuance.config.agentDeviceEnvironment);
        assert.isUndefined(openedSession.config.agentDeviceEnvironment);
        for (const binding of [issuance.request, issuance.config, openedSession.config]) {
          assert.equal(binding.threadId, threadId);
          assert.equal(binding.providerInstanceId, instanceId);
        }
        assert.equal(initial.thread?.threadId, threadId);
        assert.equal(initial.thread?.providerInstanceId, instanceId);
        assert.equal(initial.thread?.providerSessionId, issuance.config.providerSessionId);
        assert.equal(openedSession.config.providerSessionId, issuance.config.providerSessionId);
        if (driverName === "future-provider") {
          assert.isUndefined(issuance.request.skillScope);
          assert.isUndefined(initial.skillScope);
          const first = yield* Queue.take(offered).pipe(Effect.timeout("10 seconds"));
          assert.equal(first.text, "Inspect this project.");
          assert.notInclude(first.text, "Scient skill");
          assert.deepEqual(first.scope, initial);
          yield* waitFor(
            (projection) =>
              projection.providerTurns.length === 1 &&
              projection.providerTurns[0]!.status === "completed" &&
              projection.runs.length === 1 &&
              projection.runs[0]!.status === "completed",
          );
          assert.equal(opens, 1);
          assert.equal(yield* Queue.size(issued), 0);
          return;
        }
        assert.isTrue(initial.capabilities.has("skills:read"));
        assert.deepEqual(initial.skillScope, {
          catalog: { status: "pending" },
          releases: new Map(),
          skills: [],
        });
        assert.deepEqual(issuance.request.skillScope, initial.skillScope);
        const first = yield* Queue.take(offered).pipe(Effect.timeout("10 seconds"));
        assert.include(first.text, "User request first");
        assert.include(first.text, "[Scient skills for this turn (complete; 1 skill;");
        assert.include(first.text, "- project-method: Reviews bounded fixture evidence.");
        assert.deepEqual(
          first.scope.skillScope?.skills.map((skill) => skill.name),
          ["project-method"],
        );
        const descriptor = first.scope.skillScope!.skills[0]!;
        assert.deepEqual([...first.scope.skillScope!.releases.keys()], [descriptor.releaseKey]);
        const loaded = yield* loadFor(first.scope, "project-method");
        assert.equal(loaded.skill.releaseKey, descriptor.releaseKey);
        assert.include(loaded.instructions, "Preserve the evidence.");
        yield* waitFor((projection) =>
          projection.providerTurns.some((turn) => turn.status === "completed"),
        );
        yield* waitFor(
          (projection) =>
            projection.runs.length === 1 && projection.runs[0]!.status === "completed",
        );
        yield* fs.remove(skillPath, { recursive: true });
        yield* dispatch("second");
        const second = yield* Queue.take(offered).pipe(Effect.timeout("10 seconds"));
        assert.equal(second.token, first.token);
        assert.equal(opens, 1);
        assert.include(second.text, "User request second");
        assert.equal(second.scope.skillScope?.catalog?.status, "complete");
        assert.match(second.scope.skillScope!.catalog!.digest!, /^sha256:[0-9a-f]{64}$/u);
        assert.notEqual(
          second.scope.skillScope?.catalog?.digest,
          first.scope.skillScope?.catalog?.digest,
        );
        assert.deepEqual(second.scope.skillScope?.skills, []);
        assert.deepEqual(second.scope.skillScope?.releases, new Map());
        assert.include(second.text, "complete and empty (0 skills)");
        const listing = yield* listFor(second.scope);
        assert.deepEqual(listing.skills, []);
        if (listing.scope.status === "pending")
          return yield* Effect.die("The second turn must have a prepared skill scope");
        assert.equal(listing.scope.status, "complete");
        assert.isTrue(listing.scope.includesAllSkills);
        assert.equal(listing.scope.digest, second.scope.skillScope?.catalog?.digest);
        const denied = yield* loadFor(second.scope, "project-method").pipe(Effect.flip);
        assert.equal(denied._tag, "ScientSkillToolError");
        assert.propertyVal(denied, "code", "not-found");
        yield* waitFor(
          (projection) =>
            projection.providerTurns.length === 2 &&
            projection.providerTurns.every((turn) => turn.status === "completed"),
        );
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, idAllocatorLayer))),
  ),
);

const release = BUILT_IN_SKILL_RELEASES.find(
  (candidate) => candidate.name === "workspace-readiness-review",
)!;
const priorScope = prepareScientSkillTurn(
  "Previous turn",
  [
    {
      releaseKey: skillReleaseKey(release),
      id: release.id,
      name: release.name,
      description: release.description,
      origin: release.origin,
      activationScope: "user",
      invocationPolicy: "automatic",
    },
  ],
  new Map([[skillReleaseKey(release), release]]),
).skillScope;

it.effect.each([{ driver: "codex" }, { driver: "muse" }] as const)(
  "prepares both structural suffixes inertly and publishes the same selected scope once for $driver",
  ({ driver }) =>
    Effect.gen(function* () {
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make(`structural-skill-suffix-${driver}`);
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make(driver),
        capabilities: new Set(["skills:read"]),
      });
      yield* mcpSessions.set(issued.config);
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
      const before = yield* registry.resolve(token);
      const baseText = "[Scient selected skills for this turn:\nauthored marker\n]";
      const prepared = yield* prepareScientV2SkillScope({
        threadId,
        driver: ProviderDriverKind.make(driver),
        mcpSessionInjection: true,
        projectRoot: undefined,
        text: baseText,
        selectedScientSkillNames: [release.name],
      }).pipe(
        Effect.provideService(ScientSkillSession.ScientSkillSessionPlanner, {
          resolve: () =>
            Effect.succeed({
              delivery: "mcp" as const,
              catalogStatus: "complete" as const,
              skills: priorScope.skills,
              releases: priorScope.releases,
              diagnostics: [],
            }),
        }),
        Effect.ensuring(mcpSessions.clear(threadId)),
      );
      assert.equal(prepared.baseText, baseText);
      assert.equal(prepared.text, `${baseText}\n\n${prepared.runtimeInstruction}`);
      assert.include(
        prepared.runtimeInstruction!,
        "Scient skills for this turn (complete; 1 skill;",
      );
      assert.include(prepared.runtimeInstruction!, `- ${release.name}:`);
      assert.include(prepared.runtimeInstruction!, "Scient selected skills for this turn");
      assert.include(prepared.runtimeInstruction!, "scient_skill_load");
      assert.notInclude(prepared.runtimeInstruction!, "authored marker");
      assert.equal(
        prepared.textWithoutCatalogMarker,
        `${baseText}\n\n${prepared.runtimeInstructionWithoutCatalogMarker}`,
      );
      assert.notInclude(
        prepared.runtimeInstructionWithoutCatalogMarker!,
        "Scient skills for this turn",
      );
      assert.include(prepared.runtimeInstructionWithoutCatalogMarker!, "Scient selected skills");
      assert.deepEqual(yield* registry.resolve(token), before);
      yield* prepared.publish;
      const after = yield* registry.resolve(token);
      assert.deepEqual(after?.skillScope?.skills, priorScope.skills);
      assert.deepEqual(after?.skillScope?.releases, priorScope.releases);
      assert.notEqual(after?.skillScope?.catalog?.digest, before?.skillScope?.catalog?.digest);
    }).pipe(Effect.provide(registryLayer)),
);

const automaticSkill = (name: string, description: string, digestHex: string) => {
  const base = BUILT_IN_SKILL_RELEASES.find((candidate) => candidate.name === "statistics-review")!;
  const skillRelease = { ...base, name, description, digest: `sha256:${digestHex.repeat(64)}` };
  return {
    release: skillRelease,
    descriptor: {
      releaseKey: skillReleaseKey(skillRelease),
      id: skillRelease.id,
      name,
      description,
      origin: skillRelease.origin,
      activationScope: "user" as const,
      invocationPolicy: "automatic" as const,
    },
  };
};

it.effect("lists automatic skills once per provider session and catalog, then points back", () =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const threadId = ThreadId.make("skill-index-once");
    const stats = automaticSkill("stats-check", "Check the statistics in a results section.", "a");
    const numbers = automaticSkill(
      "numbers-check",
      "Recompute reported numbers from outputs.",
      "b",
    );
    const plannerFor = (skills: ReadonlyArray<ReturnType<typeof automaticSkill>>) => ({
      resolve: () =>
        Effect.succeed({
          delivery: "mcp" as const,
          catalogStatus: "complete" as const,
          skills: skills.map((skill) => skill.descriptor),
          releases: new Map(
            skills.map((skill) => [skill.descriptor.releaseKey, skill.release] as const),
          ),
          diagnostics: [],
        }),
    });
    const issue = Effect.fnUntraced(function* () {
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["skills:read"]),
      });
      yield* mcpSessions.set(issued.config);
    });
    const prepare = (
      text: string,
      skills: ReadonlyArray<ReturnType<typeof automaticSkill>>,
      messageId?: string,
    ) =>
      prepareScientV2SkillScope({
        threadId,
        driver: ProviderDriverKind.make("codex"),
        mcpSessionInjection: true,
        projectRoot: undefined,
        text,
        selectedScientSkillNames: [],
        ...(messageId === undefined ? {} : { messageId }),
      }).pipe(
        Effect.provideService(ScientSkillSession.ScientSkillSessionPlanner, plannerFor(skills)),
      );

    yield* issue();
    const first = yield* prepare("Check my results.", [stats]);
    assert.include(first.text, "- stats-check: Check the statistics in a results section.");
    assert.notInclude(first.textWithoutCatalogMarker!, "stats-check");
    // Publishing the scope is not delivery: a declined or failed turn never records the list.
    yield* first.publish;
    const retried = yield* prepare("Check my results.", [stats]);
    assert.include(retried.text, "- stats-check:");
    yield* retried.publish;
    yield* retried.recordCatalogDelivered;

    const followUp = yield* prepare("And the discussion?", [stats]);
    assert.notInclude(followUp.text, "- stats-check:");
    assert.include(followUp.text, "unchanged since the list an earlier turn gave (1 skill;");
    assert.include(followUp.text, "`scient_skills_list`");
    yield* followUp.recordCatalogDelivered;
    const stillUnchanged = yield* prepare("And the abstract?", [stats]);
    assert.include(stillUnchanged.text, "unchanged since the list an earlier turn gave");

    const changed = yield* prepare("Now the numbers.", [stats, numbers]);
    assert.include(changed.text, "- numbers-check: Recompute reported numbers from outputs.");
    yield* changed.recordCatalogDelivered;

    // A new provider session cannot see what the old one was told.
    yield* issue();
    const fresh = yield* prepare("Start again.", [stats, numbers], "message-1");
    assert.include(fresh.text, "- stats-check:");
    assert.include(fresh.text, "- numbers-check:");
    yield* fresh.recordCatalogDelivered;
    // A retry of the message that carried the list repeats the same full text; the next one does not.
    const retry = yield* prepare("Start again.", [stats, numbers], "message-1");
    assert.include(retry.text, "- stats-check:");
    const next = yield* prepare("Next.", [stats, numbers], "message-2");
    assert.include(next.text, "unchanged since the list an earlier turn gave");
    yield* mcpSessions.clear(threadId);
  }).pipe(Effect.provide(registryLayer)),
);

it.effect("replaces incomplete empty authority without claiming a complete empty catalog", () =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const threadId = ThreadId.make("incomplete-empty-skill-scope");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["skills:read"]),
      skillScope: priorScope,
    });
    yield* mcpSessions.set(issued.config);
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const before = yield* registry.resolve(token);
    const prepared = yield* prepareScientV2SkillScope({
      threadId,
      driver: ProviderDriverKind.make("codex"),
      mcpSessionInjection: true,
      projectRoot: undefined,
      text: "Next request",
      selectedScientSkillNames: [],
    }).pipe(
      Effect.provide(
        ScientSkillSession.layer.pipe(
          Layer.provide(
            Layer.merge(
              ScientSkillRegistry.layerFromCatalog({ releases: [release], diagnostics: [] }),
              ScientSkillPolicy.layerFromSnapshot(
                {
                  ...emptyPolicy,
                  userSkills: [
                    {
                      release: toSkillReleaseRef(release),
                      active: false,
                      invocationPolicy: "automatic",
                    },
                  ],
                },
                false,
              ),
            ),
          ),
        ),
      ),
      Effect.ensuring(mcpSessions.clear(threadId)),
    );
    // Like the start and steer callers, nothing changes until the caller publishes.
    assert.deepEqual(yield* registry.resolve(token), before);
    yield* prepared.publish;
    assert.include(
      prepared.text,
      "scope for this turn is incomplete; emptiness cannot be inferred",
    );
    assert.notInclude(prepared.text, "complete and empty");
    const scope = yield* registry.resolve(token);
    assert.isDefined(scope);
    assert.equal(scope!.skillScope?.catalog?.status, "incomplete");
    assert.deepEqual(scope!.skillScope?.releases, new Map());
    const listing = yield* listFor(scope!);
    assert.equal(listing.scope.status, "incomplete");
    const denied = yield* loadFor(scope!, release.name).pipe(Effect.flip);
    assert.equal(denied._tag, "ScientSkillToolError");
    assert.propertyVal(denied, "code", "not-found");
  }).pipe(Effect.provide(registryLayer)),
);

it.effect.each(
  [
    {
      label: "planner transport rejection",
      driver: "codex",
      injection: true,
      session: true,
      skillsGrant: true,
      plan: {
        delivery: "unsupported" as const,
        catalogStatus: "incomplete" as const,
        releases: new Map<string, typeof release>(),
        skills: [],
        diagnostics: [],
      },
    },
    {
      label: "unknown provider",
      driver: "future-provider",
      injection: true,
      session: true,
      skillsGrant: true,
    },
    {
      label: "no injection channel",
      driver: "codex",
      injection: false,
      session: true,
      skillsGrant: true,
    },
    {
      label: "missing skill grant",
      driver: "codex",
      injection: true,
      session: true,
      skillsGrant: false,
    },
    {
      label: "missing credential",
      driver: "codex",
      injection: true,
      session: false,
      skillsGrant: true,
    },
  ]
    .flatMap((negative) =>
      negative.driver === "codex" ? [negative, { ...negative, driver: "muse" }] : [negative],
    )
    .map((negative) => {
      const forcedPlan = "plan" in negative ? negative.plan : undefined;

      return {
        caseTitle: `withholds empty scope injection for ${negative.driver}: ${negative.label}`,
        negative,
        forcedPlan,
      };
    }),
)("$caseTitle", ({ negative, forcedPlan }) =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const threadId = ThreadId.make(`empty-skill-negative-${negative.driver}-${negative.label}`);
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make(negative.driver),
      capabilities: new Set(negative.skillsGrant ? ["skills:read"] : []),
      skillScope: priorScope,
    });
    if (negative.session) yield* mcpSessions.set(issued.config);
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const before = yield* registry.resolve(token);
    const prepared = yield* prepareScientV2SkillScope({
      threadId,
      driver: ProviderDriverKind.make(negative.driver),
      mcpSessionInjection: negative.injection,
      projectRoot: undefined,
      text: "Untouched user request",
      selectedScientSkillNames: [],
    }).pipe(
      Effect.provide(
        forcedPlan === undefined
          ? emptyPlanner
          : Layer.succeed(ScientSkillSession.ScientSkillSessionPlanner, {
              resolve: () => Effect.succeed(forcedPlan),
            }),
      ),
      Effect.ensuring(mcpSessions.clear(threadId)),
    );
    yield* prepared.publish;
    assert.equal(prepared.text, "Untouched user request");
    assert.deepEqual(yield* registry.resolve(token), before);
  }).pipe(Effect.provide(registryLayer)),
);

const builtInPlannerLayer = ScientSkillSession.layer.pipe(
  Layer.provide(
    Layer.merge(
      ScientSkillRegistry.layerFromCatalog(
        { releases: BUILT_IN_SKILL_RELEASES, diagnostics: [] },
        BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID,
      ),
      ScientSkillPolicy.layerFromSnapshot(emptyPolicy),
    ),
  ),
);

const fakeProvider = (
  instanceId: string,
  skills: ServerProvider["skills"],
  workspaceSnapshots?: ServerProvider["workspaceSnapshots"],
): ServerProvider =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    provider: ProviderDriverKind.make("codex"),
    enabled: true,
    skills,
    ...(workspaceSnapshots === undefined ? {} : { workspaceSnapshots }),
  }) as unknown as ServerProvider;

it.effect(
  "enforces one effective scope across disabledSkills, explicit selection, and per-instance workspace native skills",
  () =>
    Effect.gen(function* () {
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make("effective-skill-scope-test");
      const codexMain = ProviderInstanceId.make("codex-main");
      const codexOther = ProviderInstanceId.make("codex-other");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: codexMain,
        capabilities: new Set(["skills:read"]),
        skillScope: priorScope,
      });
      yield* mcpSessions.set({
        ...issued.config,
        tools: { servers: [], disabledSkills: ["grill-me"], fingerprint: "d1" },
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

      const providers: ReadonlyArray<ServerProvider> = [
        fakeProvider(
          "codex-main",
          [
            { name: "latex-authoring", path: "/global/latex", scope: "user", enabled: true },
            { name: "pdf-authoring", path: "/global/pdf", scope: "user", enabled: false },
          ],
          [
            {
              cwd: "/repo/wt-a",
              checkedAt: "2026-12-06T00:00:00.000Z",
              skills: [
                {
                  name: "references",
                  path: "/repo/wt-a/.agents/references",
                  scope: "project",
                  enabled: true,
                },
              ],
              slashCommands: [],
              models: [],
            },
            {
              cwd: "/repo/wt-pending",
              slashCommandsPending: true,
              checkedAt: "2026-12-06T00:00:00.000Z",
              skills: [
                { name: "overleaf-sync", path: "/pending", scope: "project", enabled: true },
              ],
              slashCommands: [],
              models: [],
            },
          ],
        ),
        fakeProvider("codex-other", [
          { name: "statistics-review", path: "/other/stats", scope: "user", enabled: true },
        ]),
      ];

      // Native inventory selection: exact instance & ready workspace; pending falls back to global.
      assert.deepEqual(enabledNativeSkillNamesFor(providers, codexMain, "/repo/wt-a"), [
        "references",
      ]);
      assert.deepEqual(enabledNativeSkillNamesFor(providers, codexMain, "/repo/wt-pending"), [
        "latex-authoring",
      ]);
      assert.deepEqual(enabledNativeSkillNamesFor(providers, codexOther, "/repo/wt-a"), [
        "statistics-review",
      ]);

      const mockProviderRegistry = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed(providers),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

      // 1. Disabled skill ("grill-me") is refused by map, list, and load even when explicitly selected;
      //    native-shadowed ("references") is excluded; explicit-only ("teach") wins when selected;
      //    another instance's native skill ("statistics-review") is NOT excluded.
      const prepared = yield* prepareScientV2SkillScope({
        threadId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codexMain,
        mcpSessionInjection: true,
        projectRoot: "/repo/wt-a",
        text: "Review this paper",
        selectedScientSkillNames: ["grill-me", "teach"],
        messageId: "msg-1",
      }).pipe(Effect.provide(Layer.merge(builtInPlannerLayer, mockProviderRegistry)));
      yield* prepared.publish;
      assert.notInclude(prepared.text, "- grill-me:");
      assert.notInclude(prepared.text, "- references:");
      assert.include(prepared.text, "- statistics-review:");
      assert.include(prepared.text, "`teach` (selected by the user)");

      const scope = (yield* registry.resolve(token))!;
      const listed = yield* listFor(scope);
      const listedNames = listed.skills.map((skill) => skill.name);
      assert.notInclude(listedNames, "grill-me");
      assert.notInclude(listedNames, "references");
      assert.include(listedNames, "statistics-review");
      assert.include(listedNames, "teach");

      const deniedDisabled = yield* loadFor(scope, "grill-me").pipe(Effect.flip);
      assert.equal(deniedDisabled._tag, "ScientSkillToolError");
      assert.equal(deniedDisabled.message, "grill-me is turned off for this project.");
      const loadedExplicit = yield* loadFor(scope, "teach");
      assert.equal(loadedExplicit.skill.name, "teach");

      // 1b. Explicitly selecting a native-shadowed Scient skill ("references") wins over native dedupe
      //     in both the turn loading instruction and MCP list/load (while disabled "grill-me" stays blocked).
      const explicitShadowed = yield* prepareScientV2SkillScope({
        threadId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codexMain,
        mcpSessionInjection: true,
        projectRoot: "/repo/wt-a",
        text: "Check citations with Scient references",
        selectedScientSkillNames: ["references", "grill-me"],
        messageId: "msg-1b",
      }).pipe(Effect.provide(Layer.merge(builtInPlannerLayer, mockProviderRegistry)));
      yield* explicitShadowed.publish;
      assert.include(explicitShadowed.text, "`references` (selected by the user)");
      assert.notInclude(explicitShadowed.text, "`grill-me` (selected by the user)");
      const shadowedScope = (yield* registry.resolve(token))!;
      const shadowedList = yield* listFor(shadowedScope);
      assert.include(
        shadowedList.skills.map((skill) => skill.name),
        "references",
      );
      assert.notInclude(
        shadowedList.skills.map((skill) => skill.name),
        "grill-me",
      );
      const loadedShadowed = yield* loadFor(shadowedScope, "references");
      assert.equal(loadedShadowed.skill.name, "references");

      // 2. Switching worktree to pending snapshot falls back to global native skills without blocking,
      //    and re-enabling grill-me restores it to map + list/load.
      const reenabled = yield* prepareScientV2SkillScope({
        threadId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codexMain,
        mcpSessionInjection: true,
        projectRoot: "/repo/wt-pending",
        text: "Next turn after worktree switch",
        selectedScientSkillNames: [],
        disabledSkills: [],
        messageId: "msg-2",
      }).pipe(Effect.provide(Layer.merge(builtInPlannerLayer, mockProviderRegistry)));
      yield* reenabled.publish;
      assert.include(reenabled.text, "- grill-me:");
      assert.include(reenabled.text, "- references:");
      assert.notInclude(reenabled.text, "- latex-authoring:");
      assert.include(reenabled.text, "- overleaf-sync:");
      const scope2 = (yield* registry.resolve(token))!;
      const listed2 = yield* listFor(scope2);
      assert.include(
        listed2.skills.map((skill) => skill.name),
        "grill-me",
      );

      yield* mcpSessions.clear(threadId);
    }).pipe(Effect.provide(registryLayer)),
);

it.effect(
  "binds delivery receipts to context generation across compaction races, steer, rejection, and size fallback",
  () =>
    Effect.gen(function* () {
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make("generation-receipt-test");
      const instanceId = ProviderInstanceId.make("codex");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: instanceId,
        capabilities: new Set(["skills:read"]),
        skillScope: priorScope,
      });
      yield* mcpSessions.set(issued.config);

      const prepareTurn = (messageId: string, text = "Check references") =>
        prepareScientV2SkillScope({
          threadId,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: instanceId,
          mcpSessionInjection: true,
          projectRoot: undefined,
          text,
          selectedScientSkillNames: [],
          messageId,
        }).pipe(Effect.provide(builtInPlannerLayer));

      // 1. Rejected input: recordCatalogDelivered is never called -> next turn still gets full map.
      const rejected = yield* prepareTurn("msg-rejected");
      assert.include(rejected.text, "- references:");
      const afterRejected = yield* prepareTurn("msg-after-rejected");
      assert.include(afterRejected.text, "- references:");

      // 2. Compaction racing delivery: prepare turn, compaction invalidates BEFORE recordCatalogDelivered runs.
      const raced = yield* prepareTurn("msg-raced");
      assert.include(raced.text, "- references:");
      invalidateDeliveredSkillIndex(threadId);
      yield* raced.recordCatalogDelivered; // stale generation: must NOT store receipt
      const afterRace = yield* prepareTurn("msg-after-race");
      assert.include(afterRace.text, "- references:");
      assert.notInclude(afterRace.text, "unchanged since the list");

      // 3. Normal acceptance records receipt -> warm turn gets "unchanged".
      yield* afterRace.recordCatalogDelivered;
      const warm = yield* prepareTurn("msg-warm");
      assert.include(warm.text, "unchanged since the list");
      assert.notInclude(warm.text, "- references:");

      // 4. Steer after compaction gets full skill map again.
      invalidateDeliveredSkillIndex(threadId);
      const planner = yield* ScientSkillSession.ScientSkillSessionPlanner.pipe(
        Effect.provide(builtInPlannerLayer),
      );
      const steerAfterCompact = yield* prepareScientV2SkillScopeForSteer({
        threadId,
        session: {
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: instanceId,
          mcpSessionInjection: true,
          providerSession: { cwd: "/tmp" },
        },
        message: {
          id: MessageId.make("msg-steer-compact"),
          text: "Steer right after compaction",
          selectedScientSkillNames: [],
        },
        skillPlanner: planner,
      });
      assert.include(steerAfterCompact.text, "- references:");
      assert.notInclude(steerAfterCompact.text, "unchanged since the list");

      // 5. Size fallback drops catalog marker; recordCatalogDelivered is skipped -> next turn gets full map.
      const bigText = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 20);
      const oversized = yield* prepareTurn("msg-oversized", bigText);
      assert.isDefined(oversized.textWithoutCatalogMarker);
      let usedFallback: string | undefined;
      yield* validateScientV2SteerInput({
        prepared: oversized,
        attachments: [],
        attachmentsDir: "/tmp",
        useFallback: (fallback) => {
          usedFallback = fallback;
        },
      }).pipe(Effect.provide(NodeServices.layer));
      assert.equal(usedFallback, bigText);
      const afterFallback = yield* prepareTurn("msg-after-fallback");
      assert.include(afterFallback.text, "- references:");

      yield* mcpSessions.clear(threadId);
    }).pipe(Effect.provide(registryLayer)),
);

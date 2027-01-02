import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
/** Controlled native Pi JSONL peer; real adapter, manager, worker and file-backed V2 SQL. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { layerFromMigratedPath as makeSqlitePersistenceLive } from "../testUtils/migratedDatabaseFile.ts";
import * as ServerConfig from "../config.ts";
import { makeScientPiAdapterV2 } from "./Adapters/ScientPiAdapter.testkit.ts";
import * as ScientTestProviderHost from "../../testkit/ScientTestProviderHost.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProjectStore from "./ProjectStore.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { layerFromAdaptersEffect as makeLayerEffect } from "./ProviderAdapterRegistry.ts";
import {
  layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry,
  makeReplayServerConfig,
} from "../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeWire = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String })),
);
const outer = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
);
const known = {
  status: "known",
  source: "provider",
  checkedAt: "2026-10-05T00:00:00Z",
  stale: false,
  supported: true,
  levels: ["off", "high"],
  defaultLevel: "high",
};

const nativeScenario = (
  name: string,
  initialLevel: "off" | "high",
  metadata: typeof known,
  selectionOptions?: ModelSelection["options"],
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* checkpointWorkspace(`pi-observed-${name}`, {
      "fixture.txt": "Synthetic Pi observation\n",
    });
    const profile = yield* fs.makeTempDirectoryScoped({ prefix: "pi-observed-profile-" });
    const control = `${profile}/control.json`;
    const wire = `${profile}/wire.jsonl`;
    const script = `${profile}/peer.cjs`;
    const binary = `${profile}/pi-peer.sh`;
    const instanceId = ProviderInstanceId.make(`pi-observed-${name}`);
    const threadId = ThreadId.make(`pi-observed-${name}`);
    const projectId = ProjectId.make(`pi-observed-${name}`);
    const selection: ModelSelection = {
      instanceId,
      model: "fixture/model",
      ...(selectionOptions === undefined ? {} : { options: selectionOptions }),
    };
    yield* fs.writeFileString(control, json({ metadata, thinkingLevel: initialLevel }));
    yield* fs.writeFileString(wire, "");
    yield* fs.writeFileString(
      script,
      `const fs=require('node:fs'),rl=require('node:readline');
const args=process.argv.slice(2),file=args[args.indexOf('--session')+1],sessionId='00000000-0000-4000-8000-000000000598';
if(!file)throw Error('Missing private session path');
if(!fs.existsSync(file)||!fs.readFileSync(file,'utf8').trim())fs.writeFileSync(file,JSON.stringify({type:'session',id:sessionId})+'\\n');
let level=${json(initialLevel)},count=0;
const emit=x=>process.stdout.write(JSON.stringify(x)+'\\n');
const state=()=>{const c=JSON.parse(fs.readFileSync(process.env.PI_EFFORT_CONTROL,'utf8'));return {sessionFile:c.foreign?file+'.foreign':file,sessionId,model:{provider:'fixture',id:'model',contextWindow:32000,input:['text'],...(c.metadata?{reasoningMetadata:c.metadata}:{})},thinkingLevel:c.overrideLevel??level,isStreaming:false,isCompacting:false,messageCount:count,pendingMessageCount:0};};
rl.createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);fs.appendFileSync(process.env.PI_EFFORT_WIRE,JSON.stringify(r)+'\\n');let data={};
if(r.type==='get_state')data=state();
if(r.type==='get_available_models')data={models:[state().model]};
if(r.type==='get_commands')data={commands:[]};
if(r.type==='set_model')data=state().model;
if(r.type==='get_available_thinking_levels')data={levels:['off','high']};
if(r.type==='set_thinking_level')level=r.level;
if(r.type==='get_session_stats')data={sessionId,sessionFile:file,toolCalls:0,tokens:{input:1,output:1,cacheRead:0,cacheWrite:0,total:2}};
if(r.type==='get_entries')data={entries:[]};
if(r.type==='get_messages')data={messages:[]};
if(r.type==='prompt'){count++;emit({type:'response',command:'prompt',success:true});emit({type:'agent_start'});const message={role:'assistant',content:[{type:'text',text:'Native synthetic answer '+count}],stopReason:'stop',usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2}};emit({type:'message_start',message});emit({type:'message_end',message});emit({type:'agent_end',messages:[message],willRetry:false});emit({type:'agent_settled'});return;}
if(r.id)emit({type:'response',id:r.id,command:r.type,success:true,data});
});`,
    );
    const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
    yield* fs.writeFileString(
      binary,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
    );
    yield* fs.chmod(binary, 0o755);
    const config = yield* makeReplayServerConfig(`pi-observed-${name}`);
    yield* Effect.addFinalizer(() =>
      fs.remove(config.baseDir, { recursive: true }).pipe(Effect.orDie),
    );
    const configLayer = Layer.succeed(ServerConfig.ServerConfig, config);
    const database = makeSqlitePersistenceLive(`${profile}/state.sqlite`).pipe(
      Layer.provide(outer),
    );
    const adapterServices = ScientTestProviderHost.layer.pipe(
      Layer.provideMerge(Layer.merge(outer, configLayer)),
    );
    const registry = makeLayerEffect(
      Effect.gen(function* () {
        const adapter = yield* makeScientPiAdapterV2({
          instanceId,
          settings: { enabled: true, binaryPath: binary, launchArgs: "", customModels: [] },
          environment: {
            HOME: profile,
            PATH: (yield* HostProcess.Environment).PATH,
            PI_EFFORT_CONTROL: control,
            PI_EFFORT_WIRE: wire,
          },
          continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
        });
        return [adapter];
      }).pipe(Effect.provide(adapterServices)),
    );
    const runtime = makeOrchestratorV2ReplayLayerWithRegistry(
      { name: `pi-observed-${name}` },
      registry,
      { databaseLayer: database, layerServerConfig: configLayer },
    );
    const result = yield* Effect.gen(function* () {
      const orchestrator = yield* OrchestratorV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`pi-observed-project-${name}`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Synthetic Pi",
          workspaceRoot: cwd,
          defaultModelSelection: selection,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`pi-observed-create-${name}`),
        threadId,
        projectId,
        title: "Synthetic Pi",
        modelSelection: selection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const waitFor = (predicate: (p: OrchestrationV2ThreadProjection) => boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
            const pull = yield* Stream.toPull(
              orchestrator.streamStoredEventsFrom({ threadId, afterSequence }),
            );
            const first = yield* orchestrator.getThreadProjection(threadId);
            const found = yield* Stream.concat(
              Stream.succeed(first),
              Stream.fromPull(Effect.succeed(pull)).pipe(
                Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
              ),
            ).pipe(Stream.filter(predicate), Stream.runHead, Effect.timeout("10 seconds"));
            return yield* Option.match(found, {
              onNone: () => Effect.die("No decisive projection"),
              onSome: Effect.succeed,
            });
          }),
        );
      const send = (n: number) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`pi-observed-send-${name}-${n}`),
          messageId: MessageId.make(`pi-observed-message-${name}-${n}`),
          threadId,
          text: `Synthetic observation ${n}`,
          dispatchMode: { type: "start_immediately" },
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        });
      yield* send(1);
      return { completed: yield* waitFor((p) => p.runs[0]?.status === "completed") };
    }).pipe(Effect.scoped, Effect.provide(runtime));
    const reopened = yield* Effect.gen(function* () {
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const before = yield* projection.getThreadProjection(threadId);
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      assert.isTrue((yield* maintenance.rebuild).valid);
      const after = yield* projection.getThreadProjection(threadId);
      assert.deepEqual(after.providerTurns, before.providerTurns);
      return after;
    }).pipe(
      Effect.scoped,
      Effect.provide(
        ProjectionReplay.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
              Layer.provideMerge(
                makeSqlitePersistenceLive(`${profile}/state.sqlite`).pipe(Layer.provide(outer)),
              ),
            ),
          ),
        ),
      ),
    );
    const requests = (yield* fs.readFileString(wire))
      .trim()
      .split("\n")
      .map((line) => decodeWire(line));
    return { ...result, reopened, requests };
  });

it.live(
  "records correlated explicit-default native effort without inventing policy or acceptance",
  () =>
    nativeScenario("explicit-default", "off", known, [
      { id: "thinkingLevel", value: "default" },
    ]).pipe(
      Effect.map(({ completed, reopened, requests }) => {
        assert.equal(completed.providerTurns[0]?.observedEffort, "high");
        assert.equal(reopened.providerTurns[0]?.observedEffort, "high");
        assert.equal(completed.providerTurns[0]?.nativeAcceptance, "accepted");
        assert.equal(completed.runs[0]?.modelSelection?.model, "fixture/model");
        assert.lengthOf(
          requests.filter((r) => r.type === "prompt"),
          1,
        );
      }),
      Effect.scoped,
      Effect.provide(outer),
    ),
);

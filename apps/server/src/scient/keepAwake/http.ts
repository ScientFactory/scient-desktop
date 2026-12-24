import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { failEnvironmentInternal, requireEnvironmentScope } from "../../auth/http.ts";
import * as AnalysisService from "../analysis/AnalysisService.ts";
import * as ComputeSessionService from "../compute/ComputeSessionService.ts";
import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { TranscriptionJobs } from "../../transcription/TranscriptionJobs.ts";
import { TerminalManager } from "../../terminal/Manager.ts";
import { WhatsAppTalk } from "../whatsapp/WhatsAppTalk.ts";
import { canRestart } from "./restart.ts";
import * as KeepAwakeService from "./KeepAwakeService.ts";

export const scientKeepAwakeHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "scientKeepAwake",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* KeepAwakeService.KeepAwakeService;
    const compute = yield* ComputeSessionService.ComputeSessionService;
    const analysis = yield* AnalysisService.AnalysisService;
    const policy = yield* BackgroundPolicy;
    const store = yield* ProjectionStoreV2;
    const terminals = yield* TerminalManager;
    const talk = yield* WhatsAppTalk;
    const transcription = yield* TranscriptionJobs;
    const readiness = Effect.fn("automaticUpdate.readiness")(
      function* (localSession: AuthSessionId) {
        if ((yield* compute.activeWork) || (yield* analysis.activeRunCount)) return false;
        if (!(yield* transcription.canRestart) || !(yield* talk.canRestart)) return false;
        if (yield* terminals.hasActiveSubprocess({ forRestart: true })) return false;
        // The shell index includes queued and waiting runs, unlike the sleep-prevention count.
        const candidates = (yield* store.listActiveShellIndex()).filter((row) => row.mayBeLive);
        const threads =
          candidates.length === 0
            ? []
            : (yield* store.getShellSnapshot({ threadIds: candidates.map((row) => row.id) }))
                .threads;
        return (
          threads.length === candidates.length &&
          canRestart(
            localSession,
            threads,
            yield* terminals.listMetadata,
            (yield* policy.snapshot).leases,
          )
        );
      },
      Effect.orElseSucceed(() => false),
    );
    return handlers
      .handle("automaticUpdate", () =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.flatMap((session) => readiness(session.sessionId)),
          Effect.map((safe) => ({ safe })),
        ),
      )
      .handle("work", () =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.andThen(service.work),
          Effect.catchTags({
            KeepAwakeWorkError: (cause) =>
              failEnvironmentInternal("orchestration_thread_snapshot_failed", cause),
          }),
        ),
      )
      .handle("computeActiveWork", () =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.andThen(Effect.all([compute.activeWork, analysis.activeRunCount])),
          Effect.map(([sessions, files]) => ({ count: sessions + files })),
        ),
      );
  }),
).pipe(Layer.provide(KeepAwakeService.layer));

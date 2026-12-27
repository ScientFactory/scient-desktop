import { assert, it } from "@effect/vitest";
import { EventId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeRunOutcomeRecorder } from "./RunMetrics.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const threadId = ThreadId.make("thread:metrics:scient");

// Exported metrics must not carry a user's custom instance or model names.
it.effect("bounds custom instance and model labels without exporting their identifiers", () =>
  Effect.gen(function* () {
    const recorder = makeRunOutcomeRecorder(() => Effect.succeed(false));
    const instanceId = ProviderInstanceId.make("private-customer-runtime");
    const event: OrchestrationV2StoredEvent = {
      sequence: 1,
      commandId: null,
      event: {
        type: "run.updated",
        id: EventId.make("event:metrics:private"),
        threadId,
        occurredAt: at("2026-10-19T12:00:00.000Z"),
        payload: {
          id: RunId.make("run:metrics:private"),
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "private-project-model" },
          requestedAt: at("2026-10-19T12:00:00.000Z"),
          status: "failed",
          startedAt: null,
          completedAt: at("2026-10-19T12:01:00.000Z"),
        } as OrchestrationV2Run,
      },
    };
    const [outcome] = yield* recorder.prepare([event]);
    assert.deepStrictEqual(Object.fromEntries(outcome!.attributes), {
      provider: "other",
      modelFamily: "other",
      outcome: "failed",
      delegated: "false",
    });
  }),
);

import { assert, it } from "@effect/vitest";
import { ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

it.effect.each([
  { title: "a newer run keeps its provider", selectedOrdinal: 2, reportingOrdinal: 1, kept: true },
  // regression: a restart keeps the ordinal, so the old provider's report took the thread back.
  { title: "so does a run a restart moved", selectedOrdinal: 1, reportingOrdinal: 1, kept: true },
  { title: "an older run does not", selectedOrdinal: 1, reportingOrdinal: 2, kept: false },
])(
  "a session's own update leaves the selection right: $title",
  ({ selectedOrdinal, reportingOrdinal, kept }) =>
    Effect.gen(function* () {
      const sink = yield* EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:selection");
      const runId = RunId.make("run:selected");
      const reporting = makeProviderThread(threadId, ProviderThreadId.make("reporting"), now, {
        lastRunOrdinal: reportingOrdinal,
      });
      const selected = makeProviderThread(threadId, ProviderThreadId.make("selected"), now, {
        lastRunOrdinal: selectedOrdinal,
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("created", makeThread(threadId, now)),
          providerThreadUpdatedEvent("reporting", reporting),
          runEvent(
            "run",
            "run.created",
            makeRun(threadId, runId, now, {
              ordinal: selectedOrdinal,
              providerThreadId: selected.id,
            }),
          ),
          providerThreadUpdatedEvent("selected", selected),
        ],
      });
      const later = DateTime.add(now, { seconds: 1 });
      const stored = yield* sink.write({
        keepNewerRunSelected: true,
        events: [
          providerThreadUpdatedEvent("report", {
            ...reporting,
            updatedAt: later,
            pendingBackgroundTasks: [],
          }),
        ],
      });
      assert.lengthOf(stored, 1);
      const { thread, providerThreads } = yield* (yield* ProjectionStoreV2).getThreadProjection(
        threadId,
      );
      assert.deepEqual(providerThreads.find((row) => row.id === reporting.id)?.updatedAt, later);
      assert.deepEqual(thread.updatedAt, kept ? now : later);
      assert.equal(thread.activeProviderThreadId, kept ? selected.id : reporting.id);
    }).pipe(Effect.provide(Layer.fresh(makePersistenceLayers().layerAll))),
);

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  archivedRelationshipRefreshSignal,
  archivedRelationshipRevision,
} from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { archivedRelationshipQuery } from "./archivedRelationshipQuery";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("current");

it("waits for negotiation and requests the shared unfiltered archive only on legacy hosts", () => {
  expect(archivedRelationshipQuery(threadId, null, null)).toBeNull();
  expect(archivedRelationshipQuery(threadId, null, false)).toEqual({});
  expect(archivedRelationshipQuery(threadId, null, true)).toEqual({
    relationships: { threadId, linkedThreadIds: [] },
  });
});

it("includes only linked transfer endpoints and delegated agents, once, in cache-stable order", () => {
  const projection = {
    subagents: [
      { childThreadId: ThreadId.make("agent") },
      { childThreadId: null },
      { childThreadId: ThreadId.make("target") },
    ],
    contextTransfers: [
      { sourceThreadId: ThreadId.make("source"), targetThreadId: threadId },
      { sourceThreadId: threadId, targetThreadId: ThreadId.make("target") },
      { sourceThreadId: ThreadId.make("source"), targetThreadId: ThreadId.make("unrelated") },
    ],
  };
  expect(archivedRelationshipQuery(threadId, projection, true)?.relationships).toEqual({
    threadId,
    linkedThreadIds: ["agent", "source", "target"],
  });
});

it("refreshes both open relationship scopes after local restores and remote removals, not other hosts", () => {
  const registry = AtomRegistry.make();
  try {
    const removals = Atom.make<ReadonlyMap<ThreadId, number>>(new Map());
    const signals = [environmentId, environmentId, EnvironmentId.make("remote")].map((id) =>
      archivedRelationshipRefreshSignal(
        id,
        id === environmentId ? removals : Atom.make(new Map<ThreadId, number>()),
      ),
    );
    const counts = signals.map(() => 0);
    signals.forEach((signal, index) =>
      registry.subscribe(signal, () => {
        counts[index] = (counts[index] ?? 0) + 1;
      }),
    );
    registry.update(archivedRelationshipRevision(environmentId), (revision) => revision + 1);
    expect(counts).toEqual([1, 1, 0]);
    registry.set(removals, new Map([[threadId, 2]]));
    expect(counts).toEqual([2, 2, 0]);
  } finally {
    registry.dispose();
  }
});

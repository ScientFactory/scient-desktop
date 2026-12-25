import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { createScientConnectReconcile } from "./connectHost";

type Status = AsyncResult.AsyncResult<ScientConnectHostStatus, never>;

// regression: an unanswered status fell back to T3's unlink, which a computer that sets itself up undoes
it.each<{ readonly answer: string; readonly status: Status; readonly unlinks: number }>([
  { answer: "has not answered", status: AsyncResult.initial(true), unlinks: 0 },
  {
    answer: "failed to answer",
    status: AsyncResult.failure(Cause.die(new Error("Connection lost"))),
    unlinks: 0,
  },
  {
    answer: "is too old to answer",
    status: AsyncResult.failure(Cause.die("Unknown request tag: scientConnect.status")),
    unlinks: 1,
  },
])("turns off a computer that $answer with $unlinks unlinks", async ({ status, unlinks }) => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    const unlink = vi.fn(async () => AsyncResult.success({ ok: true }));
    const client = {
      resolve: mSource,
      hasScope: () => true,
      canConfigureRelay: () => true,
      readState: () => null,
      refreshState: () => {},
      readClerkToken: async () => null,
      unlink,
      refreshRelayEnvironments: async () => AsyncResult.success(undefined),
      onTunnelsChanged: () => {},
    };
    const change = createScientConnectReconcile(registry, () => Atom.make(status))(
      {
        environmentId: EnvironmentId.make("computer"),
        desired: { managedTunnel: false, publish: false },
        relayProviderKind: undefined,
        throughTunnel: false,
      },
      client as unknown as Parameters<ReturnType<typeof createScientConnectReconcile>>[1],
    );
    await vi.advanceTimersByTimeAsync(3_100);
    expect((await change).kind).toBe(unlinks === 0 ? "failed" : "saved");
    expect(unlink).toHaveBeenCalledTimes(unlinks);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});

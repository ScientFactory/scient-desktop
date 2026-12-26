import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import * as Cause from "effect/Cause";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { createScientConnectReconcile } from "./connectHost";

type Status = AsyncResult.AsyncResult<ScientConnectHostStatus, Cause.NoSuchElementError>;

const UNMANAGED = { managed: false } as ScientConnectHostStatus;

async function turnOff(registry: AtomRegistry.AtomRegistry, status: Atom.Atom<Status>) {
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
  const result = await createScientConnectReconcile(registry, () => status)(
    {
      environmentId: EnvironmentId.make("computer"),
      desired: { managedTunnel: false, publish: false },
      relayProviderKind: undefined,
      throughTunnel: false,
    },
    client as unknown as Parameters<ReturnType<typeof createScientConnectReconcile>>[1],
  );
  return { kind: result.kind, unlinks: unlink.mock.calls.length };
}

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
    const change = turnOff(registry, Atom.make(status));
    await vi.advanceTimersByTimeAsync(3_100);
    expect(await change).toEqual({ kind: unlinks === 0 ? "failed" : "saved", unlinks });
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});

// regression: a mounted status that had failed was read again without asking the computer again
it("asks again for a status that failed", async () => {
  const registry = AtomRegistry.make();
  let asked = 0;
  // An open subscription, as the computer's status is.
  const status = Atom.make(
    Stream.suspend(() =>
      asked++ === 0
        ? Stream.die(new Error("Connection lost"))
        : Stream.concat(Stream.succeed(UNMANAGED), Stream.never),
    ),
  );
  try {
    registry.mount(status);
    await vi.waitFor(() => expect(registry.get(status)._tag).toBe("Failure"));
    expect(await turnOff(registry, status)).toEqual({ kind: "saved", unlinks: 1 });
    expect(asked).toBe(2);
  } finally {
    registry.dispose();
  }
});

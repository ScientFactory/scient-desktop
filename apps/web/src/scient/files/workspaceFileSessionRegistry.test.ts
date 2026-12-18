import "fake-indexeddb/auto";
import { EnvironmentId } from "@t3tools/contracts";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { indexedDbMarkdownDrafts } from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import {
  WorkspaceFileSessionRegistry,
  type WorkspaceFileSessionLeaseOptions,
} from "./workspaceFileSessionRegistry";

type Result = { revision: string };
const registries: WorkspaceFileSessionRegistry<Result, Error>[] = [];
const keys = new Set<string>();
let sequence = 0;
function registry() {
  const owner = new WorkspaceFileSessionRegistry<Result, Error>();
  registries.push(owner);
  return owner;
}
function options(
  extra: Partial<WorkspaceFileSessionLeaseOptions<Result, Error>> &
    Pick<WorkspaceFileSessionLeaseOptions<Result, Error>, "persist">,
): WorkspaceFileSessionLeaseOptions<Result, Error> {
  const key = extra.key ?? `generic-lease-${++sequence}`;
  keys.add(key);
  return {
    key,
    initialSource: "A",
    initialRevision: "rA",
    journalStore: indexedDbMarkdownDrafts,
    debounceMs: 500,
    revisionFromResult: (result) => result.revision,
    classifyFailure: () => "conflict",
    ...extra,
  };
}
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  for (const owner of registries) owner.clear();
  registries.length = 0;
  for (const key of keys) {
    const copy = await indexedDbMarkdownDrafts.read(key);
    if (copy) await indexedDbMarkdownDrafts.replace(key, copy.token, undefined);
  }
  keys.clear();
  vi.useRealTimers();
});

describe("WorkspaceFileSessionRegistry durable leases", () => {
  it("serializes shared views and keeps every pending guard until newer input also lands", async () => {
    let disk = { source: "A", revision: "rA" };
    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let hold = true;
    const persist = async (source: string, expected: string | undefined) => {
      if (hold) {
        hold = false;
        admitted.resolve();
        await release.promise;
      }
      if (expected !== disk.revision)
        return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Revision changed")));
      disk = { source, revision: `r${source}` };
      return AsyncResult.success({ revision: disk.revision });
    };
    const owner = registry();
    const input = options({ persist });
    let firstPending = false;
    let secondPending = false;
    const first = owner.acquire({
      ...input,
      callbacks: {
        onPendingChange: (value) => {
          firstPending = value;
        },
      },
    });
    const second = owner.acquire({
      ...input,
      callbacks: {
        onPendingChange: (value) => {
          secondPending = value;
        },
      },
    });
    await first.ready();
    first.change("B");
    const saving = second.flush();
    await admitted.promise;
    second.change("C");
    expect([firstPending, secondPending]).toEqual([true, true]);
    expect(disk.source).toBe("A");
    release.resolve();
    await expect(saving).resolves.toBe(true);
    expect(disk).toEqual({ source: "C", revision: "rC" });
    expect([firstPending, secondPending]).toEqual([false, false]);
    expect(await indexedDbMarkdownDrafts.read(input.key)).toMatchObject({
      baselineSource: "C",
      draftSource: "C",
      publicationIntent: null,
    });
  });

  it("does not let a stale joining view regress the authoritative baseline", async () => {
    let disk = { source: "A", revision: "rA" };
    const persist = async (source: string, expected: string | undefined) => {
      if (expected !== disk.revision)
        return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Revision changed")));
      disk = { source, revision: `r${source}` };
      return AsyncResult.success({ revision: disk.revision });
    };
    const owner = registry();
    const input = options({ persist });
    const first = owner.acquire(input);
    await first.ready();
    first.change("B");
    await first.flush();
    const stale = owner.acquire(input);
    stale.syncConfirmedFileRevision("rA", "A");
    stale.change("C");
    await expect(stale.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "C", revision: "rC" });
    disk = { source: "D", revision: "rD" };
    stale.syncConfirmedFileRevision("rD", "D");
    stale.change("E");
    await expect(stale.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "E", revision: "rE" });
  });

  it("keeps the shared writer suspended until every suspending view releases it", async () => {
    let disk = "A";
    const owner = registry();
    const input = options({
      persist: async (source) => {
        disk = source;
        return AsyncResult.success({ revision: "rB" });
      },
    });
    const first = owner.acquire(input);
    const second = owner.acquire(input);
    await first.ready();
    first.setSuspended(true);
    second.setSuspended(true);
    first.change("B");
    first.setSuspended(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(disk).toBe("A");
    second.release();
    await vi.advanceTimersByTimeAsync(500);
    await first.flush();
    expect(disk).toBe("B");
  });

  it("flushes final release but keeps stale callbacks inert when another view remounts", async () => {
    let disk = "A";
    const landed = Promise.withResolvers<void>();
    const owner = registry();
    const input = options({
      persist: async (source) => {
        disk = source;
        landed.resolve();
        return AsyncResult.success({ revision: `r${source}` });
      },
    });
    const first = owner.acquire(input);
    await first.ready();
    first.change("B");
    first.release();
    await landed.promise;
    expect(disk).toBe("B");
    const successor = owner.acquire({ ...input, initialSource: "B", initialRevision: "rB" });
    await successor.ready();
    first.change("retired callback");
    await expect(first.flush()).resolves.toBe(false);
    successor.change("C");
    await expect(successor.flush()).resolves.toBe(true);
    expect(disk).toBe("C");
  });

  it("restores an unmounted conflicted draft from the store in a new registry, not the old map", async () => {
    let disk = { source: "D", revision: "rD" };
    const persist = async (source: string, expected: string | undefined) => {
      if (expected !== disk.revision)
        return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Conflict")));
      disk = { source, revision: `r${source}` };
      return AsyncResult.success({ revision: disk.revision });
    };
    const original = registry();
    const input = options({ persist });
    const first = original.acquire(input);
    await first.ready();
    first.change("B");
    await expect(first.flush()).resolves.toBe(false);
    original.clear();
    let shown = "D";
    const successor = registry().acquire({
      ...input,
      initialSource: "D",
      initialRevision: "rD",
      callbacks: {
        onRestoredSource: (source) => {
          shown = source;
        },
      },
    });
    await successor.ready();
    expect(shown).toBe("B");
    await expect(successor.flush()).resolves.toBe(false);
    expect(disk.source).toBe("D");
    successor.retryPending("rD", 1);
    await expect(successor.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "B", revision: "rB" });
  });

  it("uses a choice once: the same choice sent again by a recreated view is not applied", async () => {
    let disk = { source: "D", revision: "rD" };
    const persist = async (source: string, expected: string | undefined) => {
      if (expected !== disk.revision)
        return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Conflict")));
      disk = { source, revision: `r${source}` };
      return AsyncResult.success({ revision: disk.revision });
    };
    const lease = registry().acquire(options({ persist }));
    await lease.ready();
    lease.change("B");
    await expect(lease.flush()).resolves.toBe(false);
    // The revision is not yet observed. Dropping that choice must not swallow a fresh click.
    lease.retryPending("rD", 0);
    await expect(lease.flush()).resolves.toBe(false);
    lease.syncConfirmedFileRevision("rD", "D");
    lease.retryPending("rD", 1);
    await expect(lease.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "B", revision: "rB" });
    // The file is put back, and later typing meets it.
    disk = { source: "D", revision: "rD" };
    lease.change("BC");
    await expect(lease.flush()).resolves.toBe(false);
    lease.retryPending("rD", 1);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(lease.flush()).resolves.toBe(false);
    expect(disk.source).toBe("D");
    lease.retryPending("rD", 2);
    await expect(lease.flush()).resolves.toBe(true);
    expect(disk.source).toBe("BC");
  });

  it("preserves independent workspace identities while one journal refuses admission", async () => {
    let diskA = "A";
    let diskB = "A";
    const owner = registry();
    const first = owner.acquire(
      options({
        journalStore: { read: async () => undefined, replace: async () => false },
        persist: async (source) => {
          diskA = source;
          return AsyncResult.success({ revision: "rB" });
        },
      }),
    );
    const second = owner.acquire(
      options({
        persist: async (source) => {
          diskB = source;
          return AsyncResult.success({ revision: "rC" });
        },
      }),
    );
    first.change("B");
    second.change("C");
    await expect(first.flush()).resolves.toBe(false);
    await expect(second.flush()).resolves.toBe(true);
    expect([diskA, diskB]).toEqual(["A", "C"]);
  });

  it("releases a genuinely clean journal after retirement and waits cleanup before reacquiring the same key", async () => {
    const released = Promise.withResolvers<void>();
    let disk = { source: "A", revision: "rA" };
    const input = options({
      journalStore: {
        read: (key) => indexedDbMarkdownDrafts.read(key),
        replace: async (key, expected, next) => {
          const accepted = await indexedDbMarkdownDrafts.replace(key, expected, next);
          if (accepted && next === undefined) released.resolve();
          return accepted;
        },
      },
      persist: async (source, expected) => {
        if (expected !== disk.revision)
          return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Revision changed")));
        disk = { source, revision: `r${source}` };
        return AsyncResult.success({ revision: disk.revision });
      },
    });
    const owner = registry();
    const first = owner.acquire(input);
    await first.ready();
    first.release();
    await released.promise;
    expect(await indexedDbMarkdownDrafts.read(input.key)).toBeUndefined();
    disk = { source: "D", revision: "rD" };
    const fresh = owner.acquire({ ...input, initialSource: "D", initialRevision: "rD" });
    await fresh.ready();
    first.change("stale retired input");
    fresh.change("E");
    await expect(fresh.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "E", revision: "rE" });
  });

  it("retires a settled old pathname without trapping a subsequently recreated file in the retired registry entry", async () => {
    const from = {
      environmentId: EnvironmentId.make("generic-lease-rename"),
      cwd: "/repo",
      relativePath: "a.txt",
    };
    const destination = { ...from, relativePath: "b.txt" };
    const key = projectFileOperationKey(from);
    keys.add(projectFileOperationKey(destination));
    let disk = { source: "A", revision: "rA" };
    const input = options({
      key,
      persist: async (source, expected) => {
        if (expected !== disk.revision)
          return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Revision changed")));
        disk = { source, revision: `r${source}` };
        return AsyncResult.success({ revision: disk.revision });
      },
    });
    const owner = registry();
    const source = owner.acquire(input);
    await source.ready();
    const intent = (await source.beginRename(from, destination))!;
    await expect(
      source.acknowledgeRename(intent, { destinationRelativePath: "b.txt", revision: "rA" }),
    ).resolves.toBe(true);
    disk = { source: "D", revision: "rD" };
    const recreated = owner.acquire({ ...input, initialSource: "D", initialRevision: "rD" });
    await recreated.ready();
    source.change("stale original source");
    recreated.change("E");
    await expect(recreated.flush()).resolves.toBe(true);
    expect(disk).toEqual({ source: "E", revision: "rE" });
    expect(await indexedDbMarkdownDrafts.read(key)).toMatchObject({
      baselineSource: "E",
      draftSource: "E",
    });
  });
});

describe("WorkspaceFileSessionRegistry regained write access (T3 #56115)", () => {
  /** A host that drops its connection, and the subscription the session holds on it. */
  function host() {
    let connected = false;
    const listeners = new Set<() => void>();
    const requests: Array<[string, string | undefined, string]> = [];
    let disk = { source: "A", revision: "rA" };
    let heldReplies: Array<() => void> | null = null;
    let busy = 0;
    const persist = vi.fn(
      async (source: string, expected: string | undefined, mutationId: string) => {
        requests.push([source, expected, mutationId]);
        // A request sent while the connection is down never reaches the server, even if its
        // failure is only delivered later.
        const reachable = connected;
        if (heldReplies !== null) {
          const reply = Promise.withResolvers<void>();
          heldReplies.push(reply.resolve);
          await reply.promise;
        }
        if (!reachable)
          return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Not connected")));
        if (busy > 0) {
          busy -= 1;
          return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Busy")));
        }
        if (expected !== disk.revision)
          return AsyncResult.failure<Result, Error>(Cause.fail(new Error("Revision changed")));
        disk = { source, revision: `r${source}` };
        return AsyncResult.success({ revision: disk.revision });
      },
    );
    return {
      requests,
      persist,
      get disk() {
        return disk;
      },
      changeOutside: (source: string) => (disk = { source, revision: `r${source}` }),
      /** The next request fails for a transient reason while the connection stays up. */
      failNext: () => (busy += 1),
      /** Requests still go out, but their replies wait for `releaseReplies`. */
      holdReplies: () => (heldReplies = []),
      releaseReplies: () => {
        const waiting = heldReplies ?? [];
        heldReplies = null;
        for (const reply of waiting) reply();
      },
      subscribeWritable: (onWritable: () => void) => {
        listeners.add(onWritable);
        return () => listeners.delete(onWritable);
      },
      get listeners() {
        return listeners.size;
      },
      reconnect: () => {
        connected = true;
        for (const listener of listeners) listener();
      },
    };
  }
  const classifyFailure = (cause: unknown) => {
    const error = Cause.isCause(cause) ? Cause.squash(cause) : cause;
    return error instanceof Error && error.message === "Revision changed"
      ? "conflict"
      : "transient";
  };

  it("sends the failed request again for a mounted file once the host can be written", async () => {
    const remote = host();
    const owner = registry();
    const lease = owner.acquire(
      options({
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    lease.change("B");
    await expect(lease.flush()).resolves.toBe(false);
    remote.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(remote.disk).toEqual({ source: "B", revision: "rB" }));
    expect(remote.requests).toHaveLength(2);
    expect(remote.requests[1]).toEqual(remote.requests[0]);
  });

  it("leaves a conflict for the person to resolve instead of writing over the other change", async () => {
    const remote = host();
    const owner = registry();
    const failures: unknown[] = [];
    const lease = owner.acquire({
      ...options({
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
      callbacks: { onFailure: (_contents, result) => failures.push(result.cause) },
    });
    await lease.ready();
    lease.change("B");
    await expect(lease.flush()).resolves.toBe(false);
    remote.changeOutside("outside");
    remote.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(failures).toHaveLength(2));
    expect(remote.requests).toHaveLength(2);
    expect(remote.requests[1]).toEqual(remote.requests[0]);
    expect(remote.requests[1]?.[1]).toBe("rA");
    expect(remote.disk.source).toBe("outside");
    // The conflict stays put: a later reconnect, or a flush, does not write.
    remote.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    await expect(lease.flush()).resolves.toBe(false);
    expect(remote.requests).toHaveLength(2);
  });

  it("saves typing held back while the host could not be written once write access returns", async () => {
    const remote = host();
    remote.reconnect();
    let canPersist = false;
    const owner = registry();
    const lease = owner.acquire(
      options({
        persist: remote.persist,
        classifyFailure,
        canPersist: () => canPersist,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    lease.change("B");
    await vi.advanceTimersByTimeAsync(500);
    await expect(lease.flush()).resolves.toBe(false);
    expect(remote.requests).toHaveLength(0);
    canPersist = true;
    remote.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(remote.disk).toEqual({ source: "B", revision: "rB" }));
    expect(remote.requests).toEqual([["B", "rA", expect.any(String)]]);
  });

  it("retries a request whose transient failure arrives only after write access is back", async () => {
    const remote = host();
    const owner = registry();
    const lease = owner.acquire(
      options({
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    remote.holdReplies();
    lease.change("B");
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(remote.requests).toHaveLength(1));
    // Access settles while the request sent before it is still out.
    remote.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    expect(remote.requests).toHaveLength(1);
    remote.releaseReplies();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(remote.disk).toEqual({ source: "B", revision: "rB" }));
    expect(remote.requests).toHaveLength(2);
    expect(remote.requests[1]).toEqual(remote.requests[0]);
  });

  it("does not retry a conflict that arrives after write access is back", async () => {
    const remote = host();
    remote.reconnect();
    const owner = registry();
    const lease = owner.acquire(
      options({
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    remote.changeOutside("outside");
    remote.holdReplies();
    lease.change("B");
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(remote.requests).toHaveLength(1));
    remote.reconnect();
    remote.releaseReplies();
    await vi.advanceTimersByTimeAsync(500);
    await expect(lease.flush()).resolves.toBe(false);
    expect(remote.requests).toHaveLength(1);
    expect(remote.disk.source).toBe("outside");
  });

  it("finishes a closed file's failed save, then closes the session and its subscription", async () => {
    const remote = host();
    const owner = registry();
    const lease = owner.acquire(
      options({
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    lease.change("B");
    lease.release();
    await vi.waitFor(() => expect(remote.requests).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.entryCount).toBe(1);
    remote.reconnect();
    await vi.waitFor(() => expect(owner.entryCount).toBe(0));
    expect(remote.disk).toEqual({ source: "B", revision: "rB" });
    expect(remote.listeners).toBe(0);
  });

  it("closes a closed file's session and its subscription once a folder flush saves it", async () => {
    const remote = host();
    remote.reconnect();
    const owner = registry();
    const target = {
      environmentId: EnvironmentId.make("folder-flush"),
      cwd: "/repo",
      relativePath: "notes.txt",
    };
    const lease = owner.acquire(
      options({
        key: projectFileOperationKey(target),
        target,
        persist: remote.persist,
        classifyFailure,
        subscribeWritable: remote.subscribeWritable,
      }),
    );
    await lease.ready();
    // The server wrote nothing and the connection stayed up, so no reconnect comes to retry it.
    remote.failNext();
    lease.change("B");
    lease.release();
    await vi.waitFor(() => expect(remote.requests).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.entryCount).toBe(1);
    await expect(owner.flushWhere(() => true)).resolves.toEqual([{ target, saved: true }]);
    expect(remote.disk).toEqual({ source: "B", revision: "rB" });
    expect(owner.entryCount).toBe(0);
    expect(remote.listeners).toBe(0);
  });
});

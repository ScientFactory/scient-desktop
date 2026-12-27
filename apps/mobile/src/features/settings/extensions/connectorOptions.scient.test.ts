import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ConnectorSummary, ExtensionsInventory } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import {
  type ChangeLock,
  connectorAgents,
  needsComputerSignIn,
  phoneCallbackOrigin,
  projectChange,
  readLanded,
  sendChange,
  shownInventory,
} from "./connectorOptions";

it("uses the connected HTTPS tunnel or direct origin, never a desktop-only or path-scoped callback", () => {
  expect(phoneCallbackOrigin("RelayConnectionTarget", "https://host.example/")).toBe(
    "https://host.example",
  );
  expect(phoneCallbackOrigin("BearerConnectionTarget", "https://server.example:8443")).toBe(
    "https://server.example:8443",
  );
  expect(phoneCallbackOrigin("SshConnectionTarget", "https://host.example")).toBeNull();
  for (const url of [
    "not an address",
    "http://192.168.1.10:3773",
    "http://localhost:3773",
    "https://127.0.0.2",
    "https://[::1]",
    "https://localhost",
    "https://name@server.example",
    "https://server.example/scient",
    "https://server.example/?path=abc",
  ])
    expect(phoneCallbackOrigin("BearerConnectionTarget", url)).toBeNull();
});

it("switches a withheld project explicitly and keeps ordinary project edits separate from account choice", () => {
  const a = ProjectId.make("a");
  const b = ProjectId.make("b");
  const connector = {
    availability: { type: "projects", projectIds: [a, ProjectId.make("deleted")] },
    withheldIn: [b],
  } as const;
  expect(projectChange(connector, [a, b], b, true)).toEqual({
    projectChoice: { projectId: b, chosen: true },
  });
  expect(projectChange(connector, [a, b], a, false)).toEqual({
    availability: { type: "projects", projectIds: [] },
  });
  expect(projectChange({ availability: connector.availability }, [a, b], b, true)).toEqual({
    availability: { type: "projects", projectIds: [a, b] },
  });
});

/** The phone's side of one environment. Each read of the list waits in `reads` for the computer. */
function phone() {
  const registry = AtomRegistry.make();
  const lock = Atom.make<ChangeLock>({ sending: false }).pipe(Atom.keepAlive);
  const connection = Atom.make(1);
  const reads: Array<PromiseWithResolvers<ExtensionsInventory>> = [];
  const landed: ExtensionsInventory[] = [];
  const read = Atom.make((get) => {
    get(connection);
    return Effect.tryPromise({
      try: () => {
        const answer = Promise.withResolvers<ExtensionsInventory>();
        reads.push(answer);
        return answer.promise;
      },
      catch: () => "offline" as const,
    }).pipe(
      Effect.tap((inventory) =>
        Effect.sync(() => {
          landed.push(inventory);
          readLanded(get.registry, lock, inventory);
        }),
      ),
    );
  });
  /** Answers the newest read, and waits for the page to hear of it. */
  const settle = (answer: (read: PromiseWithResolvers<ExtensionsInventory>) => void) => {
    const settled = Promise.withResolvers<void>();
    const stop = registry.subscribe(read, (result) => {
      if (result.waiting) return;
      stop();
      settled.resolve();
    });
    answer(reads.at(-1)!);
    return settled.promise;
  };
  const writes: Array<(result: AtomCommandResult<ExtensionsInventory, never>) => void> = [];
  return {
    registry,
    connection,
    read,
    reads,
    landed,
    writes,
    open: () => registry.subscribe(read, () => {}),
    /** What a page created now shows: it remembers nothing of an earlier one. */
    page: () =>
      shownInventory(
        AsyncResult.getOrElse(registry.get(read), () => null),
        registry.get(lock),
      ),
    land: (inventory: ExtensionsInventory) => settle((read) => read.resolve(inventory)),
    fail: () => settle((read) => read.reject()),
    /** Sends a change built from `basis`; the computer's answer waits in `writes`. */
    change: (basis: ExtensionsInventory) =>
      sendChange(registry, read, lock, basis, () => {
        const answer = Promise.withResolvers<AtomCommandResult<ExtensionsInventory, never>>();
        writes.push(answer.resolve);
        return answer.promise;
      }),
    gone: () => vi.waitFor(() => expect(registry.getNodes().has(read)).toBe(false)),
  };
}

const [a, b, c] = [ProjectId.make("a"), ProjectId.make("b"), ProjectId.make("c")];
const list = (revision: number, projectIds: readonly ProjectId[]) =>
  ({
    revision,
    connectors: [{ availability: { type: "projects", projectIds } }],
  }) as unknown as ExtensionsInventory;
const turnOffB = (inventory: ExtensionsInventory) =>
  projectChange(inventory.connectors[0]!, [a, b, c], b, false).availability;

it("refuses a second change, even from a reopened page, until a read that began after the first lands", async () => {
  const { registry, read, reads, landed, writes, open, page, land, change } = phone();
  open();
  await land(list(5, [a, b, c]));
  const before = page().inventory!;
  const first = change(before);
  // The page is closed and opened again before the computer answers.
  expect(page()).toEqual({ inventory: before, locked: true });
  expect(change(before)).toBeUndefined();
  // A read that lands while the change is on its way unlocks nothing: it may be older.
  registry.refresh(read);
  await land(list(5, [a, b, c]));
  expect(page().locked).toBe(true);

  // Another is in flight when the answer comes. The computer turned C off before the answer
  // read its revision: an older list, the number of the read to come.
  registry.refresh(read);
  writes[0]!(AsyncResult.success(list(6, [b, c])));
  await first;
  reads[2]!.resolve(before);
  // The answer is shown, and nothing is built on it.
  const answered = page();
  expect(answered).toEqual({ inventory: list(6, [b, c]), locked: true });
  expect(change(answered.inventory!)).toBeUndefined();
  expect(writes).toHaveLength(1);

  await land(list(6, [b]));
  // The read in flight when the change ended never landed.
  expect(landed.map((inventory) => inventory.revision)).toEqual([5, 5, 6]);
  const fresh = page();
  expect(fresh).toEqual({ inventory: list(6, [b]), locked: false });
  // A callback left from a render of the older list sends nothing.
  expect(change(before)).toBeUndefined();
  // Turning B off keeps C off, as the computer has it.
  expect(turnOffB(fresh.inventory!)).toEqual({ type: "projects", projectIds: [] });
  expect(change(fresh.inventory!)).toBeDefined();
  expect(writes).toHaveLength(2);
});

it("unlocks on the retry of a failed re-read, and leaves nothing reading the list once the page has gone", async () => {
  const { registry, read, writes, open, page, land, fail, change, gone } = phone();
  const close = open();
  await land(list(1, [a, b, c]));
  const sent = change(page().inventory!);
  writes[0]!(AsyncResult.success(list(2, [b, c])));
  await sent;
  await fail();
  expect(page()).toEqual({ inventory: list(2, [b, c]), locked: true });

  close();
  await gone();
  // The page comes back and Try again reads the list; the computer turned C off meanwhile.
  const closeAgain = open();
  registry.refresh(read);
  await land(list(3, [b]));
  expect(page()).toEqual({ inventory: list(3, [b]), locked: false });
  closeAgain();
  await gone();
});

it("never builds a change on an answer kept across a reconnect", async () => {
  const { registry, connection, writes, open, page, land, change, gone } = phone();
  const close = open();
  await land(list(7, [a, b, c]));
  const sent = change(page().inventory!);
  // The answer arrives after the page has closed. The computer then restarts with C turned off.
  close();
  await gone();
  writes[0]!(AsyncResult.success(list(8, [b, c])));
  await sent;
  registry.set(connection, 2);

  open();
  const reopened = page();
  expect(reopened).toEqual({ inventory: list(8, [b, c]), locked: true });
  expect(change(reopened.inventory!)).toBeUndefined();
  expect(writes).toHaveLength(1);
  // Its revisions begin again below the answer's.
  await land(list(0, [b]));
  const fresh = page();
  expect(fresh).toEqual({ inventory: list(0, [b]), locked: false });
  expect(turnOffB(fresh.inventory!)).toEqual({ type: "projects", projectIds: [] });
  expect(change(fresh.inventory!)).toBeDefined();
});

it("sends the person to the computer only for a sign-in the connector is waiting for", () => {
  const oauth = { type: "oauth", usesOwnClient: false } as const;
  const github = { type: "source-control", host: "github.com", account: "octo" } as const;
  const local = { signIn: { site: "https://notes.example", state: "needs-user" } };
  const needs = (
    connector: Pick<ConnectorSummary, "auth" | "status"> & { readonly local?: typeof local },
    callbackOrigin: string | null = null,
  ) =>
    needsComputerSignIn(
      connector as Pick<ConnectorSummary, "auth" | "status" | "local">,
      callbackOrigin,
    );

  // Signed in over SSH or plain HTTP: nothing to do, though the phone could not start a sign-in.
  expect(needs({ auth: oauth, status: "connected" })).toBe(false);
  expect(needs({ auth: oauth, status: "needs-auth" })).toBe(true);
  // The phone offers Sign in itself where the sign-in page can return to the computer.
  expect(needs({ auth: oauth, status: "needs-auth" }, "https://host.example")).toBe(false);
  expect(needs({ auth: github, status: "needs-credential" }, "https://host.example")).toBe(true);
  expect(needs({ auth: github, status: "connected" })).toBe(false);
  expect(needs({ auth: { type: "none" }, status: "connected", local })).toBe(true);
});

it("offers a connector only to agents that are ready and can receive connectors", () => {
  const agent = (id: string, patch: Partial<ServerProvider> = {}) =>
    ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id),
      enabled: true,
      installed: true,
      status: "ready",
      ...patch,
    }) as ServerProvider;
  const providers = [
    agent("ready"),
    agent("warning", { status: "warning" }),
    agent("off", { enabled: false }),
    agent("not-installed", { installed: false }),
    agent("unavailable", { availability: "unavailable" }),
    agent("unsupported"),
    agent("unreported"),
  ];
  const support = providers
    .filter((provider) => provider.instanceId !== "unreported")
    .map((provider) => ({
      providerInstanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.instanceId,
      status:
        provider.instanceId === "unsupported"
          ? ("unsupported" as const)
          : provider.instanceId === "warning"
            ? ("conditional" as const)
            : ("supported" as const),
    }));

  expect(connectorAgents(providers, support).map((provider) => provider.instanceId)).toEqual([
    "ready",
    "warning",
  ]);
});

import { assert, it } from "@effect/vitest";
import { MessageType, Variant, type Message, type MessageBus } from "dbus-next";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { probeLinuxTrayHost } from "./LinuxTrayHost.ts";

const bus = (answer: () => Promise<unknown>) => {
  const call = vi.fn((_request: Message) => answer());
  const disconnect = vi.fn();
  let lost = () => {};
  const connection = {
    call,
    disconnect,
    on: (event: string, listener: () => void) => {
      if (event === "error") lost = listener;
    },
  };
  const read = probeLinuxTrayHost(() => connection as unknown as MessageBus);
  return { call, disconnect, read, loseConnection: () => lost() };
};

// Unlike shelling out to gdbus or dbus-send, the direct probe needs neither tool installed.
it.effect.each([
  { label: "a registered host", body: [new Variant("b", true)], available: true },
  { label: "a watcher with no host", body: [new Variant("b", false)], available: false },
  { label: "a malformed reply", body: [new Variant("s", "true")], available: false },
  { label: "an empty reply", body: [], available: false },
])("checks the status notifier property for $label", ({ body, available }) =>
  Effect.gen(function* () {
    const probe = bus(async () => ({ type: MessageType.METHOD_RETURN, body }));
    assert.strictEqual(yield* probe.read, available);
    assert.deepEqual(probe.call.mock.calls[0]?.[0].body, [
      "org.kde.StatusNotifierWatcher",
      "IsStatusNotifierHostRegistered",
    ]);
    assert.equal(probe.disconnect.mock.calls.length, 1);
  }),
);

it.effect("defaults to off when the session bus or watcher is missing", () =>
  Effect.gen(function* () {
    const noBus = probeLinuxTrayHost(() => {
      throw new Error("No session bus");
    });
    assert.isFalse(yield* noBus);
    const probe = bus(async () => {
      throw new Error("No watcher");
    });
    assert.isFalse(yield* probe.read);
    assert.equal(probe.disconnect.mock.calls.length, 1);
  }),
);

it.effect.each(["lost", "unresponsive"])("releases a %s bus without holding startup", (failure) =>
  Effect.gen(function* () {
    const probe = bus(() => new Promise<never>(() => {}));
    const fiber = yield* Effect.forkChild(probe.read, { startImmediately: true });
    if (failure === "lost") probe.loseConnection();
    else yield* TestClock.adjust("1 second");
    assert.isFalse(yield* Fiber.join(fiber));
    assert.equal(probe.disconnect.mock.calls.length, 1);
  }),
);

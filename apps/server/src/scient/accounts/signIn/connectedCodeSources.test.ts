import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import {
  readConnectedSources,
  type ConnectedCodeRead,
  type ConnectedCodeReader,
} from "./connectedCodeSources.ts";

const look = { sinceMs: 1000, service: ["example"], sites: ["example.com"] };
const mailbox = "mailbox:fixture";
const enabled = { messages: false, whatsapp: true, mailboxes: [mailbox] };
const chat: ConnectedCodeReader = {
  kind: "whatsapp",
  sources: Effect.succeed([{ id: "whatsapp", kind: "whatsapp", name: "WhatsApp", state: "ready" }]),
  read: () => Effect.succeed([]),
};
const stuck: ConnectedCodeReader = {
  kind: "mailbox",
  sources: Effect.never,
  read: () => Effect.die("unexpected read"),
};

it.effect("publishes the fast answer before an enabled mailbox listing times out", () =>
  Effect.gen(function* () {
    const replies: ConnectedCodeRead[] = [];
    const fiber = yield* readConnectedSources(
      [stuck, chat],
      () => true,
      { ...look, onRead: (reply) => replies.push(reply) },
      enabled,
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    expect(replies).toEqual([{ sourceId: "whatsapp", found: [] }]);
    yield* TestClock.adjust("4 seconds");
    expect(yield* Fiber.join(fiber)).toEqual([
      { sourceId: "whatsapp", found: [] },
      { sourceId: mailbox, found: [], issue: "timeout" },
    ]);
  }),
);

it.effect("skips disabled readers and reports missing or failed enabled listings privately", () =>
  Effect.gen(function* () {
    const onlyChat = { messages: false, whatsapp: true };
    expect(yield* readConnectedSources([stuck, chat], () => true, look, onlyChat)).toEqual([
      { sourceId: "whatsapp", found: [] },
    ]);
    for (const readers of [
      [],
      [{ ...chat, sources: Effect.die("sensitive details") }],
      [{ ...chat, sources: Effect.succeed([]) }],
    ]) {
      expect(yield* readConnectedSources(readers, () => true, look, onlyChat)).toEqual([
        { sourceId: "whatsapp", found: [], issue: "unavailable" },
      ]);
    }
  }),
);

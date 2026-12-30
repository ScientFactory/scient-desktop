import { expect, it } from "@effect/vitest";
import {
  WhatsAppToolError,
  type WhatsAppLinkState,
  type WhatsAppMessage,
} from "@t3tools/contracts/scient/whatsapp";
import * as Effect from "effect/Effect";

import { signature } from "./talkDelivery.ts";
import { makeTalkNumbers } from "./talkNumbers.ts";
import type { TalkMessage, WhatsAppTalkTransport } from "./talkTransport.ts";
import type { NumberOwner, WhatsAppService } from "./WhatsAppService.ts";

const owner = "111@s.whatsapp.net";
const scient = "222@s.whatsapp.net";
const scientLid = "9222@lid";
const dana = "333@s.whatsapp.net";
const shared = "1-1@g.us";
const mine = "1-2@g.us";
const theirs = "1-3@g.us";

const linked = (account: string): WhatsAppLinkState => ({
  _tag: "Linked",
  account,
  connection: "connected",
});

const fixture = Effect.sync(() => {
  const make = (store: string, groups: ReadonlyArray<string>, self: string) => {
    const data = {
      state: linked("+" + self.split("@")[0]) as WhatsAppLinkState,
      store,
      messages: [] as TalkMessage[],
      rows: [] as WhatsAppMessage[],
      sent: [] as Array<{
        chat: string;
        text: string;
        replyTo: string | undefined;
        store?: string;
      }>,
      typed: [] as string[],
      byAgent: [] as string[],
    };
    const talk = {
      checkpoint: () => Effect.sync(() => ({ storeId: data.store, checkpoint: data.store + "0" })),
      changes: (since: string) =>
        since.startsWith(data.store)
          ? Effect.succeed({
              storeId: data.store,
              checkpoint: data.store + data.messages.length,
              hasMore: false,
              changes: data.messages.map(({ chat, id, at }) => ({ chat, id, at })),
            })
          : Effect.fail(new WhatsAppToolError({ code: "invalid-input", message: "foreign" })),
      selfChat: () => Effect.succeed(self),
      message: (chat: string, id: string) =>
        Effect.succeed(data.messages.find((m) => m.chat === chat && m.id === id)),
      conversation: () => Effect.sync(() => data.rows),
      person: (jid: string) =>
        Effect.succeed({ jid, name: "", also: jid === scient ? [scientLid] : [] }),
      chatInfo: (chat: string) =>
        Effect.succeed({ name: "Group", unavailable: !groups.includes(chat) }),
      sendChat: (chat: string, text: string, replyTo?: string, guard?: { storeId: string }) =>
        Effect.sync(() => {
          data.sent.push({ chat, text, replyTo, ...(guard ? { store: guard.storeId } : {}) });
          return "sent";
        }),
      typing: (chat: string) => Effect.sync(() => void data.typed.push(chat)),
      sentHere: (_chat: string, id: string) => Effect.succeed(data.byAgent.includes(id)),
    } as unknown as WhatsAppTalkTransport;
    return { data, talk };
  };
  const own = make("own", [shared, mine], owner);
  const other = make("scient", [shared, theirs], scient);
  const saved = { owner: undefined as NumberOwner | undefined };
  const status = (account: typeof own) =>
    Effect.sync(() => ({ state: account.data.state, deviceName: "x", platformSupported: true }));
  const service = {
    status: status(own),
    talk: own.talk,
    scient: {
      status: status(other),
      talk: other.talk,
      owner: Effect.sync(() => saved.owner),
      setOwner: (value: NumberOwner) => Effect.sync(() => void (saved.owner = value)),
      listMessages: ({ id }: { id: string }) =>
        Effect.succeed(other.data.messages.filter((m) => m.id === id)),
      searchMessages: ({ query }: { query: string }) =>
        Effect.succeed(other.data.rows.filter((row) => row.text.includes(query))),
    },
  } as unknown as WhatsAppService["Service"];
  const build = (checkpoint?: string) => makeTalkNumbers(service, service.talk!, checkpoint);
  return { own: own.data, scient: other.data, saved, build };
});

it.effect("leaves one account as it is", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.own.messages.push({ chat: mine, id: "a", at: 1, text: "hi" });
    const { transport } = yield* f.build();
    expect(yield* transport.checkpoint()).toEqual({ storeId: "own", checkpoint: "own0" });
    expect((yield* transport.changes("own0")).checkpoint).toBe("own1");
    yield* transport.sendChat(mine, signature + "answer");
    expect(f.own.sent[0]?.text).toBe(signature + "answer");
    expect(yield* transport.direct).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("reads each chat once and answers from the number that is in it", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = { jid: owner, also: [] };
    const { transport } = yield* f.build();
    // The state of before keeps its identity, and the new account starts from now.
    const first = yield* transport.changes("own0");
    expect(first.storeId).toBe("own");
    f.own.messages.push(
      { chat: shared, id: "both", at: 1, text: "@9222 look", mentions: [scientLid] },
      { chat: shared, id: "echo", at: 1, text: "an answer", from: scient },
      { chat: scient, id: "direct", at: 1, text: "hello" },
      { chat: owner, id: "note", at: 1, text: "@scient note" },
    );
    f.scient.messages.push(
      { chat: shared, id: "both", at: 1, text: "@9222 look" },
      { chat: owner, id: "direct", at: 1, text: "hello" },
      { chat: owner, id: "agent", at: 1, text: "yes" },
      { chat: dana, id: "guest", at: 1, text: "hi", from: dana },
      { chat: theirs, id: "far", at: 1, text: "@scient hi", from: dana },
    );
    f.own.byAgent.push("agent");
    const page = yield* transport.changes(first.checkpoint);
    expect(page.changes.map((c) => [c.chat, c.id])).toEqual([
      [shared, "both"],
      [shared, "echo"],
      ["own:" + owner, "note"],
      [owner, "direct"],
      [owner, "agent"],
      ["scient:" + dana, "guest"],
      [theirs, "far"],
    ]);
    const read = (chat: string, id: string) => transport.message(chat, id, true, true, true);
    // Tagging Scient's contact is a tag. Its own answers, and what an agent sent for the owner, are nothing.
    expect(yield* read(shared, "both")).toMatchObject({ text: "@scient look" });
    expect(yield* read(shared, "echo")).toBeUndefined();
    expect(yield* read(owner, "agent")).toBeUndefined();
    expect(yield* read(owner, "direct")).toMatchObject({ chat: owner, text: "hello" });
    expect(yield* read("scient:" + dana, "guest")).toMatchObject({ from: dana });

    const guard = { self: owner, storeId: "own", start: Effect.void };
    yield* transport.sendChat(shared, signature + "one", "both", guard);
    yield* transport.sendChat(shared, signature + "two", "older");
    yield* transport.sendChat(owner, signature + "three");
    yield* transport.sendChat("scient:" + dana, signature + "four");
    yield* transport.sendChat(mine, signature + "five", undefined, guard);
    expect(f.scient.sent).toEqual([
      { chat: shared, text: "one", replyTo: "both", store: "scient" },
      // Scient's number joined after that message, so it can't quote it.
      { chat: shared, text: "two", replyTo: undefined },
      { chat: owner, text: "three", replyTo: undefined },
      { chat: dana, text: "four", replyTo: undefined },
    ]);
    expect(f.own.sent).toEqual([
      { chat: mine, text: signature + "five", replyTo: undefined, store: "own" },
    ]);
    yield* transport.typing!(mine);
    yield* transport.typing!(shared);
    yield* Effect.yieldNow;
    expect([f.own.typed, f.scient.typed]).toEqual([[], [shared]]);
  }).pipe(Effect.scoped),
);

it.effect("goes on with the account that is left, and ends when neither is the one it knew", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = { jid: owner, also: [] };
    const { transport } = yield* f.build();
    const both = yield* transport.changes("own0");
    f.own.state = { _tag: "Unlinked" };
    const alone = yield* (yield* f.build(both.checkpoint)).transport.changes(both.checkpoint);
    expect(alone.storeId).toBe("own");
    expect(yield* transport.selfChat()).toBe(owner);
    // Without the owner's account, Scient's reads the groups it is in.
    f.scient.messages.push({ chat: shared, id: "x", at: 1, text: "@scient hi" });
    expect((yield* transport.changes(alone.checkpoint)).changes).toMatchObject([{ chat: shared }]);
    f.scient.store = "other";
    expect((yield* Effect.flip(transport.changes(alone.checkpoint))).code).toBe("invalid-input");
  }).pipe(Effect.scoped),
);

it.effect("takes a number as the owner's only from the owner's own message", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const { transport, number, confirm, setOn } = yield* f.build();
    expect(yield* confirm).toBeUndefined();
    const shown = yield* number;
    expect(shown).toMatchObject({ account: "+222", on: false });
    const text = new URL(shown!.confirm!).searchParams.get("text")!;
    const row = (fields: Partial<WhatsAppMessage>) =>
      (f.scient.rows = [
        { id: "m", chatJid: dana, senderJid: dana, fromMe: false, timestamp: "", text, ...fields },
      ]);
    row({ fromMe: true, chatJid: scient, senderJid: scient });
    expect(yield* confirm).toBeUndefined();
    expect((yield* number)?.problem).toBe("same-number");
    row({});
    expect(yield* confirm).toBeUndefined();
    expect((yield* number)?.problem).toBe("other-number");
    expect(yield* transport.direct).toBe(false);
    row({ chatJid: owner, senderJid: owner });
    expect(yield* confirm).toEqual({ jid: owner, also: [] });
    expect(yield* number).toEqual({ account: "+222", on: true, owner: "+111" });
    expect(yield* transport.direct).toBe(true);
    yield* setOn(false);
    expect(yield* transport.direct).toBe(false);
    // Another account linked later isn't the one that confirmed it.
    yield* setOn(true);
    f.own.state = linked("+444");
    expect(yield* transport.direct).toBe(false);
  }).pipe(Effect.scoped),
);

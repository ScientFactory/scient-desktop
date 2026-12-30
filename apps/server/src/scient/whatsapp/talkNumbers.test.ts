import { expect, it } from "@effect/vitest";
import {
  WhatsAppToolError,
  type WhatsAppLinkState,
  type WhatsAppMessage,
} from "@t3tools/contracts/scient/whatsapp";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { signature } from "./talkDelivery.ts";
import { makeTalkNumbers } from "./talkNumbers.ts";
import type { TalkMessage, WhatsAppTalkTransport } from "./talkTransport.ts";
import type { NumberOwner, WhatsAppService } from "./WhatsAppService.ts";

const owner = "111@s.whatsapp.net";
const scient = "222@s.whatsapp.net";
const scientLid = "9222@lid";
const direct = "scient:" + owner;
const dana = "333@s.whatsapp.net";
const shared = "1-1@g.us";
const mine = "1-2@g.us";
const theirs = "1-3@g.us";

const confirmed: NumberOwner = {
  jid: owner,
  also: [],
  chat: owner,
  proof: "proof",
  since: 0,
  from: ["scient", "scient0"],
};
const broken = new WhatsAppToolError({ code: "failed", message: "unreadable" });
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
      /** Every call to wacli fails. */
      broken: false,
      /** Checkpoints count the messages before them. */
      numbered: false,
    };
    const talk = {
      checkpoint: () =>
        data.broken
          ? Effect.fail(broken)
          : Effect.sync(() => ({
              storeId: data.store,
              checkpoint: data.store + (data.numbered ? data.messages.length : 0),
            })),
      changes: (since: string) =>
        data.broken
          ? Effect.fail(broken)
          : since.startsWith(data.store)
            ? Effect.succeed({
                storeId: data.store,
                checkpoint: data.store + data.messages.length,
                hasMore: false,
                changes: data.messages
                  .slice(data.numbered ? Number(since.slice(data.store.length)) : 0)
                  .map(({ chat, id, at }) => ({ chat, id, at })),
              })
            : Effect.fail(new WhatsAppToolError({ code: "invalid-input", message: "foreign" })),
      selfChat: () => Effect.succeed(self),
      message: (chat: string, id: string) =>
        Effect.succeed(data.messages.find((m) => m.chat === chat && m.id === id)),
      conversation: () => Effect.sync(() => data.rows),
      person: (jid: string) =>
        Effect.succeed({ jid, name: "", also: jid === scient ? [scientLid] : [] }),
      chatInfo: (chat: string) =>
        data.broken
          ? Effect.fail(broken)
          : Effect.succeed({ name: "Group", unavailable: !groups.includes(chat) }),
      sendChat: (chat: string, text: string, replyTo?: string, guard?: { storeId: string }) =>
        data.broken
          ? Effect.fail(broken)
          : Effect.sync(() => {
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
  const build = (checkpoint?: { storeId: string; checkpoint: string }) =>
    makeTalkNumbers(service, service.talk!, checkpoint);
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
    expect(yield* transport.direct).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("reads each chat once and answers from the number that is in it", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = confirmed;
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
      [owner, "note"],
      [direct, "direct"],
      [direct, "agent"],
      ["scient:" + dana, "guest"],
      [theirs, "far"],
    ]);
    const read = (chat: string, id: string) => transport.message(chat, id, true, true, true);
    // Tagging Scient's contact is a tag. Its own answers, and what an agent sent for the owner, are nothing.
    expect(yield* read(shared, "both")).toMatchObject({ text: "@scient look" });
    expect(yield* read(shared, "echo")).toBeUndefined();
    expect(yield* read(direct, "agent")).toBeUndefined();
    expect(yield* read(direct, "direct")).toMatchObject({ chat: direct, text: "hello" });
    expect(yield* read("scient:" + dana, "guest")).toMatchObject({ from: dana });

    const guard = { self: owner, storeId: "own", start: Effect.void };
    yield* transport.sendChat(shared, signature + "one", "both", guard);
    yield* transport.sendChat(shared, signature + "two", "older");
    yield* transport.sendChat(direct, signature + "three");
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

it.effect("misses nothing while one account is away, and never uses it for the owner's chats", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = confirmed;
    f.scient.messages.push({ chat: owner, id: "proof", at: 1, text: "Connect me" });
    f.scient.messages.push({ chat: owner, id: "quick", at: 1, text: "right after" });
    const { transport } = yield* f.build();
    const first = yield* transport.changes("own0");
    expect(first.changes.map((c) => c.id)).toEqual(["proof", "quick"]);
    expect(yield* transport.message(direct, "proof")).toBeUndefined();
    expect(yield* transport.message(direct, "quick")).toMatchObject({ text: "right after" });
    f.own.state = { _tag: "Restricted", account: "+111" };
    f.own.messages.push({ chat: dana, id: "waiting", at: 1, text: "@scient hi" });
    const away = yield* transport.changes(first.checkpoint);
    yield* transport.sendChat(dana, signature + "for Dana");
    expect(f.scient.sent).toEqual([]);
    f.own.state = linked("+111");
    const back = yield* transport.changes(away.checkpoint);
    expect(back.changes.map((c) => c.id)).toContain("waiting");
    expect(back.storeId).toBe("own");
    // Scient's store may know the owner by the private id.
    f.saved.owner = { ...confirmed, also: ["1111@lid"] };
    f.scient.messages.push({ chat: "1111@lid", id: "lid", at: 1, text: "hello" });
    yield* transport.changes(back.checkpoint);
    expect(yield* transport.message(direct, "lid")).toMatchObject({ chat: direct });
    // Whichever name the latest message came under, the others are still found.
    expect(yield* transport.message(direct, "quick")).toMatchObject({ text: "right after" });
  }).pipe(Effect.scoped),
);

it.effect("goes on with the account that is left", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = confirmed;
    const { transport } = yield* f.build();
    const both = yield* transport.changes("own0");
    f.own.state = { _tag: "Unlinked" };
    const alone = yield* (yield* f.build(both)).transport.changes(both.checkpoint);
    expect(alone.storeId).toBe("own");
    expect(yield* transport.selfChat()).toBe(owner);
    // Without the owner's account, Scient's reads the groups it is in.
    f.scient.messages.push({ chat: shared, id: "x", at: 1, text: "@scient hi" });
    expect((yield* transport.changes(alone.checkpoint)).changes).toMatchObject([{ chat: shared }]);
    // Off, with nothing else linked, Talk waits rather than ends.
    f.saved.owner = { ...confirmed, off: true };
    expect((yield* transport.status).state).toMatchObject({ connection: "offline" });
  }).pipe(Effect.scoped),
);

it.effect("leaves what was written while Scient's number was off", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.scient.numbered = true;
    f.saved.owner = confirmed;
    // With and without a look at WhatsApp in between.
    for (const look of [true, false]) {
      const { transport, setOn } = yield* f.build();
      const on = yield* transport.changes("own0");
      yield* setOn(false);
      f.scient.messages.push({ chat: dana, id: "off" + look, at: 1, text: "hi", from: dana });
      const off = look ? yield* transport.changes(on.checkpoint) : on;
      yield* setOn(true);
      f.scient.messages.push({ chat: dana, id: "on" + look, at: 1, text: "hi", from: dana });
      const found = (yield* transport.changes(off.checkpoint)).changes.map((c) => c.id);
      expect(found).toEqual(["on" + look]);
      // Written before it was on again, and synced only after.
      f.saved.owner = { ...f.saved.owner!, since: 1000 };
      f.scient.messages.push({ chat: dana, id: "late" + look, at: 900, text: "hi", from: dana });
      f.scient.messages.push({ chat: dana, id: "new" + look, at: 1100, text: "hi", from: dana });
      const read = (id: string) => transport.message("scient:" + dana, id + look, true, true, true);
      expect(yield* read("late")).toBeUndefined();
      expect(yield* read("new")).toMatchObject({ from: dana });
    }
  }).pipe(Effect.scoped),
);

it.effect("reads and answers on one account while the other can't be read", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = confirmed;
    const { transport } = yield* f.build();
    const first = yield* transport.changes("own0");
    f.own.broken = true;
    f.scient.messages.push(
      { chat: theirs, id: "far", at: 1, text: "@scient hi" },
      { chat: owner, id: "hello", at: 1, text: "hello" },
    );
    const page = yield* transport.changes(first.checkpoint);
    expect(page.changes.map((c) => c.id)).toEqual(["far", "hello"]);
    expect(yield* transport.message(theirs, "far", true)).toMatchObject({ id: "far" });
    f.scient.broken = true;
    expect(yield* Effect.flip(transport.changes(page.checkpoint))).toBe(broken);
  }).pipe(Effect.scoped),
);

it.effect("writes to the owner it has now, never to the one before", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.saved.owner = { ...confirmed, also: ["1111@lid"] };
    f.scient.messages.push({ chat: "1111@lid", id: "old", at: 1, text: "hello" });
    const { transport } = yield* f.build();
    yield* transport.changes("own0");
    f.own.state = linked("+444");
    const next = "444@s.whatsapp.net";
    f.saved.owner = { ...confirmed, jid: next, chat: next };
    yield* transport.sendChat("scient:" + next, "welcome");
    expect(f.scient.sent.map((m) => m.chat)).toEqual([next]);
    expect(yield* transport.message("scient:" + next, "old")).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("takes a number as the owner's only from the owner's own message", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const { transport, number, confirm, setOn } = yield* f.build();
    expect(yield* confirm()).toBeUndefined();
    // WhatsApp won't take the message from this computer, so the owner writes it.
    f.own.broken = true;
    expect(yield* number).toEqual({ account: "+222", on: false });
    expect(yield* confirm()).toBeUndefined();
    expect(yield* number).toMatchObject({ confirm: expect.any(String) });
    const row = (fields: Partial<WhatsAppMessage>) =>
      Effect.map(number, (shown) => {
        const text = new URL(shown!.confirm!).searchParams.get("text")!;
        const timestamp = "2026-12-30T10:00:00.000Z";
        f.scient.rows.push({
          id: "m" + f.scient.rows.length,
          chatJid: dana,
          senderJid: dana,
          fromMe: false,
          timestamp,
          text,
          ...fields,
        });
      });
    yield* row({ fromMe: true, chatJid: scient, senderJid: scient });
    expect(yield* confirm()).toBeUndefined();
    expect((yield* number)?.problem).toBe("same-number");
    yield* row({});
    expect(yield* confirm()).toBeUndefined();
    expect((yield* number)?.problem).toBe("other-number");
    expect(yield* transport.direct).toBeUndefined();
    f.own.state = { _tag: "Unlinked" };
    // A message refused once proves nothing later, whoever is linked by then.
    expect(yield* confirm()).toBeUndefined();
    f.own.state = linked("+111");
    yield* row({ chatJid: owner, senderJid: owner });
    expect(yield* confirm()).toMatchObject({
      jid: owner,
      also: [],
      chat: owner,
      proof: "m2",
      from: ["scient", "scient0"],
    });
    expect(yield* number).toEqual({ account: "+222", on: true, owner: "+111" });
    expect(yield* transport.direct).toBe(Date.parse("2026-12-30T10:00:00.000Z") - 1);
    yield* setOn(false);
    expect(yield* transport.direct).toBeUndefined();
    // Another account linked later isn't the one that confirmed it.
    yield* setOn(true);
    f.own.state = linked("+444");
    expect(yield* transport.direct).toBeUndefined();
    expect(yield* number).toEqual({ account: "+222", on: false });
  }).pipe(Effect.scoped),
);

it.effect("proves the number itself while the owner's account is linked", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const { transport, number, confirm } = yield* f.build();
    expect(yield* number).toEqual({ account: "+222", on: false });
    expect(yield* confirm()).toBeUndefined();
    expect(yield* confirm()).toBeUndefined();
    // Written once, and the owner is asked for nothing while it is on its way.
    expect(f.own.sent.map((m) => m.chat)).toEqual([scient]);
    expect(yield* number).not.toHaveProperty("confirm");
    yield* TestClock.adjust("31 seconds");
    expect(yield* number).toHaveProperty("confirm");
    f.scient.rows.push({
      id: "proof",
      chatJid: owner,
      senderJid: owner,
      fromMe: false,
      timestamp: "2026-12-30T10:00:00.000Z",
      text: f.own.sent[0]!.text,
    });
    // It shows as theirs only once it is ready to answer them.
    const during: unknown[] = [];
    const connect = () =>
      Effect.gen(function* () {
        during.push(yield* number, yield* transport.direct);
      });
    expect(yield* confirm(connect)).toMatchObject({ jid: owner, proof: "proof" });
    expect(during).toEqual([{ account: "+222", on: false }, expect.any(Number)]);
    expect(yield* number).toMatchObject({ on: true, owner: "+111" });
  }).pipe(Effect.scoped),
);

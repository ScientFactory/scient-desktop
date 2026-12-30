/**
 * One Talk transport over the owner's account and Scient's own number. A direct chat with Scient's
 * number is `scient:<JID>`, the owner's included. See docs/internals/scient-whatsapp.md.
 */
// oxlint-disable effecttsgo/node-builtin-import -- an unguessable code that proves who owns the number.
import * as NodeCrypto from "node:crypto";
import {
  type WhatsAppMessage,
  type WhatsAppNumber,
  type WhatsAppStatus,
  WhatsAppToolError,
} from "@t3tools/contracts/scient/whatsapp";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { signature } from "./talkDelivery.ts";
import {
  bareChat,
  isScientsChat,
  talkMention,
  type TalkChanges,
  type TalkMessage,
  type TalkSendGuard,
  type WhatsAppTalkTransport,
} from "./talkTransport.ts";
import type { NumberOwner, WhatsAppService } from "./WhatsAppService.ts";

type Service = WhatsAppService["Service"];
type Own = NonNullable<Service["talk"]>;
type Side = "own" | "scient";

/** Where each account's change feed was read to. One account alone keeps wacli's own form. */
const Checkpoint = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    own: Schema.optionalKey(Schema.Tuple([Schema.String, Schema.String])),
    scient: Schema.optionalKey(Schema.Tuple([Schema.String, Schema.String])),
    /** Where `scient` began. Another place means the number was off in between. */
    began: Schema.optionalKey(Schema.String),
  }),
);
type Checkpoint = typeof Checkpoint.Type;
const decodeCheckpoint = Schema.decodeUnknownOption(Checkpoint);
const encodeCheckpoint = Schema.encodeSync(Checkpoint);

export interface TalkNumbers extends WhatsAppTalkTransport {
  readonly status: Effect.Effect<WhatsAppStatus>;
  /** Since when the owner's private chat is their chat with Scient's own number. */
  readonly direct: Effect.Effect<number | undefined>;
  /** A chat as WhatsApp and the WhatsApp tools know it, on the account that reads it. */
  readonly place: (
    chat: string,
  ) => Effect.Effect<{ readonly chat: string; readonly account?: "scient" }, WhatsAppToolError>;
}

const jidOf = (account: string | undefined) =>
  account && /^\+\d+$/u.test(account) ? `${account.slice(1)}@s.whatsapp.net` : undefined;
const accountOf = (jid: string) => `+${jid.split("@")[0]}`;
const isGroup = (chat: string) => chat.endsWith("@g.us");
const notConnected = new WhatsAppToolError({
  code: "not-connected",
  message: "Check the WhatsApp link.",
});
const CODE_LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
/** Short enough to type by hand, and still far beyond guessing: about 850 billion codes. */
const newCode = () =>
  Array.from({ length: 8 }, () => CODE_LETTERS[NodeCrypto.randomInt(CODE_LETTERS.length)]).join("");
/** How long Scient's own message may take to prove the number before the owner is asked to write. */
const WRITTEN_MS = 30_000;
/** How long a group's place is remembered while reading: joining and leaving are rare. */
const PLACE_MS = 60_000;

export const makeTalkNumbers = Effect.fn("WhatsApp.makeTalkNumbers")(function* (
  wa: Service,
  own: Own,
  /** What Talk saved before a restart. */
  saved: { readonly storeId: string; readonly checkpoint: string } | undefined,
) {
  const scope = yield* Scope.Scope;
  const second = wa.scient;
  const scient = second?.talk;
  let links = Option.getOrUndefined(decodeCheckpoint(saved?.checkpoint));
  /** The owner's store while it was the only one, when checkpoints don't name it. */
  let ownStore = links ? undefined : saved?.storeId;

  /** The accounts as they are now: which can be used, and whose private chat is `self`. */
  const accounts = Effect.gen(function* () {
    const { state } = yield* wa.status;
    const mine = state._tag === "Linked";
    const account =
      state._tag === "Linked" || state._tag === "Restricted" ? jidOf(state.account) : undefined;
    const other = second ? (yield* second.status).state : undefined;
    const linked = other?._tag === "Linked" || other?._tag === "Restricted";
    const jid = linked ? jidOf(other.account) : undefined;
    const saved = linked && second ? yield* second.owner : undefined;
    // A number confirmed by another account isn't this owner's.
    const owner = saved && (!account || account === saved.jid) ? saved : undefined;
    return {
      own: mine,
      account,
      /** Scient's number, whether or not it answers. */
      jid,
      owner,
      scient:
        scient && owner && !owner.off && jid && other?._tag === "Linked"
          ? { talk: scient, jid, owner }
          : undefined,
    };
  });
  type Accounts = Effect.Success<typeof accounts>;

  // The JIDs WhatsApp may name Scient's number by. A group can show the private one.
  let names:
    | { readonly jid: string; readonly at: number; readonly all: ReadonlyArray<string> }
    | undefined;
  const namesOf = Effect.fn("WhatsApp.scientNames")(function* (use: Accounts) {
    const { jid } = use;
    if (!jid || !scient) return [];
    const now = yield* Clock.currentTimeMillis;
    if (names?.jid === jid && (names.all.length > 1 || now - names.at < PLACE_MS)) return names.all;
    const person = (from: WhatsAppTalkTransport) =>
      from.person?.(jid).pipe(
        Effect.map(({ also }) => also),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      ) ?? Effect.succeed([]);
    const also = [...(use.own ? yield* person(own) : []), ...(yield* person(scient))];
    names = { jid, at: now, all: [...new Set([jid, ...also])] };
    return names.all;
  });

  const inGroup = (talk: WhatsAppTalkTransport, chat: string) =>
    talk.chatInfo?.(chat).pipe(Effect.map(({ unavailable }) => !unavailable)) ??
    Effect.succeed(false);
  const read = new Map<string, { readonly at: number; readonly own: boolean }>();
  /** Whether the owner's account reads a group. It has the history, so it does when it can. */
  const ownReads = Effect.fn("WhatsApp.ownReads")(function* (use: Accounts, chat: string) {
    // The owner's chat with someone is never Scient's chat with them.
    if (!use.scient || !isGroup(chat)) return true;
    if (!use.own) return false;
    const now = yield* Clock.currentTimeMillis;
    const known = read.get(chat);
    if (known && now - known.at < PLACE_MS) return known.own;
    // Scient's account answers while the owner's can't tell. Read by both, a message counts once.
    const result = yield* inGroup(own, chat).pipe(Effect.orElseSucceed(() => undefined));
    if (result === undefined) return known?.own ?? false;
    read.set(chat, { at: now, own: result });
    return result;
  });

  /** The account to read a chat with, or to answer in it with, and the chat's JIDs there. */
  const locate = Effect.fn("WhatsApp.locate")(function* (chat: string, answer: boolean) {
    const use = yield* accounts;
    const at = (side: Side) => ({
      use,
      side,
      chat: bareChat(chat),
      jids: [bareChat(chat)] as ReadonlyArray<string>,
      talk: side === "own" ? own : scient!,
    });
    if (isScientsChat(chat)) {
      if (!use.scient) return yield* notConnected;
      const { jid, chat: first, also } = use.scient.owner;
      // The store may name the owner by any of theirs, and change its mind.
      return bareChat(chat) === jid
        ? { ...at("scient"), chat: first, jids: [...new Set([first, jid, ...also])] }
        : at("scient");
    }
    if (!use.scient) return at("own");
    if (answer && isGroup(chat))
      return at(
        (yield* inGroup(use.scient.talk, chat).pipe(Effect.orElseSucceed(() => !use.own)))
          ? "scient"
          : "own",
      );
    return at((yield* ownReads(use, chat)) ? "own" : "scient");
  });
  type Located = Effect.Success<ReturnType<typeof locate>>;
  const reading = <A>(
    chat: string,
    run: (at: Located) => Effect.Effect<A, WhatsAppToolError>,
  ): Effect.Effect<A, WhatsAppToolError> => Effect.flatMap(locate(chat, false), run);
  /** The first of a chat's JIDs that has what is asked for, or why the last one didn't. */
  const firstOf = <A>(
    at: Located,
    run: (chat: string) => Effect.Effect<A, WhatsAppToolError>,
  ): Effect.Effect<A, WhatsAppToolError> =>
    at.jids
      .slice(1)
      .reduce((found, jid) => found.pipe(Effect.catch(() => run(jid))), run(at.jids[0]!));
  /** The messages under all of a chat's JIDs, oldest first. */
  const allOf = <A>(
    at: Located,
    time: (row: A) => number,
    run: (chat: string) => Effect.Effect<ReadonlyArray<A>, WhatsAppToolError> | undefined,
  ) =>
    at.jids.length === 1
      ? (run(at.chat) ?? Effect.succeed([]))
      : Effect.forEach(at.jids, (jid) => run(jid) ?? Effect.succeed([])).pipe(
          Effect.map((found) => found.flat().toSorted((a, b) => time(a) - time(b))),
        );
  const timeOf = (row: WhatsAppMessage) => Date.parse(row.timestamp);

  /** A chat of one account under the name the bridge uses, or undefined when the other has it. */
  const named = Effect.fn("WhatsApp.named")(function* (use: Accounts, side: Side, chat: string) {
    if (!use.scient) return chat;
    if (side === "scient") {
      const { owner } = use.scient;
      if (chat === owner.jid || owner.also.includes(chat)) return "scient:" + owner.jid;
      if (!isGroup(chat)) return "scient:" + chat;
      return (yield* ownReads(use, chat)) ? undefined : chat;
    }
    return (yield* namesOf(use)).includes(chat) ? undefined : chat;
  });

  /** A message for the bridge: never Scient's own, and a tag of its contact reads as `@scient`. */
  const accept = Effect.fn("WhatsApp.accept")(function* (
    at: Located,
    chat: string,
    message: TalkMessage | undefined,
  ) {
    if (!message) return undefined;
    const { use } = at;
    if (!use.jid) return message;
    const scients = yield* namesOf(use);
    if (message.from && scients.includes(message.from)) return undefined;
    // What was written before the number was on can still arrive late.
    if (at.side === "scient" && use.scient && message.at <= use.scient.owner.since)
      return undefined;
    // Neither the message that proved the number nor what an agent sent from the owner's number is
    // the owner asking.
    if (
      at.side === "scient" &&
      !message.from &&
      (message.id === use.owner?.proof ||
        (yield* own.sentHere(isGroup(at.chat) ? at.chat : use.jid, message.id, message.text)))
    )
      return undefined;
    const tagged = message.mentions?.find((jid) => scients.includes(jid));
    const text = tagged
      ? message.text.replaceAll("@" + tagged.split("@")[0], "@scient")
      : message.text;
    return {
      ...message,
      chat,
      text: tagged && !talkMention.test(text) ? "@scient " + text : text,
    };
  });

  /** Rows of either account as the owner's would show them, Scient's own signed. */
  const rows = Effect.fn("WhatsApp.numberRows")(function* (
    { use, side }: Located,
    found: ReadonlyArray<WhatsAppMessage>,
  ) {
    if (!use.scient) return found;
    const { owner } = use.scient;
    const scients = yield* namesOf(use);
    return found.map((row): WhatsAppMessage => {
      const { senderJid, ...rest } = row;
      if (side === "scient" ? row.fromMe : senderJid !== undefined && scients.includes(senderJid))
        return { ...rest, fromMe: true, text: signature + row.text };
      return side === "scient" && senderJid && [owner.jid, ...owner.also].includes(senderJid)
        ? { ...rest, fromMe: true, senderJid: owner.jid }
        : row;
    });
  });

  const checkpoint = Effect.fn("WhatsApp.numbersCheckpoint")(function* () {
    const use = yield* accounts;
    if (!use.scient && !links) {
      const now = yield* own.checkpoint();
      ownStore = now.storeId;
      return now;
    }
    const mine = use.own ? yield* own.checkpoint() : undefined;
    const others = use.scient ? yield* use.scient.talk.checkpoint() : undefined;
    const first = mine ?? others;
    if (!first) return yield* own.checkpoint();
    const same =
      (mine && (links?.own?.[0] ?? ownStore) === mine.storeId) ||
      (others && links?.scient?.[0] === others.storeId);
    links = {
      id: (same && (links?.id ?? ownStore)) || first.storeId,
      ...(mine ? { own: [mine.storeId, mine.checkpoint] as const } : {}),
      ...(others && use.scient
        ? {
            scient: [others.storeId, others.checkpoint] as const,
            began: use.scient.owner.from[1],
          }
        : {}),
    };
    return { storeId: links.id, checkpoint: encodeCheckpoint(links) };
  });

  type Link = readonly [storeId: string, checkpoint: string];
  const changes: WhatsAppTalkTransport["changes"] = Effect.fn("WhatsApp.numbersChanges")(
    function* (since, mentions) {
      const use = yield* accounts;
      const parsed = Option.getOrUndefined(decodeCheckpoint(since));
      // One account, as always: nothing to merge.
      if (!parsed && !use.scient) {
        const page = yield* own.changes(since, mentions);
        ownStore = page.storeId;
        return page;
      }
      const before: Checkpoint = parsed ?? { id: ownStore ?? "", own: [ownStore ?? "", since] };
      /** Reads one account on from the first place it still knows, else from now. */
      const feed = Effect.fn("WhatsApp.numberFeed")(
        function* (
          side: Side,
          talk: WhatsAppTalkTransport,
          places: ReadonlyArray<Link | undefined>,
        ) {
          for (const place of places) {
            if (!place) continue;
            const page = yield* talk
              .changes(
                place[1],
                mentions && {
                  ...mentions,
                  everyone: new Set([...(mentions.everyone ?? [])].map(bareChat)),
                },
              )
              .pipe(
                Effect.catchIf(
                  (error) => error.code === "invalid-input",
                  () => Effect.undefined,
                ),
              );
            if (!page) continue;
            const found: Array<TalkChanges["changes"][number]> = [];
            for (const change of page.changes) {
              const chat = yield* named(use, side, change.chat);
              if (chat !== undefined) found.push({ ...change, chat });
            }
            const link: Link = [page.storeId, page.checkpoint];
            return { ...page, link, changes: found, known: true };
          }
          const now = yield* talk.checkpoint();
          const link: Link = [now.storeId, now.checkpoint];
          return { link, changes: [], known: false };
        },
        (effect, _side, _talk, places) =>
          // One account's trouble doesn't hold the other back. It is read from here next time.
          effect.pipe(
            Effect.catch((error) =>
              Effect.succeed({ link: places.find(Boolean), changes: [], known: true, error }),
            ),
          ),
      );
      const mine = use.own ? yield* feed("own", own, [before.own]) : undefined;
      const began = use.scient?.owner.from;
      const others = use.scient
        ? yield* feed("scient", use.scient.talk, [
            // What was written while the number was off is not for Scient.
            before.began === began![1] ? before.scient : undefined,
            began,
          ])
        : undefined;
      // An account that is away keeps its place, so nothing is missed when it is back.
      const away = {
        own: mine ? undefined : before.own,
        scient: others ? undefined : before.scient,
      };
      if (use.owner?.off) away.scient = undefined;
      const pages = [mine, others].filter((page) => page !== undefined);
      const failed = pages.map((page) => ("error" in page ? page.error : undefined));
      if (failed.length && failed.every((error) => error !== undefined)) return yield* failed[0]!;
      if (!pages.some((page) => page.known) && !away.own && !away.scient)
        return yield* new WhatsAppToolError({
          code: "invalid-input",
          message: "The checkpoint belongs to an earlier WhatsApp link. Take a new checkpoint.",
        });
      const ownLink = mine?.link ?? away.own;
      const scientLink = others?.link ?? away.scient;
      links = {
        id: before.id || (ownLink ?? scientLink)![0],
        ...(ownLink ? { own: ownLink } : {}),
        ...(scientLink ? { scient: scientLink } : {}),
        ...(scientLink && (began?.[1] ?? before.began) !== undefined
          ? { began: began?.[1] ?? before.began! }
          : {}),
      };
      return {
        storeId: links.id,
        checkpoint: encodeCheckpoint(links),
        hasMore: pages.some((page) => "hasMore" in page && page.hasMore),
        changes: pages.flatMap((page) => page.changes),
        ...(pages.some((page) => "skippedRows" in page && page.skippedRows)
          ? { skippedRows: true }
          : {}),
      };
    },
  );

  /** What the caller checked holds for the pair. Each account checks its own store. */
  const guarded = <G extends TalkSendGuard>(at: Located, guard: G | undefined) =>
    !guard || !links
      ? Effect.succeed(guard)
      : guard.storeId === links.id && links[at.side]
        ? Effect.succeed({ ...guard, storeId: links[at.side]![0] })
        : Effect.fail(notConnected);
  /**
   * Where an answer goes, and what it quotes. A quote needs the message in that chat on the account
   * that answers, which can have changed.
   */
  const quoting = Effect.fn("WhatsApp.quoting")(function* (
    at: Located,
    replyTo: string | undefined,
  ) {
    if (!replyTo || !links || !second) return { chat: at.chat, replyTo };
    for (const chat of at.jids) {
      const found = yield* (at.side === "own" ? wa : second)
        .listMessages({ chat, id: replyTo, limit: 1 })
        .pipe(Effect.orElseSucceed(() => []));
      if (found.length) return { chat, replyTo };
    }
    return { chat: at.chat, replyTo: undefined };
  });
  /** Scient needs no signature under its own name. */
  const unsigned = (at: Located, text: string) =>
    at.side === "scient" && text.startsWith(signature.trimEnd())
      ? text.slice(signature.trimEnd().length).trimStart()
      : text;

  const transport: TalkNumbers = {
    status: Effect.gen(function* () {
      const mine = yield* wa.status;
      const use = yield* accounts;
      if (!second || !use.owner) return mine;
      const others = yield* second.status;
      if (use.scient)
        return use.own && mine.state._tag === "Linked" && mine.state.connection === "connected"
          ? mine
          : others;
      if (use.own) return mine;
      // Only Scient's number is linked, and it is switched off or restricted: Talk waits for it.
      return others.state._tag === "Linked"
        ? { ...others, state: { ...others.state, connection: "offline" as const } }
        : others;
    }),
    direct: Effect.map(accounts, (use) => use.scient?.owner.since),
    place: (chat) =>
      reading(chat, (at) =>
        Effect.succeed({
          chat: at.chat,
          ...(at.side === "scient" ? { account: "scient" as const } : {}),
        }),
      ),
    checkpoint,
    changes,
    selfChat: () =>
      Effect.flatMap(accounts, (use) =>
        use.scient ? Effect.succeed(use.scient.owner.jid) : own.selfChat(),
      ),
    message: (chat, id, mention, allowUnprefixed, others) =>
      reading(chat, (at) =>
        Effect.gen(function* () {
          for (const jid of at.jids) {
            const found = yield* at.talk.message(jid, id, mention, allowUnprefixed, others);
            if (found) return yield* accept({ ...at, chat: jid }, chat, found);
          }
          return undefined;
        }),
      ),
    person: (jid) =>
      Effect.flatMap(accounts, (use) => {
        const talk: WhatsAppTalkTransport = use.own || !use.scient ? own : use.scient.talk;
        const bare = bareChat(jid);
        return talk.person?.(bare) ?? Effect.succeed({ jid: bare, name: "", also: [] });
      }),
    quote: (request, allowUnprefixed) =>
      reading(request.chat, (at) =>
        firstOf(at, (chat) => at.talk.quote({ ...request, chat }, allowUnprefixed)),
      ),
    recent: (chat, after, mention) =>
      reading(chat, (at) =>
        Effect.gen(function* () {
          const found = yield* allOf(
            at,
            (message: TalkMessage) => message.at,
            (jid) => at.talk.recent?.(jid, after, mention),
          );
          const kept = yield* Effect.forEach(found, (message) => accept(at, chat, message));
          return kept.filter((message) => message !== undefined);
        }),
      ),
    conversation: (chat, before, limit) =>
      reading(chat, (at) =>
        Effect.flatMap(
          allOf(at, timeOf, (jid) => at.talk.conversation?.(jid, before, limit)),
          (found) => rows(at, found.slice(-limit)),
        ),
      ),
    since: (chat, after, limit) =>
      reading(chat, (at) =>
        Effect.flatMap(
          allOf(at, timeOf, (jid) => at.talk.since?.(jid, after, limit)),
          (found) => rows(at, found.slice(0, limit)),
        ),
      ),
    onlyOwner: (chat) => own.onlyOwner?.(chat) ?? Effect.succeed(false),
    groupsOf: (person) =>
      Effect.flatMap(accounts, (use) =>
        use.own ? (own.groupsOf?.(bareChat(person)) ?? Effect.succeed([])) : Effect.succeed([]),
      ),
    privateGroups: (only) =>
      Effect.flatMap(accounts, (use) =>
        use.own || !use.scient ? own.privateGroups(only) : Effect.succeed([]),
      ),
    chatInfo: (chat) =>
      reading(chat, (at) =>
        chat === at.use.scient?.owner.jid
          ? Effect.succeed({ name: "Message Yourself", unavailable: false })
          : (at.talk.chatInfo?.(at.chat) ?? Effect.succeed({ name: "", unavailable: false })),
      ),
    download: (chat, id, mention, allowUnprefixed, others) =>
      reading(chat, (at) =>
        firstOf(at, (jid) => at.talk.download(jid, id, mention, allowUnprefixed, others)),
      ),
    send: (chat, text, replyTo) =>
      Effect.flatMap(locate(chat, true), (at) =>
        at.talk.send(at.chat, unsigned(at, text), replyTo),
      ),
    sendChat: Effect.fn("WhatsApp.numbersSend")(function* (chat, text, replyTo, guard) {
      const at = yield* locate(chat, true);
      const to = yield* quoting(at, replyTo);
      return yield* at.talk.sendChat(
        to.chat,
        unsigned(at, text),
        to.replyTo,
        yield* guarded(at, guard),
      );
    }),
    sendFile: Effect.fn("WhatsApp.numbersSendFile")(
      function* (chat, file, caption, replyTo, guard, options) {
        const at = yield* locate(chat, true);
        if (!at.talk.sendFile) return yield* notConnected;
        const to = yield* quoting(at, replyTo);
        return yield* at.talk.sendFile(
          to.chat,
          file,
          unsigned(at, caption),
          to.replyTo,
          yield* guarded(at, guard),
          options,
        );
      },
    ),
    // Only under Scient's name: from the owner's number it would show the owner typing.
    typing: (chat) =>
      Effect.flatMap(locate(chat, true), (at) =>
        at.side === "scient" ? (at.talk.typing?.(at.chat) ?? Effect.void) : Effect.void,
      ).pipe(Effect.ignore, Effect.forkIn(scope), Effect.asVoid),
  };

  // ── Whose number it is ──────────────────────────────────────────────────

  // The number is the owner's once this arrives from their own account. While that is linked too,
  // Scient writes it for them; the owner does when WhatsApp won't take it from here. A code is good
  // for one answer, on the link and for the owner it was made for.
  let proof:
    | {
        readonly account: string;
        readonly from: Link;
        readonly expected: string | undefined;
        readonly code: string;
        /** When Scient wrote it; false once the owner has to. */
        readonly written?: number | false;
        readonly problem?: NonNullable<WhatsAppNumber["problem"]>;
      }
    | undefined;
  const challenge = Effect.fn("WhatsApp.numberChallenge")(function* (
    use: Accounts,
    problem?: WhatsAppNumber["problem"],
  ) {
    if (!scient || !use.jid) return;
    const { storeId, checkpoint: place } = yield* scient.checkpoint();
    proof = {
      account: use.jid,
      // Read from here once it is confirmed, so nothing written right after the proof is missed.
      from: [storeId, place],
      expected: use.account,
      code: newCode(),
      ...(problem ? { problem, written: false as const } : {}),
    };
  });
  /** The number is the owner's but not ready for them yet, so it still shows as connecting. */
  let connecting = false;
  const proofText = (code: string) => `Connect me to Scient ${code}`;
  /** Scient's number for the settings page, with the link to confirm it while that is open. */
  const number = Effect.gen(function* (): Effect.fn.Return<
    WhatsAppNumber | undefined,
    WhatsAppToolError
  > {
    const use = yield* accounts;
    if (!use.jid) return undefined;
    const account = accountOf(use.jid);
    if (use.owner && connecting) return { account, on: false };
    if (use.owner) return { account, on: !use.owner.off, owner: accountOf(use.owner.jid) };
    if (proof?.account !== use.jid || proof.expected !== use.account) yield* challenge(use);
    if (!proof) return undefined;
    const { written } = proof;
    const byOwner =
      !use.own ||
      written === false ||
      (written !== undefined && (yield* Clock.currentTimeMillis) - written > WRITTEN_MS);
    const text = encodeURIComponent(proofText(proof.code));
    return {
      account,
      on: false,
      ...(byOwner ? { confirm: `https://wa.me/${account.slice(1)}?text=${text}` } : {}),
      ...(proof.problem ? { problem: proof.problem } : {}),
    };
  }).pipe(Effect.orElseSucceed(() => undefined));
  /**
   * Looks for the owner's message while a confirmation is open; the owner once it arrived.
   * `connect` gets the number ready for them before it shows as theirs.
   */
  const confirm = Effect.fn("WhatsApp.confirmNumber")(function* (
    connect: (owner: NumberOwner) => Effect.Effect<void> = () => Effect.void,
  ) {
    if (!proof || !second || !scient) return undefined;
    const use = yield* accounts;
    if (use.owner || use.jid !== proof.account || use.account !== proof.expected) return undefined;
    const { code, expected, from } = proof;
    if ((yield* scient.checkpoint()).storeId !== from[0]) {
      yield* challenge(use);
      return undefined;
    }
    const found = (yield* second.searchMessages({ query: code, limit: 5 })).filter(
      (row) => row.text.includes(code) && !isGroup(row.chatJid),
    );
    const message = found.find((row) => !row.fromMe);
    if (!message) {
      // Written while the phone still showed Scient's account: it wrote to itself.
      if (found.length) yield* challenge(use, "same-number");
      else if (use.own && proof.written === undefined) {
        proof = { ...proof, written: yield* Clock.currentTimeMillis };
        const sent = yield* own.sendChat(use.jid, proofText(code)).pipe(Effect.isSuccess);
        if (!sent) proof = { ...proof, written: false };
      }
      return undefined;
    }
    const sender = message.senderJid ?? message.chatJid;
    const known = yield* scient.person?.(sender) ?? Effect.succeed({ also: [] });
    const ids = [...new Set([sender, message.chatJid, ...known.also])];
    const jid = ids.find((id) => id.endsWith("@s.whatsapp.net"));
    if (!jid || (expected && expected !== jid)) {
      yield* challenge(use, "other-number");
      return undefined;
    }
    const owner: NumberOwner = {
      jid,
      also: ids.filter((id) => id !== jid),
      chat: message.chatJid,
      proof: message.id,
      since: Date.parse(message.timestamp) - 1,
      from,
    };
    connecting = true;
    yield* second.setOwner(owner).pipe(
      Effect.tap(() => {
        proof = undefined;
        return connect(owner);
      }),
      Effect.ensuring(
        Effect.sync(() => {
          connecting = false;
        }),
      ),
    );
    return owner;
  });
  const setOn = Effect.fn("WhatsApp.setNumberOn")(function* (on: boolean) {
    const { owner } = yield* accounts;
    if (!owner || !second || !scient || on === !owner.off) return;
    if (!on) return yield* second.setOwner({ ...owner, off: true });
    const { off: _off, ...rest } = owner;
    const { storeId, checkpoint: place } = yield* scient.checkpoint();
    const since = Math.floor((yield* Clock.currentTimeMillis) / 1000) * 1000 - 1;
    yield* second.setOwner({ ...rest, since, from: [storeId, place] });
  });
  return { transport, number, confirm, setOn };
});

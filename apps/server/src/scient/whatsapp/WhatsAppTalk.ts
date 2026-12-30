import {
  WhatsAppError,
  type WhatsAppToolError,
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
} from "@t3tools/contracts/scient/whatsapp";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { ServerRuntimeStartup } from "../../serverRuntimeStartup.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import type { PrivateSignIns } from "../accounts/agent/PrivateSignIns.ts";
import { paperJobStatus, type PaperJobStatus } from "../papers/paperJobStatus.ts";
import { type WhatsAppAccount, WhatsAppService } from "./WhatsAppService.ts";
import {
  makeBridge,
  type PaperProgress,
  type SelfJob,
  TalkState,
  upgradeTalkState,
} from "./talkBridge.ts";
import { bareChat, canMentionIn } from "./talkTransport.ts";
import { makeTalkNumbers } from "./talkNumbers.ts";
import { signature } from "./talkDelivery.ts";
import { makeTalkHome, type TalkHome } from "./talkHome.ts";
import { makeTalkUpdates } from "./talkUpdates.ts";
import { makeFollowUp, makeOutbox } from "./talkDelivery.ts";
import * as Clock from "effect/Clock";
import { makeMaintenance } from "./talkMaintenance.ts";
import { makeTalkMemory } from "./talkMemory.ts";
import { makeTalkChatNotes } from "./talkChatNotes.ts";
import { makeTalkThreads } from "./talkThreads.ts";

export class WhatsAppTalk extends Context.Service<
  WhatsAppTalk,
  {
    /** `caller`: the thread whose agent gives the command, refused while someone else's request runs there. */
    readonly command: (
      input: WhatsAppTalkCommand,
      caller?: ThreadId,
    ) => Effect.Effect<WhatsAppTalkStatus, WhatsAppError>;
    /** Before an account is unlinked: ends messaging when no other account can go on with it. */
    readonly release: (account: "scient" | undefined) => Effect.Effect<void, WhatsAppError>;
    readonly canRestart: Effect.Effect<boolean>;
    readonly disable: Effect.Effect<void, WhatsAppError>;
  }
>()("t3/scient/whatsapp/WhatsAppTalk") {}

const isGroup = (chat: string) => chat.endsWith("@g.us");
const stateFile = Schema.fromJsonString(TalkState);
const encodeState = Schema.encodeEffect(stateFile);
const decodeState = Schema.decodeUnknownEffect(TalkState);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export const makeTalkHandoffs = Effect.fn("WhatsAppTalk.handoffs")(function* (
  privateSignIns: Pick<PrivateSignIns, "jobs" | "invitations" | "approve">,
  read: (
    job: SelfJob,
  ) => Effect.Effect<Pick<PaperJobStatus, "state" | "papers" | "saved" | "unfiled" | "savedKey">>,
) {
  yield* Effect.addFinalizer(() => Effect.sync(() => privateSignIns.jobs([])));
  return {
    selfJobs: (jobs: readonly SelfJob[]) => privateSignIns.jobs(jobs),
    approveSignIn: (job: SelfJob, code: string, invitationId: string) =>
      privateSignIns.approve(job, code, invitationId),
    signInInvitations: (
      threadId: SelfJob["threadId"],
      runId: SelfJob["runId"],
      storeId: string,
      self: string,
    ) => privateSignIns.invitations({ threadId, runId, storeId, self }),
    paperProgress: Effect.fn("WhatsAppTalk.paperProgress")(function* (
      job: SelfJob,
    ): Effect.fn.Return<PaperProgress> {
      const result = yield* read(job);
      if (
        result.saved > 0 &&
        result.saved <= result.papers &&
        (result.state === "working" ||
          result.state === "needs-you" ||
          result.state === "issue" ||
          (result.state === "saved" && result.unfiled > 0))
      ) {
        return {
          saved: result.saved,
          savedKey: result.savedKey,
          pending: result.state === "working" || result.state === "needs-you",
        };
      }
      switch (result.state) {
        case "unknown":
          return "unrelated";
        case "working":
          return "working";
        case "needs-you":
          return (yield* privateSignIns.invitations(job)).length ? "working" : "unrelated";
        case "issue":
          return "unavailable";
        case "saved":
          return result.papers > 0 && result.saved === result.papers && result.unfiled === 0
            ? "saved"
            : "unavailable";
      }
    }),
  };
});

/**
 * Turns Talk on for the owner of a linked number, in their private chat with Scient, or as it was
 * `before` they turned it off. False when no agent can answer yet.
 */
export const enableForNumber = Effect.fn("WhatsAppTalk.enableForNumber")(function* (
  command: WhatsAppTalk["Service"]["command"],
  caller?: ThreadId,
  before?: WhatsAppTalkStatus,
) {
  const { enabled, agents, suggestedThreadId } = yield* command({ action: "setup" });
  if (enabled) return true;
  const settings = {
    notify: before?.notify ?? true,
    anywhere: before?.anywhere ?? true,
    memory: before?.memory ?? true,
    maintenance: before?.maintenance ?? false,
  };
  const agent = agents?.[0];
  const usual = Effect.gen(function* () {
    if (!suggestedThreadId && !agent) return false;
    const on = yield* command(
      {
        action: "enable",
        chat: "self",
        ...settings,
        ...(suggestedThreadId
          ? { threadId: suggestedThreadId }
          : agent
            ? {
                assistant: {
                  projectId: null,
                  speed: "balanced",
                  agentId: agent.id,
                  model: agent.model,
                  runtimeMode: "full-access",
                },
              }
            : {}),
      },
      caller,
    );
    return on.enabled;
  });
  if (!before?.chat || !before.threadId) return yield* usual;
  const { chat, threadId, workspace, conversations } = before;
  const on = yield* command({ action: "enable", chat, threadId, ...settings }, caller).pipe(
    Effect.map((status) => status.enabled),
    // That chat or thread may be gone.
    Effect.catch(() => usual),
  );
  if (!on) return false;
  // So may any of these. The rest still comes back.
  const again = (input: WhatsAppTalkCommand) => command(input, caller).pipe(Effect.ignore);
  if (workspace) yield* again({ action: "settings", workspace });
  for (const row of conversations ?? []) {
    if (row.linked && row.threadId)
      yield* again({ action: "connect", chat: row.chat, threadId: row.threadId });
    const { answers, people, watch } = row;
    if (answers || people || watch)
      yield* again({
        action: "chat",
        chat: row.chat,
        ...(answers ? { answers } : {}),
        ...(people ? { people } : {}),
        ...(watch ? { watch } : {}),
      });
  }
  return true;
});

/** Turns Talk on: when asked, and by itself for a number its owner just linked. */
export const makeTalkStart = (options: {
  readonly command: WhatsAppTalk["Service"]["command"];
  readonly selfChat: Effect.Effect<string, WhatsAppToolError>;
  readonly link: Pick<NonNullable<WhatsAppAccount["talk"]>, "isNew" | "settleNew" | "selfChat"> &
    Pick<WhatsAppAccount, "status">;
  readonly home: Pick<TalkHome, "markVerified" | "isOff" | "settingsBefore" | "clearOff">;
}) => {
  const { command, link, home } = options;
  let failures = 0;
  const settle = Effect.suspend(() => {
    failures = 0;
    return link.settleNew;
  });
  /** False when no agent can answer yet. Linking took the owner's phone, which is proof enough. */
  const start = Effect.fn("WhatsAppTalk.start")(function* (caller?: ThreadId) {
    const self = yield* options.selfChat;
    yield* home.markVerified(self);
    const on = yield* enableForNumber(command, caller, yield* home.settingsBefore(self));
    if (on) yield* home.clearOff(self);
    return on;
  });
  const starting = Effect.gen(function* () {
    return (yield* link.isNew) && !(yield* home.isOff(yield* link.selfChat()));
  }).pipe(Effect.orElseSucceed(() => false));
  return {
    start,
    /** A new link is about to turn Talk on. Not for an owner who turned it off before. */
    starting,
    /** The owner's chat, once a new link turned Talk on. */
    startNew: Effect.gen(function* () {
      if (!(yield* link.isNew)) return undefined;
      const { state } = yield* link.status;
      if (state._tag !== "Linked" || state.connection !== "connected") return undefined;
      const self = yield* link.selfChat();
      if ((yield* home.isOff(self)) || (yield* command({ action: "inspect" })).enabled) {
        yield* settle;
        return undefined;
      }
      const on = yield* start().pipe(
        // The connection may only just be up. Stop when it keeps failing.
        Effect.tapError(() => (++failures < 5 ? Effect.void : settle)),
      );
      yield* settle;
      return on ? self : undefined;
    }),
  };
};

const make = Effect.gen(function* () {
  const wa = yield* WhatsAppService;
  const own = wa.talk;
  const unavailable = Effect.fail(
    new WhatsAppError({ message: "Messaging is unavailable on this computer." }),
  );
  if (!own)
    return WhatsAppTalk.of({
      command: Effect.fn("WhatsAppTalk.command")(() => unavailable),
      disable: Effect.void,
      release: Effect.fn("WhatsAppTalk.release")(() => Effect.void),
      canRestart: Effect.succeed(true),
    });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const accounts = yield* AccountsService;
  const privateSignIns = (yield* accounts.signInAttempts).privateSignIns;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | ServerConfig>();
  const startup = yield* ServerRuntimeStartup;
  const file = path.join(config.stateDir, "whatsapp", "talk.json");
  const memory = yield* makeTalkMemory;
  const initial = yield* Effect.gen(function* () {
    const { value, notes } = upgradeTalkState(yield* decodeJson(yield* fs.readFileString(file)));
    const saved = yield* decodeState(value);
    // Notes that can't move stay where they were. They never keep Talk from starting.
    for (const { from, to } of notes) yield* memory.adopt(from, to).pipe(Effect.ignore);
    return saved;
  }).pipe(Effect.orElseSucceed(() => undefined));
  const persist = (value: TalkState | undefined) =>
    value === undefined
      ? fs.remove(file, { force: true })
      : Effect.gen(function* () {
          const temp = file + ".next";
          yield* fs.writeFileString(temp, yield* encodeState(value), { mode: 0o600 });
          yield* fs.rename(temp, file);
        });
  const threads = yield* makeTalkThreads;
  const home = yield* makeTalkHome;
  const scient = wa.scient;
  const { transport, number, confirm } = yield* makeTalkNumbers(wa, own, initial);
  const chatsOf = (account: Pick<typeof wa, "listChats">, query: string) =>
    account.listChats({ ...(query.trim() ? { query: query.trim() } : {}), limit: 30 });
  const isLinked = Effect.map(wa.status, ({ state }) => state._tag === "Linked");
  /** Also while WhatsApp restricts the account: the link is still there. */
  const isKept = Effect.map(
    wa.status,
    ({ state }) => state._tag === "Linked" || state._tag === "Restricted",
  );
  const bridge = yield* makeBridge({
    ...(yield* makeTalkHandoffs(privateSignIns, ({ threadId, runId }) =>
      paperJobStatus({ threadId, runId }).pipe(Effect.provideContext(context)),
    )),
    transport,
    findChats: Effect.fn("WhatsAppTalk.findChats")(function* (query) {
      const direct = (yield* transport.direct) !== undefined;
      const self = yield* transport.selfChat();
      const mine = (yield* isLinked) || !direct ? yield* chatsOf(wa, query) : [];
      const owner = direct && scient ? yield* scient.owner : undefined;
      const others = direct && scient ? yield* chatsOf(scient, query) : [];
      const link = (yield* scient?.status ?? Effect.undefined)?.state;
      const scients =
        direct && link?._tag === "Linked" ? link.account.slice(1) + "@s.whatsapp.net" : undefined;
      const found = [
        ...mine.map((chat) =>
          chat.jid === self
            ? { ...chat, id: direct ? self : "self", name: "Message Yourself" }
            : { ...chat, id: chat.jid },
        ),
        ...others
          .filter(
            (chat) =>
              chat.jid !== self &&
              !owner?.also.includes(chat.jid) &&
              !mine.some((m) => m.jid === chat.jid && isGroup(m.jid)),
          )
          .map((chat) => ({ ...chat, id: isGroup(chat.jid) ? chat.jid : "scient:" + chat.jid })),
      ];
      return (
        found
          // The owner's chat with Scient's number is their Scient chat, not one to connect.
          .filter((chat) => canMentionIn(chat.jid) && chat.jid !== scients)
          .map((chat) => ({ id: chat.id, name: chat.name || chat.jid.split("@")[0]! }))
      );
    }),
    people: (chat) =>
      chat.endsWith("@g.us")
        ? transport.place(chat).pipe(
            Effect.flatMap((place) => (place.account && scient ? scient : wa).group(chat)),
            Effect.zipWith(transport.selfChat(), ({ members }, self) =>
              members
                .filter((member) => !member.you && member.jid !== self)
                .map((member) => ({
                  jid: member.jid,
                  name: member.name || member.phone || member.jid.split("@")[0]!,
                })),
            ),
          )
        : Effect.map(
            transport.person?.(chat) ?? Effect.succeed({ jid: bareChat(chat), name: "", also: [] }),
            ({ jid, name }) => [{ jid, name: name || jid.split("@")[0]! }],
          ),
    home,
    number,
    memory,
    chatNotes: yield* makeTalkChatNotes,
    maintenance: yield* makeMaintenance,
    ...(yield* makeTalkUpdates),
    outbox: yield* makeOutbox,
    followUp: yield* makeFollowUp,
    threads,
    createGroup: own.createGroup,
    status: transport.status,
    initial,
    persist: (value) =>
      persist(value).pipe(
        Effect.mapError(
          () => new WhatsAppError({ message: "Couldn’t save WhatsApp messaging settings." }),
        ),
      ),
  });
  const { start, starting, startNew } = makeTalkStart({
    command: bridge.command,
    selfChat: transport.selfChat(),
    link: { ...own, status: wa.status },
    home,
  });
  const command = Effect.fn("WhatsAppTalk.command")(function* (
    input: WhatsAppTalkCommand,
    caller?: ThreadId,
  ) {
    if (input.action === "start") {
      const on = yield* start(caller).pipe(
        Effect.catchTags({
          WhatsAppToolError: () =>
            Effect.fail(new WhatsAppError({ message: "Connect WhatsApp first." })),
        }),
      );
      if (!on)
        return yield* new WhatsAppError({
          message: "Connect an agent in Scient first, then turn this on.",
        });
      return yield* bridge.command({ action: "inspect" });
    }
    if (input.action === "disable") {
      const self = yield* transport.selfChat().pipe(Effect.orElseSucceed(() => undefined));
      const before = yield* bridge.command({ action: "inspect" });
      const status = yield* bridge.command(input, caller);
      if (self && before.enabled)
        yield* home.setOff(self, { ...before, threads: [], chats: [] }).pipe(Effect.ignore);
      return status;
    }
    const status = yield* bridge.command(input, caller);
    if (input.action === "enable")
      yield* transport.selfChat().pipe(Effect.flatMap(home.clearOff), Effect.ignore);
    return !status.enabled && (yield* starting) ? { ...status, starting: true } : status;
  });
  const scope = yield* Effect.scope;
  const greetNew = Effect.gen(function* () {
    const self = yield* startNew;
    if (self && (yield* transport.direct) === undefined)
      yield* transport.sendChat(
        self,
        signature + "You’re connected. Tag @scient here or in any chat, and I’ll answer there.",
      );
  }).pipe(Effect.ignore);
  // The owner's message arrived on Scient's own number: the number is theirs, to talk to right away.
  const welcome = Effect.gen(function* () {
    let enabled = false;
    const owner = yield* confirm(() =>
      start().pipe(
        Effect.tap((on) => {
          enabled = on;
          return Effect.void;
        }),
        Effect.ignore,
      ),
    );
    if (!owner) return;
    yield* transport.sendChat(
      "scient:" + owner.jid,
      signature +
        (enabled
          ? "You’re connected. Write to me here, no tag needed. In a group, add me and tag @scient."
          : "This number is yours now. Finish the setup in Scient, then write to me here."),
    );
  }).pipe(Effect.ignore);
  const tick = Effect.gen(function* () {
    yield* greetNew;
    yield* welcome;
    yield* bridge.tick;
    if (bridge.reviewDue(yield* Clock.currentTimeMillis)) {
      yield* bridge.review.pipe(Effect.forkIn(scope));
    }
    yield* Effect.sleep("3 seconds");
  });
  yield* startup.awaitCommandReady.pipe(
    Effect.andThen(tick.pipe(Effect.forever)),
    Effect.forkScoped,
  );
  const disable = bridge.disable.pipe(
    Effect.mapError(
      () => new WhatsAppError({ message: "Couldn’t turn off messaging. Try again." }),
    ),
  );
  return WhatsAppTalk.of({
    command,
    canRestart: bridge.canRestart,
    disable,
    release: Effect.fn("WhatsAppTalk.release")(function* (account) {
      // Talk waits for a number of Scient's own, even while the owner has it switched off.
      const other = account ? isKept : Effect.map(number, (found) => !!found?.owner);
      if (!(yield* other)) yield* disable;
    }),
  });
});

export const layer = Layer.effect(WhatsAppTalk, make);

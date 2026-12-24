import {
  WhatsAppError,
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
} from "@t3tools/contracts/scient/whatsapp";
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
import { WhatsAppService } from "./WhatsAppService.ts";
import { makeBridge, type PaperProgress, type SelfJob, TalkState } from "./talkBridge.ts";
import { makeTalkHome } from "./talkHome.ts";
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
    readonly command: (
      input: WhatsAppTalkCommand,
    ) => Effect.Effect<WhatsAppTalkStatus, WhatsAppError>;
    readonly canRestart: Effect.Effect<boolean>;
    readonly disable: Effect.Effect<void, WhatsAppError>;
  }
>()("t3/scient/whatsapp/WhatsAppTalk") {}

const stateFile = Schema.fromJsonString(TalkState);
const encodeState = Schema.encodeEffect(stateFile);
const decodeState = Schema.decodeUnknownEffect(stateFile);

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

const make = Effect.gen(function* () {
  const wa = yield* WhatsAppService;
  const transport = wa.talk;
  const unavailable = Effect.fail(
    new WhatsAppError({ message: "Messaging is unavailable on this computer." }),
  );
  if (!transport)
    return WhatsAppTalk.of({
      command: Effect.fn("WhatsAppTalk.command")(() => unavailable),
      disable: Effect.void,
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
  const initial = yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeState),
    Effect.orElseSucceed(() => undefined),
  );
  const persist = (value: TalkState | undefined) =>
    value === undefined
      ? fs.remove(file, { force: true })
      : Effect.gen(function* () {
          const temp = file + ".next";
          yield* fs.writeFileString(temp, yield* encodeState(value), { mode: 0o600 });
          yield* fs.rename(temp, file);
        });
  const threads = yield* makeTalkThreads;
  const bridge = yield* makeBridge({
    ...(yield* makeTalkHandoffs(privateSignIns, ({ threadId, runId }) =>
      paperJobStatus({ threadId, runId }).pipe(Effect.provideContext(context)),
    )),
    transport,
    home: yield* makeTalkHome,
    memory: yield* makeTalkMemory,
    chatNotes: yield* makeTalkChatNotes,
    maintenance: yield* makeMaintenance,
    ...(yield* makeTalkUpdates),
    outbox: yield* makeOutbox,
    followUp: yield* makeFollowUp,
    threads,
    createGroup: transport.createGroup,
    status: wa.status,
    initial,
    persist: (value) =>
      persist(value).pipe(
        Effect.mapError(
          () => new WhatsAppError({ message: "Couldn’t save WhatsApp messaging settings." }),
        ),
      ),
  });
  const scope = yield* Effect.scope;
  const tick = Effect.gen(function* () {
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
  return WhatsAppTalk.of({
    command: bridge.command,
    canRestart: bridge.canRestart,
    disable: bridge.disable.pipe(
      Effect.mapError(
        () => new WhatsAppError({ message: "Couldn’t turn off messaging. Try again." }),
      ),
    ),
  });
});

export const layer = Layer.effect(WhatsAppTalk, make);

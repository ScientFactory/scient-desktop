/**
 * The user's WhatsApp as a linked device: one link per Scient server, kept by one supervised
 * `wacli sync --follow` while linked. Linking, cancelling and unlinking are serialized; the link
 * and the connection run as fibers of this layer. See docs/internals/scient-whatsapp.md.
 */
// oxlint-disable effecttsgo/node-builtin-import -- fingerprints of private texts need a real hash.
import * as NodeCrypto from "node:crypto";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  type WhatsAppGroup,
  type WhatsAppLinkState,
  type WhatsAppStatus,
  WhatsAppError,
  WhatsAppToolError,
} from "@t3tools/contracts/scient/whatsapp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import { makeWhatsAppUsage } from "./usage.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  invalidAction,
  mentionedIn,
  prepareMessage,
  readPoll,
  type MessageAction,
  type Target,
  type ChatChange,
} from "./agentActions.ts";
import { WacliInstall } from "./WacliInstall.ts";
import { callDelegate, delegateAddress, wacliStorePath } from "./wacliDelegate.ts";
import {
  classifyLinkFailure,
  eventMessage,
  eventMessagesSynced,
  eventQrCode,
  isSessionRevoked,
  isTemporaryBan,
  temporaryBanUntil,
  type WacliEvent,
} from "./wacliEvents.ts";
import {
  accountFromJid,
  readChats,
  readContacts,
  readDelegateReply,
  readDoctor,
  readEnvelope,
  readExactMessage,
  readFailure,
  readGroupParticipants,
  readGroups,
  readLiveGroup,
  readMediaDownload,
  readMessages,
  readResolvedContacts,
  recipientFor,
  sendFailure,
  sendUncertainError,
  type WacliEnvelope,
} from "./wacliJson.ts";
import {
  runWacli,
  runWacliWithEvents,
  wacliEnvironment,
  WacliProcessError,
  type WacliOutput,
} from "./wacliProcess.ts";
import { attachmentFileExtension } from "../../attachmentStore.ts";
import { classifyTalkMedia, makeWhatsAppTranscriber } from "./talkAttachments.ts";
import { conversionFor, makeOutgoingMedia } from "./outgoingMedia.ts";
import { exportDigest, INLINE_AUDIO } from "./talkDelivery.ts";
import { makeTalkTransport, type TalkSendGuard, type WacliReply } from "./talkTransport.ts";
import { type NumberOwner, type WhatsAppAccount, WhatsAppService } from "./WhatsAppService.ts";

const READ_TIMEOUT = Duration.seconds(30);
/** `groups refresh` logs in and waits for WhatsApp's verdict. */
const PROBE_TIMEOUT = Duration.seconds(90);
/** The running sync's budget for one send: queueing, pacing and the send itself. */
const SEND_BUDGET_MS = 90_000;
/** Keep the connection a moment after a send, so retry receipts are handled (wacli's default). */
const POST_SEND_WAIT_MS = 2_000;
/** A live group lookup skips the send queue; past this the saved member list answers instead. */
const GROUP_LOOKUP_MS = 15_000;
/** Addresses per `contacts resolve`, well inside every platform's argument limit. */
const RESOLVE_BATCH = 200;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 4096;
/** Fetching one talk file: wacli downloads it (at most 100 MiB) before Scient can refuse it. */
const MEDIA_TIMEOUT = Duration.minutes(2);
/** Ids of talk messages Scient sent that it keeps, newest last. */
const TALK_SENT_KEEP = 2_000;
/** WhatsApp's own limit for one document. */
const SENT_FILE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Past this a file always goes as a document: photos and videos shown inline are smaller. */
const INLINE_FILE_MAX_BYTES = 100 * 1024 * 1024;
/** A file send's budget: the wait and pacing, then an upload as slow as 2 Mbit/s. */
/** A typing sign that waits longer than this for its turn comes too late to matter. */
const TYPING_BUDGET_MS = 20_000;
const fileSendBudget = (bytes: number) => 180_000 + Math.ceil(bytes / 250);
/** Types WhatsApp shows inline as a photo, video or audio; every other file goes as a document. */
const INLINE_MEDIA = /^\.(?:jpe?g|png|mp4|3gp|mp3|m4a|aac|ogg|opus|amr)$/iu;
/** How long the text of a send WhatsApp never confirmed still blocks the same owner text. */
const UNCONFIRMED_KEEP_MS = 24 * 60 * 60_000;
/** Agent calls in flight at once; unlinking takes them all, so it waits for the rest to finish. */
const AGENT_CALLS = 64;
/** Restart backoff for the connection: doubled per quick failure, capped. */
const BACKOFF_FIRST_MS = 1_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** A run that lasted this long resets the backoff. */
const HEALTHY_RUN_MS = 60_000;
/** When WhatsApp restricts the account without saying for how long. */
const UNKNOWN_RESTRICTION_MS = 24 * 60 * 60_000;
// wacli's follow loop reconnects without WhatsApp's login verdict, so a temporary ban never
// reaches its events: it gives up after five minutes of failed reconnects, or Scient stops it after
// ten minutes without a connection, and `loginVerdict` then asks for the verdict.
const STALL_MS = 10 * 60_000;
const SYNC_ARGS = [
  "sync",
  "--follow",
  "--events",
  "--max-reconnect=5m",
  "--stale-threshold=2m",
  "--presence-mode=quiet",
  "--send-spacing=3s-8s",
] as const;
const AUTH_ARGS = ["auth", "--qr-format=text", "--events", "--idle-exit=30s"] as const;

/** A restriction outlives Scient: it is read back before the next connection. */
const SavedRestriction = Schema.fromJsonString(
  Schema.Struct({
    until: Schema.Finite,
    /** WhatsApp said when it ends; otherwise `until` is Scient's own wait. */
    stated: Schema.Boolean,
  }),
);
const decodeSavedRestriction = Schema.decodeUnknownEffect(SavedRestriction);
const TalkSent = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeTalkSent = Schema.decodeUnknownEffect(TalkSent);
const encodeTalkSent = Schema.encodeEffect(TalkSent);
const Unconfirmed = Schema.Struct({ hash: Schema.String, at: Schema.Number });
const SavedUnconfirmed = Schema.fromJsonString(Schema.Array(Unconfirmed));
const decodeUnconfirmed = Schema.decodeUnknownEffect(SavedUnconfirmed);
const encodeUnconfirmed = Schema.encodeEffect(SavedUnconfirmed);

type Services =
  | WacliInstall
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

const isToolError = Schema.is(WhatsAppToolError);

const notConnected = new WhatsAppToolError({
  code: "not-connected",
  message: "WhatsApp isn't connected right now. Try again in a minute.",
});

function isOpusNote(bytes: Uint8Array) {
  const packet = 27 + (bytes[26] ?? 0);
  return (
    bytes.length >= packet + 19 &&
    packet > 27 &&
    bytes[27]! >= 19 &&
    String.fromCharCode(...bytes.subarray(0, 6)) === "OggS\x00\x02" &&
    String.fromCharCode(...bytes.subarray(packet, packet + 8)) === "OpusHead"
  );
}

const SavedOwner = Schema.fromJsonString(
  Schema.Struct({
    jid: Schema.String,
    also: Schema.Array(Schema.String),
    chat: Schema.String,
    proof: Schema.String,
    since: Schema.Finite,
    from: Schema.Tuple([Schema.String, Schema.String]),
  }),
);
const decodeOwner = Schema.decodeUnknownEffect(SavedOwner);
const encodeOwner = Schema.encodeEffect(SavedOwner);

const makeTools = Effect.all({
  transcribe: makeWhatsAppTranscriber,
  convertOutgoing: makeOutgoingMedia(),
});

/**
 * One account, with its own store, connection and state in `folder`. `scients`: a number of
 * Scient's own, where the person who proved it is theirs is its owner, not the account itself.
 */
const makeAccount = Effect.fn("WhatsApp.account")(function* (
  folder: string,
  { transcribe, convertOutgoing }: Effect.Success<typeof makeTools>,
  scients: boolean,
) {
  const usage = yield* makeWhatsAppUsage;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const install = yield* WacliInstall;
  const config = yield* ServerConfig.ServerConfig;
  const descriptor = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  const hostEnvironment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<Services>();

  const whatsappDir = path.join(config.stateDir, folder);
  const storeDir = path.join(whatsappDir, "store");
  /** The wacli release that last opened the store for writing. */
  const storeVersionPath = path.join(whatsappDir, "store-version");
  /** The chats as they were before a newer release converted them; one copy, replaced each time. */
  const storeBackupDir = path.join(whatsappDir, "store-backup");
  const storeBackupStaging = path.join(whatsappDir, "store-backup.next");
  const restrictionPath = path.join(whatsappDir, "restriction.json");
  /** Present while an unlink could not delete the store: the link must not come back from it. */
  const unlinkPendingPath = path.join(whatsappDir, "unlink-pending");
  /**
   * Ids of messages Scient sent: never mistaken for the user's own after a restart, or by Scient's
   * own number once this account is unlinked. They say nothing about the chats, so they stay.
   */
  const talkSentPath = path.join(whatsappDir, "talk-sent.json");
  /** One private folder per talk download, removed when it is read. */
  const talkMediaDir = path.join(whatsappDir, "talk-media");
  /** One private folder per sent file, holding Scient's copy until the send ends. */
  const talkOutboxDir = path.join(whatsappDir, "talk-outbox");
  /** In a store no phone was linked to yet, so holding no chats: the app may close meanwhile. */
  const linkingPath = path.join(storeDir, "scient-linking");
  /** Present from the scan until Talk turned on for it, or didn't. */
  const newLinkPath = path.join(storeDir, "scient-new");
  /** Inside the store, so the proof goes when the link does. */
  const ownerPath = path.join(storeDir, "scient-owner.json");
  const owner = fileSystem.readFileString(ownerPath).pipe(
    Effect.flatMap(decodeOwner),
    Effect.orElseSucceed(() => undefined),
  );
  const setOwner = Effect.fn("WhatsApp.setOwner")(
    function* (value: NumberOwner) {
      const temporary = `${ownerPath}.tmp`;
      yield* fileSystem.writeFileString(temporary, yield* encodeOwner(value), { mode: 0o600 });
      yield* fileSystem.rename(temporary, ownerPath);
    },
    Effect.mapError(() => new WhatsAppError({ message: "Couldn’t save this WhatsApp setting." })),
  );
  const deviceName = descriptor.label;

  // wacli opens its delegate socket inside the store; a deep store is reached through a short link.
  const { storeDir: wacliStoreDir, linkRoot: shortRoot } = wacliStorePath({
    platform,
    storeDir,
    tempRoots: [hostEnvironment.XDG_RUNTIME_DIR, hostEnvironment.TMPDIR, "/tmp"],
    userId,
    linkName: (Hash.string(storeDir) >>> 0).toString(36),
    join: path.join,
  });
  const env = wacliEnvironment({
    hostEnvironment,
    storeDir: wacliStoreDir,
    deviceLabel: deviceName,
  });
  const storeLinkFailed = new WacliProcessError({ reason: "failed", command: "store link" });
  /** Temp folders get cleaned, so the link is checked before every run; nothing runs without it. */
  const ensureStoreLink =
    shortRoot === undefined
      ? Effect.void
      : Effect.gen(function* () {
          yield* fileSystem.makeDirectory(shortRoot, { mode: 0o700 }).pipe(Effect.ignore);
          const root = yield* fileSystem.lstat(shortRoot);
          const owner = Option.getOrUndefined(root.uid);
          if (root.type !== "Directory" || (userId !== undefined && owner !== userId)) {
            return yield* storeLinkFailed;
          }
          if ((root.mode & 0o077) !== 0) yield* fileSystem.chmod(shortRoot, 0o700);
          const target = yield* fileSystem
            .readLink(wacliStoreDir)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (target === storeDir) return;
          if (target !== undefined) yield* fileSystem.remove(wacliStoreDir);
          yield* fileSystem.symlink(storeDir, wacliStoreDir);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("whatsapp: could not link the store at a short path", {
              cause,
            }).pipe(Effect.andThen(Effect.fail(storeLinkFailed))),
          ),
        );

  const state = yield* SubscriptionRef.make<WhatsAppLinkState>({ _tag: "Unlinked" });
  const ready = yield* Deferred.make<void>();
  /** Linking, cancelling and unlinking one at a time. */
  const control = yield* Semaphore.make(1);
  /** Agent calls hold one permit each; unlinking holds them all. */
  const agentCalls = yield* Semaphore.make(AGENT_CALLS);
  const unlinking = yield* Ref.make(false);
  const linkFiber = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
  /** Set by Cancel before it waits for the control lock: a link finishing meanwhile honours it. */
  const cancelRequested = yield* Ref.make(false);
  const connectionFiber = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
  /** The linked number, kept through a restriction for when it ends. */
  const linkedAccount = yield* Ref.make("");
  /** When the running connection last came up; undefined while it is down. */
  const connectedAt = yield* Ref.make<number | undefined>(undefined);
  /** When the connection outage reported as `connection_failed` began; undefined while up. */
  const outageSince = yield* Ref.make<number | undefined>(undefined);
  /** Talk's sent ids, read from `talkSentPath` on first use. */
  const talkSent = yield* Ref.make<ReadonlyArray<string> | undefined>(undefined);

  const toStatus = (current: WhatsAppLinkState): WhatsAppStatus => ({
    state: current,
    deviceName,
    platformSupported: install.supported,
  });
  const setState = (next: WhatsAppLinkState) => SubscriptionRef.set(state, next);
  /** Change the connection of a link that is still `Linked`; anything else has moved on. */
  const setConnection = (
    connection: "connected" | "connecting" | "offline",
    lastActivityAt?: number,
  ) =>
    SubscriptionRef.update(state, (current) =>
      current._tag === "Linked"
        ? {
            ...current,
            connection,
            ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
          }
        : current,
    );
  const setLinked = (account: string) =>
    Ref.set(linkedAccount, account).pipe(
      Effect.andThen(fileSystem.remove(linkingPath, { force: true }).pipe(Effect.ignore)),
      Effect.andThen(setState({ _tag: "Linked", account, connection: "connecting" })),
    );

  const fork = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    effect.pipe(Effect.provideContext(context), Effect.forkIn(scope));

  const executable = install.executable;
  const command = (args: ReadonlyArray<string>, name: string) =>
    Effect.andThen(
      ensureStoreLink,
      Effect.map(executable, (exe) => ({ executable: exe, args, env, command: name })),
    );

  const ensureStoreDir = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(whatsappDir, { recursive: true });
    yield* fileSystem.makeDirectory(storeDir, { recursive: true, mode: 0o700 });
    // `makeDirectory`'s mode is masked by umask and skipped for an existing directory.
    yield* fileSystem.chmod(storeDir, 0o700).pipe(Effect.ignore);
  });
  const storeExists = fileSystem.exists(storeDir).pipe(Effect.orElseSucceed(() => false));
  const unlinkIncomplete = "Scient couldn't delete its copy of your chats. Unlink again.";
  const markUnlinkPending = fileSystem.writeFileString(unlinkPendingPath, "");
  const clearUnlinkPending = fileSystem
    .remove(unlinkPendingPath, { force: true })
    .pipe(Effect.ignore);
  const openedFiles: Array<{ dir: string; size: number; at: number }> = [];
  const historyUntil = new Map<string, number>();
  let resumeUntil = 0;
  const clearTalkMedia = Effect.forEach([talkMediaDir, talkOutboxDir], (dir) =>
    fileSystem
      .remove(dir, { recursive: true, force: true })
      .pipe(
        Effect.catch(() => Effect.logWarning("whatsapp: could not remove temporary attachments")),
      ),
  );

  /** A pending unlink holds only while its store is still there. */
  const unlinkPending = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(unlinkPendingPath).pipe(Effect.orElseSucceed(() => false)))) {
      return false;
    }
    if (yield* storeExists) return true;
    yield* clearUnlinkPending;
    return false;
  });
  /**
   * Deletes the store, then forgets any pending unlink. When it can't, the unlink stays pending
   * (a restart must not resume the copy that stayed) and the state says so: false.
   */
  const deleteStore = Effect.gen(function* () {
    yield* clearTalkMedia;
    openedFiles.length = 0;
    historyUntil.clear();
    resumeUntil = 0;
    // The copies hold the same chats, so they go with the store.
    const deleted = yield* Effect.forEach(
      [storeBackupStaging, storeBackupDir, storeVersionPath, storeDir],
      (target) => fileSystem.remove(target, { recursive: true, force: true }),
    ).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("whatsapp: could not delete the local store", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (deleted) {
      yield* clearUnlinkPending;
      // An unlinked connection's outage ends unreported; a later link starts afresh.
      yield* Ref.set(outageSince, undefined);
      return true;
    }
    yield* markUnlinkPending.pipe(Effect.ignore);
    yield* setState({ _tag: "Failed", reason: "unlink-incomplete", message: unlinkIncomplete });
    return false;
  });

  const savedRestriction = fileSystem.readFileString(restrictionPath).pipe(
    Effect.flatMap(decodeSavedRestriction),
    Effect.orElseSucceed(() => undefined),
  );
  const saveRestriction = (until: number, stated: boolean) =>
    fileSystem
      .writeFileString(restrictionPath, JSON.stringify({ until, stated }))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: could not save the restriction", { cause }),
        ),
      );
  const clearRestriction = fileSystem.remove(restrictionPath, { force: true }).pipe(Effect.ignore);

  /** The envelope wacli printed: on stdout when it succeeded, after warnings on stderr when not. */
  const envelopeOf = (output: WacliOutput): WacliEnvelope | undefined =>
    readEnvelope(output.stdout) ?? readEnvelope(output.stderr);

  const doctor = Effect.gen(function* () {
    const output = yield* runWacli({
      ...(yield* command(["--read-only", "--json", "doctor"], "doctor")),
      timeout: READ_TIMEOUT,
      maxStdoutBytes: MAX_STDOUT_BYTES,
    });
    const envelope = envelopeOf(output);
    return envelope?.success === true ? readDoctor(envelope.data) : undefined;
  });

  /**
   * WhatsApp's verdict on a login, as text; empty when it could not run. `groups refresh` waits for
   * the verdict and returns its error (`WhatsApp account is temporarily banned: … (expires in …)`,
   * `… session was revoked …`), where the pinned `doctor --connect` drops it. Its only other effect
   * is refreshing the local group list, as official clients do.
   */
  const loginVerdict = Effect.gen(function* () {
    const output = yield* runWacli({
      ...(yield* command(["--json", "groups", "refresh"], "groups refresh")),
      timeout: PROBE_TIMEOUT,
      maxStdoutBytes: MAX_STDOUT_BYTES,
    });
    return `${envelopeOf(output)?.error ?? ""}\n${output.stderr}`;
  }).pipe(Effect.orElseSucceed(() => ""));

  /** True when WhatsApp confirmed the logout. */
  const logout = Effect.gen(function* () {
    const output = yield* runWacli({
      ...(yield* command(["--json", "auth", "logout"], "auth logout")),
      timeout: READ_TIMEOUT,
      maxStdoutBytes: MAX_STDOUT_BYTES,
    });
    return output.exitCode === 0 && envelopeOf(output)?.success !== false;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("whatsapp: logout did not run", { cause }).pipe(Effect.as(false)),
    ),
  );

  const stillOnPhone = `On your phone, remove “${deviceName}” from Linked devices.`;

  /**
   * Forget a store that may hold a pairing: log it out when it is (or may be) authenticated, then
   * delete it. `loggedOut` is false when WhatsApp didn't confirm; `deleted` is false when the store
   * stayed, and the state then shows `unlink-incomplete`.
   */
  const forgetPairing = Effect.gen(function* () {
    if (!(yield* storeExists)) {
      yield* clearUnlinkPending;
      yield* Ref.set(outageSince, undefined);
      return { loggedOut: true, deleted: true };
    }
    // Remembered first, so a restart in the middle does not resume the pairing.
    yield* markUnlinkPending.pipe(Effect.ignore);
    const linked = yield* doctor.pipe(Effect.orElseSucceed(() => undefined));
    // A check that can't tell is treated as authenticated: the phone may list this computer.
    const loggedOut = linked?.authenticated === false ? true : yield* logout;
    const deleted = yield* deleteStore;
    return { loggedOut, deleted };
  });

  // ── Connection ────────────────────────────────────────────────────────────

  /**
   * A newer wacli converts the store the first time it opens it for writing. Copy the chats
   * first, while nothing has the store open. The copy leaves out the session's keys: they move on
   * with every message, so an old copy could never be used to connect again.
   */
  const backUpStore = Effect.gen(function* () {
    const last = yield* fileSystem
      .readFileString(storeVersionPath)
      .pipe(Effect.orElseSucceed(() => ""));
    if (last.trim() === install.version) return;
    yield* fileSystem.remove(storeBackupStaging, { recursive: true, force: true });
    yield* fileSystem.makeDirectory(storeBackupStaging, { recursive: true, mode: 0o700 });
    for (const name of ["wacli.db", "wacli.db-wal"]) {
      const source = path.join(storeDir, name);
      if (yield* fileSystem.exists(source))
        yield* fileSystem.copyFile(source, path.join(storeBackupStaging, name));
    }
    yield* fileSystem.remove(storeBackupDir, { recursive: true, force: true });
    yield* fileSystem.rename(storeBackupStaging, storeBackupDir);
    yield* fileSystem.writeFileString(storeVersionPath, install.version);
  });

  /**
   * One `sync --follow` run, until it exits or stays disconnected too long: what ended it.
   * `link.disconnectedSince` (since when the run has had no connection; a ban can leave it
   * waiting, never exiting) outlives a run that fails, so its outage is still timed from it.
   */
  const syncOnce = Effect.fn("WhatsApp.syncOnce")(function* (link: {
    disconnectedSince: number | undefined;
  }) {
    let removed = false;
    let restrictedUntil: number | undefined;
    let restricted = false;
    const onEvent = Effect.fn("WhatsApp.syncEvent")(function* (event: WacliEvent) {
      const now = event.ts ?? (yield* Clock.currentTimeMillis);
      switch (event.event) {
        case "connected": {
          // The end of a reported outage, and how long it lasted.
          const since = yield* Ref.getAndSet(outageSince, undefined);
          if (since !== undefined)
            yield* usage("reconnected", undefined, undefined, Math.max(0, now - since));
          link.disconnectedSince = undefined;
          yield* Ref.set(connectedAt, now);
          yield* setConnection("connected", now);
          return;
        }
        case "reconnecting":
        case "disconnected":
        case "stream_replaced":
        case "stale":
          link.disconnectedSince ??= yield* Clock.currentTimeMillis;
          yield* Ref.set(connectedAt, undefined);
          yield* setConnection("connecting");
          return;
        case "logged_out":
          removed = true;
          yield* Ref.set(connectedAt, undefined);
          return;
        case "error": {
          const message = eventMessage(event) ?? "";
          if (isTemporaryBan(message)) {
            restricted = true;
            restrictedUntil = temporaryBanUntil(message, now);
          } else if (isSessionRevoked(message)) {
            removed = true;
          }
          // wacli's errors name connections, files and WhatsApp's answers, not message content.
          yield* Effect.logWarning("whatsapp: connection error", {
            message: message.slice(0, 500),
          });
          return;
        }
      }
    });
    const stalled = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.minutes(1));
        const now = yield* Clock.currentTimeMillis;
        if (link.disconnectedSince !== undefined && now - link.disconnectedSince >= STALL_MS)
          return;
      }
    });
    const exitCode = yield* Effect.raceFirst(
      runWacliWithEvents({ ...(yield* command(SYNC_ARGS, "sync")), onEvent }),
      stalled.pipe(Effect.as(undefined)),
    ).pipe(Effect.ensuring(Ref.set(connectedAt, undefined)));
    // A run that ends while connected went down when it ended, not when it started.
    const downSince = link.disconnectedSince ?? (yield* Clock.currentTimeMillis);
    return { exitCode, removed, restricted, restrictedUntil, downSince };
  });

  /** Show the restriction and wait it out; nothing connects before it ends. */
  const waitOutRestriction = Effect.fn("WhatsApp.waitOutRestriction")(function* (
    until: number,
    stated: boolean,
  ) {
    yield* saveRestriction(until, stated);
    const account = yield* Ref.get(linkedAccount);
    yield* setState({
      _tag: "Restricted",
      ...(account === "" ? {} : { account }),
      ...(stated ? { until } : {}),
    });
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.sleep(Duration.millis(Math.max(0, until - now)));
    yield* clearRestriction;
    yield* setLinked(account === "" ? "+" : account);
  });

  const connectionLoop = Effect.gen(function* () {
    // Without a copy nothing converts the chats: a full disk, say, waits here until there's room.
    while (true) {
      const copied = yield* backUpStore.pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning("whatsapp: could not back up the chats before an update", {
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (copied) break;
      yield* Effect.sleep(Duration.minutes(1));
    }
    const saved = yield* savedRestriction;
    if (saved !== undefined && saved.until > (yield* Clock.currentTimeMillis)) {
      yield* waitOutRestriction(saved.until, saved.stated);
    }
    let backoff = BACKOFF_FIRST_MS;
    while (true) {
      const startedAt = yield* Clock.currentTimeMillis;
      const link: { disconnectedSince: number | undefined } = { disconnectedSince: startedAt };
      const result = yield* syncOnce(link).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: connection could not run", { cause }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      let removed = result?.removed === true;
      let restricted = result?.restricted === true;
      let restrictedUntil = result?.restrictedUntil;
      if (!removed && !restricted) {
        const verdict = yield* loginVerdict;
        const now = yield* Clock.currentTimeMillis;
        if (isTemporaryBan(verdict)) {
          restricted = true;
          restrictedUntil = temporaryBanUntil(verdict, now);
        } else if (isSessionRevoked(verdict)) {
          removed = true;
        }
      }
      // Phone removal and restrictions end an outage with their own state, not a reconnect.
      if (removed || restricted) yield* Ref.set(outageSince, undefined);
      if (removed) {
        yield* clearRestriction;
        yield* setState({ _tag: "RemovedByPhone" });
        return;
      }
      const now = yield* Clock.currentTimeMillis;
      if (restricted) {
        yield* waitOutRestriction(
          restrictedUntil ?? now + UNKNOWN_RESTRICTION_MS,
          restrictedUntil !== undefined,
        );
        backoff = BACKOFF_FIRST_MS;
        continue;
      }
      // Reconnect retries belong to one outage until a connection succeeds.
      // Phone removal and account restrictions have their own state above.
      if ((yield* Ref.get(outageSince)) === undefined) {
        // A run that failed while connected went down when it failed.
        yield* Ref.set(outageSince, result?.downSince ?? link.disconnectedSince ?? now);
        yield* usage("connection_failed");
      }
      yield* setConnection("connecting");
      backoff = now - startedAt >= HEALTHY_RUN_MS ? BACKOFF_FIRST_MS : backoff;
      yield* Effect.logInfo("whatsapp: connection stopped; restarting", {
        exitCode: result?.exitCode,
        retryInMs: backoff,
      });
      yield* Effect.sleep(Duration.millis(backoff));
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  });

  const stopFiber = Effect.fn("WhatsApp.stopFiber")(function* (
    ref: Ref.Ref<Fiber.Fiber<void> | undefined>,
  ) {
    const fiber = yield* Ref.getAndSet(ref, undefined);
    if (fiber !== undefined) yield* Fiber.interrupt(fiber);
  });

  const startConnection = Effect.gen(function* () {
    yield* stopFiber(connectionFiber);
    yield* Ref.set(connectionFiber, yield* fork(connectionLoop));
  });

  // ── Linking ───────────────────────────────────────────────────────────────

  const linkOnce = Effect.gen(function* () {
    const exe = yield* executable.pipe(
      Effect.catchTags({
        WacliInstallError: (error) =>
          setState({ _tag: "Failed", reason: error.reason, message: error.message }).pipe(
            Effect.as(undefined),
          ),
      }),
    );
    if (exe === undefined) return yield* usage("link_failed");
    yield* ensureStoreDir;
    yield* ensureStoreLink;
    yield* fileSystem.writeFileString(linkingPath, "").pipe(Effect.ignore);
    let paired = false;
    let failure: string | undefined;
    const exitCode = yield* runWacliWithEvents({
      executable: exe,
      args: AUTH_ARGS,
      env,
      command: "auth",
      onEvent: Effect.fn("WhatsApp.linkEvent")(function* (event: WacliEvent) {
        switch (event.event) {
          case "qr_code": {
            const qr = eventQrCode(event);
            if (qr !== undefined)
              yield* setState({
                _tag: "AwaitingScan",
                qr,
                issuedAt: event.ts ?? (yield* Clock.currentTimeMillis),
              });
            return;
          }
          case "connected":
          case "history_sync":
          case "progress": {
            paired = true;
            const synced = eventMessagesSynced(event);
            const current = yield* SubscriptionRef.get(state);
            const previous = current._tag === "Syncing" ? current.messagesSynced : 0;
            yield* setState({ _tag: "Syncing", messagesSynced: synced ?? previous });
            return;
          }
          case "error":
            failure = eventMessage(event) ?? failure;
            return;
        }
      }),
    });
    // Finish under the control lock so a cancel or unlink sees either linking or the outcome; a
    // Cancel pressed while this waited or ran is honoured instead of linking.
    yield* control.withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(linkFiber, undefined);
        const linked = exitCode === 0 && paired ? yield* doctor : undefined;
        const account = linked?.authenticated ? accountFromJid(linked.linked_jid) : undefined;
        const cancelled = yield* Ref.get(cancelRequested);
        if (
          !cancelled &&
          linked?.authenticated &&
          linked.session_revoked !== true &&
          account !== undefined
        ) {
          // This release wrote the whole store: there is nothing older to keep a copy of.
          yield* fileSystem.writeFileString(storeVersionPath, install.version).pipe(Effect.ignore);
          if (!scients) yield* fileSystem.writeFileString(newLinkPath, "").pipe(Effect.ignore);
          yield* setLinked(account);
          yield* startConnection;
          yield* usage("linked");
          return;
        }
        if (failure !== undefined) {
          yield* Effect.logWarning("whatsapp: linking failed", { message: failure.slice(0, 500) });
        }
        yield* endLink(cancelled ? "cancelled" : classifyLinkFailure(failure));
      }),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* Effect.logWarning("whatsapp: linking failed", { cause });
        yield* Ref.set(linkFiber, undefined);
        yield* endLink(classifyLinkFailure(undefined));
      }),
    ),
  );

  /**
   * A link that stopped without linking: forget the pairing, then show why (Unlinked for a
   * cancel). A logout WhatsApp didn't confirm says to remove the device from the phone; a store
   * that stayed shows `unlink-incomplete`.
   */
  const endLink = Effect.fn("WhatsApp.endLink")(function* (
    outcome: "cancelled" | ReturnType<typeof classifyLinkFailure>,
  ) {
    if (outcome !== "cancelled") yield* usage("link_failed");
    const { loggedOut, deleted } = yield* forgetPairing;
    if (!deleted) return;
    if (outcome === "cancelled" && loggedOut) {
      yield* setState({ _tag: "Unlinked" });
      return;
    }
    const { reason } = outcome === "cancelled" ? classifyLinkFailure(undefined) : outcome;
    const message = outcome === "cancelled" ? stillOnPhone : outcome.message;
    yield* setState({ _tag: "Failed", reason, message: loggedOut ? message : stillOnPhone });
  });

  const currentStatus = Effect.map(SubscriptionRef.get(state), toStatus);

  const startLink = control.withPermits(1)(
    Effect.gen(function* () {
      yield* Deferred.await(ready);
      const current = yield* SubscriptionRef.get(state);
      switch (current._tag) {
        case "Installing":
        case "AwaitingScan":
        case "Syncing":
        case "Linked":
        case "Restricted":
          return toStatus(current);
      }
      if (!install.supported) {
        return yield* new WhatsAppError({
          message: "WhatsApp linking is not available on this computer yet.",
        });
      }
      if (yield* unlinkPending) {
        return yield* new WhatsAppError({
          message: "Finish unlinking first: Scient still has a copy of the old link.",
        });
      }
      yield* stopFiber(connectionFiber);
      // A store left by a link that failed at startup may still be paired: log it out first.
      // Agent calls that began on that link finish first, so none reads or sends across links.
      const { loggedOut, deleted } = yield* agentCalls.withPermits(AGENT_CALLS)(forgetPairing);
      if (!deleted) return yield* new WhatsAppError({ message: unlinkIncomplete });
      yield* clearRestriction;
      if (!loggedOut) {
        yield* setState({ _tag: "Unlinked" });
        return yield* new WhatsAppError({
          message: `Scient couldn't log the old link out. ${stillOnPhone} Then link again.`,
        });
      }
      // An open page replaces a code nobody scanned: that is still the same start.
      if (current._tag !== "Failed" || current.reason !== "scan-timed-out")
        yield* usage("link_started");
      yield* setState({ _tag: "Installing" });
      yield* Ref.set(linkFiber, yield* fork(linkOnce));
      return yield* currentStatus;
    }),
  );

  const cancelLink = Ref.set(cancelRequested, true).pipe(
    Effect.andThen(
      control.withPermits(1)(
        Effect.gen(function* () {
          const fiber = yield* Ref.getAndSet(linkFiber, undefined);
          // No fiber: the link already finished, and honoured this cancel if it saw it in time.
          if (fiber === undefined) return yield* currentStatus;
          yield* Fiber.interrupt(fiber);
          const { loggedOut, deleted } = yield* forgetPairing;
          if (!deleted) return yield* new WhatsAppError({ message: unlinkIncomplete });
          yield* setState({ _tag: "Unlinked" });
          if (!loggedOut) return yield* new WhatsAppError({ message: stillOnPhone });
          return yield* currentStatus;
        }),
      ),
    ),
    Effect.ensuring(Ref.set(cancelRequested, false)),
  );

  const unlinkNow = Effect.gen(function* () {
    const previous = yield* SubscriptionRef.get(state);
    const hadStore = yield* storeExists;
    // Remembered before anything is undone: a restart in the middle must not resume the link.
    if (hadStore) {
      yield* markUnlinkPending.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: could not record the unlink", { cause }).pipe(
            Effect.andThen(
              Effect.fail(
                new WhatsAppError({
                  message: "Scient couldn't unlink because it can't write to its WhatsApp folder.",
                }),
              ),
            ),
          ),
        ),
      );
    }
    yield* stopFiber(linkFiber);
    yield* stopFiber(connectionFiber);
    let loggedOut = true;
    if (hadStore) {
      loggedOut = yield* logout;
      // Unlinking promises the chats are gone from this computer: say so when they are not.
      if (!(yield* deleteStore)) return yield* new WhatsAppError({ message: unlinkIncomplete });
    }
    if (wacliStoreDir !== storeDir) {
      yield* fileSystem.remove(wacliStoreDir, { force: true }).pipe(Effect.ignore);
    }
    yield* clearRestriction;
    yield* setState({ _tag: "Unlinked" });
    // A phone that already removed the device has nothing left to log out.
    if (!loggedOut && previous._tag !== "RemovedByPhone") {
      return yield* new WhatsAppError({
        message: `Scient deleted its copy of your chats but couldn't reach WhatsApp to log out. ${stillOnPhone}`,
      });
    }
    return yield* currentStatus;
  });

  const unlink = control.withPermits(1)(
    Effect.gen(function* () {
      yield* Deferred.await(ready);
      // No new agent call starts, and the ones running finish, before the link goes away.
      yield* Ref.set(unlinking, true);
      return yield* agentCalls.withPermits(AGENT_CALLS)(unlinkNow);
    }).pipe(Effect.ensuring(Ref.set(unlinking, false))),
  );

  // ── Agent operations ──────────────────────────────────────────────────────

  const requireLink = Effect.gen(function* () {
    yield* Deferred.await(ready);
    const current = yield* SubscriptionRef.get(state);
    if (yield* Ref.get(unlinking)) {
      return yield* new WhatsAppToolError({
        code: "not-linked",
        message: "WhatsApp is being unlinked.",
      });
    }
    switch (current._tag) {
      case "Linked":
        return current;
      case "Restricted":
        return yield* new WhatsAppToolError({
          code: "restricted",
          message:
            current.until === undefined
              ? "WhatsApp has temporarily restricted this account."
              : `WhatsApp has temporarily restricted this account until ${DateTime.formatIso(DateTime.makeUnsafe(current.until))}.`,
        });
      case "RemovedByPhone":
        return yield* new WhatsAppToolError({
          code: "removed-by-phone",
          message:
            "The phone removed Scient from Linked devices. The user can link again in Settings → Extensions → WhatsApp.",
        });
      default:
        return yield* new WhatsAppToolError({
          code: "not-linked",
          message: "WhatsApp is not linked. The user links it in Settings → Extensions → WhatsApp.",
        });
    }
  });

  /** One agent call: it runs to the end before an unlink takes the link away. */
  const asAgentCall = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    agentCalls.withPermits(1)(effect).pipe(Effect.provideContext(context));

  const failedRead = new WhatsAppToolError({
    code: "failed",
    message: "WhatsApp couldn't read the chats.",
  });

  /** One `wacli --read-only --json` command: its data, or wacli's error text. Takes no slot. */
  const readReply = Effect.fn("WhatsApp.readReply")(function* (
    args: ReadonlyArray<string>,
    name: string,
  ) {
    const output = yield* Effect.flatMap(command(["--read-only", "--json", ...args], name), (cmd) =>
      runWacli({ ...cmd, timeout: READ_TIMEOUT, maxStdoutBytes: MAX_STDOUT_BYTES }),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("whatsapp: read failed to run", { command: name, cause }).pipe(
          Effect.andThen(Effect.fail(failedRead)),
        ),
      ),
    );
    const envelope = envelopeOf(output);
    const reply: WacliReply =
      envelope?.success === true
        ? { ok: true, data: envelope.data }
        : { ok: false, error: envelope?.error ?? "" };
    return reply;
  });

  const read = Effect.fn("WhatsApp.read")(function* <A>(
    args: ReadonlyArray<string>,
    name: string,
    map: (data: unknown) => A,
  ) {
    yield* requireLink;
    const reply = yield* readReply(args, name);
    if (reply.ok) return map(reply.data);
    return yield* readFailure(reply.error);
  }, asAgentCall);

  const optional = (flag: string, value: string | undefined) =>
    value === undefined || value === "" ? [] : [`--${flag}=${value}`];

  const exactMessage = Effect.fn("WhatsApp.exactMessage")(function* (chat: string, id: string) {
    yield* requireLink;
    if (recipientFor(chat) !== chat || !/^[A-Za-z0-9._-]{1,128}$/u.test(id))
      return yield* invalidAction("Use the chat JID and message ID from WhatsApp.");
    const reply = yield* readReply(
      ["messages", "show", `--chat=${chat}`, `--id=${id}`],
      "messages show",
    );
    if (!reply.ok && !/no rows|not found/iu.test(reply.error))
      return yield* readFailure(reply.error);
    const message = reply.ok ? readExactMessage(reply.data, chat, id) : undefined;
    if (!message) return yield* invalidAction("That message isn't available in this chat.");
    return message;
  });

  const delegateAddressNow = Effect.gen(function* () {
    yield* ensureStoreLink;
    return delegateAddress({
      platform,
      storeDir: wacliStoreDir,
      realStoreDir: platform === "win32" ? yield* fileSystem.realPath(storeDir) : storeDir,
      join: path.join,
    });
  });

  /**
   * Fingerprints of texts sent without WhatsApp's confirmation, with when: a message whose id never
   * came back can't be remembered by id, so an owner message with the same text isn't taken as one.
   * Saved before the send, so neither a restart nor an unlink forgets it.
   */
  const unconfirmedPath = path.join(whatsappDir, "talk-unconfirmed.json");
  const unconfirmedSends = yield* Ref.make<ReadonlyArray<typeof Unconfirmed.Type> | undefined>(
    undefined,
  );
  const unconfirmedLock = yield* Semaphore.make(1);
  const fingerprint = (text: string) =>
    NodeCrypto.createHash("sha256").update(text.trim()).digest("hex");
  const loadUnconfirmed = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const known =
      (yield* Ref.get(unconfirmedSends)) ??
      (yield* fileSystem.readFileString(unconfirmedPath).pipe(
        Effect.flatMap(decodeUnconfirmed),
        Effect.orElseSucceed((): ReadonlyArray<typeof Unconfirmed.Type> => []),
      ));
    return known.filter((entry) => now - entry.at < UNCONFIRMED_KEEP_MS);
  });
  const changeUnconfirmed = (
    change: (
      known: ReadonlyArray<typeof Unconfirmed.Type>,
    ) => ReadonlyArray<typeof Unconfirmed.Type>,
  ) =>
    unconfirmedLock.withPermits(1)(
      Effect.gen(function* () {
        const next = change(yield* loadUnconfirmed).slice(-TALK_SENT_KEEP);
        yield* Ref.set(unconfirmedSends, next);
        const temporary = `${unconfirmedPath}.tmp`;
        yield* fileSystem.writeFileString(temporary, yield* encodeUnconfirmed(next), {
          mode: 0o600,
        });
        yield* fileSystem.rename(temporary, unconfirmedPath);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: could not save unconfirmed sends", { cause }),
        ),
      ),
    );
  const isUnconfirmed = (text: string) =>
    unconfirmedLock.withPermits(1)(
      Effect.map(loadUnconfirmed, (known) => {
        const hash = fingerprint(text);
        return known.some((entry) => entry.hash === hash);
      }),
    );

  /**
   * Remembers what is sent as Scient's own: by its id once WhatsApp answered, and by the text's
   * fingerprint from before the send until that id is saved.
   */
  const untilConfirmed = <A extends { readonly messageId: string }, R>(
    text: string,
    send: Effect.Effect<A, WhatsAppToolError, R>,
  ) =>
    text.trim() === ""
      ? send.pipe(Effect.tap(({ messageId }) => rememberTalkSent(messageId)))
      : Effect.gen(function* () {
          const entry = { hash: fingerprint(text), at: yield* Clock.currentTimeMillis };
          const forget = changeUnconfirmed((known) => {
            const index = known.findIndex((row) => row.hash === entry.hash && row.at === entry.at);
            return known.filter((_, i) => i !== index);
          });
          yield* changeUnconfirmed((known) => [...known, entry]);
          return yield* send.pipe(
            Effect.tap(({ messageId }) =>
              Effect.flatMap(rememberTalkSent(messageId), (saved) =>
                saved ? forget : Effect.void,
              ),
            ),
            Effect.tapError((error) => (error.code === "send-uncertain" ? Effect.void : forget)),
          );
        });

  // Sync paces its own socket requests, but loses that clock on restart. Keep the
  // minimum interval on both sides of commands that take over the connection.
  const lastDispatch = yield* Ref.make<number | undefined>(undefined);
  const recordDispatch = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Ref.set(lastDispatch, now),
  );
  const waitForSpacing = Effect.gen(function* () {
    const last = yield* Ref.get(lastDispatch);
    if (last === undefined) return;
    const wait = last + 3000 - (yield* Clock.currentTimeMillis);
    if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
  });
  const firstAfterRestart = yield* Ref.make(false);

  /** One request to the running sync's delegate, dispatched to its end even if the caller goes. */
  interface Dispatch {
    readonly to: string;
    readonly budget: number;
    readonly start?: TalkSendGuard["start"] | undefined;
    readonly request: (budget: number, deadline: number) => object;
  }
  const dispatch = Effect.fn("WhatsApp.dispatch")(function* (input: Dispatch) {
    const link = yield* requireLink;
    if (link.connection !== "connected") return yield* notConnected;
    const address = yield* delegateAddressNow.pipe(
      Effect.catchCause(() => Effect.fail(notConnected)),
    );
    if (input.budget <= 0) return yield* notConnected;
    if (yield* Ref.get(firstAfterRestart)) {
      yield* waitForSpacing;
      yield* Ref.set(firstAfterRestart, false);
    }
    if (input.start) yield* input.start;
    const now = yield* Clock.currentTimeMillis;
    // Once dispatched, the send runs to its own end even if the caller goes away: wacli keeps
    // sending, so the call keeps its slot and an unlink waits for it.
    const outcome = yield* Effect.uninterruptible(
      callDelegate(
        address,
        input.request(input.budget, now + input.budget),
        input.budget + POST_SEND_WAIT_MS + 10_000,
      ).pipe(
        Effect.tap((outcome) => (outcome._tag === "Unavailable" ? Effect.void : recordDispatch)),
      ),
    );
    if (outcome._tag === "Unavailable") return yield* notConnected;
    if (outcome._tag === "Lost") return yield* sendUncertainError();
    const reply = readDelegateReply(outcome.reply);
    if (!reply) return yield* sendUncertainError();
    if (!reply.ok)
      return yield* sendFailure(reply.error ?? "", input.to, input.start !== undefined);
    return reply;
  });

  const delegateSend = Effect.fn("WhatsApp.delegateSend")(function* (
    input: Dispatch & { readonly text: string },
  ) {
    const send = Effect.gen(function* () {
      const reply = yield* dispatch(input);
      if (!reply.id?.trim()) return yield* sendUncertainError();
      return { messageId: reply.id, to: reply.to ?? input.to };
    });
    return yield* untilConfirmed(input.text, send);
  });

  /**
   * One text through the running sync's delegate. Message Yourself is a chat like any other:
   * wacli refuses the linked account itself unless `allow_self` is set.
   */
  const delegateText = Effect.fn("WhatsApp.delegateText")(function* (request: {
    readonly to: string;
    readonly text: string;
    readonly replyTo?: string | undefined;
    readonly mentions?: ReadonlyArray<string>;
    readonly start?: TalkSendGuard["start"];
  }) {
    return yield* delegateSend({
      to: request.to,
      text: request.text,
      budget: SEND_BUDGET_MS,
      start: request.start,
      request: (budget, deadline) => ({
        version: 1,
        kind: "text",
        to: request.to,
        message: request.text,
        ...(request.replyTo === undefined ? {} : { reply_to: request.replyTo }),
        ...(request.mentions?.length ? { mentions: request.mentions } : {}),
        allow_self: true,
        no_preview: true,
        timeout_ms: budget,
        deadline_unix_ms: deadline,
        post_send_wait_ms: POST_SEND_WAIT_MS,
      }),
    });
  });

  const fileProblem = (message: string) =>
    new WhatsAppToolError({ code: "invalid-input", message });
  const fileUnreadable = fileProblem("Scient couldn't read that file.");

  /**
   * One file through the running sync's delegate. wacli reads the file itself, so it reads
   * Scient's own copy in a private folder: the original can't change under the send, and the
   * copy is removed once the send ends, whatever happened.
   */
  const delegateFile = Effect.fn("WhatsApp.delegateFile")(
    function* (request: {
      readonly to: string;
      readonly path: string;
      readonly caption: string;
      readonly replyTo?: string | undefined;
      readonly start?: TalkSendGuard["start"];
      readonly sha256?: string;
      readonly asDocument?: boolean;
      readonly as?: "voice" | "sticker";
    }) {
      const link = yield* requireLink;
      if (link.connection !== "connected") return yield* notConnected;
      if (!path.isAbsolute(request.path)) {
        return yield* fileProblem("Give the full path of a file on this computer.");
      }
      const checkSize = (size: number) =>
        size === 0
          ? Effect.fail(fileProblem("The file is empty."))
          : size > SENT_FILE_MAX_BYTES
            ? Effect.fail(fileProblem("The file is larger than WhatsApp's 2 GB limit."))
            : Effect.void;
      const info = yield* fileSystem.stat(request.path).pipe(Effect.mapError(() => fileUnreadable));
      if (info.type !== "File") return yield* fileProblem("That path isn't a file.");
      yield* checkSize(Number(info.size));
      const name =
        path
          .basename(request.path)
          .replace(/[\u0000-\u001f]/gu, "")
          .trim()
          .slice(0, 200) || "file";
      const extension = path.extname(name);
      return yield* Effect.acquireUseRelease(
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(talkOutboxDir, { recursive: true, mode: 0o700 });
          yield* fileSystem.chmod(talkOutboxDir, 0o700);
          return yield* fileSystem.makeTempDirectory({ directory: talkOutboxDir, prefix: "f-" });
        }).pipe(Effect.mapError(() => fileUnreadable)),
        (dir) =>
          Effect.gen(function* () {
            // wacli picks the file's type from its extension and bytes; the name is sent as is.
            const staged = path.join(
              dir,
              `file${/^\.[A-Za-z0-9]{1,16}$/u.test(extension) ? extension : ""}`,
            );
            yield* fileSystem
              .copyFile(request.path, staged)
              .pipe(Effect.mapError(() => fileUnreadable));
            const copied = yield* fileSystem
              .lstat(staged)
              .pipe(Effect.mapError(() => fileUnreadable));
            if (copied.type !== "File") return yield* fileUnreadable;
            yield* checkSize(Number(copied.size));
            if (
              request.sha256 !== undefined &&
              (yield* exportDigest(fileSystem, staged).pipe(
                Effect.mapError(() => fileUnreadable),
              )) !== request.sha256
            )
              return yield* fileProblem("The export changed. Check the file in Scient.");
            // wacli accepts a .ogg extension by itself, including Vorbis files that
            // WhatsApp cannot play as voice notes. Check the actual first packet.
            const playable =
              request.as === "voice" &&
              (yield* fileSystem.open(staged, { flag: "r" }).pipe(
                Effect.flatMap((file) => file.readAlloc(512)),
                Effect.scoped,
                Effect.map((header) => Option.exists(header, isOpusNote)),
                Effect.mapError(() => fileUnreadable),
              ));
            const kind =
              playable || request.asDocument || Number(copied.size) > INLINE_FILE_MAX_BYTES
                ? undefined
                : conversionFor(extension, request.as);
            const converted = kind && (yield* convertOutgoing(kind, staged, dir));
            if (request.as === "voice" && !playable && !converted)
              return yield* fileProblem(
                "Voice notes need Ogg Opus audio, and this computer has no FFmpeg to convert it. Send it as a normal audio file instead.",
              );
            const sending = converted ?? staged;
            const size = converted
              ? Number(
                  (yield* fileSystem.stat(converted).pipe(Effect.mapError(() => fileUnreadable)))
                    .size,
                )
              : Number(copied.size);
            const sentExtension = path.extname(sending);
            const sent = yield* delegateSend({
              to: request.to,
              text: request.caption,
              budget: fileSendBudget(size),
              start: request.start,
              request: (budget, deadline) => ({
                version: 1,
                kind: request.as ?? "file",
                to: request.to,
                file: sending,
                filename: name,
                // wacli would send any image, video or audio type inline; phones show only these.
                ...(request.as !== undefined
                  ? request.as === "voice" && { ptt: true, mime: "audio/ogg; codecs=opus" }
                  : request.asDocument ||
                      size > INLINE_FILE_MAX_BYTES ||
                      !INLINE_MEDIA.test(sentExtension) ||
                      (INLINE_AUDIO.test(sentExtension) && request.caption.trim() !== "")
                    ? { as: "document" }
                    : {}),
                ...(request.caption.trim() === "" ? {} : { caption: request.caption }),
                ...(request.replyTo === undefined ? {} : { reply_to: request.replyTo }),
                max_size_bytes: SENT_FILE_MAX_BYTES,
                timeout_ms: budget,
                deadline_unix_ms: deadline,
                post_send_wait_ms: POST_SEND_WAIT_MS,
              }),
            });
            return sent.messageId;
          }),
        (dir) =>
          fileSystem
            .remove(dir, { recursive: true, force: true })
            .pipe(
              Effect.catch(() =>
                Effect.logWarning("whatsapp: could not remove a sent file's copy"),
              ),
            ),
      );
    },
    // Once the copy exists the send runs to its end and the copy goes, even if the caller leaves.
    Effect.uninterruptible,
  );

  // ── Talk ──────────────────────────────────────────────────────────────────

  const loadTalkSent = Effect.gen(function* () {
    const known = yield* Ref.get(talkSent);
    if (known !== undefined) return known;
    const saved = yield* fileSystem.readFileString(talkSentPath).pipe(
      Effect.flatMap(decodeTalkSent),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    yield* Ref.set(talkSent, saved);
    return saved;
  });
  // Owner reads wait for concurrent agent sends to register their IDs.
  const agentSending = yield* Semaphore.make(AGENT_CALLS);
  const talkSentLock = yield* Semaphore.make(1);
  const rememberTalkSent = (id: string) =>
    talkSentLock.withPermits(1)(
      Effect.gen(function* () {
        const next = [...(yield* loadTalkSent).filter((known) => known !== id), id].slice(
          -TALK_SENT_KEEP,
        );
        yield* Ref.set(talkSent, next);
        const temporary = `${talkSentPath}.tmp`;
        yield* fileSystem.writeFileString(temporary, yield* encodeTalkSent(next));
        yield* fileSystem.rename(temporary, talkSentPath);
      }).pipe(
        Effect.as(true),
        // Kept in memory still; wacli also stores what this device sent without a sender.
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: could not save talk's sent ids", { cause }).pipe(
            Effect.as(false),
          ),
        ),
      ),
    );

  const mediaGone = new WhatsAppToolError({
    code: "failed",
    message: "WhatsApp no longer has this file. Send it again from your phone.",
  });
  const mediaFailed = new WhatsAppToolError({
    code: "failed",
    message: "WhatsApp couldn't fetch the file. Try again.",
  });

  /**
   * One exact message's file, with `--read-only`: a cached copy, or the file fetched from
   * WhatsApp's media servers with the message's own key. It never logs in, never asks the phone
   * and never writes the store; wacli checks the bytes against the message's hash.
   */
  const talkDownload = Effect.fn("WhatsApp.talkDownload")(
    function* (input: { readonly chat: string; readonly id: string; readonly maxBytes: number }) {
      yield* fileSystem.makeDirectory(talkMediaDir, { recursive: true, mode: 0o700 });
      yield* fileSystem.chmod(talkMediaDir, 0o700);
      const dir = yield* fileSystem.makeTempDirectory({ directory: talkMediaDir, prefix: "m-" });
      return yield* Effect.gen(function* () {
        // A file name of Scient's own: the sender's name for the file never reaches a path.
        const target = path.join(dir, "media");
        const output = yield* runWacli({
          ...(yield* command(
            [
              "--read-only",
              "--json",
              "media",
              "download",
              `--chat=${input.chat}`,
              `--id=${input.id}`,
              `--output=${target}`,
            ],
            "media download",
          )),
          timeout: MEDIA_TIMEOUT,
          maxStdoutBytes: 64 * 1024,
        });
        const envelope = envelopeOf(output);
        if (envelope?.success !== true) {
          const error = envelope?.error ?? "";
          return yield* /\b(403|404|410)\b|expired/iu.test(error) ? mediaGone : mediaFailed;
        }
        const result = readMediaDownload(envelope.data);
        if (result === undefined || result.chat !== input.chat || result.id !== input.id) {
          return yield* mediaFailed;
        }
        if (result.path !== target) return yield* mediaFailed;
        const info = yield* fileSystem.lstat(target);
        if (info.type !== "File") return yield* mediaFailed;
        if (Number(info.size) > input.maxBytes) {
          return yield* new WhatsAppToolError({
            code: "invalid-input",
            message: `The file is larger than ${input.maxBytes / 1024 / 1024} MB.`,
          });
        }
        const bytes = yield* fileSystem.readFile(target);
        return { bytes, mimeType: result.mime_type ?? undefined };
      }).pipe(
        Effect.ensuring(
          fileSystem
            .remove(dir, { recursive: true, force: true })
            .pipe(
              Effect.catch(() =>
                Effect.logWarning("whatsapp: could not remove temporary attachment"),
              ),
            ),
        ),
      );
    },
    Effect.catchIf(
      (error): error is Exclude<typeof error, WhatsAppToolError> => !isToolError(error),
      (error) =>
        Effect.logWarning("whatsapp: talk download failed", { error }).pipe(
          Effect.andThen(Effect.fail(mediaFailed)),
        ),
    ),
  );

  // Track only completed opens. Never evict Talk files or active transcriptions.
  // Select victims synchronously before yielding to I/O.
  const retainFile = Effect.fn("WhatsApp.retainFile")(function* (dir: string, size: number) {
    const now = yield* Clock.currentTimeMillis;
    openedFiles.push({ dir, size, at: now });
    let bytes = openedFiles.reduce((sum, file) => sum + file.size, 0);
    const expired: string[] = [];
    while (
      openedFiles.length > 1 &&
      (openedFiles.length > 64 ||
        bytes > 256 * 1024 * 1024 ||
        openedFiles[0]!.at <= now - 3_600_000)
    ) {
      const file = openedFiles.shift()!;
      expired.push(file.dir);
      bytes -= file.size;
    }
    yield* Effect.forEach(
      expired,
      (old) =>
        fileSystem
          .remove(old, { recursive: true, force: true })
          .pipe(
            Effect.catch(() => Effect.logWarning("whatsapp: could not remove expired attachment")),
          ),
      { discard: true },
    );
  });

  // A tool result needs a path the next call can open. Only the generated name reaches
  // disk. The same private folder is cleared at startup and when the link goes away.
  const attachment = Effect.fn("WhatsApp.attachment")(function* ({
    chat,
    id,
  }: {
    chat: string;
    id: string;
  }) {
    const message = yield* exactMessage(chat, id);
    if (message.deleted || !message.mediaType)
      return yield* invalidAction("This message has no available attachment.");
    const { bytes, mimeType } = yield* talkDownload({
      chat,
      id,
      maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    });
    if (!bytes.byteLength) return yield* mediaFailed;
    const draft = classifyTalkMedia({
      bytes,
      media: message.mediaType,
      mimeType: mimeType ?? "",
      filename: message.filename ?? "",
    });
    const dir = yield* fileSystem
      .makeTempDirectory({ directory: talkMediaDir, prefix: "agent-" })
      .pipe(Effect.mapError(() => mediaFailed));
    const target = path.join(dir, "attachment" + attachmentFileExtension(draft.name));
    return yield* Effect.gen(function* () {
      yield* fileSystem
        .writeFile(target, bytes, { flag: "wx", mode: 0o600 })
        .pipe(Effect.mapError(() => mediaFailed));
      const transcript =
        draft.kind === "voice" || draft.kind === "video"
          ? yield* transcribe([], target, draft.kind === "video")
          : undefined;
      if ((yield* exactMessage(chat, id)).deleted) return yield* mediaGone;
      yield* Effect.uninterruptible(retainFile(dir, bytes.byteLength));
      return {
        path: target,
        name: draft.name,
        mimeType: draft.mimeType,
        sizeBytes: bytes.byteLength,
        ...(transcript === undefined ? {} : { transcript }),
      };
    }).pipe(
      Effect.onError(() =>
        fileSystem.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );
  }, asAgentCall);

  const talkTransport = yield* makeTalkTransport({
    read: (args, name) => readReply(args, name).pipe(Effect.provideContext(context)),
    doctor: doctor.pipe(
      Effect.catchCause(() => Effect.fail(failedRead)),
      Effect.provideContext(context),
    ),
    account: Effect.map(requireLink, (link) => link.account),
    ...(scients ? { owner } : {}),
    connectedAt: Ref.get(connectedAt),
    sendTyping: (chat) =>
      dispatch({
        to: chat,
        budget: TYPING_BUDGET_MS,
        request: (budget, deadline) => ({
          version: 1,
          kind: "presence",
          to: chat,
          presence_state: "composing",
          timeout_ms: budget,
          deadline_unix_ms: deadline,
        }),
      }).pipe(Effect.asVoid, Effect.provideContext(context)),
    sendText: (request) =>
      delegateText(request).pipe(
        Effect.map((result) => result.messageId),
        Effect.provideContext(context),
      ),
    sendFile: (request) => delegateFile(request).pipe(Effect.provideContext(context)),
    downloadMedia: (input) => talkDownload(input).pipe(Effect.provideContext(context)),
    sent: {
      has: (id) => talkSentLock.withPermits(1)(Effect.map(loadTalkSent, (ids) => ids.includes(id))),
      unconfirmed: isUnconfirmed,
    },
  });
  /** Each talk call is one agent call on the current link, like the agent tools' calls. */
  const talkCall = <A>(effect: Effect.Effect<A, WhatsAppToolError>) =>
    asAgentCall(Effect.andThen(requireLink, effect));
  /**
   * An unprefixed owner message is told from the agent's own sends by sender and sent ids only.
   * Reading it waits for the agent tools' sends in flight to register their ids, and holds new
   * ones back while it reads.
   */
  const ownerRead = <A>(
    allowUnprefixed: boolean | undefined,
    effect: Effect.Effect<A, WhatsAppToolError>,
  ) => talkCall(allowUnprefixed === true ? agentSending.withPermits(AGENT_CALLS)(effect) : effect);

  // Check all matching names, including shared groups outside the solo picker.
  // Call under the creation lock while sync is still running.
  const nextGroupName = Effect.gen(function* () {
    const limit = 10_000;
    const reply = yield* readReply(
      ["groups", "list", "--query=Scient", `--limit=${limit}`],
      "groups list",
    );
    if (!reply.ok) return yield* readFailure(reply.error);
    // wacli encodes an empty result as null. Never guess from an incomplete list.
    const rows = reply.data === null ? [] : reply.data;
    const groups = readGroups(rows);
    if (!Array.isArray(rows) || rows.length >= limit || groups.length !== rows.length)
      return yield* new WhatsAppToolError({
        code: "invalid-input",
        message:
          "Couldn’t check existing WhatsApp group names. Try again or choose an existing group.",
      });
    const taken = new Set(
      groups.map(({ name }) => name.trim().replace(/\s+/gu, " ").toLowerCase()),
    );
    if (!taken.has("scient")) return "Scient";
    let suffix = 2;
    while (taken.has(`scient ${suffix}`)) suffix++;
    return `Scient ${suffix}`;
  });

  // A few wacli commands cannot use the delegate. Drain calls under the link
  // lifecycle lock. Validate while sync is still up, then lend out the store.
  const exclusive = <A>(effect: Effect.Effect<A, WhatsAppToolError, Services>) =>
    control
      .withPermits(1)(
        agentCalls.withPermits(AGENT_CALLS)(
          Effect.gen(function* () {
            const link = yield* requireLink;
            if (link.connection !== "connected") return yield* notConnected;
            return yield* effect;
          }),
        ),
      )
      .pipe(Effect.provideContext(context));

  // All callers hold control. Let the resumed connection service Talk and
  // incoming events before another takeover. Never queue a burst of restarts.
  const pauseSync = <A>(
    effect: Effect.Effect<A, WhatsAppToolError, Services>,
    historyChat?: string,
  ) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const link = yield* requireLink;
        if (link.connection !== "connected") return yield* notConnected;
        const now = yield* Clock.currentTimeMillis;
        for (const [chat, until] of historyUntil) if (until <= now) historyUntil.delete(chat);
        const historyWait = historyChat ? historyUntil.get(historyChat) : undefined;
        if (historyWait || resumeUntil > now) {
          const seconds = Math.ceil(((historyWait ?? resumeUntil) - now) / 1000);
          const delay = seconds === 1 ? "1 second" : seconds + " seconds";
          return yield* new WhatsAppToolError({
            code: "failed",
            message: historyWait
              ? "A history lookup ran recently in this chat. Check the oldest messages. Wait " +
                delay +
                " before another request."
              : "WhatsApp sync just resumed. No action taken. Try again in " + delay + ".",
          });
        }
        if (historyChat) historyUntil.set(historyChat, now + 600_000);
        yield* stopFiber(connectionFiber);
        yield* setConnection("connecting");
        return yield* effect.pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              resumeUntil = (yield* Clock.currentTimeMillis) + 15_000;
              yield* Ref.set(firstAfterRestart, true);
              yield* startConnection;
            }),
          ),
        );
      }),
    );

  const createGroup = Effect.gen(function* () {
    yield* requireLink;
    const name = yield* nextGroupName;
    const uncertain = new WhatsAppToolError({
      code: "invalid-input",
      message:
        "Couldn’t confirm group creation. Check WhatsApp for a Scient group before trying again.",
    });
    const reply = yield* dispatch({
      to: name,
      budget: SEND_BUDGET_MS,
      request: (budget, deadline) => ({
        version: 1,
        kind: "group_create",
        name,
        group_locked: true,
        group_join_approval: true,
        timeout_ms: budget,
        deadline_unix_ms: deadline,
      }),
    }).pipe(
      // Not connected: nothing went out. Anything else may have made the group.
      Effect.mapError((error) => (error.code === "not-connected" ? error : uncertain)),
    );
    const chat = reply.group?.JID;
    if (!chat || !/^[0-9-]+@g\.us$/u.test(chat)) return yield* uncertain;
    return { chat, name };
  }).pipe(asAgentCall);

  const historyReply = Schema.decodeUnknownOption(
    Schema.Struct({
      chat: Schema.String,
      requests_sent: Schema.Int,
      responses_seen: Schema.Int,
    }),
  );
  const history = (chat: string) =>
    exclusive(
      Effect.gen(function* () {
        if (recipientFor(chat) !== chat)
          return yield* invalidAction("Use the chat JID from WhatsApp.");
        const failed = new WhatsAppToolError({
          code: "failed",
          message: "Couldn't confirm a history request. Check the oldest messages before retrying.",
        });
        const cmd = yield* command(
          [
            "--json",
            "history",
            "backfill",
            `--chat=${chat}`,
            "--count=100",
            "--requests=1",
            "--wait=4s",
            "--idle-exit=1s",
          ],
          "history backfill",
        ).pipe(Effect.mapError(() => failed));
        const output = yield* pauseSync(
          runWacli({
            ...cmd,
            timeout: Duration.seconds(30),
            maxStdoutBytes: MAX_STDOUT_BYTES,
          }).pipe(Effect.mapError(() => failed)),
          chat,
        );
        const result = envelopeOf(output);
        if (result?.success && output.exitCode === 0) {
          const data = Option.getOrUndefined(historyReply(result.data));
          if (data?.requests_sent === 0) historyUntil.delete(chat);
          // messages_added is store-wide. Only a fresh read can show how far this chat goes.
          if (!data || data.requests_sent < 1 || recipientFor(data.chat) !== data.chat)
            return yield* failed;
          return { chat: data.chat, received: data.responses_seen > 0 };
        }
        if (/timed out waiting for on-demand history sync response/iu.test(result?.error ?? ""))
          return { chat, received: false };
        if (/no messages for/iu.test(result?.error ?? "")) {
          historyUntil.delete(chat);
          return yield* invalidAction(
            "WhatsApp needs at least one stored message to request older history.",
          );
        }
        return yield* failed;
      }),
    );

  const mutationReply = Schema.decodeUnknownOption(
    Schema.Struct({
      id: Schema.String,
      to: Schema.String,
      source: Schema.optional(Schema.String),
      forwarded: Schema.optional(Schema.Boolean),
    }),
  );
  /** Deletes one of the account's own messages for everyone, through the running sync. */
  const deleteMessage = Effect.fn("WhatsApp.deleteMessage")(function* ({ chat, id }: Target) {
    const message = yield* exactMessage(chat, id);
    if (message.deleted || message.reaction || !message.fromMe)
      return yield* invalidAction("Delete only an available message sent by this account.");
    // wacli deletes only when a person's phone and private addresses lead to the same message.
    let alias: string | undefined;
    if (!chat.endsWith("@g.us")) {
      const resolved = yield* readReply(["contacts", "resolve", "--", chat], "contacts resolve");
      if (!resolved.ok) return yield* failedRead;
      const known = readResolvedContacts(resolved.data).get(chat);
      alias = chat.endsWith("@lid") ? known?.jid : known?.lid;
    }
    const reply = yield* dispatch({
      to: chat,
      budget: SEND_BUDGET_MS,
      request: (budget, deadline) => ({
        version: 1,
        kind: "delete_bound",
        to: chat,
        target_chat: chat,
        ...(alias ? { target_alias: alias } : {}),
        id,
        timeout_ms: budget,
        deadline_unix_ms: deadline,
        post_send_wait_ms: POST_SEND_WAIT_MS,
      }),
    });
    if (
      !reply.sent ||
      reply.deleted_for_me ||
      !reply.id?.trim() ||
      reply.target !== id ||
      reply.to !== chat
    )
      return yield* new WhatsAppToolError({
        code: "send-uncertain",
        message: "WhatsApp didn't confirm the deletion. Check the chat before trying again.",
      });
    yield* rememberTalkSent(reply.id);
    return { messageId: reply.id, to: chat };
  }, Effect.uninterruptible);
  // wacli has no delegated forward. The original is rechecked with sync stopped.
  const forwardMessage = (input: Target & { readonly to: string }) =>
    exclusive(
      Effect.gen(function* () {
        const { chat, id } = input;
        const to = recipientFor(input.to);
        if (!to || to === chat)
          return yield* invalidAction("Choose one other chat as the destination.");
        const verify = Effect.gen(function* () {
          const msg = yield* exactMessage(chat, id);
          if (msg.deleted || msg.reaction)
            return yield* invalidAction("Choose an available text or attachment.");
          return msg;
        });
        const original = yield* verify;
        yield* waitForSpacing;
        const cmd = yield* command(
          ["--json", "messages", "forward", `--chat=${chat}`, `--id=${id}`, `--to=${to}`],
          "messages forward",
        ).pipe(Effect.mapError(() => notConnected));
        const uncertain = new WhatsAppToolError({
          code: "send-uncertain",
          message: "Couldn't confirm the forward request. Check WhatsApp before retrying.",
        });
        return yield* pauseSync(
          untilConfirmed(
            original.text,
            Effect.gen(function* () {
              const latest = yield* verify;
              if (
                latest.text !== original.text ||
                latest.edited !== original.edited ||
                latest.mediaType !== original.mediaType
              )
                return yield* invalidAction("The message changed. Read it again first.");
              const output = yield* runWacli({
                ...cmd,
                timeout: PROBE_TIMEOUT,
                maxStdoutBytes: MAX_STDOUT_BYTES,
              }).pipe(
                Effect.ensuring(recordDispatch),
                Effect.mapError(() => uncertain),
              );
              const result = envelopeOf(output);
              if (!result?.success || output.exitCode !== 0) {
                const error = result?.error ?? "";
                if (
                  /cannot be forwarded|only text messages|already deleted|message has (?:incomplete|no) media (?:MIME )?metadata|is deleted|was deleted for me|media forwarding to channels/iu.test(
                    error,
                  )
                )
                  return yield* invalidAction("WhatsApp can't forward this message.");
                if (/\b463\b/u.test(error)) return yield* sendFailure(error, to);
                return yield* uncertain;
              }
              const data = Option.getOrUndefined(mutationReply(result.data));
              if (
                !data?.id.trim() ||
                // wacli may resolve a dialled number to its registered account.
                // Groups and LIDs stay exact.
                (data.to !== to &&
                  !(
                    to.endsWith("@s.whatsapp.net") &&
                    /^\d+@(?:s\.whatsapp\.net|lid)$/u.test(data.to)
                  )) ||
                !data.forwarded ||
                data.source !== id
              )
                return yield* uncertain;
              return { messageId: data.id, to: data.to };
            }),
          ),
        );
      }),
    );

  const pollFor = Effect.fn("WhatsApp.poll")(function* (target: Target) {
    const { chat, id } = target;
    const message = yield* exactMessage(chat, id);
    if (message.deleted) return yield* invalidAction("That poll was deleted.");
    const reply = yield* readReply(["poll", "show", `--to=${chat}`, `--id=${id}`], "poll show");
    const poll = reply.ok ? readPoll(reply.data, target) : undefined;
    if (!poll) return yield* invalidAction("No readable poll for that message in this chat.");
    return poll;
  });

  const act = Effect.fn("WhatsApp.act")(
    function* (input: MessageAction) {
      const link = yield* requireLink;
      const action = yield* prepareMessage(input, link.account, exactMessage, pollFor);
      return yield* Effect.uninterruptible(
        delegateSend({
          to: action.to,
          text:
            input.kind === "edit"
              ? input.text
              : input.kind === "poll"
                ? "Poll: " + input.question.trim()
                : "",
          budget: SEND_BUDGET_MS,
          request: (budget, deadline) => ({
            version: 1,
            ...action,
            timeout_ms: budget,
            deadline_unix_ms: deadline,
            post_send_wait_ms: POST_SEND_WAIT_MS,
          }),
        }),
      );
    },
    agentSending.withPermits(1),
    asAgentCall,
  );

  /** Asks WhatsApp through the running sync; undefined when it isn't there or doesn't answer. */
  const liveGroup = Effect.fn("WhatsApp.liveGroup")(function* (chat: string) {
    if ((yield* requireLink).connection !== "connected") return undefined;
    const address = yield* delegateAddressNow;
    const deadline = (yield* Clock.currentTimeMillis) + GROUP_LOOKUP_MS;
    const outcome = yield* callDelegate(
      address,
      {
        version: 1,
        kind: "group_info",
        to: chat,
        timeout_ms: GROUP_LOOKUP_MS,
        deadline_unix_ms: deadline,
      },
      GROUP_LOOKUP_MS + 2_000,
    );
    return outcome._tag === "Replied" ? readLiveGroup(outcome.reply, chat) : undefined;
  });
  const savedGroup = Effect.fn("WhatsApp.savedGroup")(function* (chat: string) {
    const list = yield* readReply(["groups", "list", `--query=${chat}`, "--limit=20"], "groups");
    const people = yield* readReply(
      ["groups", "participants", "list", `--jid=${chat}`],
      "groups participants list",
    );
    if (!list.ok || !people.ok) return yield* failedRead;
    const found = readGroups(list.data).find((group) => group.jid === chat);
    const members = readGroupParticipants(people.data, chat);
    if (found === undefined || members === undefined || members.length === 0)
      return yield* invalidAction(
        "This group's members aren't on this computer yet. Try again when WhatsApp is connected.",
      );
    return {
      name: found.name,
      description: undefined,
      adminsOnly: false,
      members: members.map(({ jid, role }) => ({ jid, role, name: undefined })),
    };
  });
  const group = Effect.fn("WhatsApp.group")(function* (chat: string) {
    const link = yield* requireLink;
    if (!/^[\d-]+@g\.us$/u.test(chat))
      return yield* invalidAction("Give one group's JID from whatsapp_chats, ending in @g.us.");
    const live = yield* liveGroup(chat).pipe(Effect.orElseSucceed(() => undefined));
    const found = live ?? (yield* savedGroup(chat));
    const known = new Map<string, { jid?: string | undefined; phone?: string; name?: string }>();
    for (let from = 0; from < found.members.length; from += RESOLVE_BATCH) {
      const reply = yield* readReply(
        [
          "contacts",
          "resolve",
          "--",
          ...found.members.slice(from, from + RESOLVE_BATCH).map(({ jid }) => jid),
        ],
        "contacts resolve",
      );
      // Members without names are still worth having.
      if (reply.ok)
        for (const [input, { jid, phone, name }] of readResolvedContacts(reply.data))
          known.set(input, { jid, ...(phone ? { phone } : {}), ...(name ? { name } : {}) });
    }
    const own = recipientFor(link.account);
    return {
      jid: chat,
      name: found.name,
      ...(found.description === undefined ? {} : { description: found.description }),
      ...(found.adminsOnly ? { adminsOnly: true } : {}),
      members: found.members.map((member) => {
        const contact = known.get(member.jid);
        const jid = contact?.jid ?? member.jid;
        return {
          jid,
          name: contact?.name ?? member.name ?? "",
          ...(contact?.phone ? { phone: contact.phone } : {}),
          role: member.role,
          ...(jid === own ? { you: true } : {}),
        };
      }),
      live: live !== undefined,
    } satisfies WhatsAppGroup;
  }, asAgentCall);

  const changeChat = Effect.fn("WhatsApp.changeChat")(function* ({
    chat,
    action,
    muteHours,
  }: ChatChange) {
    if (recipientFor(chat) !== chat) return yield* invalidAction("Use one WhatsApp chat JID.");
    if (
      muteHours !== undefined &&
      (action !== "mute" || !Number.isInteger(muteHours) || muteHours < 1 || muteHours > 2_000_000)
    )
      return yield* invalidAction(
        "Only set hours for mute. Omit the duration to mute indefinitely.",
      );
    const change =
      action === "mark-read" || action === "mark-unread"
        ? { kind: "mark_read", read: action === "mark-read" }
        : {
            kind: "chat_state",
            chat_state_action: action,
            mute_duration_ms: (muteHours ?? 0) * 3_600_000,
          };
    const reply = yield* dispatch({
      to: chat,
      budget: SEND_BUDGET_MS,
      request: (budget, deadline) => ({
        version: 1,
        to: chat,
        ...change,
        timeout_ms: budget,
        deadline_unix_ms: deadline,
      }),
    });
    if (reply.chat !== chat || reply.action !== action) return yield* sendUncertainError();
    return { chat, action };
  }, asAgentCall);

  const account: WhatsAppAccount = {
    status: Deferred.await(ready).pipe(Effect.andThen(currentStatus)),
    changes: Stream.unwrap(
      Deferred.await(ready).pipe(
        Effect.as(SubscriptionRef.changes(state).pipe(Stream.map(toStatus), Stream.changes)),
      ),
    ),
    startLink: startLink.pipe(Effect.provideContext(context)),
    cancelLink: cancelLink.pipe(Effect.provideContext(context)),
    unlink: unlink.pipe(Effect.provideContext(context)),
    listChats: Effect.fn("WhatsAppService.listChats")(function* ({ query, unreadOnly, limit }) {
      const now = yield* Clock.currentTimeMillis;
      return yield* read(
        [
          "chats",
          "list",
          `--limit=${limit}`,
          ...optional("query", query),
          ...(unreadOnly ? ["--unread"] : []),
        ],
        "chats list",
        (data) => readChats(data, now),
      );
    }),
    listMessages: Effect.fn("WhatsAppService.listMessages")(function* ({
      chat,
      limit,
      before,
      after,
      id,
      oldestFirst,
    }) {
      if (id !== undefined) {
        const message = yield* asAgentCall(exactMessage(chat, id));
        return [message];
      }
      return yield* read(
        [
          "messages",
          "list",
          `--chat=${chat}`,
          `--limit=${limit}`,
          ...(oldestFirst ? ["--asc"] : []),
          ...optional("before", before),
          ...optional("after", after),
        ],
        "messages list",
        readMessages,
      );
    }),
    attachment,
    group,
    history,
    act,
    changeChat,
    forward: Effect.fn("WhatsAppService.forward")((input) => forwardMessage(input)),
    deleteForEveryone: Effect.fn("WhatsAppService.delete")((input) =>
      // The call is counted first, as for every other send: the other order can deadlock.
      asAgentCall(agentSending.withPermits(1)(deleteMessage(input))),
    ),
    poll: Effect.fn("WhatsAppService.poll")((target) => asAgentCall(pollFor(target))),
    searchMessages: Effect.fn("WhatsAppService.searchMessages")(function* ({ query, chat, limit }) {
      return yield* read(
        ["messages", "search", `--limit=${limit}`, ...optional("chat", chat), "--", query],
        "messages search",
        readMessages,
      );
    }),
    searchContacts: Effect.fn("WhatsAppService.searchContacts")(function* ({ query, limit }) {
      return yield* read(
        ["contacts", "search", `--limit=${limit}`, "--", query],
        "contacts search",
        readContacts,
      );
    }),
    sendText: Effect.fn("WhatsAppService.sendText")(
      function* ({ to, text, replyTo, mentions = [] }) {
        if (text.trim() === "" || text.length > MAX_TEXT_LENGTH) {
          return yield* new WhatsAppToolError({
            code: "invalid-input",
            message: `The message must have between 1 and ${MAX_TEXT_LENGTH} characters.`,
          });
        }
        const recipient = recipientFor(to);
        if (recipient === undefined) {
          return yield* new WhatsAppToolError({
            code: "invalid-input",
            message:
              "Send to one person or group: a phone number, or a JID ending in @s.whatsapp.net, @lid or @g.us. Status updates, broadcast lists and channels aren't supported.",
          });
        }
        const tagged = mentionedIn(text, mentions);
        if (!Array.isArray(tagged)) return yield* tagged;
        return yield* Effect.uninterruptible(
          delegateText({ to: recipient, text, replyTo, mentions: tagged }),
        );
      },
      agentSending.withPermits(1),
      asAgentCall,
    ),
    sendFile: Effect.fn("WhatsAppService.sendFile")(function* ({
      to,
      path: file,
      caption = "",
      replyTo,
      asDocument,
      voiceNote,
      sticker,
    }) {
      if ((voiceNote || sticker) && (asDocument || caption !== "" || (voiceNote && sticker)))
        return yield* invalidAction(
          "Voice notes and stickers have no caption and cannot be sent as documents.",
        );
      if (caption.length > MAX_TEXT_LENGTH) {
        return yield* new WhatsAppToolError({
          code: "invalid-input",
          message: `The caption can have up to ${MAX_TEXT_LENGTH} characters.`,
        });
      }
      const recipient = recipientFor(to);
      if (recipient === undefined) {
        return yield* new WhatsAppToolError({
          code: "invalid-input",
          message:
            "Send to one person or group: a phone number, or a JID ending in @s.whatsapp.net, @lid or @g.us. Status updates, broadcast lists and channels aren't supported.",
        });
      }
      // The file is copied privately for the send; the send and its record finish together.
      const send = Effect.uninterruptible(
        delegateFile({
          to: recipient,
          path: file,
          caption,
          replyTo,
          ...(asDocument ? { asDocument: true } : {}),
          ...(voiceNote ? { as: "voice" as const } : sticker ? { as: "sticker" as const } : {}),
        }),
      );
      const info = yield* fileSystem.stat(file).pipe(Effect.mapError(() => fileUnreadable));
      // The owner's messages wait for sends to record their ids. A long upload would hold them
      // back for minutes, and what this device sent is stored without the owner as its sender.
      const messageId = yield* Number(info.size) > INLINE_FILE_MAX_BYTES
        ? send
        : agentSending.withPermits(1)(send);
      return { messageId, to: recipient };
    }, asAgentCall),
    talk: {
      createGroup,
      isNew: fileSystem.exists(newLinkPath).pipe(Effect.orElseSucceed(() => false)),
      settleNew: fileSystem.remove(newLinkPath, { force: true }).pipe(Effect.ignore),
      checkpoint: () => talkCall(talkTransport.checkpoint()),
      changes: (checkpoint, mentions) => talkCall(talkTransport.changes(checkpoint, mentions)),
      selfChat: () => talkCall(talkTransport.selfChat()),
      message: (chat, id, mention, allowUnprefixed, others) =>
        ownerRead(
          allowUnprefixed,
          talkTransport.message(chat, id, mention, allowUnprefixed, others),
        ),
      person: (jid) => talkCall(talkTransport.person(jid)),
      // Untagged reads wait for agent sends, which carry no tag either.
      recent: (chat, after, mention) => ownerRead(true, talkTransport.recent(chat, after, mention)),
      conversation: (chat, before, limit) =>
        talkCall(talkTransport.conversation(chat, before, limit)),
      since: (chat, after, limit) => talkCall(talkTransport.since(chat, after, limit)),
      onlyOwner: (chat) =>
        Effect.map(group(chat), ({ live, members }) =>
          Boolean(live && members.length === 1 && members[0]?.you),
        ),
      groupsOf: (person) => talkCall(talkTransport.groupsOf(person)),
      quote: (request, allowUnprefixed) => talkCall(talkTransport.quote(request, allowUnprefixed)),
      send: (chat, text, replyTo) => talkCall(talkTransport.send(chat, text, replyTo)),
      sendChat: (chat, text, replyTo, guard) =>
        talkCall(talkTransport.sendChat(chat, text, replyTo, guard)),
      sendFile: (chat, file, caption, replyTo, guard, options) =>
        talkCall(talkTransport.sendFile(chat, file, caption, replyTo, guard, options)),
      chatInfo: (chat) => talkCall(talkTransport.chatInfo(chat)),
      privateGroups: (only) => talkCall(talkTransport.privateGroups(only)),
      download: (chat, id, mention, allowUnprefixed, others) =>
        talkCall(talkTransport.download(chat, id, mention, allowUnprefixed, others)),
      typing: (chat) => talkCall(talkTransport.typing(chat)),
      // Also answers without a link: Scient's own number may still get what was sent before.
      sentHere: (chat, id, text) =>
        asAgentCall(agentSending.withPermits(AGENT_CALLS)(talkTransport.sentHere(chat, id, text))),
    },
  };

  // Startup: an existing store is a link to resume. Nothing runs, and nothing downloads, without
  // one; and nothing is deleted on a check that could not tell.
  yield* fork(
    Effect.gen(function* () {
      if (!(yield* storeExists)) return;
      yield* clearTalkMedia;
      if (yield* unlinkPending) {
        yield* setState({ _tag: "Failed", reason: "unlink-incomplete", message: unlinkIncomplete });
        return;
      }
      const linked = yield* doctor.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("whatsapp: could not read the saved link", { cause }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      const account = accountFromJid(linked?.linked_jid);
      if (linked?.session_revoked === true) {
        yield* setState({ _tag: "RemovedByPhone" });
      } else if (linked?.authenticated && account !== undefined) {
        // Closed after the scan, while the first chats came in: still a new link.
        if (!scients && (yield* fileSystem.exists(linkingPath)))
          yield* fileSystem.writeFileString(newLinkPath, "").pipe(Effect.ignore);
        yield* setLinked(account);
        yield* startConnection;
      } else if (linked?.authenticated === false && (yield* fileSystem.exists(linkingPath))) {
        // Scient closed while it showed a code nobody had scanned.
        yield* deleteStore;
      } else {
        yield* setState({
          _tag: "Failed",
          reason: "failed",
          message: "Scient couldn't read the saved WhatsApp link. Link again to fix it.",
        });
      }
    }).pipe(Effect.ensuring(Deferred.succeed(ready, undefined))),
  );

  return { account, owner, setOwner };
});

const make = Effect.gen(function* () {
  const tools = yield* makeTools;
  const own = yield* makeAccount("whatsapp", tools, false);
  const { account, owner, setOwner } = yield* makeAccount("whatsapp-scient", tools, true);
  return WhatsAppService.of({ ...own.account, scient: { ...account, owner, setOwner } });
});

export const layer = Layer.effect(WhatsAppService, make);

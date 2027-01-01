// oxlint-disable effecttsgo/node-builtin-import -- A shell-script stand-in for wacli plays scripted output for the real service.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { WhatsAppLinkState, WhatsAppToolError } from "@t3tools/contracts/scient/whatsapp";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { normalizeInheritedEvent } from "@scientfactory/analytics";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { disabledAnalyticsService } from "../../telemetry/ScientAnalytics.ts";
import { SpeechService } from "../../speech/SpeechService.ts";
import { MediaTools } from "../media/MediaTools.ts";
import { WacliInstall } from "./WacliInstall.ts";
import { WhatsAppService } from "./WhatsAppService.ts";
import * as WhatsAppServiceLive from "./WhatsAppServiceLive.ts";
import { makeTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";

const LINKED_DOCTOR = JSON.stringify({
  success: true,
  data: {
    authenticated: true,
    session_revoked: false,
    linked_jid: "972500000001:7@s.whatsapp.net",
  },
  error: null,
});
const OWN_CHAT = "972500000001@s.whatsapp.net";
const PRIVATE_GROUP = "120363000000000001@g.us";
const event = (name: string, data: Record<string, unknown> = {}, ts = 1_000) =>
  JSON.stringify({ event: name, data, ts });

interface FakeWacli {
  readonly script: string;
  /** Each call as `<device label>|<arguments>`. */
  readonly calls: () => ReadonlyArray<string>;
  /** Let a held subcommand exit. */
  readonly release: (key: string) => void;
  readonly cleanup: () => void;
}

/**
 * A stand-in wacli. Each subcommand prints `<key>.stderr` and `<key>.stdout` from the scenario
 * directory, stays running while `<key>.hold` exists, and exits with `<key>.exit` (default 0), or
 * is killed by a signal when `<key>.killed` exists.
 * Every call is logged with the device label it was given.
 */
function makeFakeWacli(files: Record<string, string>): FakeWacli {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-whatsapp-fake-"));
  for (const [name, content] of Object.entries(files)) {
    // wacli ends every line; a held process's last event is only read once its line ends.
    NodeFS.writeFileSync(
      NodePath.join(dir, name),
      name.endsWith(".stderr") ? `${content}\n` : content,
    );
  }
  const script = NodePath.join(dir, "wacli");
  NodeFS.writeFileSync(
    script,
    `#!/bin/sh
D='${dir}'
echo "$WACLI_DEVICE_LABEL|$*|$WACLI_STORE_DIR" >> "$D/calls.log"
case "$*" in
  *"messages forward"*|*"messages delete"*) K=mutation;;
  *"contacts resolve"*) K=resolve;;
  *"poll show"*) K=poll;;
  *"history backfill"*) K=history;;
  *"groups refresh"*) K=probe;;
  *"groups create"*) K=create;;
  *"messages changes"*) K=changes;;
  *"messages show"*) K=show;;
  *"groups participants"*) K=participants;;
  *"groups list"*) K=groups;;
  *"media download"*) K=media;;
  *doctor*) K=doctor;;
  *"auth logout"*) K=logout;;
  auth*) K=auth;;
  sync*) K=sync;;
  *"chats list"*) K=chats;;
  *"chats show"*) K=chatshow;;
  *"messages list"*) K=messages;;
  *) K=other;;
esac
# A second connection plays sync2.*, what follows a restart.
if [ "$K" = sync ]; then [ -f "$D/sync.ran" ] && K=sync2 || touch "$D/sync.ran"; fi
[ -f "$D/$K.stderr" ] && cat "$D/$K.stderr" >&2
[ -f "$D/$K.stdout" ] && cat "$D/$K.stdout"
# A download writes media.bytes where it was told and prints media.json naming that file.
if [ "$K" = media ]; then
  for a in "$@"; do case "$a" in --output=*)
    O="\${a#--output=}"; cp "$D/media.bytes" "$O"; sed "s#__OUT__#$O#" "$D/media.json";;
  esac; done
fi
while [ -f "$D/$K.hold" ]; do sleep 0.1; done
# A process killed by a signal has no exit code, so its run fails instead of ending.
[ -f "$D/$K.killed" ] && kill -9 $$
exit "$(cat "$D/$K.exit" 2>/dev/null || echo 0)"
`,
    { mode: 0o755 },
  );
  return {
    script,
    calls: () => {
      const log = NodePath.join(dir, "calls.log");
      return NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").trim().split("\n") : [];
    },
    release: (key: string) => NodeFS.rmSync(NodePath.join(dir, `${key}.hold`), { force: true }),
    cleanup: () => NodeFS.rmSync(dir, { recursive: true, force: true }),
  };
}

/** The running sync's send delegate, answering each request with `reply` (no reply: hang up). */
const serveDelegate = (address: string, reply: (request: unknown) => object | undefined) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly server: NodeNet.Server; readonly requests: Array<unknown> }>(
      (resume) => {
        const requests: Array<unknown> = [];
        const server = NodeNet.createServer((socket) => {
          let buffered = "";
          socket.setEncoding("utf8");
          socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (!buffered.includes("\n")) return;
            const request: unknown = JSON.parse(buffered.split("\n", 1)[0] ?? "");
            requests.push(request);
            const answer = reply(request);
            if (answer === undefined) socket.destroy();
            else socket.end(`${JSON.stringify(answer)}\n`);
          });
        });
        server.listen(address, () => resume(Effect.succeed({ server, requests })));
      },
    ),
    ({ server }) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
  );

/** Where the stand-in was told the store is: the address the service sends to. */
const delegateOf = (fake: FakeWacli) =>
  NodePath.join(fake.calls().at(-1)?.split("|").at(-1) ?? "", ".send.sock");

const spawnerReporting = (onSpawn: (command: ChildProcess.Command) => Effect.Effect<unknown>) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ChildProcessSpawner.make((command) =>
        real.spawn(command).pipe(Effect.tap(() => onSpawn(command))),
      );
    }),
  );

const withService = <A, E>(
  files: Record<string, string>,
  options: {
    readonly linkedStore?: boolean;
    /** Scient closed while it showed a code nobody had scanned. */
    readonly unscanned?: boolean;
    /** The wacli release that last wrote the linked store, which then holds chats. */
    readonly storeVersion?: string;
    readonly longPath?: boolean;
    /** A previous unlink could not delete the store. */
    readonly unlinkPending?: boolean;
    readonly onSpawn?: (command: ChildProcess.Command) => Effect.Effect<unknown>;
    /** Receives what the service records. */
    readonly analytics?: (properties: Readonly<Record<string, unknown>>) => Effect.Effect<void>;
  },
  body: (input: {
    readonly fake: FakeWacli;
    readonly storeDir: string;
  }) => Effect.Effect<A, E, WhatsAppService | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fake = yield* Effect.acquireRelease(
      Effect.sync(() => makeFakeWacli(files)),
      (fake) =>
        Effect.sync(() => {
          for (const key of ["auth", "sync", "sync2", "doctor"]) fake.release(key);
          fake.cleanup();
        }),
    );
    const baseDir = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-wa-test-"))),
      (dir) =>
        Effect.sync(() => {
          // Short links the service made for this test's store, in the user's private folder.
          const shortRoot = NodePath.join(
            NodeOS.tmpdir(),
            `scient-whatsapp-${process.getuid?.() ?? "user"}`,
          );
          for (const name of NodeFS.existsSync(shortRoot) ? NodeFS.readdirSync(shortRoot) : []) {
            const link = NodePath.join(shortRoot, name);
            if (
              NodeFS.lstatSync(link).isSymbolicLink() &&
              NodeFS.readlinkSync(link).startsWith(dir)
            )
              NodeFS.rmSync(link, { force: true });
          }
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
    );
    // A data folder as deep as a dev worktree's, past the Unix socket path limit.
    const dataDir =
      options.longPath === true ? NodePath.join(baseDir, "a-long-folder-name".repeat(5)) : baseDir;
    const config = ServerConfig.layerTest(dataDir, dataDir).pipe(
      Layer.provideMerge(NodeServices.layer),
    );
    const stateDir = yield* Effect.map(ServerConfig.ServerConfig, (value) => value.stateDir).pipe(
      Effect.provide(config),
    );
    const storeDir = NodePath.join(stateDir, "whatsapp", "store");
    if (options.linkedStore === true) NodeFS.mkdirSync(storeDir, { recursive: true });
    if (options.storeVersion !== undefined) {
      NodeFS.writeFileSync(NodePath.join(storeDir, "wacli.db"), "chats");
      NodeFS.writeFileSync(NodePath.join(storeDir, "session.db"), "keys");
      NodeFS.writeFileSync(
        NodePath.join(stateDir, "whatsapp", "store-version"),
        options.storeVersion,
      );
    }
    if (options.unscanned === true) {
      NodeFS.mkdirSync(storeDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(storeDir, "scient-linking"), "");
    }
    if (options.unlinkPending === true) {
      NodeFS.writeFileSync(NodePath.join(stateDir, "whatsapp", "unlink-pending"), "");
    }
    const spawningLayer = options.onSpawn
      ? WhatsAppServiceLive.layer.pipe(Layer.provide(spawnerReporting(options.onSpawn)))
      : WhatsAppServiceLive.layer;
    const recorded = options.analytics;
    const serviceLayer =
      recorded === undefined
        ? spawningLayer
        : spawningLayer.pipe(
            Layer.provide(
              Layer.succeed(
                AnalyticsService,
                AnalyticsService.of({
                  ...makeTestAnalytics(),
                  ...disabledAnalyticsService,
                  record: (_event, properties) => Effect.as(recorded(properties ?? {}), true),
                }),
              ),
            ),
          );
    const layer = serviceLayer.pipe(
      Layer.provide(
        Layer.mock(SpeechService)({
          openRecordingVad: () => Promise.reject(new Error("unused")),
          withRecordingWindow: () => Promise.reject(new Error("unused")),
        }),
      ),
      Layer.provide(Layer.mock(MediaTools)({ installable: false, current: Effect.succeedNone })),
      Layer.provide(
        Layer.succeed(WacliInstall, {
          supported: true,
          version: "2.0.0",
          executable: Effect.succeed(fake.script),
        }),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            label: "Test MacBook",
          } as unknown as ExecutionEnvironmentDescriptor),
        }),
      ),
      Layer.provide(config),
    );
    return yield* body({ fake, storeDir }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

/** The first status matching `predicate`, from the service's own change stream. */
const statusWhere = (predicate: (state: WhatsAppLinkState) => boolean) =>
  Effect.gen(function* () {
    const service = yield* WhatsAppService;
    const found = yield* service.changes.pipe(
      Stream.filter((status) => predicate(status.state)),
      Stream.runHead,
    );
    return Option.getOrThrow(found);
  });

const toolError = <A>(effect: Effect.Effect<A, WhatsAppToolError>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error.code));

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("WhatsAppServiceLive", () => {
  it.effect("finishes a scanned link, then keeps the connection", () =>
    withService(
      {
        "auth.stderr": [
          event("qr_code", { code: "2@first" }),
          event("connected"),
          event("progress", { messages_synced: 25 }),
          event("idle_exit"),
        ].join("\n"),
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected", {}, 50_000),
        "sync.hold": "",
      },
      {},
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* service.startLink;
          const linked = yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          expect(linked.state).toEqual({
            _tag: "Linked",
            account: "+972500000001",
            connection: "connected",
            lastActivityAt: 50_000,
          });
          expect((NodeFS.statSync(storeDir).mode & 0o777).toString(8)).toBe("700");
          // A second press while linked changes nothing.
          expect((yield* service.startLink).state._tag).toBe("Linked");
          // New until Talk took it up, and only for as long as this link lasts.
          expect(yield* service.talk!.isNew).toBe(true);
          yield* service.talk!.settleNew;
          expect(yield* service.talk!.isNew).toBe(false);
        }),
    ),
  );

  it.effect("links Scient's own number apart from the user's, with its owner in its store", () =>
    withService(
      {
        "auth.stderr": event("connected"),
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
      },
      {},
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          const scient = service.scient!;
          yield* scient.startLink;
          yield* scient.changes.pipe(
            Stream.filter(({ state }) => state._tag === "Linked"),
            Stream.runHead,
          );
          expect((yield* service.status).state._tag).toBe("Unlinked");
          expect(NodeFS.existsSync(storeDir)).toBe(false);
          const owner = {
            jid: "111@s.whatsapp.net",
            also: ["9@lid"],
            chat: "9@lid",
            proof: "P",
            since: 1,
            from: ["store", "place"] as const,
          };
          yield* scient.setOwner(owner);
          expect(yield* scient.owner).toEqual(owner);
          yield* scient.unlink;
          expect(yield* scient.owner).toBeUndefined();
        }),
    ),
  );

  it.effect.each([
    { storeVersion: "1.0.0", kept: ["wacli.db"] },
    { storeVersion: "2.0.0", kept: undefined },
  ])("copies the chats once before a newer wacli opens them ($storeVersion)", (row) =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
      },
      { linkedStore: true, storeVersion: row.storeVersion },
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          // Linked before this start: an update must not turn Talk on for it.
          expect(yield* service.talk!.isNew).toBe(false);
          const backup = NodePath.join(NodePath.dirname(storeDir), "store-backup");
          // The session's keys are never copied.
          expect(NodeFS.existsSync(backup) ? NodeFS.readdirSync(backup) : undefined).toEqual(
            row.kept,
          );
          expect(
            NodeFS.readFileSync(NodePath.join(NodePath.dirname(storeDir), "store-version"), "utf8"),
          ).toBe("2.0.0");
          yield* service.unlink;
          expect(NodeFS.existsSync(backup)).toBe(false);
        }),
    ),
  );

  it.effect("names a group's members and admins, live or from the saved list", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "groups.stdout": JSON.stringify({
          success: true,
          data: [{ JID: PRIVATE_GROUP, Name: "Lab" }],
        }),
        "participants.stdout": JSON.stringify({
          success: true,
          data: [
            { group_jid: PRIVATE_GROUP, user_jid: OWN_CHAT, role: "superadmin" },
            { group_jid: PRIVATE_GROUP, user_jid: "77@lid", role: "member" },
          ],
        }),
        "resolve.stdout": JSON.stringify({
          success: true,
          data: [
            { input: OWN_CHAT, jid: OWN_CHAT, phone: "972500000001", resolved: true },
            {
              input: "77@lid",
              jid: "15555550100@s.whatsapp.net",
              phone: "15555550100",
              name: "Dana",
              resolved: true,
            },
            { input: "88@lid", resolved: false },
          ],
        }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const you = { jid: OWN_CHAT, name: "", phone: "972500000001", you: true };
          const dana = { jid: "15555550100@s.whatsapp.net", name: "Dana", phone: "15555550100" };
          // Nothing answers yet: the saved list does.
          expect(yield* wa.group(PRIVATE_GROUP)).toEqual({
            jid: PRIVATE_GROUP,
            name: "Lab",
            members: [
              { ...you, role: "creator" },
              { ...dana, role: "member" },
            ],
            live: false,
          });
          const delegate = yield* serveDelegate(delegateOf(fake), () => ({
            ok: true,
            to: PRIVATE_GROUP,
            group: {
              JID: PRIVATE_GROUP,
              Name: "Lab 2",
              Topic: "Weekly results",
              IsAnnounce: true,
              Participants: [
                { JID: "66@lid", PhoneNumber: OWN_CHAT, IsAdmin: true, IsSuperAdmin: true },
                { JID: "77@lid", IsAdmin: true },
                { JID: "88@lid", DisplayName: "+1•••00" },
              ],
            },
          }));
          expect(yield* wa.group(PRIVATE_GROUP)).toEqual({
            jid: PRIVATE_GROUP,
            name: "Lab 2",
            description: "Weekly results",
            adminsOnly: true,
            members: [
              { ...you, role: "creator" },
              { ...dana, role: "admin" },
              { jid: "88@lid", name: "+1•••00", role: "member" },
            ],
            live: true,
          });
          expect(delegate.requests).toMatchObject([{ kind: "group_info", to: PRIVATE_GROUP }]);
          expect(yield* toolError(wa.group("15555550100@s.whatsapp.net"))).toBe("invalid-input");
        }),
    ),
  );

  it.effect("a cancel pressed while a scanned link is finishing stops it from linking", () =>
    Effect.gen(function* () {
      const doctorStarted = yield* Deferred.make<void>();
      return yield* withService(
        {
          "auth.stderr": [event("qr_code", { code: "2@first" }), event("connected")].join("\n"),
          // The link's final check runs under the control lock; Cancel arrives while it does.
          "doctor.stdout": LINKED_DOCTOR,
          "doctor.hold": "",
        },
        {
          onSpawn: (command) =>
            ChildProcess.isStandardCommand(command) &&
            command.args.join(" ") === "--read-only --json doctor"
              ? Deferred.succeed(doctorStarted, undefined)
              : Effect.void,
        },
        ({ fake, storeDir }) =>
          Effect.gen(function* () {
            const service = yield* WhatsAppService;
            yield* service.startLink;
            // The final check's spawn succeeded: the link's finish now holds the control lock.
            yield* Deferred.await(doctorStarted);
            const cancel = yield* Effect.forkChild(service.cancelLink, { startImmediately: true });
            fake.release("doctor");
            expect((yield* Fiber.join(cancel)).state._tag).toBe("Unlinked");
            expect(fake.calls().some((call) => call.includes("auth logout"))).toBe(true);
            expect(fake.calls().some((call) => call.includes("|sync "))).toBe(false);
            expect(NodeFS.existsSync(storeDir)).toBe(false);
          }),
      );
    }),
  );

  it.effect("linking again over a store the startup check couldn't read logs it out first", () =>
    withService(
      { "doctor.exit": "1", "auth.stderr": event("qr_code", { code: "2@first" }), "auth.hold": "" },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* statusWhere((state) => state._tag === "Failed");
          yield* service.startLink;
          yield* statusWhere((state) => state._tag === "AwaitingScan");
          const calls = fake.calls();
          const logout = calls.findIndex((call) => call.includes("auth logout"));
          const auth = calls.findIndex((call) => call.includes("|auth --qr-format"));
          expect(logout).toBeGreaterThanOrEqual(0);
          expect(logout).toBeLessThan(auth);
        }),
    ),
  );

  it.effect("resumes a saved link at startup; the phone removing it ends the link", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": [event("connected"), event("logged_out")].join("\n"),
      },
      { linkedStore: true },
      () =>
        Effect.gen(function* () {
          yield* statusWhere((state) => state._tag === "RemovedByPhone");
          expect(yield* toolError((yield* WhatsAppService).listChats({ limit: 5 }))).toBe(
            "removed-by-phone",
          );
        }),
    ),
  );

  it.effect("asks WhatsApp for its verdict when the connection fails, and waits out a ban", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        // wacli's follow loop never reports the ban; it gives up, and the login check names it.
        "sync.exit": "1",
        "probe.stdout": JSON.stringify({
          success: false,
          data: null,
          error: "WhatsApp account is temporarily banned: 101 (expires in 1h0m0s)",
        }),
        "probe.exit": "1",
        "sync2.stderr": event("connected", {}, 3_700_000),
        "sync2.hold": "",
      },
      { linkedStore: true },
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          const restricted = yield* statusWhere((state) => state._tag === "Restricted");
          expect(restricted.state).toEqual({
            _tag: "Restricted",
            account: "+972500000001",
            until: 3_600_000,
          });
          // It survives a restart of Scient.
          const saved = NodePath.join(NodePath.dirname(storeDir), "restriction.json");
          expect(JSON.parse(NodeFS.readFileSync(saved, "utf8"))).toEqual({
            until: 3_600_000,
            stated: true,
          });
          expect(yield* toolError(service.sendText({ to: "+972500000002", text: "hi" }))).toBe(
            "restricted",
          );
          // A minute before the end it is still waiting; reconnecting would leave `Restricted`.
          yield* TestClock.adjust(Duration.minutes(59));
          expect((yield* service.status).state._tag).toBe("Restricted");
          yield* TestClock.adjust(Duration.minutes(2));
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          expect(NodeFS.existsSync(saved)).toBe(false);
        }),
    ),
  );

  /** Collects what WhatsApp records as it would leave the machine, and signals each failure. */
  const sentAnalytics = () => {
    const sent: Array<Readonly<Record<string, unknown>> | undefined> = [];
    const failed = Deferred.makeUnsafe<void>();
    const record = (properties: Readonly<Record<string, unknown>>) =>
      Effect.sync(() =>
        sent.push(
          normalizeInheritedEvent("feature.used", properties, {
            appVersion: "1.0.0",
            buildChannel: "stable",
          })?.properties,
        ),
      ).pipe(
        Effect.andThen(
          properties.feature === "whatsapp.connection_failed"
            ? Deferred.succeed(failed, undefined)
            : Effect.void,
        ),
      );
    return { sent, failed, record };
  };

  it.effect("reports the end of a connection outage with how long it lasted", () => {
    const { sent, failed, record } = sentAnalytics();
    return withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        // The first connection drops out; the next one comes back an hour later.
        "sync.stderr": event("connected"),
        "sync.exit": "1",
        "sync2.stderr": event("connected", {}, 3_700_000),
        "sync2.hold": "",
      },
      { linkedStore: true, analytics: record },
      () =>
        Effect.gen(function* () {
          // The dropped connection is reported once its process ends; then the retry waits out
          // its backoff, which only the test clock moves.
          yield* Deferred.await(failed);
          yield* TestClock.adjust(Duration.seconds(2));
          yield* statusWhere(
            (state) =>
              state._tag === "Linked" &&
              state.connection === "connected" &&
              state.lastActivityAt === 3_700_000,
          );
          expect(sent).toEqual([
            expect.objectContaining({ feature: "whatsapp.connection_failed" }),
            expect.objectContaining({
              feature: "whatsapp.reconnected",
              sinceBrokeBucket: "30m-2h",
            }),
          ]);
        }),
    );
  });

  it.effect("times an outage from when a healthy connection ended, not when it began", () => {
    const { sent, failed, record } = sentAnalytics();
    const twelveHours = 12 * 3_600_000;
    return withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected", {}, 0),
        "sync.hold": "",
        "sync.exit": "1",
        "sync2.stderr": event("connected", {}, twelveHours + 5_000),
        "sync2.hold": "",
      },
      { linkedStore: true, analytics: record },
      ({ fake }) =>
        Effect.gen(function* () {
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          // Connected for twelve hours, then the process ends without a disconnect event.
          yield* TestClock.adjust(Duration.millis(twelveHours));
          fake.release("sync");
          yield* Deferred.await(failed);
          yield* TestClock.adjust(Duration.seconds(2));
          yield* statusWhere(
            (state) =>
              state._tag === "Linked" &&
              state.connection === "connected" &&
              state.lastActivityAt === twelveHours + 5_000,
          );
          expect(sent.at(-1)).toMatchObject({
            feature: "whatsapp.reconnected",
            sinceBrokeBucket: "under-5m",
          });
        }),
    );
  });

  it.effect("times an outage from when a connected run failed, not when it began", () => {
    const { sent, failed, record } = sentAnalytics();
    const twelveHours = 12 * 3_600_000;
    return withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected", {}, 0),
        "sync.hold": "",
        "sync.killed": "",
        "sync2.stderr": event("connected", {}, twelveHours + 5_000),
        "sync2.hold": "",
      },
      { linkedStore: true, analytics: record },
      ({ fake }) =>
        Effect.gen(function* () {
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          // Connected for twelve hours, then the process dies and its run fails.
          yield* TestClock.adjust(Duration.millis(twelveHours));
          fake.release("sync");
          yield* Deferred.await(failed);
          yield* TestClock.adjust(Duration.seconds(2));
          yield* statusWhere(
            (state) =>
              state._tag === "Linked" &&
              state.connection === "connected" &&
              state.lastActivityAt === twelveHours + 5_000,
          );
          expect(sent.at(-1)).toMatchObject({
            feature: "whatsapp.reconnected",
            sinceBrokeBucket: "under-5m",
          });
        }),
    );
  });

  it.effect("an unlink that couldn't delete the store isn't resumed after a restart", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { linkedStore: true, unlinkPending: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          const failed = yield* statusWhere((state) => state._tag === "Failed");
          expect(failed.state).toMatchObject({ reason: "unlink-incomplete" });
          expect(yield* Effect.flip(service.startLink)).toMatchObject({
            message: expect.stringContaining("Finish unlinking"),
          });
          expect(fake.calls()).toEqual([]);
          // Unlinking again finishes the job.
          expect((yield* service.unlink).state._tag).toBe("Unlinked");
          expect(NodeFS.existsSync(storeDir)).toBe(false);
          expect(
            NodeFS.existsSync(NodePath.join(NodePath.dirname(storeDir), "unlink-pending")),
          ).toBe(false);
        }),
    ),
  );

  it.effect("cancelling after the scan logs the device out before forgetting it", () =>
    withService(
      {
        "auth.stderr": [event("qr_code", { code: "2@first" }), event("connected")].join("\n"),
        "auth.hold": "",
        "doctor.stdout": LINKED_DOCTOR,
      },
      {},
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* service.startLink;
          yield* statusWhere((state) => state._tag === "Syncing");
          expect((yield* service.cancelLink).state._tag).toBe("Unlinked");
          expect(fake.calls().some((call) => call.includes("auth logout"))).toBe(true);
          expect(NodeFS.existsSync(storeDir)).toBe(false);
        }),
    ),
  );

  it.effect("keeps the chats when the startup check can't tell whether the link stands", () =>
    withService(
      {
        "doctor.stdout": JSON.stringify({
          success: true,
          data: { authenticated: false, session_revoked: false },
          error: null,
        }),
      },
      { linkedStore: true },
      ({ storeDir }) =>
        Effect.gen(function* () {
          yield* statusWhere((state) => state._tag === "Failed");
          expect(NodeFS.existsSync(storeDir)).toBe(true);
        }),
    ),
  );

  it.effect("starts clean when it closed on a code nobody had scanned", () =>
    withService(
      {
        "doctor.stdout": JSON.stringify({
          success: true,
          data: { authenticated: false },
          error: null,
        }),
        "auth.stderr": event("qr_code", { code: "2@code" }),
        "auth.hold": "",
      },
      { unscanned: true },
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          expect((yield* service.status).state._tag).toBe("Unlinked");
          expect(NodeFS.existsSync(storeDir)).toBe(false);
          yield* service.startLink;
          yield* statusWhere((state) => state._tag === "AwaitingScan");
          expect(NodeFS.readdirSync(storeDir)).toContain("scient-linking");
          yield* service.cancelLink;
          expect(NodeFS.existsSync(storeDir)).toBe(false);
        }),
    ),
  );

  it.effect("a link scanned just before Scient closed is still new", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { unscanned: true },
      () =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          expect(yield* service.talk!.isNew).toBe(true);
        }),
    ),
  );

  it.effect("unlinking changes nothing when it can't record that it started", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          // Linked precedes the sync process. Let it finish writing its startup files before
          // testing that a failed unlink leaves that connection running.
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          const whatsappDir = NodePath.dirname(storeDir);
          NodeFS.chmodSync(whatsappDir, 0o555);
          const error = yield* Effect.flip(service.unlink).pipe(
            Effect.ensuring(Effect.sync(() => NodeFS.chmodSync(whatsappDir, 0o755))),
          );
          expect(error.message).toContain("can't write to its WhatsApp folder");
          expect((yield* service.status).state).toMatchObject({
            _tag: "Linked",
            connection: "connected",
          });
          expect(fake.calls().some((call) => call.includes("auth logout"))).toBe(false);
          expect(NodeFS.existsSync(storeDir)).toBe(true);
        }),
    ),
  );

  it.effect("an unlink that can't delete the store keeps it pending", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { linkedStore: true },
      ({ storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          // A folder inside the store whose entries can't be removed.
          const locked = NodePath.join(storeDir, "locked");
          NodeFS.mkdirSync(locked);
          NodeFS.writeFileSync(NodePath.join(locked, "file"), "");
          NodeFS.chmodSync(locked, 0o555);
          const error = yield* Effect.flip(service.unlink).pipe(
            Effect.ensuring(Effect.sync(() => NodeFS.chmodSync(locked, 0o755))),
          );
          expect(error.message).toContain("couldn't delete its copy");
          expect((yield* service.status).state).toMatchObject({
            _tag: "Failed",
            reason: "unlink-incomplete",
          });
          const pending = NodePath.join(NodePath.dirname(storeDir), "unlink-pending");
          expect(NodeFS.existsSync(pending)).toBe(true);
        }),
    ),
  );

  it.effect("reads chats and messages, and sends one text through the running sync", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "chats.stdout": JSON.stringify({
          success: true,
          data: [
            {
              jid: "972500000002@s.whatsapp.net",
              kind: "dm",
              name: "Dana",
              last_message_ts: "2026-11-28T17:45:44Z",
              archived: false,
              pinned: true,
              unread: true,
              unread_count: 2,
            },
            { jid: "", kind: "dm", name: "dropped" },
          ],
          error: null,
        }),
        "messages.stdout": JSON.stringify({
          success: true,
          data: {
            fts: true,
            messages: [
              {
                ChatJID: "972500000002@s.whatsapp.net",
                MsgID: "ABC",
                FromMe: false,
                Timestamp: "2026-11-28T17:45:44Z",
                Text: "",
                MediaCaption: "photo caption",
                MediaType: "image",
                IsForwarded: true,
              },
              // Deleted for everyone, or by the owner: not shown, as in WhatsApp.
              {
                ChatJID: "972500000002@s.whatsapp.net",
                MsgID: "GONE",
                FromMe: false,
                Timestamp: "2026-11-28T17:45:40Z",
                Text: "deleted",
                Revoked: true,
              },
              {
                ChatJID: "972500000002@s.whatsapp.net",
                MsgID: "HIDDEN",
                FromMe: true,
                Timestamp: "2026-11-28T17:45:39Z",
                Text: "deleted for me",
                DeletedForMe: true,
              },
            ],
            page: { has_more: false },
          },
          error: null,
        }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          expect(yield* service.listChats({ limit: 5 })).toEqual([
            {
              jid: "972500000002@s.whatsapp.net",
              name: "Dana",
              kind: "dm",
              lastMessageAt: "2026-11-28T17:45:44.000Z",
              unreadCount: 2,
              archived: false,
              pinned: true,
            },
          ]);
          const messages = yield* service.listMessages({ chat: "Dana", limit: 5 });
          expect(messages).toHaveLength(1);
          expect(messages[0]).toMatchObject({
            id: "ABC",
            text: "photo caption",
            mediaType: "image",
            forwarded: true,
          });
          // Nothing answers yet: the message was not sent.
          expect(yield* toolError(service.sendText({ to: "+972500000002", text: "hello" }))).toBe(
            "not-connected",
          );
          const delegate = yield* serveDelegate(delegateOf(fake), (request) => {
            const { to } = request as { readonly to: string };
            if (to === "972500000003@s.whatsapp.net") {
              return { ok: false, error: "server returned error 463" };
            }
            if (to === "972500000004@s.whatsapp.net") return undefined;
            if (to === "972500000005@s.whatsapp.net") {
              return {
                ok: false,
                error: "websocket disconnected before info query returned response",
              };
            }
            return { ok: true, id: "MSG1", to };
          });
          expect(yield* service.sendText({ to: "+972 50-000-0002", text: "hello" })).toEqual({
            messageId: "MSG1",
            to: "972500000002@s.whatsapp.net",
          });
          // Text and recipient travel over the socket, not in a process's arguments; a phone
          // number goes as its user JID, never matched against chat names.
          expect(delegate.requests[0]).toMatchObject({
            version: 1,
            kind: "text",
            to: "972500000002@s.whatsapp.net",
            message: "hello",
            no_preview: true,
          });
          expect(fake.calls().some((call) => call.includes("hello"))).toBe(false);
          expect(yield* toolError(service.sendText({ to: "+972500000003", text: "hi" }))).toBe(
            "first-message-from-phone",
          );
          // The request went out and no reply came back: it may have been sent.
          expect(yield* toolError(service.sendText({ to: "+972500000004", text: "hi" }))).toBe(
            "send-uncertain",
          );
          // WhatsApp's connection dropped before its answer: also maybe sent.
          expect(yield* toolError(service.sendText({ to: "+972500000005", text: "hi" }))).toBe(
            "send-uncertain",
          );
          // One person or group only: never Status, broadcast lists or channels.
          for (const to of ["status@broadcast", "123@broadcast", "456@newsletter", "Dana"]) {
            expect(yield* toolError(service.sendText({ to, text: "hi" }))).toBe("invalid-input");
          }
          expect(yield* toolError(service.sendText({ to: "+972500000002", text: " " }))).toBe(
            "invalid-input",
          );
          expect(delegate.requests).toHaveLength(4);
        }),
    ),
  );

  it.effect("reaches a store deeper than the socket path limit through a short link", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { linkedStore: true, longPath: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          expect(NodePath.join(storeDir, ".send.sock").length).toBeGreaterThan(104);
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          const used = new Set(fake.calls().map((call) => call.split("|").at(-1) ?? ""));
          expect(used.size).toBe(1);
          const [link = ""] = used;
          const linkTarget = NodeFS.realpathSync(link);
          expect(NodePath.join(link, ".send.sock").length).toBeLessThanOrEqual(100);
          // The link sits in a folder only this user can open, never loose in a shared /tmp.
          expect(NodeFS.statSync(NodePath.dirname(link)).mode & 0o777).toBe(0o700);
          expect(linkTarget).toBe(NodeFS.realpathSync(storeDir));
        }),
    ),
  );
  it.effect.each([
    {
      data: { chat: PRIVATE_GROUP, requests_sent: 1, responses_seen: 1 },
      error: null,
      received: true,
    },
    {
      data: null,
      error: "timed out waiting for on-demand history sync response (anchor A)",
      received: false,
    },
    { data: null, error: "connection failed", received: null },
  ])("resumes sync after a history request ($received)", ({ data, error, received }) =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "sync2.stderr": event("connected"),
        "sync2.hold": "",
        "history.stdout": JSON.stringify({ success: !error, data, error }),
        "history.exit": error ? "1" : "0",
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          const ready = () =>
            statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          yield* ready();
          expect(yield* toolError(wa.history("a name"))).toBe("invalid-input");
          if (received === null) expect(yield* toolError(wa.history(PRIVATE_GROUP))).toBe("failed");
          else expect(yield* wa.history(PRIVATE_GROUP)).toEqual({ chat: PRIVATE_GROUP, received });
          yield* ready();
          expect((yield* Effect.flip(wa.history(OWN_CHAT))).message).toContain("No action taken");
          yield* TestClock.adjust("16 seconds");
          expect((yield* Effect.flip(wa.history(PRIVATE_GROUP))).message).toContain(
            "history lookup",
          );
          expect(fake.calls().filter((c) => c.includes("history backfill"))).toEqual([
            expect.stringContaining(`--chat=${PRIVATE_GROUP} --count=100 --requests=1`),
          ]);
          expect(fake.calls().filter((c) => c.includes("|sync "))).toHaveLength(2);
          if (received === true) {
            yield* TestClock.adjust("10 minutes");
            expect((yield* wa.history(PRIVATE_GROUP)).received).toBe(true);
            yield* ready();
          }
        }),
    ),
  );

  const restarting = {
    "doctor.stdout": LINKED_DOCTOR,
    "sync.stderr": event("connected"),
    "sync.hold": "",
    "sync2.stderr": event("connected"),
    "sync2.hold": "",
  };
  const connected = () => statusWhere((s) => s._tag === "Linked" && s.connection === "connected");

  it.effect.each([
    { success: false, error: "no messages for this chat in local DB", data: null },
    {
      success: true,
      error: null,
      data: { chat: PRIVATE_GROUP, requests_sent: 0, responses_seen: 0 },
    },
  ])("does not charge history cooldown when no request was sent ($success)", (response) =>
    withService(
      {
        ...restarting,
        "history.stdout": JSON.stringify(response),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* connected();
          const first = yield* Effect.flip(wa.history(PRIVATE_GROUP));
          yield* connected();
          yield* TestClock.adjust("15 seconds");
          const next = yield* Effect.flip(wa.history(PRIVATE_GROUP));
          expect(next.message).toBe(first.message);
          expect(fake.calls().filter((c) => c.includes("history backfill"))).toHaveLength(2);
        }),
    ),
  );

  it.effect.each([
    { error: "message has incomplete media metadata (run sync first)", code: "invalid-input" },
    { error: "message has incomplete media MIME metadata", code: "invalid-input" },
    { error: "message A was deleted for me", code: "invalid-input" },
    { error: "connection reset by peer", code: "send-uncertain" },
  ] as const)("classifies forward failure $error as $code", ({ error, code }) =>
    withService(
      {
        ...restarting,
        "show.stdout": JSON.stringify({
          success: true,
          data: {
            ChatJID: PRIVATE_GROUP,
            MsgID: "A",
            Text: "test",
            MediaType: "image",
            FromMe: false,
          },
        }),
        "mutation.stdout": JSON.stringify({ success: false, error }),
        "mutation.exit": "1",
      },
      { linkedStore: true },
      () =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* connected();
          expect(
            yield* toolError(
              wa.forward({ chat: PRIVATE_GROUP, id: "A", to: "123456789@s.whatsapp.net" }),
            ),
          ).toBe(code);
          yield* connected();
        }),
    ),
  );

  it.effect("uses the stored group sender, verifies the poll and records accepted actions", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: { ChatJID: PRIVATE_GROUP, MsgID: "P", SenderJID: "123@lid", Text: "Poll: When?" },
        }),
        "poll.stdout": JSON.stringify({
          success: true,
          data: {
            chat_jid: PRIVATE_GROUP,
            msg_id: "P",
            question: "When?",
            options: ["Now", "Later"],
            selectable_count: 1,
            voters: [{ jid: "123@lid", selected: ["Now"] }],
            aggregates: { Now: 1, Later: 0 },
          },
        }),
      },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          let n = 0;
          const socket = yield* serveDelegate(delegateOf(fake), () => ({
            ok: true,
            id: "R" + ++n,
            to: PRIVATE_GROUP,
          }));
          const target = { chat: PRIVATE_GROUP, id: "P" };
          expect(yield* wa.poll(target)).toMatchObject({
            aggregates: { Now: 1 },
            voters: [{ jid: "123@lid", selected: ["Now"] }],
          });
          for (const options of [["Yesterday"], ["Now", "Later"], []])
            expect(yield* toolError(wa.act({ ...target, kind: "vote", options }))).toBe(
              "invalid-input",
            );
          expect(yield* toolError(wa.act({ ...target, kind: "edit", text: "changed" }))).toBe(
            "invalid-input",
          );
          expect(yield* toolError(wa.act({ ...target, kind: "react", emoji: "no" }))).toBe(
            "invalid-input",
          );
          expect(
            yield* toolError(
              wa.act({
                kind: "poll",
                chat: PRIVATE_GROUP,
                question: "When?",
                options: ["Now", " Now"],
              }),
            ),
          ).toBe("invalid-input");
          for (const emoji of ["👍🏽", ""]) yield* wa.act({ ...target, kind: "react", emoji });
          yield* wa.act({ ...target, kind: "vote", options: ["Later"] });
          yield* wa.act({
            chat: PRIVATE_GROUP,
            kind: "poll",
            question: "Where?",
            options: ["Here", "There"],
            maxChoices: 2,
          });
          expect(socket.requests).toMatchObject([
            { version: 1, kind: "react", id: "P", sender: "123@lid", reaction: "👍🏽" },
            { kind: "react", id: "P", sender: "123@lid", reaction: "" },
            { kind: "poll_vote", id: "P", options: ["Later"] },
            { kind: "poll", question: "Where?", selectable: 2, options: ["Here", "There"] },
          ]);
          expect(
            JSON.parse(
              NodeFS.readFileSync(
                NodePath.join(NodePath.dirname(storeDir), "talk-sent.json"),
                "utf8",
              ),
            ),
          ).toEqual(["R1", "R2", "R3", "R4"]);
          expect(fake.calls().join(" ")).not.toContain("Where?");
        }),
    ),
  );

  it.effect("distinguishes edits from chat-state acknowledgments and reports an expired edit", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: { ChatJID: PRIVATE_GROUP, MsgID: "A", FromMe: true, Text: "first" },
        }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const socket = yield* serveDelegate(delegateOf(fake), (raw) => {
            const { kind, message, chat_state_action, read } = raw as {
              kind: string;
              message?: string;
              chat_state_action?: string;
              read?: boolean;
            };
            if (kind === "edit")
              return message === "late"
                ? { ok: false, error: "older than WhatsApp's 15m edit window" }
                : { ok: true, id: "E", to: PRIVATE_GROUP };
            if (kind === "react") return { ok: true, id: "R", to: PRIVATE_GROUP };
            if (chat_state_action === "unmute")
              return { ok: true, chat: OWN_CHAT, action: "unmute" };
            return {
              ok: true,
              chat: PRIVATE_GROUP,
              action: chat_state_action ?? (read ? "mark-read" : "mark-unread"),
            };
          });
          const target = { chat: PRIVATE_GROUP, id: "A" };
          expect(yield* wa.act({ ...target, kind: "edit", text: "new" })).toMatchObject({
            messageId: "E",
          });
          expect(
            (yield* Effect.flip(wa.act({ ...target, kind: "edit", text: "late" }))).message,
          ).toContain("expired");
          yield* wa.act({ ...target, kind: "react", emoji: "❤️" });
          yield* wa.changeChat({ chat: PRIVATE_GROUP, action: "mute", muteHours: 8 });
          for (const action of [
            "mark-read",
            "mark-unread",
            "pin",
            "unpin",
            "archive",
            "unarchive",
          ] as const)
            expect(yield* wa.changeChat({ chat: PRIVATE_GROUP, action })).toEqual({
              chat: PRIVATE_GROUP,
              action,
            });
          expect(
            yield* toolError(wa.changeChat({ chat: PRIVATE_GROUP, action: "pin", muteHours: 3 })),
          ).toBe("invalid-input");
          expect(yield* toolError(wa.changeChat({ chat: PRIVATE_GROUP, action: "unmute" }))).toBe(
            "send-uncertain",
          );
          expect(socket.requests.slice(0, 6)).toMatchObject([
            { kind: "edit", id: "A", message: "new" },
            { kind: "edit", id: "A", message: "late" },
            { kind: "react", sender: OWN_CHAT },
            { kind: "chat_state", chat_state_action: "mute", mute_duration_ms: 28800000 },
            { kind: "mark_read", read: true },
            { kind: "mark_read", read: false },
          ]);
        }),
    ),
  );

  it.effect("keeps Talk replies working after forwarding to a normalized phone address", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "sync2.stderr": event("connected", {}, 50_000),
        "sync2.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: { ChatJID: PRIVATE_GROUP, MsgID: "A", Text: "forward me", FromMe: true },
        }),
        "changes.stdout": JSON.stringify({
          success: true,
          data: { store_id: "s1", changes: [], has_more: false, next_checkpoint: "CP7" },
        }),
        "mutation.stdout": JSON.stringify({
          success: true,
          data: { id: "F", to: "551112345678@s.whatsapp.net", source: "A", forwarded: true },
        }),
      },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          const ready = () =>
            statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          yield* ready();
          const target = { chat: PRIVATE_GROUP, id: "A" };
          expect(yield* wa.forward({ ...target, to: "+5511912345678" })).toEqual({
            messageId: "F",
            to: "551112345678@s.whatsapp.net",
          });
          yield* ready();
          expect(
            JSON.parse(
              NodeFS.readFileSync(
                NodePath.join(NodePath.dirname(storeDir), "talk-sent.json"),
                "utf8",
              ),
            ),
          ).toContain("F");
          yield* TestClock.adjust("4 seconds");
          expect((yield* Effect.flip(wa.history(PRIVATE_GROUP))).message).toContain(
            "No action taken",
          );
          expect(fake.calls().filter((c) => c.includes("|sync "))).toHaveLength(2);
          const socket = yield* serveDelegate(delegateOf(fake), () => ({
            ok: true,
            id: "R",
            to: PRIVATE_GROUP,
          }));
          // The bridge uses sendChat with a link guard, even when there is no
          // post-reconnect participant snapshot. send() is for Message Yourself.
          if (!wa.talk) return expect.fail("expected Talk");
          expect(
            yield* wa.talk.sendChat(PRIVATE_GROUP, "Sent", "A", {
              self: OWN_CHAT,
              storeId: "s1",
              start: Effect.void,
            }),
          ).toBe("R");
          expect(socket.requests).toMatchObject([{ to: PRIVATE_GROUP, reply_to: "A" }]);
        }),
    ),
  );

  it.effect.each([{ confirmed: true }, { confirmed: false }])(
    "forwards with sync paused, response $confirmed, and restarts it",
    ({ confirmed }) => {
      const to = "123456789@s.whatsapp.net";
      return withService(
        {
          "doctor.stdout": LINKED_DOCTOR,
          "sync.stderr": event("connected"),
          "sync.hold": "",
          "sync2.stderr": event("connected"),
          "sync2.hold": "",
          "show.stdout": JSON.stringify({
            success: true,
            data: { ChatJID: PRIVATE_GROUP, MsgID: "A", Text: "test", FromMe: false },
          }),
          "mutation.stdout": JSON.stringify({
            success: true,
            data: { id: "NEW", to, source: confirmed ? "A" : "X", forwarded: true },
          }),
        },
        { linkedStore: true },
        ({ fake, storeDir }) =>
          Effect.gen(function* () {
            const wa = yield* WhatsAppService;
            const ready = () =>
              statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
            yield* ready();
            const target = { chat: PRIVATE_GROUP, id: "A" };
            expect(yield* toolError(wa.forward({ ...target, to: "status@broadcast" }))).toBe(
              "invalid-input",
            );
            const op = wa.forward({ ...target, to });
            if (confirmed) {
              expect(yield* op).toEqual({ messageId: "NEW", to });
              expect(
                JSON.parse(
                  NodeFS.readFileSync(
                    NodePath.join(NodePath.dirname(storeDir), "talk-sent.json"),
                    "utf8",
                  ),
                ),
              ).toContain("NEW");
            } else expect(yield* toolError(op)).toBe("send-uncertain");
            yield* ready();
            expect(fake.calls().filter((c) => c.includes("|sync "))).toHaveLength(2);
            expect(fake.calls().filter((c) => c.includes("messages forward"))).toEqual([
              expect.stringContaining(
                `--json messages forward --chat=${PRIVATE_GROUP} --id=A --to=${to}|`,
              ),
            ]);
          }),
      );
    },
  );

  it.effect.each([
    {
      chat: PRIVATE_GROUP,
      fromMe: true,
      reply: { ok: true, sent: true, id: "D", target: "A", to: PRIVATE_GROUP },
      code: "sent",
    },
    // A person's chat names both of their addresses, so the same message can't be two people's.
    {
      chat: "15555550100@s.whatsapp.net",
      fromMe: true,
      reply: { ok: true, sent: true, id: "D", target: "A", to: "15555550100@s.whatsapp.net" },
      code: "sent",
    },
    {
      chat: PRIVATE_GROUP,
      fromMe: true,
      reply: { ok: true, sent: true, id: "D", target: "X", to: PRIVATE_GROUP },
      code: "send-uncertain",
    },
    {
      chat: PRIVATE_GROUP,
      fromMe: true,
      reply: { ok: false, error: "message sender changed; it was not deleted" },
      code: "failed",
    },
    { chat: PRIVATE_GROUP, fromMe: false, reply: { ok: true }, code: "invalid-input" },
  ])("deletes the account's own message without pausing sync ($code)", (row) =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: { ChatJID: row.chat, MsgID: "A", Text: "test", FromMe: row.fromMe },
        }),
        "resolve.stdout": JSON.stringify({
          success: true,
          data: [{ input: row.chat, jid: row.chat, lid: "77@lid", resolved: true }],
        }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const delegate = yield* serveDelegate(delegateOf(fake), () => row.reply);
          const op = wa.deleteForEveryone({ chat: row.chat, id: "A" });
          if (row.code === "sent") expect(yield* op).toEqual({ messageId: "D", to: row.chat });
          else expect(yield* toolError(op)).toBe(row.code);
          expect(delegate.requests).toMatchObject(
            row.fromMe
              ? [{ kind: "delete_bound", to: row.chat, target_chat: row.chat, id: "A" }]
              : [],
          );
          if (row.fromMe && row.chat !== PRIVATE_GROUP)
            expect(delegate.requests[0]).toMatchObject({ target_alias: "77@lid" });
          expect(fake.calls().filter((c) => c.includes("|sync "))).toHaveLength(1);
        }),
    ),
  );

  it.effect("tags people, and sends a pin, a card and a location through the running sync", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: { ChatJID: PRIVATE_GROUP, MsgID: "A", Text: "plan", FromMe: false },
        }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const delegate = yield* serveDelegate(delegateOf(fake), () => ({ ok: true, id: "S" }));
          const chat = PRIVATE_GROUP;
          const text = "@15555550100 and @77 can you check?";
          yield* wa.sendText({ to: chat, text, mentions: ["+1 555-555-0100", "77@lid"] });
          // A tag the text doesn't show would be lost, also when another number starts with it.
          expect(
            yield* toolError(wa.sendText({ to: chat, text, mentions: ["1555555010@lid"] })),
          ).toBe("invalid-input");
          yield* wa.act({ kind: "pin", chat, id: "A", for: "7d" });
          yield* wa.act({ kind: "pin", chat, id: "A", for: "unpin" });
          yield* wa.act({ kind: "location", chat, latitude: 32.1, longitude: 34.8, name: "Lab" });
          yield* wa.act({ kind: "contact", chat, name: "Levi, Dana", phones: ["+1 555-555-0100"] });
          expect(
            yield* toolError(wa.act({ kind: "contact", chat, name: "Dana", phones: ["12"] })),
          ).toBe("invalid-input");
          expect(delegate.requests).toMatchObject([
            { kind: "text", mentions: ["15555550100@s.whatsapp.net", "77@lid"] },
            { kind: "pin_message", id: "A", pin_seconds: 604_800 },
            { kind: "pin_message", id: "A", unpin: true },
            { kind: "location", latitude: 32.1, longitude: 34.8, name: "Lab" },
            {
              kind: "contact",
              name: "Levi, Dana",
              vcard:
                "BEGIN:VCARD\nVERSION:3.0\nN:;Levi\\, Dana;;;\nFN:Levi\\, Dana\nTEL;type=CELL;waid=15555550100:+15555550100\nEND:VCARD",
            },
          ]);
        }),
    ),
  );

  it.effect("checks staged Opus bytes and sends a voice note without a caption", () =>
    withService(
      { "doctor.stdout": LINKED_DOCTOR, "sync.stderr": event("connected"), "sync.hold": "" },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const socket = yield* serveDelegate(delegateOf(fake), () => ({
            ok: true,
            id: "V",
            to: PRIVATE_GROUP,
          }));
          const path = NodePath.join(storeDir, "voice.ogg");
          const request = { to: PRIVATE_GROUP, path, voiceNote: true };
          NodeFS.writeFileSync(path, "not audio");
          expect(yield* toolError(wa.sendFile(request))).toBe("invalid-input");
          const header = new Uint8Array(48);
          header.set(new TextEncoder().encode("OggS\x00\x02"));
          header.set([1, 19], 26);
          header.set(new TextEncoder().encode("OpusHead"), 28);
          NodeFS.writeFileSync(path, header);
          expect(yield* toolError(wa.sendFile({ ...request, caption: "hi" }))).toBe(
            "invalid-input",
          );
          expect(yield* toolError(wa.sendFile({ ...request, asDocument: true }))).toBe(
            "invalid-input",
          );
          yield* wa.sendFile({ ...request, replyTo: "A" });
          expect(socket.requests).toMatchObject([
            { kind: "voice", ptt: true, mime: "audio/ogg; codecs=opus", reply_to: "A" },
          ]);
          expect(socket.requests[0]).not.toHaveProperty("as");
        }),
    ),
  );

  it.effect("opens only the requested file under a generated name and clears it on unlink", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "show.stdout": JSON.stringify({
          success: true,
          data: {
            ChatJID: PRIVATE_GROUP,
            MsgID: "DOC",
            MediaType: "document",
            Filename: "../../other.pdf",
          },
        }),
        "media.bytes": "%PDF-data",
        "media.json": JSON.stringify({
          success: true,
          data: { chat: PRIVATE_GROUP, id: "DOC", path: "__OUT__", mime_type: "application/pdf" },
        }),
      },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const wa = yield* WhatsAppService;
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          expect(yield* toolError(wa.attachment({ chat: PRIVATE_GROUP, id: "OTHER" }))).toBe(
            "invalid-input",
          );
          expect(fake.calls().some((call) => call.includes("media download"))).toBe(false);
          const file = yield* wa.attachment({ chat: PRIVATE_GROUP, id: "DOC" });
          expect(file).toMatchObject({ mimeType: "application/pdf", sizeBytes: 9 });
          expect(NodePath.basename(file.path)).toBe("attachment.pdf");
          expect(NodePath.dirname(NodePath.dirname(file.path))).toBe(
            NodePath.join(NodePath.dirname(storeDir), "talk-media"),
          );
          expect(NodeFS.readFileSync(file.path, "utf8")).toBe("%PDF-data");
          expect(NodeFS.statSync(file.path).mode & 0o077).toBe(0);
          yield* TestClock.adjust("1 hour");
          const reopened = yield* wa.attachment({ chat: PRIVATE_GROUP, id: "DOC" });
          expect(NodeFS.existsSync(file.path)).toBe(false);
          expect(NodeFS.existsSync(reopened.path)).toBe(true);
          yield* wa.unlink;
          expect(NodeFS.existsSync(reopened.path)).toBe(false);
        }),
    ),
  );

  it.effect("leaves sync running when the group name lookup is incomplete", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected"),
        "sync.hold": "",
        "groups.stdout": JSON.stringify({ success: true, data: [{ Name: "Scient" }] }),
      },
      { linkedStore: true },
      ({ fake }) =>
        Effect.gen(function* () {
          const { talk } = yield* WhatsAppService;
          if (!talk) return expect.fail("missing transport");
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          expect((yield* Effect.flip(talk.createGroup)).message).toContain("group names");
          expect(fake.calls().some((call) => call.includes("groups create"))).toBe(false);
          expect(fake.calls().filter((call) => call.includes("|sync "))).toHaveLength(1);
        }),
    ),
  );
  it.effect.each([
    { names: null, name: "Scient", valid: true },
    { names: ["Scient"], name: "Scient 2", valid: true },
    { names: [" SCIENT ", "Scient  2", "Scient 3 research"], name: "Scient 3", valid: true },
    { names: ["Scient", "Scient 3"], name: "Scient 2", valid: true },
    { names: ["Scientist"], name: "Scient", valid: false },
  ])(
    "creates $name alongside $names without pausing sync, confirmed response $valid",
    ({ names, name, valid }) =>
      withService(
        {
          "doctor.stdout": LINKED_DOCTOR,
          "sync.stderr": event("connected", {}, 1_000),
          "sync.hold": "",
          "groups.stdout": JSON.stringify({
            success: true,
            data: names?.map((Name, i) => ({ JID: `${i}@g.us`, Name })) ?? null,
          }),
        },
        { linkedStore: true },
        ({ fake }) =>
          Effect.gen(function* () {
            const service = yield* WhatsAppService;
            const talk = service.talk;
            if (!talk) return expect.fail("missing transport");
            yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
            const delegate = yield* serveDelegate(delegateOf(fake), () =>
              valid ? { ok: true, group: { JID: PRIVATE_GROUP } } : { ok: true },
            );
            if (valid) expect(yield* talk.createGroup).toEqual({ chat: PRIVATE_GROUP, name });
            else expect((yield* Effect.flip(talk.createGroup)).message).toContain("Check WhatsApp");
            expect(delegate.requests).toMatchObject([
              { kind: "group_create", name, group_locked: true, group_join_approval: true },
            ]);
            expect(fake.calls().filter((call) => call.includes("|sync "))).toHaveLength(1);
          }),
      ),
  );
  it.effect("talks in the user's own chat and a private group on the one running sync", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        // The connection came up at 1 s; the group's members were read live at 2 s.
        "sync.stderr": event("connected", {}, 1_000),
        "sync.hold": "",
        "changes.stdout": JSON.stringify({
          success: true,
          data: {
            store_id: "s1",
            changes: [{ sequence: 7, operation: "upsert", chat_jid: OWN_CHAT, msg_id: "VOICE1" }],
            has_more: false,
            next_checkpoint: "CP7",
          },
          error: null,
        }),
        "show.stdout": JSON.stringify({
          success: true,
          data: {
            ChatJID: OWN_CHAT,
            MsgID: "VOICE1",
            SenderJID: OWN_CHAT,
            FromMe: true,
            Timestamp: "2026-12-13T10:00:00Z",
            Text: "",
            IsForwarded: false,
            ForwardingScore: 0,
            ReactionToID: "",
            ReactionEmoji: "",
            MediaType: "audio",
            MimeType: "audio/ogg; codecs=opus",
            Filename: "",
            Edited: false,
            Revoked: false,
            DeletedForMe: false,
          },
          error: null,
        }),
        "groups.stdout": JSON.stringify({
          success: true,
          data: [
            {
              JID: PRIVATE_GROUP,
              Name: "Scient",
              IsParent: false,
              LinkedParentJID: "",
              LeftAt: "0001-01-01T00:00:00Z",
            },
          ],
          error: null,
        }),
        "participants.stdout": JSON.stringify({
          success: true,
          data: [
            {
              group_jid: PRIVATE_GROUP,
              user_jid: OWN_CHAT,
              role: "superadmin",
              updated_at: "1970-01-01T00:00:02Z",
            },
          ],
          error: null,
        }),
        "media.bytes": "OggS-voice",
        "media.json": JSON.stringify({
          success: true,
          data: {
            chat: OWN_CHAT,
            id: "VOICE1",
            path: "__OUT__",
            bytes: 10,
            media_type: "audio",
            mime_type: "audio/ogg; codecs=opus",
            downloaded: true,
            source: "server",
            read_only: true,
            recorded: false,
          },
          error: null,
        }),
      },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const service = yield* WhatsAppService;
          const talk = service.talk;
          if (talk === undefined) return expect.fail("the service offers talk");
          yield* statusWhere(
            (state) => state._tag === "Linked" && state.connection === "connected",
          );
          expect(yield* talk.selfChat()).toBe(OWN_CHAT);
          expect(yield* talk.checkpoint()).toEqual({ storeId: "s1", checkpoint: "CP7" });
          expect((yield* talk.changes("CP6")).changes).toEqual([{ chat: OWN_CHAT, id: "VOICE1" }]);
          expect(yield* talk.message(OWN_CHAT, "VOICE1")).toMatchObject({ media: "audio" });
          expect(yield* talk.privateGroups()).toEqual([{ chat: PRIVATE_GROUP, name: "Scient" }]);

          const file = yield* talk.download(OWN_CHAT, "VOICE1");
          expect(new TextDecoder().decode(file.bytes)).toBe("OggS-voice");
          expect(file.mimeType).toBe("audio/ogg");
          // Fetched into a private folder of its own, gone once read.
          const mediaDir = NodePath.join(NodePath.dirname(storeDir), "talk-media");
          expect(NodeFS.statSync(mediaDir).mode & 0o777).toBe(0o700);
          expect(NodeFS.readdirSync(mediaDir)).toEqual([]);

          let sent = 0;
          const delegate = yield* serveDelegate(delegateOf(fake), (request) => {
            sent += 1;
            return { ok: true, id: `R${sent}`, to: (request as { readonly to: string }).to };
          });
          expect(yield* talk.send(OWN_CHAT, "Scient · on it", "VOICE1")).toBe("R1");
          expect(
            yield* Effect.flip(talk.send(PRIVATE_GROUP, "Scient · in the group")),
          ).toMatchObject({ code: "invalid-input" });
          // Deliberate agent sends are allowed even for the home group and @scient.
          // Register both IDs so neither can be replayed as an owner's request.
          yield* service.sendText({ to: "1234@g.us", text: "  @Scient do work" });
          yield* service.sendText({ to: PRIVATE_GROUP, text: "do work" });
          expect(delegate.requests[1]).toMatchObject({
            to: "1234@g.us",
            message: "  @Scient do work",
          });
          expect(delegate.requests[2]).toMatchObject({ to: PRIVATE_GROUP, message: "do work" });
          // Message Yourself is a chat like any other, and what went there is never read back
          // as the owner's own request.
          yield* service.sendText({ to: "+972500000001", text: "hi" });
          expect(delegate.requests[3]).toMatchObject({ to: OWN_CHAT, message: "hi" });
          expect(delegate.requests[0]).toMatchObject({
            kind: "text",
            to: OWN_CHAT,
            reply_to: "VOICE1",
          });
          expect(delegate.requests).toHaveLength(4);
          // wacli refuses the linked account itself without this.
          for (const request of delegate.requests)
            expect(request).toMatchObject({ allow_self: true });
          // What talk sent stays known across a restart, and goes with the link.
          const sentFile = NodePath.join(NodePath.dirname(storeDir), "talk-sent.json");
          expect(JSON.parse(NodeFS.readFileSync(sentFile, "utf8"))).toEqual([
            "R1",
            "R2",
            "R3",
            "R4",
          ]);

          // One connection; everything else read the store without taking it, and no text went
          // into a process's arguments.
          const commands = fake.calls().map((call) => call.split("|")[1] ?? "");
          expect(commands.filter((command) => command.startsWith("sync"))).toHaveLength(1);
          for (const command of commands.filter((command) => !command.startsWith("sync"))) {
            expect(command.startsWith("--read-only --json "), command).toBe(true);
          }
          expect(commands.some((command) => command.includes("Scient ·"))).toBe(false);

          yield* service.unlink;
          // Ids alone: a number of Scient's own may still get what was sent before.
          expect(NodeFS.existsSync(sentFile)).toBe(true);
          expect(NodeFS.existsSync(mediaDir)).toBe(false);
        }),
    ),
  );
  it.effect("answers and sends files in authorized chats, never taking an echo for the owner", () =>
    withService(
      {
        "doctor.stdout": LINKED_DOCTOR,
        "sync.stderr": event("connected", {}, 1_000),
        "sync.hold": "",
        "changes.stdout": JSON.stringify({
          success: true,
          data: { store_id: "s1", changes: [], has_more: false, next_checkpoint: "CP7" },
          error: null,
        }),
        "show.stdout": JSON.stringify({
          success: true,
          data: {
            ChatJID: "15555550100@s.whatsapp.net",
            MsgID: "OWN1",
            SenderJID: OWN_CHAT,
            FromMe: true,
            Timestamp: "2026-12-13T10:00:00Z",
            Text: "lost words",
            Edited: false,
            Revoked: false,
            DeletedForMe: false,
          },
          error: null,
        }),
        "groups.stdout": JSON.stringify({ success: true, data: null, error: null }),
        "chatshow.stdout": JSON.stringify({
          success: true,
          data: { jid: PRIVATE_GROUP, kind: "group", name: "Old project" },
          error: null,
        }),
      },
      { linkedStore: true },
      ({ fake, storeDir }) =>
        Effect.gen(function* () {
          const DM = "15555550100@s.whatsapp.net";
          const service = yield* WhatsAppService;
          const talk = service.talk;
          if (!talk?.sendChat || !talk.sendFile || !talk.chatInfo) {
            return expect.fail("the service offers authorized answers");
          }
          yield* statusWhere((s) => s._tag === "Linked" && s.connection === "connected");
          const source = NodePath.join(NodePath.dirname(storeDir), "report.pdf");
          NodeFS.writeFileSync(source, "%PDF-1.7 report");
          const outbox = NodePath.join(NodePath.dirname(storeDir), "talk-outbox");
          const staged: Array<{ readonly path: string; readonly content: string }> = [];
          const delegate = yield* serveDelegate(delegateOf(fake), (request) => {
            const body = request as { kind: string; to: string; file?: string; message?: string };
            if (body.message === "lost words") return undefined;
            if (body.message === "empty id") return { ok: true, id: "  ", to: body.to };
            if (body.message === "ambiguous")
              return { ok: false, error: "not connected, message may still have gone through" };
            if (body.message === "not sent") return { ok: false, error: "request was not sent" };
            if (body.kind === "file" && body.file) {
              staged.push({ path: body.file, content: NodeFS.readFileSync(body.file, "utf8") });
              return { ok: true, id: "F1", to: body.to };
            }
            return { ok: true, id: "R1", to: body.to };
          });

          let starts = 0;
          const guard = {
            storeId: "s1",
            self: OWN_CHAT,
            start: Effect.sync(() => {
              starts++;
            }),
          };
          const original = {
            ...guard,
            sha256: "336276927fc27d28c262f08eae5511abe9336bfb08fdeca8c7845c8a69d2e5e7",
          };
          yield* Effect.flip(talk.sendChat(DM, "wrong owner", "OWN0", { ...guard, self: DM }));
          yield* Effect.flip(
            talk.sendFile(DM, source, "wrong store", "OWN0", { ...original, storeId: "s2" }),
          );
          NodeFS.writeFileSync(source, "%PDF-1.7 replaced");
          yield* Effect.flip(talk.sendFile(DM, source, "changed file", "OWN0", original));
          expect(starts).toBe(0);
          expect(delegate.requests).toEqual([]);
          expect(NodeFS.readdirSync(outbox)).toEqual([]);
          NodeFS.writeFileSync(source, "%PDF-1.7 report");
          expect(yield* talk.sendChat(DM, "Scient · the answer", "OWN0", guard)).toBe("R1");
          expect(yield* talk.sendFile(DM, source, "Scient · the report", "OWN0", original)).toBe(
            "F1",
          );
          expect(starts).toBe(2);
          expect(delegate.requests[0]).toMatchObject({ kind: "text", to: DM, reply_to: "OWN0" });
          expect(delegate.requests[1]).toMatchObject({
            kind: "file",
            to: DM,
            filename: "report.pdf",
            caption: "Scient · the report",
            reply_to: "OWN0",
            max_size_bytes: 2 * 1024 * 1024 * 1024,
            // A PDF is never inline media.
            as: "document",
          });
          // wacli read Scient's private copy, which is gone once the send ended.
          expect(staged).toHaveLength(1);
          expect(staged[0]?.content).toBe("%PDF-1.7 report");
          expect(staged[0]?.path.startsWith(outbox + NodePath.sep)).toBe(true);
          expect(NodeFS.readdirSync(outbox)).toEqual([]);
          for (const bad of ["report.pdf", NodePath.dirname(storeDir), source + ".missing"]) {
            expect(yield* toolError(talk.sendFile(DM, bad, ""))).toBe("invalid-input");
          }
          expect(delegate.requests).toHaveLength(2);
          // A photo goes inline unless asked to keep the original; an SVG is never inline.
          const photo = NodePath.join(NodePath.dirname(storeDir), "chart.png");
          NodeFS.writeFileSync(photo, "png");
          const svg = NodePath.join(NodePath.dirname(storeDir), "chart.svg");
          NodeFS.writeFileSync(svg, "<svg/>");
          yield* talk.sendFile(DM, photo, "");
          yield* talk.sendFile(DM, photo, "", undefined, undefined, { asDocument: true });
          yield* talk.sendFile(DM, svg, "");
          // Inline audio drops its caption, so captioned audio goes as a document.
          const voice = NodePath.join(NodePath.dirname(storeDir), "note.mp3");
          NodeFS.writeFileSync(voice, "mp3");
          yield* talk.sendFile(DM, voice, "");
          yield* talk.sendFile(DM, voice, "Scient · the note");
          expect(delegate.requests.slice(2).map((r) => (r as { as?: string }).as)).toEqual([
            undefined,
            "document",
            "document",
            undefined,
            "document",
          ]);
          // An agent's file reaches the user's own number too.
          expect(yield* service.sendFile({ to: "+972 50-000-0001", path: photo })).toEqual({
            messageId: "F1",
            to: OWN_CHAT,
          });
          expect(delegate.requests[7]).toMatchObject({ kind: "file", to: OWN_CHAT });
          delegate.requests.splice(2);

          expect(yield* toolError(talk.sendChat(DM, "empty id", "OWN0", guard))).toBe(
            "send-uncertain",
          );
          expect(yield* toolError(talk.sendChat(DM, "ambiguous", "OWN0", guard))).toBe(
            "send-uncertain",
          );
          expect(yield* toolError(talk.sendChat(DM, "not sent", "OWN0", guard))).toBe(
            "not-connected",
          );

          // An unprefixed owner message counts until an unconfirmed send leaves the same text.
          expect(yield* talk.message(DM, "OWN1", true, true)).toMatchObject({ text: "lost words" });
          expect(
            yield* toolError(service.sendText({ to: "15555550111", text: "lost words" })),
          ).toBe("send-uncertain");
          expect(yield* talk.message(DM, "OWN1", true, true)).toBeUndefined();

          expect(yield* talk.chatInfo(PRIVATE_GROUP)).toEqual({
            name: "Old project",
            unavailable: true,
          });
          const sentFile = NodePath.join(NodePath.dirname(storeDir), "talk-sent.json");
          expect(JSON.parse(NodeFS.readFileSync(sentFile, "utf8"))).toEqual(["R1", "F1"]);
          const commands = fake.calls().map((call) => call.split("|")[1] ?? "");
          expect(commands.some((command) => command.includes("Scient ·"))).toBe(false);
          // An id that can't be saved leaves the text's fingerprint in its place.
          NodeFS.mkdirSync(`${sentFile}.tmp`);
          expect(yield* talk.sendChat(DM, "unsaved id", undefined, guard)).toBe("R1");
          yield* service.unlink;
          expect(NodeFS.existsSync(outbox)).toBe(false);
          // What may still arrive is known without the link and after a restart, but not its words.
          expect(yield* talk.sentHere(DM, "LOST", "lost words")).toBe(true);
          const saved = NodeFS.readFileSync(
            NodePath.join(NodePath.dirname(storeDir), "talk-unconfirmed.json"),
            "utf8",
          );
          expect(JSON.parse(saved)).toHaveLength(4);
          expect(saved).not.toContain("lost");
        }),
    ),
  );
});

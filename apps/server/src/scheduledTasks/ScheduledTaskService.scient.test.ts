import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import { SCHEDULED_TASK_CHANGED_ELSEWHERE } from "@t3tools/contracts/scient/scheduledTaskRevision";
import {
  type AccountId,
  AccountsError,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PreviewAutomationNoAvailableHostError } from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import type { AccountKeychain } from "../scient/accounts/AccountVault.ts";
import { ACCOUNTS_AWAIT_PERSON } from "../scient/accounts/awaitPerson.ts";
import {
  makeHarness,
  memoryStore,
  noKeychain,
  recordingKeychain,
  windowLeases,
  website,
} from "../scient/accounts/Accounts.testkit.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import {
  CHECK_FAILED,
  PINNED_WEBHOOK,
  ScheduledRunGate,
  scheduledRunGateLayer,
} from "../scient/accounts/taskPins.ts";
import { choiceMark } from "@t3tools/shared/scientAccountIdentity";
import { pinTask, saveTaskAs } from "../scient/accounts/pinTask.ts";
import { PINNED_ELSEWHERE, UNREADABLE_PIN } from "../scient/accounts/taskPinRules.ts";
import { taskResumeLayer } from "../scient/accounts/taskResume.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const projectId = ProjectId.make("project:test");

const scheduler = (
  gate: Layer.Layer<ScheduledRunGate>,
  sent: Ref.Ref<number>,
  onSend: Effect.Effect<void> = Effect.void,
  prompts: string[] = [],
) =>
  ScheduledTaskService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          sendToThread: ({ text }) =>
            Ref.update(sent, (count) => count + 1).pipe(
              Effect.andThen(Effect.sync(() => prompts.push(text))),
              Effect.andThen(onSend),
              Effect.as({} as never),
            ),
          getThreadShell: () =>
            Effect.succeed({ projectId, archivedAt: null, deletedAt: null } as never),
          // A scheduled occurrence first looks for an earlier one still queued.
          getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        gate,
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
  );

const hourly = {
  id: ScheduledTaskId.make("task:hours"),
  title: "Hours",
  prompt: "Read this week's hours",
  enabled: true,
  schedule: { type: "interval" as const, everyMs: 60 * 60_000 },
  projectId,
  threadId: ThreadId.make("thread:hours"),
  workspaceStrategy: { type: "root" as const },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
};

const taskPin = (accountId: AccountId, scheduledTaskId = hourly.id) => ({
  scheduledTaskId,
  accountId,
  profileId: BrowserProfileId.make("default"),
  environmentId: "env-here",
  username: "synthetic-user",
  projectId,
});

it.effect("a run its pinned sign-in blocks sends nothing and keeps the task's schedule", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const gate = Layer.succeed(ScheduledRunGate, {
      beforeRun: () => Effect.succeed("Course portal is signed out."),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(hourly);
      yield* service.runNow({ id: task.id });
      const after = (yield* service.list()).tasks.find((candidate) => candidate.id === task.id);
      assert.equal(yield* Ref.get(sent), 0);
      assert.equal(after?.lastRunStatus, "failed");
      assert.equal(after?.lastRunError, "Course portal is signed out.");
      // The next occurrence stays at its time: a blocked run is never retried in a loop.
      assert.isNotNull(after?.nextRunAt ?? null);
      assert.isTrue(Date.parse(after!.nextRunAt!) > Date.parse("2026-11-01T07:00:00.000Z"));
    }).pipe(Effect.provide(scheduler(gate, sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const signedInBroker = (identity = "synthetic-user") =>
  PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.succeed(
        (request.operation === "evaluate"
          ? {
              finalUrl: "https://example.com",
              title: "",
              passwordField: false,
              deniedText: false,
              signOutLink: true,
              identity,
            }
          : request.operation === "accountCookies"
            ? []
            : { tabId: "tab-fixture", tabs: [] }) as A,
      ),
  });

const realGate = (accounts: AccountsService["Service"], broker = signedInBroker()) =>
  scheduledRunGateLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(AccountsService, accounts),
        Layer.succeed(ServerEnvironment, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-here")),
        } as unknown as ServerEnvironment["Service"]),
        Layer.succeed(PreviewAutomationBroker, broker),
      ),
    ),
  );

/** Saves an allowed sign-in and pins `taskId` to it, the person there, in a store that then closes. */
const savedPin = (
  storage: ReturnType<typeof memoryStore>,
  keychain: AccountKeychain,
  taskId: ScheduledTaskId,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { leases } = yield* windowLeases(true);
      const { service } = yield* makeHarness({ storage, keychain, leases });
      const { accountId } = yield* service.save(website());
      // Signed in just now: the run's look is fresh.
      yield* service.recordCheck(accountId, { state: "signed-in" });
      yield* service.setControls({ target: { type: "account", accountId }, access: "allowed" });
      yield* service.updateTaskPin(taskId, () => taskPin(accountId, taskId));
      return accountId;
    }),
  );

it.effect(
  "a switched profile cannot run a task pinned to the previous login, even after a fresh look",
  () =>
    Effect.gen(function* () {
      const { service: accounts } = yield* makeHarness();
      const { accountId } = yield* accounts.save(website());
      yield* accounts.recordCheck(accountId, { state: "signed-in" });
      yield* accounts.updateTaskPin(hourly.id, () => ({
        scheduledTaskId: hourly.id,
        accountId,
        profileId: BrowserProfileId.make("default"),
        environmentId: "env-here",
        username: "synthetic-user",
        projectId,
      }));
      const gate = yield* Layer.build(realGate(accounts, signedInBroker("someone-else"))).pipe(
        Effect.map(Context.get(ScheduledRunGate)),
      );
      for (let i = 0; i < 2; i++) expect(yield* gate.beforeRun(hourly)).toContain("verify");
      expect((yield* accounts.taskPins)[0]?.waitingFor).toBe("identity");
      expect((yield* accounts.snapshot).needsYou).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect("a run that goes through settles the wait an earlier signed-out run left", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    yield* accounts.setControls({ target: { type: "account", accountId }, access: "allowed" });
    yield* accounts.recordCheck(accountId, { state: "signed-in" });
    yield* accounts.updateTaskPin(hourly.id, () => ({
      ...taskPin(accountId),
      waiting: "2026-11-01T06:00:00.000Z",
    }));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 1);
      // regression: the wait stayed, so the next sign-in ran the task a second time.
      assert.isUndefined((yield* accounts.taskPins)[0]?.waiting);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("the real gate refuses a run whose pinned sign-in was removed", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    yield* accounts.updateTaskPin(hourly.id, () => taskPin(accountId));
    // regression: removing the row hid its pin, so the task ran unpinned.
    yield* accounts.remove(accountId);
    const gate = realGate(accounts);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(hourly);
      yield* service.runNow({ id: task.id });
      const after = (yield* service.list()).tasks.find((candidate) => candidate.id === task.id);
      assert.equal(yield* Ref.get(sent), 0);
      assert.equal(after?.lastRunError, "Its sign-in was removed.");
    }).pipe(Effect.provide(scheduler(gate, sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a check that fails or dies stops the run with its reason, never lets it through", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    yield* real.updateTaskPin(hourly.id, () => taskPin(accountId));
    const broken = [
      Effect.fail(new AccountsError({ reason: "unavailable", message: "Store read failed." })),
      Effect.die(new Error("Snapshot defect.")),
    ];
    for (const snapshot of broken) {
      const sent = yield* Ref.make(0);
      const accounts = AccountsService.of({ ...real, snapshot });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(hourly);
        yield* service.runNow({ id: hourly.id });
        // regression: the gate answered "continue" on its own failure, and the run went out.
        assert.equal(yield* Ref.get(sent), 0);
        assert.equal(
          (yield* service.list()).tasks.find((task) => task.id === hourly.id)?.lastRunError,
          CHECK_FAILED,
        );
      }).pipe(
        Effect.provide(
          scheduler(realGate(accounts), sent).pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
      );
    }
    // It waits for a sign-in seen working, which replays it once, and says so once.
    expect((yield* real.taskPins)[0]).toMatchObject({
      waiting: "2026-11-01T07:00:00.000Z",
      waitingFor: "check",
    });
    expect((yield* real.snapshot).needsYou).toEqual([
      expect.objectContaining({
        needId: `scheduled-task:${hourly.id}`,
        action: "sign-in",
        accountId,
      }),
    ]);
  }).pipe(Effect.scoped),
);

it.effect("Accounts that can't be read let a run go: its sign-ins are refused at use", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    // The keychain refused, or the store couldn't be decrypted: no pin can be read at all.
    const unread = [
      Effect.fail(new AccountsError({ reason: "unavailable", message: "Keychain denied." })),
      Effect.die(new Error("Decrypt defect.")),
    ];
    for (const taskPinOf of unread) {
      const sent = yield* Ref.make(0);
      const accounts = AccountsService.of({ ...real, taskPinOf: () => taskPinOf });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(hourly);
        yield* service.runNow({ id: hourly.id });
        // regression: every task, pinned or not, stopped with CHECK_FAILED, Run now included.
        assert.equal(yield* Ref.get(sent), 1);
        assert.notEqual(
          (yield* service.list()).tasks.find((task) => task.id === hourly.id)?.lastRunError,
          CHECK_FAILED,
        );
      }).pipe(
        Effect.provide(
          scheduler(realGate(accounts), sent).pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
      );
    }
  }).pipe(Effect.scoped),
);

/** No browser host answers: every look before a run reaches nothing, as with the computer away. */
const awayBroker = PreviewAutomationBroker.of({
  connect: () => Effect.succeed(Stream.empty),
  focusHost: () => Effect.void,
  respond: () => Effect.void,
  invoke: (request) =>
    Effect.fail(
      new PreviewAutomationNoAvailableHostError({
        operation: request.operation,
        environmentId: EnvironmentId.make("env-here"),
        threadId: ThreadId.make("scient-accounts-renewal"),
      }),
    ),
});

const returningBrowser = () => {
  let available = false;
  const home = signedInBroker();
  return {
    broker: PreviewAutomationBroker.of({
      ...awayBroker,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        available ? home.invoke<A>(request) : awayBroker.invoke<A>(request),
    }),
    reconnect: () => {
      available = true;
    },
  };
};

it.effect("a run away from its site waits, then runs once when this computer reaches it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
    yield* real.recordCheck(accountId, { state: "signed-in" });
    yield* real.updateTaskPin(hourly.id, () => taskPin(accountId));
    const browser = returningBrowser();
    yield* TestClock.adjust("1 hour");
    const sent = yield* Ref.make(0);
    const ran = yield* Queue.unbounded<void>();
    const changed = yield* Queue.unbounded<AccountsSnapshot>();
    const accounts = AccountsService.of({ ...real, changes: Stream.fromQueue(changed) });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 0);
      expect((yield* real.taskPins)[0]).toMatchObject({
        last: "unreachable",
        waiting: "2026-11-01T08:00:00.000Z",
        waitingFor: "computer",
      });
      // One Needs you for the task, whose Sign in is the repair; no sign-in entry besides it.
      const taskNeed = { needId: `scheduled-task:${hourly.id}`, action: "sign-in", accountId };
      expect((yield* real.snapshot).needsYou).toEqual([
        expect.objectContaining({ ...taskNeed, name: hourly.title, threadId: hourly.threadId }),
      ]);
      yield* service.runNow({ id: hourly.id });
      expect((yield* real.snapshot).needsYou).toEqual([expect.objectContaining(taskNeed)]);
      yield* Layer.build(taskResumeLayer);
      browser.reconnect();
      yield* TestClock.adjust("1 minute");
      yield* real.recordCheck(accountId, { state: "signed-in" });
      yield* Queue.offer(changed, yield* real.snapshot);
      yield* Queue.take(ran);
      assert.equal(yield* Ref.get(sent), 1);
      // The run that answered the wait settled it: no later sign-in replays it again.
      const [pin] = yield* real.taskPins;
      expect(pin).toMatchObject({ last: "worked" });
      expect(pin?.waiting).toBeUndefined();
      expect(pin?.waitingFor).toBeUndefined();
      expect((yield* real.snapshot).needsYou ?? []).toEqual([]);
    }).pipe(
      Effect.provideService(AccountsService, accounts),
      Effect.provide(
        scheduler(realGate(accounts, browser.broker), sent, Queue.offer(ran, undefined)),
      ),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect("a replay that finds the site out of reach again keeps its wait and asks once", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
    yield* real.recordCheck(accountId, { state: "signed-in" });
    yield* real.updateTaskPin(hourly.id, () => taskPin(accountId));
    yield* TestClock.adjust("1 hour");
    const sent = yield* Ref.make(0);
    const counts = { looks: 0, writes: 0, replays: 0 };
    /** Each resume pass reads the pins first: a pass begun means the one before it ended. */
    const passes = yield* Queue.unbounded<void>();
    const replayed = yield* Queue.unbounded<void>();
    const changed = yield* Queue.unbounded<AccountsSnapshot>();
    const accounts = AccountsService.of({
      ...real,
      changes: Stream.fromQueue(changed),
      taskPins: real.taskPins.pipe(Effect.tap(() => Queue.offer(passes, undefined))),
      // Counts only writes that change the pin: each one publishes an Accounts change.
      updateTaskPin: (id, update, options) =>
        real.updateTaskPin(
          id,
          (current) => {
            const next = update(current);
            if (next !== current) counts.writes++;
            return next;
          },
          options,
        ),
    });
    const broker = PreviewAutomationBroker.of({
      ...awayBroker,
      invoke: (request) =>
        Effect.suspend(() => {
          counts.looks++;
          return awayBroker.invoke(request);
        }),
    });
    const taskNeed = { needId: `scheduled-task:${hourly.id}`, accountId };
    const stillWaiting = { waiting: "2026-11-01T08:00:00.000Z", waitingFor: "computer" };
    /** The resume as the server runs it, counting its replays, until the scope closes: a restart. */
    const resume = Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* Layer.build(
        taskResumeLayer.pipe(
          Layer.provide(
            Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
              ...service,
              replay: (id, whenPaused) =>
                service
                  .replay(id, whenPaused)
                  .pipe(
                    Effect.ensuring(
                      Effect.sync(() => counts.replays++).pipe(
                        Effect.andThen(Queue.offer(replayed, undefined)),
                      ),
                    ),
                  ),
            }),
          ),
        ),
      );
    });
    /** One change with Accounts as it is now, then one more, whose pass begun means it is done. */
    const settleOn = Effect.gen(function* () {
      yield* Queue.clear(passes);
      yield* Queue.offer(changed, yield* real.snapshot);
      yield* Queue.offer(changed, yield* real.snapshot);
      yield* Queue.take(passes);
      yield* Queue.take(passes);
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* service.runNow({ id: hourly.id });
      expect(counts.looks).toBeGreaterThan(0);
      const firstLook = counts.looks;
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* resume;
          // A look reached the site signed in; by the replay, that look is no longer fresh.
          yield* TestClock.adjust("1 minute");
          yield* real.recordCheck(accountId, { state: "signed-in" });
          yield* TestClock.adjust("40 minutes");
          const before = counts.writes;
          yield* Queue.offer(changed, yield* real.snapshot);
          yield* Queue.take(replayed);
          assert.equal(yield* Ref.get(sent), 0);
          assert.equal(counts.looks, firstLook * 2);
          // The sign-in is marked used; the gate, finding the same wait, writes nothing more.
          assert.equal(counts.writes, before + 1);
          // regression: the replay cleared the wait its gate had kept, so nothing resumed it again.
          expect((yield* real.taskPins)[0]).toMatchObject({ ...stillWaiting, last: "unreachable" });
          expect((yield* real.snapshot).needsYou).toEqual([expect.objectContaining(taskNeed)]);
          // regression: the gate's write woke the resume, which replayed on the same sign-in: a
          // run and a site visit on every Accounts change until the site answered.
          yield* settleOn;
          assert.equal(counts.replays, 1);
          assert.equal(counts.looks, firstLook * 2);
        }),
      );
      // A restart reads that sign-in as used: it replays nothing.
      yield* Effect.scoped(Effect.andThen(resume, settleOn));
      assert.equal(counts.replays, 1);
      assert.equal(counts.looks, firstLook * 2);
      // Dismissed, it stays dismissed while the same wait lasts.
      yield* real.clearNeedsYou(taskNeed.needId);
      const before = counts.writes;
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 0);
      expect((yield* real.taskPins)[0]).toMatchObject(stillWaiting);
      // A blocked run of the same wait changes nothing, so it publishes nothing.
      assert.equal(counts.writes, before);
      // regression: every blocked run of the same wait brought the entry back.
      expect((yield* real.snapshot).needsYou ?? []).toEqual([]);
    }).pipe(
      Effect.provideService(AccountsService, accounts),
      Effect.provide(scheduler(realGate(accounts, broker), sent)),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect("a signed-out wait asks once; a sign-in its replay found gone again asks anew", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
    yield* real.updateTaskPin(hourly.id, () => taskPin(accountId));
    // The person signed out of it here: every run is signed out without a visit.
    const accounts = AccountsService.of({
      ...real,
      snapshot: real.snapshot.pipe(
        Effect.map((snapshot) => ({
          ...snapshot,
          accounts: snapshot.accounts.map((row) => ({
            ...row,
            signIn: {
              state: "signed-out" as const,
              by: "action" as const,
              at: "2026-11-01T06:00:00.000Z",
            },
          })),
        })),
      ),
    });
    const sent = yield* Ref.make(0);
    const signInNeed = `sign-in:${accountId}`;
    const needs = real.snapshot.pipe(
      Effect.map((snapshot) => (snapshot.needsYou ?? []).map((need) => need.needId)),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 0);
      expect(yield* needs).toEqual([signInNeed]);
      yield* real.clearNeedsYou(signInNeed);
      yield* TestClock.adjust("1 hour");
      yield* service.runNow({ id: hourly.id });
      // regression: every blocked run of a sign-in wait brought a dismissed entry back.
      expect(yield* needs).toEqual([]);
      expect((yield* real.taskPins)[0]).toMatchObject({
        waiting: "2026-11-01T07:00:00.000Z",
        waitingFor: "sign-in",
      });
      // A sign-in answered the wait and its replay found the row signed out again: a new wait.
      yield* real.updateTaskPin(hourly.id, (current) =>
        current === undefined ? current : { ...current, replayedFor: "2026-11-01T07:30:00.000Z" },
      );
      yield* service.runNow({ id: hourly.id });
      expect(yield* needs).toEqual([signInNeed]);
      const [pin] = yield* real.taskPins;
      expect(pin).toMatchObject({
        waiting: "2026-11-01T08:00:00.000Z",
        waitingFor: "sign-in",
      });
      expect(pin?.replayedFor).toBeUndefined();
      // Once: dismissed, the new wait's later runs leave it dismissed.
      yield* real.clearNeedsYou(signInNeed);
      yield* service.runNow({ id: hourly.id });
      expect(yield* needs).toEqual([]);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect(
  "a replay refused while a run is in its gate runs once that run ends, asking nothing",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const { service: real } = yield* makeHarness();
      const { accountId } = yield* real.save(website());
      yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
      yield* real.recordCheck(accountId, { state: "signed-out" });
      yield* real.updateTaskPin(hourly.id, () => ({
        ...taskPin(accountId),
        last: "signed-out",
        waiting: "2026-11-01T07:00:00.000Z",
        waitingFor: "sign-in",
      }));
      yield* TestClock.adjust("10 minutes");
      /** Accounts as a run that read them before the sign-in saw them: signed out, no visit. */
      const before = yield* real.snapshot.pipe(
        Effect.map((snapshot) => ({
          ...snapshot,
          accounts: snapshot.accounts.map((row) => ({
            ...row,
            signIn: {
              state: "signed-out" as const,
              by: "action" as const,
              at: "2026-11-01T06:00:00.000Z",
            },
          })),
        })),
      );
      let hold:
        | { readonly entered: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
        | undefined;
      const signInAsks = { count: 0 };
      const passes = yield* Queue.unbounded<void>();
      const changed = yield* Queue.unbounded<AccountsSnapshot>();
      const accounts = AccountsService.of({
        ...real,
        changes: Stream.fromQueue(changed),
        taskPins: real.taskPins.pipe(Effect.tap(() => Queue.offer(passes, undefined))),
        snapshot: Effect.suspend(() => {
          const held = hold;
          if (held === undefined) return real.snapshot;
          hold = undefined;
          return Deferred.succeed(held.entered, undefined).pipe(
            Effect.andThen(Deferred.await(held.release)),
            Effect.as(before),
          );
        }),
        setNeedsYou: (need) =>
          Effect.suspend(() => {
            if (need.needId === `sign-in:${accountId}`) signInAsks.count++;
            return real.setNeedsYou(need);
          }),
      });
      const sent = yield* Ref.make(0);
      const delivered = yield* Queue.unbounded<void>();
      const outcomes: string[] = [];
      /** Runs when the scheduler refuses the replay, before the resume sees the refusal. */
      let onBusy: Effect.Effect<void> = Effect.void;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(hourly);
        yield* Layer.build(
          taskResumeLayer.pipe(
            Layer.provide(
              Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
                ...service,
                replay: (id, whenPaused) =>
                  service.replay(id, whenPaused).pipe(
                    Effect.tap((outcome) =>
                      Effect.suspend(() => {
                        outcomes.push(outcome);
                        if (outcome !== "busy") return Effect.void;
                        const then = onBusy;
                        onBusy = Effect.void;
                        return then;
                      }),
                    ),
                  ),
              }),
            ),
          ),
        );
        // The resume's first pass, on the scheduler's list, finds nothing to replay.
        yield* Queue.take(passes);
        yield* Queue.offer(changed, before);
        yield* Queue.take(passes);
        // A run starts and is held in its gate, reading Accounts from before the sign-in.
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        hold = { entered, release };
        const running = yield* Effect.forkChild(service.runNow({ id: hourly.id }));
        yield* Deferred.await(entered);
        // The person signs in; the resume claims it and the scheduler refuses the run as running.
        // While the claim stands, the held run decides "signed out" from what it read, and ends.
        onBusy = Deferred.succeed(release, undefined).pipe(
          Effect.andThen(Fiber.join(running)),
          Effect.andThen(real.taskPins),
          Effect.map((pins) => void outcomes.push(`held run: ${pins[0]?.last}`)),
          Effect.orDie,
        );
        yield* real.recordCheck(accountId, { state: "signed-in" });
        yield* Queue.offer(changed, yield* real.snapshot);
        // regression: that run took the claimed sign-in for an answer, started a new wait and
        // asked the person to sign in again; the replay never happened.
        yield* Queue.take(delivered);
        assert.equal(yield* Ref.get(sent), 1);
        // The run's own reschedule is a scheduler change too, which may find it still holding the
        // task: a refusal more, then the replay.
        expect(outcomes.slice(0, 2)).toEqual(["busy", "held run: signed-out"]);
        expect(outcomes.at(-1)).toBe("ran");
        expect(outcomes.filter((outcome) => outcome === "ran")).toHaveLength(1);
        expect((yield* real.taskPins)[0]?.waiting).toBeUndefined();
        assert.equal(signInAsks.count, 0);
        // Settled: later changes replay nothing.
        yield* Queue.clear(passes);
        yield* Queue.offer(changed, yield* real.snapshot);
        yield* Queue.offer(changed, yield* real.snapshot);
        yield* Queue.take(passes);
        yield* Queue.take(passes);
        assert.equal(yield* Ref.get(sent), 1);
        expect(outcomes.filter((outcome) => outcome === "ran")).toHaveLength(1);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(scheduler(realGate(accounts), sent, Queue.offer(delivered, undefined))),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect.each(["listed", "in its gate"] as const)(
  "a replay paused once %s sends nothing; turned back on, it replays once",
  (pauseAt) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const { service: real } = yield* makeHarness();
      const { accountId } = yield* real.save(website());
      yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
      yield* real.recordCheck(accountId, { state: "signed-in" });
      yield* real.updateTaskPin(hourly.id, () => taskPin(accountId));
      const browser = returningBrowser();
      yield* TestClock.adjust("1 hour");
      const waiting = { waiting: "2026-11-01T08:00:00.000Z", waitingFor: "computer" };
      /** The person's Pause, made once where this case puts it. */
      let pause: Effect.Effect<void> | undefined;
      const pausedHere = Effect.suspend(() => {
        const then = pause;
        pause = undefined;
        return then ?? Effect.void;
      });
      const passes = yield* Queue.unbounded<void>();
      const changed = yield* Queue.unbounded<AccountsSnapshot>();
      const accounts = AccountsService.of({
        ...real,
        changes: Stream.fromQueue(changed),
        taskPins: real.taskPins.pipe(Effect.tap(() => Queue.offer(passes, undefined))),
        // The gate's read of Accounts, after the replay found the task on.
        snapshot:
          pauseAt === "in its gate" ? Effect.andThen(pausedHere, real.snapshot) : real.snapshot,
      });
      const sent = yield* Ref.make(0);
      const delivered = yield* Queue.unbounded<void>();
      const outcomes = yield* Queue.unbounded<string>();
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(hourly);
        yield* service.runNow({ id: hourly.id });
        expect((yield* real.taskPins)[0]).toMatchObject(waiting);
        yield* Layer.build(
          taskResumeLayer.pipe(
            Layer.provide(
              Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
                ...service,
                // The resume's snapshot of the tasks, which still shows this one on.
                list: () =>
                  service
                    .list()
                    .pipe(Effect.tap(() => (pauseAt === "listed" ? pausedHere : Effect.void))),
                replay: (id, whenPaused) =>
                  service
                    .replay(id, whenPaused)
                    .pipe(Effect.tap((outcome) => Queue.offer(outcomes, outcome))),
              }),
            ),
          ),
        );
        // The resume's first pass, on the scheduler's list, finds nothing to replay.
        yield* Queue.take(passes);
        browser.reconnect();
        yield* TestClock.adjust("1 minute");
        yield* real.recordCheck(accountId, { state: "signed-in" });
        pause = service
          .setEnabled({ id: hourly.id, enabled: false })
          .pipe(Effect.asVoid, Effect.orDie);
        yield* Queue.offer(changed, yield* real.snapshot);
        expect(yield* Queue.take(outcomes)).toBe("paused");
        // regression: the replay ran as a Run now, which runs a paused task: the prompt went out.
        assert.equal(yield* Ref.get(sent), 0);
        // The wait and its sign-in are back as they were, the claim undone. Paused before its
        // gate, the gate never ran: it records no verdict and looks at no site for a paused task.
        const [pin] = yield* real.taskPins;
        expect(pin).toMatchObject({
          ...waiting,
          last: pauseAt === "listed" ? "unreachable" : "worked",
        });
        expect(pin?.replayedFor).toBeUndefined();
        yield* service.setEnabled({ id: hourly.id, enabled: true });
        yield* Queue.take(delivered);
        expect(yield* Queue.take(outcomes)).toBe("ran");
        expect((yield* real.taskPins)[0]?.waiting).toBeUndefined();
        // Settled: later changes replay nothing.
        yield* Queue.clear(passes);
        yield* Queue.offer(changed, yield* real.snapshot);
        yield* Queue.offer(changed, yield* real.snapshot);
        yield* Queue.take(passes);
        yield* Queue.take(passes);
        assert.equal(yield* Ref.get(sent), 1);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(
          scheduler(realGate(accounts, browser.broker), sent, Queue.offer(delivered, undefined)),
        ),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect(
  "a scheduled run paused in its gate sends nothing and keeps its wait for when it's back on",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const { service: real } = yield* makeHarness();
      const { accountId } = yield* real.save(website());
      yield* real.setControls({ target: { type: "account", accountId }, access: "allowed" });
      // Seen working just now, after the wait began: the run goes through without a look.
      yield* real.recordCheck(accountId, { state: "signed-in" });
      const waiting = { waiting: "2026-11-01T06:30:00.000Z", waitingFor: "computer" } as const;
      yield* real.updateTaskPin(hourly.id, () => ({
        ...taskPin(accountId),
        ...waiting,
      }));
      /** The person's Pause, made once, as the gate reads Accounts. */
      let pause: Effect.Effect<void> | undefined;
      const accounts = AccountsService.of({
        ...real,
        changes: Stream.never,
        snapshot: Effect.suspend(() => {
          const then = pause;
          pause = undefined;
          return then ?? Effect.void;
        }).pipe(Effect.andThen(real.snapshot)),
      });
      const sent = yield* Ref.make(0);
      const delivered = yield* Queue.unbounded<void>();
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert({ ...hourly, schedule: { type: "interval", everyMs: 60_000 } });
        pause = service
          .setEnabled({ id: hourly.id, enabled: false })
          .pipe(Effect.asVoid, Effect.orDie);
        yield* TestClock.adjust("61 seconds");
        assert.isUndefined(pause);
        // regression: the gate let it through, so it started anyway and the prompt went out.
        assert.equal(yield* Ref.get(sent), 0);
        const paused = (yield* service.list()).tasks.find((task) => task.id === hourly.id);
        assert.isFalse(paused?.enabled);
        assert.notEqual(paused?.lastRunStatus, "running");
        // The wait the gate settled for the run that didn't start is back.
        expect((yield* real.taskPins)[0]).toMatchObject({ ...waiting, last: "worked" });
        yield* Layer.build(
          taskResumeLayer.pipe(
            Layer.provide(Layer.succeed(ScheduledTaskService.ScheduledTaskService, service)),
          ),
        );
        // Turned back on, it runs at once on the sign-in seen meanwhile, then keeps its schedule.
        yield* service.setEnabled({ id: hourly.id, enabled: true });
        yield* Queue.take(delivered);
        assert.equal(yield* Ref.get(sent), 1);
        expect((yield* real.taskPins)[0]?.waiting).toBeUndefined();
        // The scheduler's next five-second poll after the minute.
        yield* TestClock.adjust("65 seconds");
        yield* Queue.take(delivered);
        assert.equal(yield* Ref.get(sent), 2);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(scheduler(realGate(accounts), sent, Queue.offer(delivered, undefined))),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect("a deleted task's pin and its Needs you go on the next resume pass", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    const gone = ScheduledTaskId.make("task:gone");
    yield* real.updateTaskPin(gone, () => ({
      ...taskPin(accountId, gone),
      waiting: "2026-11-01T06:00:00.000Z",
      waitingFor: "computer",
    }));
    yield* real.setNeedsYou({
      needId: `scheduled-task:${gone}`,
      name: "Gone",
      detail: "Waiting to reach its site",
      action: "sign-in",
      accountId,
    });
    const sent = yield* Ref.make(0);
    const wrote = yield* Queue.unbounded<void>();
    const changed = yield* Queue.unbounded<AccountsSnapshot>();
    const accounts = AccountsService.of({
      ...real,
      changes: Stream.fromQueue(changed),
      updateTaskPin: (id, update) =>
        real.updateTaskPin(id, update).pipe(Effect.andThen(Queue.offer(wrote, undefined))),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* Layer.build(taskResumeLayer);
      // Any change, the row not even seen signed in: the pass still drops what has no task.
      yield* Queue.offer(changed, yield* real.snapshot);
      yield* Queue.take(wrote);
      // regression: only a pin ready to replay was dropped, so a deleted task's entry stayed.
      expect(yield* real.taskPins).toEqual([]);
      expect((yield* real.snapshot).needsYou ?? []).toEqual([]);
    }).pipe(
      Effect.provideService(AccountsService, accounts),
      Effect.provide(scheduler(realGate(accounts), sent)),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect("a run refused as someone else leaves no wait, so no sign-in replays it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    yield* accounts.setControls({ target: { type: "account", accountId }, access: "allowed" });
    yield* accounts.recordCheck(accountId, { state: "signed-in" });
    // It waited for a sign-in; the row now signs in as another person.
    yield* accounts.updateTaskPin(hourly.id, () => ({
      ...taskPin(accountId),
      username: "someone-else",
      waiting: "2026-11-01T06:00:00.000Z",
      waitingFor: "sign-in",
    }));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 0);
      const [pin] = yield* accounts.taskPins;
      expect(pin).toMatchObject({ last: "not-allowed" });
      expect(pin?.waiting).toBeUndefined();
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a scheduled run nobody is there for never opens Accounts with a dialog; it waits", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const storage = memoryStore();
    // Scient may run with no window here: an open nobody can answer would ask the person.
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    // Nothing saved yet: no pin to keep, so the run goes ahead, and no vault is made for it.
    const sentFresh = yield* Ref.make(0);
    const { service: fresh } = yield* makeHarness({ storage, keychain });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* TestClock.adjust("1 hour");
      yield* TestClock.adjust("6 seconds");
      assert.equal(yield* Ref.get(sentFresh), 1);
      expect(reads).toEqual([]);
      expect(storage.blobs.size).toBe(0);
    }).pipe(
      Effect.provide(
        scheduler(realGate(fresh), sentFresh).pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
        ),
      ),
    );

    const accountId = yield* savedPin(storage, keychain, hourly.id);
    // A cold start whose keychain would ask: the occurrence stays due, and nothing is sent.
    reads.length = 0;
    const { leases, atWindow } = yield* windowLeases();
    const { service: accounts } = yield* makeHarness({ storage, keychain, leases });
    const sent = yield* Ref.make(0);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task: waiting } = yield* service.upsert(hourly);
      yield* TestClock.adjust("1 hour");
      yield* TestClock.adjust("6 seconds");
      assert.equal(yield* Ref.get(sent), 0);
      expect(reads).toEqual([]);
      const after = (yield* service.list()).tasks.find((task) => task.id === hourly.id);
      expect(after?.nextRunAt).toBe(waiting.nextRunAt);
      expect(after?.lastRunStatus).toBe(waiting.lastRunStatus);
      // The person's first use, at a window, opens Accounts; the waiting occurrence then runs,
      // under its pin.
      yield* atWindow(true);
      yield* accounts.recordCheck(accountId, { state: "signed-in" });
      expect(reads).toHaveLength(1);
      yield* TestClock.adjust("6 seconds");
      assert.equal(yield* Ref.get(sent), 1);
      expect(reads).toHaveLength(1);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a webhook delivery on a cold start runs without opening Accounts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    yield* savedPin(storage, keychain, ScheduledTaskId.make("task:other"));
    // A cold start whose keychain would ask. A webhook task can never be pinned.
    reads.length = 0;
    const { service: accounts } = yield* makeHarness({ storage, keychain });
    const launched = yield* Deferred.make<void>();
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest(),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Deferred.succeed(launched, undefined).pipe(
                Effect.as({ threadId: "thread:hook", resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          realGate(accounts),
          NodeCrypto.layer,
          NodeCrypto.layerDigest,
          NodeCrypto.layerMac,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      // A new id: no pin can name it, so creating the task reads nothing from Accounts.
      const { task } = yield* service.upsert({
        ...hourly,
        id: undefined,
        threadId: undefined,
        schedule: { type: "webhook" },
      });
      const body = new TextEncoder().encode("{}");
      const accepted = yield* service.triggerWebhook({
        hookId: task.id,
        token: task.webhook?.path.split("/").at(-1) ?? "",
        method: "POST",
        path: `/api/hooks/${task.id}`,
        query: "",
        headers: { "content-type": "application/json" },
        body,
        bodyText: "{}",
      });
      assert.equal(accepted._tag, "accepted");
      yield* TestClock.adjust("6 seconds");
      yield* Deferred.await(launched);
      // regression: the delivery read the task's pin, which opened Accounts with a dialog.
      expect(reads).toEqual([]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a fixed-time occurrence waiting for Accounts runs once opened, however long it waited",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const storage = memoryStore();
      const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
      const daily = {
        ...hourly,
        id: ScheduledTaskId.make("task:daily"),
        schedule: { type: "fixed_time" as const, timeOfDay: "09:00" },
      };
      const accountId = yield* savedPin(storage, keychain, daily.id);
      reads.length = 0;
      const { leases, atWindow } = yield* windowLeases();
      const { service: accounts } = yield* makeHarness({ storage, keychain, leases });
      const sent = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(daily);
        yield* TestClock.setTime(Date.parse(task.nextRunAt!));
        // Well past the fixed-time grace, the scheduler up all along: the occurrence still waits.
        yield* TestClock.adjust("15 minutes");
        // Renamed meanwhile: the occurrence is the same one, and still waits.
        yield* service.upsert({ ...daily, title: "Daily hours" });
        yield* TestClock.adjust("6 seconds");
        assert.equal(yield* Ref.get(sent), 0);
        const waiting = (yield* service.list()).tasks.find(({ id }) => id === daily.id);
        expect(waiting?.nextRunAt).toBe(task.nextRunAt);
        expect(waiting?.lastRunError).toBeNull();
        // regression: the occurrence was dropped as missed while it waited for the person.
        yield* atWindow(true);
        yield* accounts.recordCheck(accountId, { state: "signed-in" });
        yield* TestClock.adjust("6 seconds");
        assert.equal(yield* Ref.get(sent), 1);
        expect(reads).toHaveLength(1);
      }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a Run now opens Accounts only with someone at a window to answer its dialog", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    yield* savedPin(storage, keychain, hourly.id);
    reads.length = 0;
    const { leases, atWindow } = yield* windowLeases();
    const { service: accounts } = yield* makeHarness({ storage, keychain, leases });
    const sent = yield* Ref.make(0);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      // An agent's Run now, say, with nobody at any window.
      const refused = yield* service.runNow({ id: hourly.id }).pipe(Effect.flip);
      // regression: Run now read the keychain whoever asked, with nobody there to answer.
      expect(refused.message).toBe(ACCOUNTS_AWAIT_PERSON);
      expect(reads).toEqual([]);
      assert.equal(yield* Ref.get(sent), 0);
      // Someone at a window: it opens Accounts, and runs under its pin.
      yield* atWindow(true);
      yield* service.runNow({ id: hourly.id });
      expect(reads).toHaveLength(1);
      assert.equal(yield* Ref.get(sent), 1);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a webhook save that would read a pin waits while nobody can answer Accounts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    yield* savedPin(storage, keychain, hourly.id);
    reads.length = 0;
    const { leases, atWindow } = yield* windowLeases();
    const { service: accounts } = yield* makeHarness({ storage, keychain, leases });
    const sent = yield* Ref.make(0);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      // An agent's schedule_task with a clientRequestId: the id it derives may carry a pin.
      const keyed = {
        ...hourly,
        id: undefined,
        commandId: CommandId.make("request:hook"),
        schedule: { type: "webhook" as const },
      };
      const waiting = yield* service.upsert(keyed).pipe(Effect.flip);
      // regression: the save read the keychain to look for the pin, with nobody there to answer.
      expect(waiting.message).toBe(ACCOUNTS_AWAIT_PERSON);
      expect(reads).toEqual([]);
      expect((yield* service.list()).tasks).toEqual([]);
      // Someone at a window: the pin is read; a retained one still refuses its id.
      yield* atWindow(true);
      const { task } = yield* service.upsert(keyed);
      expect(task.schedule.type).toBe("webhook");
      expect(reads).toHaveLength(1);
      const pinned = yield* service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.flip);
      assert.equal(pinned.message, PINNED_WEBHOOK);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "pins saved in an older shape never stop Accounts loading, and keep their task blocked",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const storage = memoryStore();
      const first = yield* makeHarness({ storage });
      const { accountId } = yield* first.service.save(website());
      yield* first.service.updateTaskPin(hourly.id, () => taskPin(accountId));
      // The shapes an earlier build wrote: no username, and `waiting: true`.
      const sealed = storage.blobs.get("accounts-state")!;
      const text = new TextDecoder().decode(
        Redacted.value(yield* first.vault.decrypt("accounts-state", sealed)),
      );
      const stored = JSON.parse(text) as { taskPins: Array<Record<string, unknown>> };
      const [pin] = stored.taskPins;
      const { username: _username, ...noUsername } = pin!;
      stored.taskPins = [noUsername, { ...pin, scheduledTaskId: "task:other", waiting: true }];
      storage.blobs.set(
        "accounts-state",
        yield* first.vault.encrypt(
          "accounts-state",
          Redacted.make(new TextEncoder().encode(JSON.stringify(stored))),
        ),
      );
      // regression: either shape made the whole Accounts state unreadable.
      const { service: accounts } = yield* makeHarness({ storage });
      expect((yield* accounts.snapshot).accounts).toHaveLength(1);
      expect(yield* accounts.unreadableTaskPins).toEqual([hourly.id, "task:other"]);
      expect(
        (yield* accounts.activity({ target: { type: "account", accountId }, limit: 10 })).map(
          (entry) => entry.detail,
        ),
      ).toContain(`Scheduled task ${hourly.id}: its pin couldn't be read. Pin it again.`);
      const sent = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(hourly);
        yield* service.runNow({ id: hourly.id });
        assert.equal(yield* Ref.get(sent), 0);
        assert.equal(
          (yield* service.list()).tasks.find((task) => task.id === hourly.id)?.lastRunError,
          "This scheduled task's pin couldn't be read. Pin it again.",
        );
      }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
      // A cold start: the gate is the first to ask, before anything loaded the saved state.
      const { service: cold } = yield* makeHarness({ storage });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert({ ...hourly, id: ScheduledTaskId.make("task:other") });
        yield* service.runNow({ id: ScheduledTaskId.make("task:other") });
        // regression: the gate read the pins before they loaded, and let the run go.
        assert.equal(yield* Ref.get(sent), 0);
      }).pipe(Effect.provide(scheduler(realGate(cold), sent)));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a pin list that isn't one keeps every unpinned task blocked until it is pinned", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const storage = memoryStore();
    const accountId = yield* savedPin(storage, noKeychain, hourly.id);
    const name = "accounts-state";
    const stored = yield* Effect.scoped(
      Effect.gen(function* () {
        const { vault } = yield* makeHarness({ storage });
        const text = Redacted.value(yield* vault.decrypt(name, storage.blobs.get(name)!));
        return JSON.parse(new TextDecoder().decode(text)) as { taskPins: Array<unknown> };
      }),
    );
    const [pin] = stored.taskPins;
    /** Reopens Accounts with the pins stored as `taskPins`. */
    const reopened = (taskPins: unknown) =>
      Effect.gen(function* () {
        const { vault } = yield* makeHarness({ storage });
        const json = JSON.stringify({ ...stored, taskPins });
        storage.blobs.set(
          name,
          yield* vault.encrypt(name, Redacted.make(new TextEncoder().encode(json))),
        );
        return (yield* makeHarness({ storage })).service;
      });
    // regression: a bare pin read as a list's one pin.
    expect(yield* (yield* reopened(pin)).taskPinOf(hourly.id)).toBe("unreadable");

    const accounts = yield* reopened({ hours: pin });
    const sent = yield* Ref.make(0);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      // regression: the task ran, and could become a webhook task.
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 0);
      assert.equal(
        (yield* service.list()).tasks.find((task) => task.id === hourly.id)?.lastRunError,
        UNREADABLE_PIN,
      );
      const turned = yield* service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.flip);
      assert.equal(turned.message, PINNED_WEBHOOK);
      const run = { projectId, unattended: true, scheduledTaskId: hourly.id };
      expect(
        (yield* accounts.authorizeUse(run, { type: "account", accountId }).pipe(Effect.flip))
          .message,
      ).toBe(UNREADABLE_PIN);
      // Pinned again, its own pin governs it.
      yield* accounts.updateTaskPin(hourly.id, () => pin as never);
      yield* accounts.recordCheck(accountId, { state: "signed-in" });
      yield* service.runNow({ id: hourly.id });
      assert.equal(yield* Ref.get(sent), 1);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a verdict reached on one pin is never written onto the pin that replaced it", () =>
  Effect.gen(function* () {
    const { service: real } = yield* makeHarness();
    const { accountId } = yield* real.save(website());
    const pinned = taskPin(accountId);
    // Pinned to a sign-in on another computer: the gate refuses it.
    yield* real.updateTaskPin(hourly.id, () => ({ ...pinned, environmentId: "env-elsewhere" }));
    let repinned = false;
    // While the gate decides, the task is pinned again, here.
    const accounts = AccountsService.of({
      ...real,
      snapshot: real.snapshot.pipe(
        Effect.tap(() =>
          repinned
            ? Effect.void
            : Effect.suspend(() => {
                repinned = true;
                return real.updateTaskPin(hourly.id, () => pinned);
              }),
        ),
      ),
    });
    const gate = yield* Layer.build(realGate(accounts)).pipe(
      Effect.map((context) => Context.get(context, ScheduledRunGate)),
    );
    expect(
      yield* gate.beforeRun({ id: hourly.id, projectId, threadId: null, title: hourly.title }),
    ).toContain("changed during");
    // regression: the replacement took the old pin's "not allowed" as its own last run.
    const [pin] = yield* real.taskPins;
    expect(pin).toMatchObject({ environmentId: "env-here" });
    expect(pin?.last).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("a pinned task can't be turned into a webhook task", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    yield* accounts.updateTaskPin(hourly.id, () => taskPin(accountId));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      const turned = yield* service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.flip);
      // regression: the edit went through, and a delivery the pin blocked could never be replayed.
      assert.equal(turned.message, PINNED_WEBHOOK);
      const kept = (yield* service.list()).tasks.find((task) => task.id === hourly.id);
      assert.equal(kept?.schedule.type, "interval");
      // Deleted, the task leaves its pin in Accounts: a new webhook task under its id would get it.
      yield* service.delete({ id: hourly.id });
      const recreated = yield* service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.flip);
      // regression: the new webhook task took the deleted task's pin.
      assert.equal(recreated.message, PINNED_WEBHOOK);
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a trigger edit waits for a pin of the same task, then sees it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      // A pin under way: it has read the trigger (not a webhook) and is about to write.
      const holding = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const pinning = yield* accounts
        .withTaskEdit(
          hourly.id,
          Effect.gen(function* () {
            yield* Deferred.succeed(holding, undefined);
            yield* Deferred.await(release);
            yield* accounts.updateTaskPin(hourly.id, () => taskPin(accountId));
          }),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(holding);
      const edit = yield* service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(pinning);
      const result = yield* Fiber.join(edit);
      // regression: the edit read "not pinned" while the pin was being written, and both landed.
      assert.isTrue(result._tag === "Failure");
      const kept = (yield* service.list()).tasks.find((task) => task.id === hourly.id);
      assert.equal(kept?.schedule.type, "interval");
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a task and the account it runs as are saved together or not at all", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const saved = Effect.fnUntraced(function* (profileId: string) {
      const details = { ...website().details, profileId: BrowserProfileId.make(profileId) };
      const { accountId } = yield* accounts.save({ ...website(), details } as ReturnType<
        typeof website
      >);
      return (yield* accounts.snapshot).accounts.find((row) => row.accountId === accountId)!;
    });
    const [one, two] = [yield* saved("one"), yield* saved("two")];
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const markOf = (taskId: string) =>
        Effect.map(
          accounts.snapshot,
          ({ taskPins }) =>
            taskPins?.find(({ scheduledTaskId }) => scheduledTaskId === taskId)?.mark ?? null,
        );
      const save = Effect.fnUntraced(function* (
        account: typeof one | undefined,
        task: Parameters<typeof service.upsert>[0] = hourly,
        was?: string | null,
        { only = false, as = account && choiceMark(account) }: { only?: boolean; as?: string } = {},
      ) {
        return yield* saveTaskAs({
          task,
          account,
          environmentId: EnvironmentId.make("env-here"),
          only,
          as,
          was: was === undefined ? yield* markOf(task.id ?? "") : was,
        });
      });
      const now = Effect.gen(function* () {
        const task = (yield* service.list()).tasks.find(({ id }) => id === hourly.id)!;
        return { task, pin: (yield* accounts.taskPins)[0] };
      });
      const { task: made } = yield* service.upsert(hourly);
      yield* TestClock.adjust("50 minutes");
      yield* save(one);
      const first = yield* now;
      expect(first.pin).toMatchObject({ accountId: one.accountId, projectId });
      // Only its account changed: its next run stays where it was.
      expect(first.task).toMatchObject({ enabled: true, nextRunAt: made.nextRunAt });

      // Over settings that changed meanwhile, neither the task nor its account changes.
      const other = ProjectId.make("project:other");
      yield* service.upsert({ ...hourly, prompt: "Changed elsewhere" });
      const stale = { ...hourly, projectId: other, expectedRevision: first.task.revision! };
      for (const refused of [
        save(two, stale),
        save(undefined, stale),
        save(undefined, { ...stale, schedule: { type: "webhook" } }),
        // Nor over an account chosen meanwhile.
        save(two, { ...hourly, prompt: "Changed elsewhere" }, null),
        // Nor with a sign-in that is someone else by now.
        save(two, { ...hourly, prompt: "Changed elsewhere" }, undefined, { as: "someone else" }),
        // Nor in another profile than it was in.
        save(two, { ...hourly, prompt: "Changed elsewhere" }, undefined, {
          as: choiceMark({
            ...two,
            details: { ...two.details, profileId: "work" } as typeof two.details,
          }),
        }),
      ])
        expect(yield* refused.pipe(Effect.flip)).toMatchObject({
          reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
        });
      expect(yield* now).toMatchObject({
        task: { prompt: "Changed elsewhere", projectId },
        pin: first.pin,
      });

      // Another way to run as the same sign-in: a run waiting for it goes on waiting.
      const waiting = { waiting: "2026-11-01T07:10:00.000Z", waitingFor: "computer" as const };
      const only = { ...hourly, prompt: "Changed elsewhere" };
      yield* accounts.updateTaskPin(hourly.id, (pin) => ({ ...pin!, ...waiting }));
      yield* save(one, only, undefined, { only: true });
      const locked = (yield* now).pin;
      expect(locked).toMatchObject({ accountId: one.accountId, ...waiting });
      expect(locked?.anyWay).toBeUndefined();
      const toggle = Effect.suspend(() =>
        Effect.flatMap(markOf(hourly.id), (was) =>
          pinTask({
            scheduledTaskId: hourly.id,
            account: one,
            environmentId: EnvironmentId.make("env-here"),
            only: false,
            was,
          }),
        ),
      );
      yield* toggle;
      expect((yield* now).pin).toEqual({ ...locked, anyWay: true });
      // Its sign-in someone else's by now, only the person choosing it again gives it to them.
      const stale2 = { ...(yield* now).pin!, username: "noa" };
      yield* accounts.updateTaskPin(hourly.id, () => stale2);
      expect((yield* toggle.pipe(Effect.flip)).message).toContain("changed since");
      // Shown as nobody's until then, never as whoever the row is now.
      expect((yield* accounts.snapshot).taskPins?.[0]?.accountId).toBeUndefined();
      yield* saveTaskAs({
        task: only,
        account: one,
        environmentId: EnvironmentId.make("env-here"),
        only: false,
        was: yield* markOf(hourly.id),
      });
      expect((yield* now).pin).toEqual(stale2);

      // Moved without its account, it runs as nobody until the person says who again.
      yield* service.upsert({ ...hourly, projectId: other });
      yield* service.runNow({ id: hourly.id });
      expect((yield* now).task.lastRunError).toBe(PINNED_ELSEWHERE);
      const scope = { projectId: other, unattended: true, scheduledTaskId: hourly.id };
      const target = { type: "account" as const, accountId: two.accountId };
      expect((yield* accounts.authorizeUse(scope, target).pipe(Effect.flip)).message).toBe(
        PINNED_ELSEWHERE,
      );
      expect(yield* Ref.get(sent)).toBe(0);
      yield* save(two, { ...hourly, projectId: other, threadId: null });
      expect((yield* now).pin).toMatchObject({ accountId: two.accountId, projectId: other });

      // A webhook task has none, and a task just made gets its own.
      yield* save(undefined, { ...hourly, schedule: { type: "webhook" } });
      expect(yield* now).toMatchObject({ task: { schedule: { type: "webhook" } }, pin: undefined });
      const { id: _id, threadId: _thread, ...fresh } = hourly;
      const { task: next } = yield* save(one, fresh);
      expect((yield* accounts.taskPins)[0]?.scheduledTaskId).toBe(next.id);

      // Undo of an unpin gives it back to who it was, not to who the sign-in is by then.
      const mark = (yield* markOf(next.id))!;
      const undo = (undo: string) =>
        pinTask({
          scheduledTaskId: next.id,
          account: one,
          environmentId: EnvironmentId.make("env-here"),
          only: false,
          was: null,
          undo,
        });
      expect((yield* undo(mark).pipe(Effect.flip)).message).toContain("changed since");
      const pinned = (yield* accounts.taskPins)[0]!;
      yield* accounts.updateTaskPin(next.id, () => ({ ...pinned, username: "noa" }));
      const someoneElse = (yield* markOf(next.id))!;
      yield* accounts.updateTaskPin(next.id, () => undefined);
      expect((yield* undo(someoneElse).pipe(Effect.flip)).message).toContain("changed since");
      expect(yield* accounts.taskPins).toEqual([]);
      yield* undo(mark);
      expect(yield* accounts.taskPins).toHaveLength(1);
    }).pipe(
      Effect.provideService(AccountsService, accounts),
      Effect.provide(scheduler(realGate(accounts), sent)),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a save of a task's account that stops half way leaves the task waiting for one", () =>
  Effect.gen(function* () {
    const sent = yield* Ref.make(0);
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    const account = (yield* accounts.snapshot).accounts.find((row) => row.accountId === accountId)!;
    // Whatever would put an account on the task, the new one or the one it had, can't be written.
    const stopped = AccountsService.of({
      ...accounts,
      updateTaskPin: (id, update, options) =>
        update(undefined) === "held"
          ? accounts.updateTaskPin(id, update, options)
          : new AccountsError({ reason: "unavailable", message: "Stopped." }),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      for (const expectedRevision of [undefined, "older"]) {
        const environmentId = EnvironmentId.make("env-here");
        const task = { ...hourly, ...(expectedRevision ? { expectedRevision } : {}) };
        yield* accounts.updateTaskPin(hourly.id, () => undefined, { dropUnreadable: true });
        const as = choiceMark(account);
        yield* saveTaskAs({ task, account, environmentId, only: false, was: null, as }).pipe(
          Effect.provideService(AccountsService, stopped),
          Effect.flip,
        );
        expect(yield* accounts.taskPinOf(hourly.id)).toBe("unreadable");
        yield* service.runNow({ id: hourly.id });
        expect(yield* Ref.get(sent)).toBe(0);
      }
      // regression: taking its account off saved the new task over the account it had.
      const environmentId = EnvironmentId.make("env-here");
      yield* accounts.updateTaskPin(hourly.id, () => undefined, { dropUnreadable: true });
      const as = choiceMark(account);
      yield* saveTaskAs({ task: hourly, account, environmentId, only: false, was: null, as }).pipe(
        Effect.provideService(AccountsService, accounts),
      );
      const was = (yield* accounts.snapshot).taskPins![0]!.mark!;
      const task = { ...hourly, prompt: "Anyone may" };
      yield* saveTaskAs({ task, account: undefined, environmentId, only: false, was }).pipe(
        Effect.provideService(AccountsService, stopped),
        Effect.flip,
      );
      expect(yield* accounts.taskPinOf(hourly.id)).toBe("unreadable");
    }).pipe(Effect.provide(scheduler(realGate(accounts), sent)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a run never uses the settings it read with an account saved since", () =>
  Effect.gen(function* () {
    const sent = yield* Ref.make(0);
    const prompts: string[] = [];
    const checked: string[] = [];
    let edit: Effect.Effect<void> = Effect.void;
    const gate = Layer.succeed(ScheduledRunGate, {
      beforeRun: ({ title }) =>
        Effect.suspend(() => {
          checked.push(title);
          const now = edit;
          edit = Effect.void;
          return now.pipe(Effect.as(undefined));
        }),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(hourly);
      yield* TestClock.adjust("1 second");
      edit = service
        .upsert({ ...hourly, title: "Noa's hours", prompt: "Read Noa's hours" })
        .pipe(Effect.orDie, Effect.asVoid);
      yield* service.runNow({ id: hourly.id });
      expect(checked).toEqual(["Hours", "Noa's hours"]);
      expect(prompts).toEqual(["Read Noa's hours"]);
      // Webhook-run by then, only a delivery may send its prompt.
      const toWebhook = service
        .upsert({ ...hourly, schedule: { type: "webhook" } })
        .pipe(Effect.orDie, Effect.asVoid);
      yield* TestClock.adjust("1 second");
      edit = toWebhook;
      const refused = yield* service.runNow({ id: hourly.id }).pipe(Effect.flip);
      expect(refused.message).toContain("when their URL receives");
      yield* service.upsert(hourly);
      yield* TestClock.adjust("1 second");
      edit = toWebhook;
      expect(yield* service.replay(hourly.id, Effect.void)).toBe("paused");
      expect(prompts).toHaveLength(1);
    }).pipe(Effect.provide(scheduler(gate, sent, Effect.void, prompts)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a run that comes while its task's account is being saved waits, then uses it", () =>
  Effect.gen(function* () {
    const { service: accounts } = yield* makeHarness();
    const { accountId } = yield* accounts.save(website());
    const gate = yield* Layer.build(realGate(accounts, signedInBroker("someone-else"))).pipe(
      Effect.map(Context.get(ScheduledRunGate)),
    );
    const [holding, release] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
    const saving = yield* accounts
      .withTaskEdit(
        hourly.id,
        Effect.gen(function* () {
          yield* Deferred.succeed(holding, undefined);
          yield* Deferred.await(release);
          yield* accounts.updateTaskPin(hourly.id, () => taskPin(accountId));
        }),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(holding);
    const run = yield* gate.beforeRun(hourly).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(saving);
    expect(yield* Fiber.join(run)).toContain("verify");
    // Nor does one that was looking when the save began take the pin it holds for no pin at all.
    const looking = yield* Deferred.make<void>();
    let whileLooking: Effect.Effect<void> = Deferred.await(looking);
    const slow = AccountsService.of({
      ...accounts,
      snapshot: accounts.snapshot.pipe(
        Effect.tap(() => {
          const now = whileLooking;
          whileLooking = Effect.void;
          return now;
        }),
      ),
    });
    const slowGate = yield* Layer.build(realGate(slow, signedInBroker("someone-else"))).pipe(
      Effect.map(Context.get(ScheduledRunGate)),
    );
    const [held, done] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
    const other = yield* slowGate.beforeRun(hourly).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    const next = yield* accounts
      .withTaskEdit(
        hourly.id,
        Effect.gen(function* () {
          yield* accounts.updateTaskPin(hourly.id, () => "held");
          yield* Deferred.succeed(held, undefined);
          yield* Deferred.await(done);
          yield* accounts.updateTaskPin(hourly.id, () => ({ ...taskPin(accountId), anyWay: true }));
        }),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(held);
    yield* Deferred.succeed(looking, undefined);
    yield* TestClock.adjust("1 second");
    yield* Deferred.succeed(done, undefined);
    yield* Fiber.join(next);
    expect(yield* Fiber.join(other)).toContain("changed during");
    // One that doesn't read is never leave to run either.
    whileLooking = accounts.updateTaskPin(hourly.id, () => "held").pipe(Effect.orDie);
    expect(yield* slowGate.beforeRun(hourly)).toBe(UNREADABLE_PIN);
  }).pipe(Effect.scoped),
);

/** A scheduler whose thread has one queued occurrence of `hourly`, when `queued` says so. */
const steeringScheduler = (pinned: boolean, queued: boolean) =>
  Effect.gen(function* () {
    const modes = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
    const promotions = yield* Ref.make(0);
    const message = {
      id: "scheduled-task-message:task:hours:queued",
      role: "user",
      text: hourly.prompt,
      attachments: [],
      scheduledTaskId: hourly.id,
    };
    const run = {
      id: "run:queued",
      status: "queued",
      ordinal: 2,
      userMessageId: message.id,
      queueHeld: false,
    };
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest(),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) =>
              Ref.update(modes, (sent) => [...sent, input.mode]).pipe(
                Effect.as({ delivery: "started" } as never),
              ),
            getThreadShell: () =>
              Effect.succeed({ projectId, archivedAt: null, deletedAt: null } as never),
            getThreadRecords: () =>
              Effect.succeed(
                (queued
                  ? { runs: [run], messages: [message], providerThreads: [] }
                  : { runs: [], messages: [], providerThreads: [] }) as never,
              ),
            steerQueuedRun: () =>
              Ref.update(promotions, (count) => count + 1).pipe(Effect.as(true)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          Layer.succeed(ScheduledRunGate, {
            beforeRun: () => Effect.undefined,
            pinned: () => Effect.succeed(pinned),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    return { layer, modes, promotions };
  });

it.effect.each([
  { pinned: true, mode: "queue" },
  { pinned: false, mode: "auto" },
] as const)(
  "a steer-or-start task sends with $mode when pinned is $pinned: a pin keeps its own turn",
  ({ pinned, mode }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const { layer, modes } = yield* steeringScheduler(pinned, false);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert({ ...hourly, sendMode: "auto" });
        yield* service.runNow({ id: hourly.id });
        // regression: a pinned occurrence steered another prompt's turn, whose opening message
        // carries no pin, so Accounts let it use any sign-in.
        assert.deepStrictEqual(yield* Ref.get(modes), [mode]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { pinned: true, promotions: 0 },
  { pinned: false, promotions: 1 },
] as const)(
  "a queued occurrence of a steer-or-start task is promoted $promotions times when pinned is $pinned",
  ({ pinned, promotions }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const scheduled = yield* steeringScheduler(pinned, true);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert({ ...hourly, sendMode: "auto" });
        yield* TestClock.adjust("1 hour");
        yield* TestClock.adjust("6 seconds");
        // regression: the next occurrence moved a pinned copy into the running turn.
        assert.equal(yield* Ref.get(scheduled.promotions), promotions);
        // The waiting copy covers this occurrence either way: nothing new is sent.
        assert.deepStrictEqual(yield* Ref.get(scheduled.modes), []);
      }).pipe(Effect.provide(scheduled.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

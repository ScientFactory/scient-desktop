import { expect, it } from "@effect/vitest";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewAutomationUnavailableError } from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  PreviewAutomationBroker,
  type PreviewAutomationInvokeInput,
} from "../../../mcp/PreviewAutomationBroker.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { makeHarness, website } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import { signInDetectionScript } from "../signIn/detection.ts";
import { UNKNOWN_RUN } from "../taskPinRules.ts";
import { accountAgentOperations as tools } from "./AccountAgentService.ts";
import { accountReadBindings, persistentOpen } from "./persistentOpen.ts";
import { AccountSessionFiles } from "./sessionFiles.ts";

const url = "https://example.com";
const threadId = ThreadId.make("thread-report");
const projectId = ProjectId.make("project-report");
const runId = RunId.make("run-report");
const environmentId = EnvironmentId.make("environment-report");
const profileId = DEFAULT_BROWSER_PROFILE_ID;
const taskId = "daily-report";

// Both stores have a profile with the same id. Only the desktop already has an owned tab.
const setup = (
  kind: "scheduled" | "self" | "interactive",
  refuse?: PreviewAutomationInvokeInput["operation"],
  identity = "synthetic-user",
) =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { accountId } = yield* service.save(website());
    const { privateSignIns } = yield* service.signInAttempts;
    if (kind === "self")
      privateSignIns.jobs([{ threadId, runId, self: "own-chat", storeId: "linked-owner" }]);
    const key = JSON.stringify([
      "self",
      projectId,
      privateSignIns.jobTag({ threadId, runId }),
      profileId,
    ]);
    const calls: PreviewAutomationInvokeInput[] = [];
    const issued: string[] = [];
    const invoke = <A>(request: PreviewAutomationInvokeInput) =>
      Effect.gen(function* () {
        calls.push(request);
        if (request.operation === refuse)
          return yield* new PreviewAutomationUnavailableError({
            capability: "preview",
            environmentId,
            threadId,
          });
        if (request.operation === "status")
          return {
            tabId: request.tabId ?? "desktop",
            profiles: [
              { id: profileId, name: "Main" },
              { id: "home", name: "Home" },
            ],
            tabs: [{ tabId: request.tabId ?? "desktop", profileId, ownedByCaller: true, url }],
          } as A;
        if (request.operation === "open") return { tabId: "server" } as A;
        if (
          request.operation === "evaluate" &&
          (request.input as { expression: string }).expression === signInDetectionScript
        )
          return {
            origin: url,
            username: "#user",
            password: "#password",
            otp: null,
            submit: null,
            challenge: null,
            signedIn: false,
          } as A;
        if (request.operation === "evaluate")
          return {
            finalUrl: url,
            title: "Report",
            passwordField: false,
            deniedText: false,
            signOutLink: true,
            identity,
          } as A;
        if (request.operation === "accountCookies")
          return [
            {
              name: "sid",
              value: request.tabId,
              domain: "example.com",
              path: "/",
              httpOnly: true,
              secure: true,
              hostOnly: true,
              sameSite: "lax",
            },
          ] as A;
        return undefined as A;
      });
    const layer = Layer.mergeAll(
      Layer.succeed(AccountsService, service),
      Layer.mock(PreviewAutomationBroker)({ invoke }),
      Layer.mock(AccountSessionFiles)({
        begin: () => Effect.succeed({ id: "synthetic", directory: "private", thread: threadId }),
        issue: (_issuance, _grants, files) => {
          issued.push(String(files[0]?.[1]));
          return Effect.succeed(files.map(([name]) => name));
        },
      }),
      Layer.mock(ProjectionStoreV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: { projectId },
            runs: [{ id: runId, userMessageId: "start", status: "running" }],
            messages: [
              { id: "start", ...(kind === "scheduled" ? { scheduledTaskId: taskId } : {}) },
            ],
          }),
      } as never),
      Layer.succeed(AgentInvocationContext, {
        environmentId,
        threadId,
        providerSessionId: "report",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["accounts", "preview"] as const),
        issuedAt: 0,
      }),
    );
    return { service, layer, calls, issued, key, accountId };
  });

it.effect("keeps a self-chat job's session exports, checks and discovery under its own key", () =>
  Effect.gen(function* () {
    const { layer, accountId, calls, issued, key } = yield* setup("self");
    yield* tools.scient_account_browser_session({ url, accountId }).pipe(Effect.provide(layer));
    expect(issued[0]).toContain("sid\tserver");
    expect(calls.map(({ operation }) => operation)).toEqual([
      "status",
      "open",
      "accountCookies",
      "close",
    ]);
    const result = yield* tools.scient_account_check({ accountId }).pipe(Effect.provide(layer));
    expect(result.state).toBe("signed-in");
    const found = yield* tools
      .scient_account_find_profile({ url, profileIds: [profileId] })
      .pipe(Effect.provide(layer));
    expect(found.best).toBe(profileId);
    expect(calls.filter(({ operation }) => operation === "open")).toHaveLength(3);
    for (const call of calls) {
      if (call.operation === "status") continue;
      expect(call.input).toMatchObject({ scientPersistentKey: key });
      if (call.operation === "open")
        expect(call.input).toMatchObject({ profileId, reuseExistingTab: false });
      else expect(call.tabId).toBe("server");
    }
  }).pipe(Effect.scoped),
);

// regression: a scheduled task used a background browser the person had never signed in to.
it.effect.each(["interactive", "scheduled"] as const)(
  "keeps an %s export in the user's existing desktop tab",
  (kind) =>
    Effect.gen(function* () {
      const { layer, calls, issued } = yield* setup(kind);
      yield* tools.scient_account_browser_session({ url, profileId }).pipe(Effect.provide(layer));
      expect(issued[0]).toContain("sid\tdesktop");
      expect(calls.map(({ operation }) => operation)).toEqual(["status", "accountCookies"]);
      expect(calls[1]?.input).toEqual({ urls: [url] });
    }).pipe(Effect.scoped),
);

it.effect("a bound job still needs the profile's permission to export cookies", () =>
  Effect.gen(function* () {
    const { service, layer, accountId, calls, issued } = yield* setup("self");
    yield* service.setControls({ target: { type: "profile", profileId }, scriptSignIn: false });
    const denied = yield* tools
      .scient_account_browser_session({ url, accountId })
      .pipe(Effect.provide(layer), Effect.flip);
    expect(denied.reason).toBe("denied");
    expect(calls.map(({ operation }) => operation)).toEqual(["status"]);
    expect(issued).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a refused binding never falls back to desktop cookies or cached signed-in state", () =>
  Effect.gen(function* () {
    const { service, layer, accountId, calls, issued } = yield* setup("self", "open");
    yield* service.recordCheck(accountId, { state: "signed-in", username: "synthetic-user" });
    const denied = yield* tools
      .scient_account_browser_session({ url, profileId })
      .pipe(Effect.provide(layer), Effect.flip);
    expect(denied.reason).toBe("unavailable");
    const check = yield* tools.scient_account_check({ accountId }).pipe(Effect.provide(layer));
    expect(check.state).toBe("unknown");
    expect(issued).toEqual([]);
    expect(calls.every(({ operation }) => operation === "status" || operation === "open")).toBe(
      true,
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "a lost binding during a read yields no files or signed-in result and releases the tab",
  () =>
    Effect.gen(function* () {
      const { layer, accountId, calls, issued } = yield* setup("self", "accountCookies");
      yield* tools
        .scient_account_browser_session({ url, accountId })
        .pipe(Effect.provide(layer), Effect.flip);
      expect(issued).toEqual([]);
      expect(calls.at(-1)?.operation).toBe("close");
      const check = yield* tools.scient_account_check({ accountId }).pipe(Effect.provide(layer));
      expect(check.state).toBe("unknown");
      expect(calls.at(-1)?.operation).toBe("close");
    }).pipe(Effect.scoped),
);

it.effect("checks the binding before reading a field and again when typing", () =>
  Effect.gen(function* () {
    const { layer, accountId, calls, key } = yield* setup("self");
    const filled = yield* tools
      .scient_account_fill({ accountId, tabId: "server", field: "username" })
      .pipe(Effect.provide(layer));
    expect(filled).toEqual({ filled: true });
    expect(calls.map(({ operation }) => operation)).toEqual(["status", "evaluate", "accountType"]);
    for (const request of calls) {
      expect(request.tabId).toBe("server");
      expect(request.input).toMatchObject({ scientPersistentKey: key });
    }

    const refused = yield* setup("self", "evaluate");
    yield* tools
      .scient_account_fill({ accountId: refused.accountId, tabId: "desktop", field: "password" })
      .pipe(Effect.provide(refused.layer), Effect.flip);
    expect(refused.calls.map(({ operation }) => operation)).toEqual(["status", "evaluate"]);
    expect(refused.calls.at(-1)?.input).toMatchObject({ scientPersistentKey: refused.key });
  }).pipe(Effect.scoped),
);

it.effect("an unidentified run has no durable store and no permission to read a profile", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const scope = { threadId, projectId, unattended: true, scheduledTaskId: UNKNOWN_RUN };
    expect(
      yield* persistentOpen(scope).pipe(Effect.provideService(AccountsService, service)),
    ).toEqual({});
    const reader = yield* accountReadBindings(scope).pipe(
      Effect.provideService(AccountsService, service),
    );
    expect(reader.keyed).toBe(false);
    expect((yield* reader.forProfile(profileId).pipe(Effect.flip)).reason).toBe("denied");
  }).pipe(Effect.scoped),
);

it.effect("a scheduled check cannot read a different login in the pinned profile", () =>
  Effect.gen(function* () {
    const { service, layer, accountId, calls } = yield* setup("scheduled", undefined, "other");
    const other = yield* service.save({
      ...website(),
      details: { kind: "website", sites: ["example.com"], username: "other" },
    });
    yield* service.updateTaskPin(taskId, () => ({
      accountId,
      username: "synthetic-user",
      environmentId,
      projectId,
      profileId,
      scheduledTaskId: taskId,
    }));
    const check = yield* tools.scient_account_check(other).pipe(Effect.provide(layer));
    expect(check.state).toBe("unknown");
    expect(calls.some(({ operation }) => operation === "open")).toBe(false);
    // Even the pinned row's own tab can now be signed in as the other login.
    const own = yield* tools.scient_account_check({ accountId }).pipe(Effect.provide(layer));
    expect(own.state).toBe("unknown");
    expect(calls.some(({ operation }) => operation === "evaluate")).toBe(true);
    const found = yield* tools
      .scient_account_find_profile({ url, profileIds: ["home", profileId] })
      .pipe(Effect.provide(layer));
    expect(found.profiles.map(({ profileId }) => profileId)).toEqual([profileId]);
  }).pipe(Effect.scoped),
);

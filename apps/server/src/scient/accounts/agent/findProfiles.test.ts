import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import { Effect, Layer, Schema } from "effect";
import {
  PreviewAutomationBroker,
  type PreviewAutomationInvokeInput,
} from "../../../mcp/PreviewAutomationBroker.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { makeHarness } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import { accountAgentOperations } from "./AccountAgentService.ts";
import { ScientAccountsToolkit } from "./tools.ts";

const url = "https://journal.example/article";
const tool = ScientAccountsToolkit.tools.scient_account_find_profile;
const decode = Schema.decodeUnknownSync(tool.parametersSchema);
const ids = Array.from({ length: 10 }, (_, index) => `lab-${index + 1}`);
const profiles = [...ids, "incognito"].map((id) => ({ id, name: `Profile ${id}` }));

it("accepts one through eight IDs or an omitted selection, never a blank list or ID", () => {
  expect(decode({ url })).toEqual({ url });
  expect(decode({ url, profileIds: ids.slice(0, 8) }).profileIds).toHaveLength(8);
  for (const profileIds of [[], [" "], ids.slice(0, 9)]) {
    expect(() => decode({ url, profileIds })).toThrow();
  }
});

const setup = (desktopMisses: string[] = []) =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const calls: PreviewAutomationInvokeInput[] = [];
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: null,
      url: null,
      title: null,
      loading: false,
      profiles,
    };
    const invoke = <A>(request: PreviewAutomationInvokeInput) =>
      Effect.sync(() => {
        calls.push(request);
        if (request.operation === "open") {
          const { profileId } = request.input as { profileId: string };
          const tabId = `tab-${profileId}`;
          return {
            ...status,
            tabId,
            tabs: [{ tabId, url: null, profileId }],
            ...(desktopMisses.includes(profileId)
              ? { profileWarning: "Desktop missed this tab" }
              : {}),
          } as A;
        }
        if (request.operation === "evaluate") {
          return {
            finalUrl: url,
            title: "Article",
            passwordField: request.tabId === "tab-lab-2",
            deniedText: false,
          } as A;
        }
        return status as A;
      });
    const layer = Layer.mergeAll(
      Layer.succeed(AccountsService, service),
      Layer.mock(PreviewAutomationBroker)({ invoke }),
      Layer.mock(ProjectionStoreV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: { projectId: ProjectId.make("labs") },
            runs: [],
            messages: [],
          }),
      } as never),
      Layer.succeed(AgentInvocationContext, {
        environmentId: EnvironmentId.make("env-labs"),
        threadId: ThreadId.make("thread-labs"),
        providerSessionId: "session-labs",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["accounts", "preview"] as const),
        issuedAt: 0,
      }),
    );
    const check = (profileIds?: string[]) =>
      accountAgentOperations
        .scient_account_find_profile(decode({ url, profileIds }))
        .pipe(Effect.provide(layer), Effect.map(Schema.decodeUnknownSync(tool.successSchema)));
    return { service, calls, check };
  });

it.effect(
  "checks only the selected profiles in order, including IDs beyond the default eight",
  () =>
    Effect.gen(function* () {
      const { calls, check } = yield* setup();
      const found = yield* check(["lab-2", "lab-10", "lab-2", "lab-9"]);
      expect(found.profiles.map(({ profileId, result }) => [profileId, result])).toEqual([
        ["lab-2", "sign-in"],
        ["lab-10", "opens"],
        ["lab-9", "opens"],
      ]);
      expect(found.best).toBe("lab-10");
      expect(found.next).toContain("reuseExistingTab false");
      expect(calls.every((call) => call.updateCurrentTab === false)).toBe(true);
      expect(calls.filter((call) => call.operation === "open").map((call) => call.input)).toEqual(
        ["lab-2", "lab-10", "lab-9"].map((profileId) => ({
          url,
          profileId,
          open: false,
          reuseExistingTab: false,
        })),
      );
      expect(calls.filter((call) => call.operation === "close").map((call) => call.tabId)).toEqual([
        "tab-lab-2",
        "tab-lab-10",
        "tab-lab-9",
      ]);
    }).pipe(Effect.scoped),
);

it.effect("does not substitute another profile or reveal names for an unavailable selection", () =>
  Effect.gen(function* () {
    const { service, calls, check } = yield* setup();
    yield* service.setControls({ target: { type: "profile", profileId: "lab-1" }, access: "ask" });
    yield* service.setControls({ target: { type: "profile", profileId: "lab-2" }, access: "off" });
    yield* service.setControls({
      target: { type: "profile", profileId: "lab-3" },
      scope: { type: "projects", projectIds: [ProjectId.make("other")] },
    });
    const selected = ["lab-1", "lab-2", "lab-3", "incognito", "missing", "Profile lab-9"];
    expect(yield* check(selected)).toEqual({
      profiles: [],
      uncheckedProfileIds: selected,
      next: expect.stringContaining("Ask profile"),
    });
    expect(calls.map((call) => call.operation)).toEqual(["status"]);
  }).pipe(Effect.scoped),
);

it.effect.each([
  { kind: "selected", selected: ["lab-5", "lab-6", "lab-7"] },
  { kind: "default", selected: undefined },
])(
  "warns once for $kind checks in the fallback browser and marks only affected results",
  ({ selected }) =>
    Effect.gen(function* () {
      const { calls, check } = yield* setup(["lab-5", "lab-6"]);
      const found = yield* check(selected);
      expect(found.profileWarning).toBe("Desktop missed this tab");
      expect(found.profiles.filter((p) => p.desktopMissed).map((p) => p.profileId)).toEqual([
        "lab-5",
        "lab-6",
      ]);
      expect(found.profiles.find((p) => p.profileId === "lab-7")?.result).toBe("opens");
      expect(found.best).toBe(selected ? "lab-5" : "lab-1");
      expect(calls.filter((call) => call.operation === "close")).toHaveLength(selected ? 3 : 8);
    }).pipe(Effect.scoped),
);

it.effect("gives sign-in guidance when every selected profile requires sign-in", () =>
  Effect.gen(function* () {
    const { check } = yield* setup();
    const found = yield* check(["lab-2"]);
    expect(found.best).toBeUndefined();
    expect(found.next).toContain("scient_account_sign_in");
  }).pipe(Effect.scoped),
);

it.effect("leaves ordinary discovery capped at eight with the existing skipped names", () =>
  Effect.gen(function* () {
    const { check } = yield* setup();
    const found = yield* check();
    expect(found.profiles.map(({ profileId }) => profileId)).toEqual(ids.slice(0, 8));
    expect(found.skipped).toEqual(["Profile lab-9", "Profile lab-10", "Profile incognito"]);
    expect(found.uncheckedProfileIds).toBeUndefined();
  }).pipe(Effect.scoped),
);

import { expect, it } from "@effect/vitest";
import {
  BrowserProfileId,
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

const setup = (
  desktopMisses: string[] = [],
  /** Which pages open in which profile; by default every page but Lab 2's. */
  pageOpens?: (pageUrl: string, profileId: string) => boolean,
  /** Who the page's account button names, if anyone. */
  pageIdentity?: (pageUrl: string) => string | undefined,
) =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const calls: PreviewAutomationInvokeInput[] = [];
    const tabUrls = new Map<string, string>();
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
          const { profileId, url: opened } = request.input as { profileId: string; url: string };
          const tabId = `tab-${profileId}`;
          tabUrls.set(tabId, opened);
          return {
            ...status,
            tabId,
            tabs: [{ tabId, url: null, profileId }],
            ...(desktopMisses.includes(profileId)
              ? { profileWarning: "Desktop missed this tab" }
              : {}),
          } as A;
        }
        if (request.operation === "navigate" && request.tabId)
          tabUrls.set(request.tabId, (request.input as { url: string }).url);
        if (request.operation === "evaluate") {
          const tabId = request.tabId ?? "";
          const pageUrl = tabUrls.get(tabId) ?? url;
          const identity = pageIdentity?.(pageUrl);
          return {
            ...(identity ? { identity } : {}),
            finalUrl: pageUrl,
            title: "Article",
            passwordField: pageOpens
              ? !pageOpens(pageUrl, tabId.replace(/^tab-/u, ""))
              : tabId === "tab-lab-2",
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
    const checkAll = (urls: string[]) =>
      accountAgentOperations
        .scient_account_find_profile(decode({ urls }))
        .pipe(Effect.provide(layer), Effect.map(Schema.decodeUnknownSync(tool.successSchema)));
    return { service, calls, check, checkAll };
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

it.effect("answers which profile and Google account opens each of several pages in one call", () =>
  Effect.gen(function* () {
    const docs = "https://docs.google.com/document/u/0/d/synthetic/edit";
    const asLab3 = "https://docs.google.com/document/d/synthetic/edit?authuser=lab3%40example.com";
    const { service, checkAll } = yield* setup(
      [],
      (pageUrl) =>
        pageUrl === asLab3 || (!pageUrl.includes("google") && !pageUrl.includes("private")),
      (pageUrl) => (pageUrl === asLab3 ? "lab3@example.com" : undefined),
    );
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("lab-3"),
      sessions: [{ email: "lab3@example.com", valid: true }],
    });
    const private_ = "https://journal.example/private";
    const found = yield* checkAll([url, docs, private_]);
    expect(
      found.pages?.map(({ url: page, best, account, openUrl }) => ({
        page,
        best,
        account,
        openUrl,
      })),
    ).toEqual([
      { page: url, best: "lab-1", account: undefined, openUrl: undefined },
      { page: docs, best: "lab-3", account: "lab3@example.com", openUrl: asLab3 },
      { page: private_, best: undefined, account: undefined, openUrl: undefined },
    ]);
    // Lab 3 holds the Google account, so it is tried first for the document.
    expect(found.pages?.[1]?.profiles.map(({ profileId }) => profileId)).toEqual(["lab-3"]);
    expect(found.next).toContain("openUrl");
  }).pipe(Effect.scoped),
);

it.effect.each([
  {
    shown: "the account asked for",
    identity: "first@example.com",
    expected: { account: "first@example.com", openUrl: "first" },
  },
  // Google ignored the address and opened the file as another of the profile's accounts.
  {
    shown: "another account",
    identity: "second@example.com",
    expected: { account: "second@example.com", openUrl: "second" },
  },
  {
    shown: "no account",
    identity: undefined,
    expected: { unverifiedAccount: "first@example.com", openUrl: "first" },
  },
])("credits a Google page to the account it shows: $shown", ({ identity, expected }) =>
  Effect.gen(function* () {
    const docs = "https://docs.google.com/document/d/synthetic/edit";
    const as = (who: string) => `${docs}?authuser=${who}%40example.com`;
    const { service, checkAll } = yield* setup(
      [],
      (pageUrl) => pageUrl.includes("google"),
      () => identity,
    );
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("lab-1"),
      sessions: [
        { email: "first@example.com", valid: true },
        { email: "second@example.com", valid: true },
      ],
    });
    const page = (yield* checkAll([docs])).pages?.[0];
    const best = page?.profiles.find((profile) => profile.profileId === page.best);
    expect(best?.profileId).toBe("lab-1");
    expect({
      account: best?.account,
      openUrl: best?.openUrl,
      unverifiedAccount: best?.unverifiedAccount,
    }).toEqual({
      account: expected.account,
      openUrl: as(expected.openUrl),
      unverifiedAccount: expected.unverifiedAccount,
    });
  }).pipe(Effect.scoped),
);

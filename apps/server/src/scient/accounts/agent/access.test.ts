import {
  AccountId,
  defaultAccountControls,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId, DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { AccountsService } from "../AccountsService.ts";
import { ACCOUNTS_AWAIT_PERSON } from "../awaitPerson.ts";
import {
  fakeAccounts,
  makeHarness,
  memoryStore,
  recordingKeychain,
  windowLeases,
} from "../Accounts.testkit.ts";
import {
  authorizePreviewProfile,
  authorizePreviewTab,
  filterPreviewProfiles,
} from "./previewProfileAccess.ts";

const scope = {
  threadId: ThreadId.make("thread-fixture"),
  projectId: ProjectId.make("project-fixture"),
  unattended: false,
};
const defaultId = BrowserProfileId.make("default");
const workId = BrowserProfileId.make("work");
const status: PreviewAutomationStatus = {
  available: true,
  visible: false,
  tabId: "tab-current",
  url: null,
  title: null,
  loading: false,
  defaultProfileId: defaultId,
  profiles: [
    { id: defaultId, name: "Default" },
    { id: workId, name: "Work" },
  ],
  tabs: [{ tabId: "tab-current", url: null, profileId: workId, ownedByCaller: true }],
};

it.effect(
  "resolves actual reused profiles, names and the denied default before browser open; script export needs its separate permission",
  () =>
    Effect.gen(function* () {
      const fake = fakeAccounts({
        profiles: [
          defaultBrowserProfileRecord(defaultId),
          { ...defaultBrowserProfileRecord(workId), scriptSignIn: false },
        ],
      });
      const run = <A, E>(effect: Effect.Effect<A, E, AccountsService>) =>
        effect.pipe(Effect.provideService(AccountsService, fake.service));
      expect((yield* run(authorizePreviewProfile(scope, status, {}))).profileId).toBe(workId);
      expect(
        (yield* run(
          authorizePreviewProfile(scope, status, { profileId: "Work", reuseExistingTab: false }),
        )).profileId,
      ).toBe(workId);
      expect(
        (yield* run(authorizePreviewProfile(scope, status, { reuseExistingTab: false }))).profileId,
      ).toBe(defaultId);
      expect(
        (yield* Effect.flip(
          run(
            authorizePreviewProfile(scope, status, {
              profileId: "missing",
              reuseExistingTab: false,
            }),
          ),
        )).message,
      ).toContain("could not be resolved");
      expect(
        (yield* Effect.flip(
          run(
            authorizePreviewProfile(
              scope,
              status,
              { profileId: workId, reuseExistingTab: false },
              "browser-session",
            ),
          ),
        )).message,
      ).toContain("Script sign-ins");
      const denied = fakeAccounts({ denied: true });
      expect(
        (yield* Effect.flip(
          authorizePreviewProfile(scope, status, { reuseExistingTab: false }).pipe(
            Effect.provideService(AccountsService, denied.service),
          ),
        )).message,
      ).toContain("unavailable");
    }),
);

it.effect(
  "omits off and out-of-scope profiles and a blocked default, while honoring the global switch",
  () =>
    Effect.gen(function* () {
      const fake = fakeAccounts({
        profiles: [
          { ...defaultBrowserProfileRecord(defaultId), access: "off" },
          defaultBrowserProfileRecord(workId),
        ],
      });
      const filtered = yield* filterPreviewProfiles(scope, status).pipe(
        Effect.provideService(AccountsService, fake.service),
      );
      expect(filtered.profiles).toEqual([{ id: workId, name: "Work" }]);
      expect(filtered.defaultProfileId).toBeUndefined();
      const disabled = fakeAccounts({
        agentAccess: false,
        profiles: [defaultBrowserProfileRecord(workId)],
      });
      expect(
        (yield* filterPreviewProfiles(scope, status).pipe(
          Effect.provideService(AccountsService, disabled.service),
        )).profiles,
      ).toEqual([]);
    }),
);

it.effect("keeps unrecorded named profiles from the browser inventory discoverable", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const filtered = yield* filterPreviewProfiles(scope, status).pipe(
      Effect.provideService(AccountsService, service),
    );
    expect(filtered.profiles).toEqual(status.profiles);
  }).pipe(Effect.scoped),
);

it.effect(
  "opens the built-in default on a cold browser without a defaultProfileId while enforcing its access",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const cold: PreviewAutomationStatus = {
        available: true,
        visible: false,
        tabId: null,
        url: null,
        title: null,
        loading: false,
      };
      const open = authorizePreviewProfile(scope, cold, {}).pipe(
        Effect.provideService(AccountsService, service),
      );
      expect((yield* open).profileId).toBe(DEFAULT_BROWSER_PROFILE_ID);
      yield* service.setControls({
        target: { type: "profile", profileId: DEFAULT_BROWSER_PROFILE_ID },
        access: "off",
      });
      expect((yield* Effect.flip(open)).reason).toBe("denied");
    }).pipe(Effect.scoped),
);

it.effect("keeps a page autofill filled from agents that may not use its sign-in", () =>
  Effect.gen(function* () {
    const login = "https://example.com/login";
    const tab = { ...status, tabs: [{ ...status.tabs![0]!, url: `${login}#form` }] };
    const site: AccountSummary = {
      accountId: AccountId.make("acc_website01"),
      name: "Example",
      details: { kind: "website", sites: ["example.com"] },
      secrets: { password: { source: { type: "scient" } } },
      controls: { ...defaultAccountControls("website"), access: "off" },
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const check = (account: AccountSummary, url: string) =>
      authorizePreviewTab(scope, tab, undefined).pipe(
        Effect.provideService(
          AccountsService,
          fakeAccounts({
            accounts: [account],
            profiles: [defaultBrowserProfileRecord(workId)],
            filledTab: { accountId: account.accountId, url },
          }).service,
        ),
        Effect.exit,
      );
    expect((yield* check(site, login))._tag).toBe("Failure");
    expect(
      (yield* check({ ...site, controls: defaultAccountControls("website") }, login))._tag,
    ).toBe("Success");
    // A changed address on the same site may still hold the filled form.
    expect((yield* check(site, "https://example.com/other"))._tag).toBe("Failure");
    expect((yield* check(site, "https://other.example.org/"))._tag).toBe("Success");
  }),
);

it.effect("says a tab isn't open, and blames profile access only for a tab that is", () =>
  Effect.gen(function* () {
    const refusal = (shown: PreviewAutomationStatus, tabId?: string, access?: "off") =>
      authorizePreviewTab(scope, shown, tabId).pipe(
        Effect.provideService(
          AccountsService,
          fakeAccounts({
            profiles: [{ ...defaultBrowserProfileRecord(workId), ...(access ? { access } : {}) }],
          }).service,
        ),
        Effect.flip,
      );
    // regression: after a restart closed its tab, an agent still using it was told to have an
    // Allowed profile's access changed. The browser answers for such a tab with none.
    const { tabs: _tabs, ...rest } = status;
    const none = { ...rest, tabId: null };
    for (const shown of [none, status]) {
      const gone = yield* refusal(shown, "tab-before-restart");
      expect(gone.reason).toBe("not-found");
      expect(gone.message).toContain("tab-before-restart is not open");
      expect(gone.message).toContain("preview_status");
    }
    expect((yield* refusal(none)).message).toContain("preview_open");
    // An open tab in an Off profile, or one an older browser didn't list, is still an access refusal.
    expect((yield* refusal(status, "tab-current", "off")).message).toContain("Accounts & secrets");
    expect((yield* refusal(rest, "tab-current")).message).toContain("Accounts & secrets");
  }),
);

it.effect("a scheduled run's Preview check opens Accounts only with someone at a window", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    const { leases, atWindow } = yield* windowLeases(true);
    yield* Effect.scoped(
      Effect.flatMap(makeHarness({ storage, keychain, leases }), (harness) =>
        harness.service.save({
          name: "Example",
          details: { kind: "website", sites: ["example.com"], username: "synthetic-user" },
          secrets: { password: { type: "scient", value: "synthetic-password" } },
        }),
      ),
    );
    reads.length = 0;
    yield* atWindow(false);
    const { service } = yield* makeHarness({ storage, keychain, leases });
    const scheduled = { ...scope, unattended: true, scheduledTaskId: "task:hours" };
    const onMain = { ...status, tabs: [{ ...status.tabs![0]!, profileId: defaultId }] };
    const check = authorizePreviewTab(scheduled, onMain, undefined).pipe(
      Effect.provideService(AccountsService, service),
    );
    // A cold store whose keychain would ask, and nobody at any window.
    const refused = yield* Effect.flip(check);
    // regression: Preview's account check opened the store by the ordinary keychain read.
    expect(refused.message).toBe(ACCOUNTS_AWAIT_PERSON);
    expect(reads).toEqual([]);
    yield* atWindow(true);
    yield* check;
    expect(reads).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("keeps a pairing only by a row the agent may use", () =>
  Effect.gen(function* () {
    const signedIn: AccountSummary = {
      accountId: AccountId.make("acc_website02"),
      name: "Example",
      details: { kind: "website", sites: ["example.com"], profileId: workId },
      secrets: {},
      controls: defaultAccountControls("website"),
      signIn: { state: "signed-in", at: "2026-01-01T00:00:00.000Z" },
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const pick = (account: AccountSummary) =>
      authorizePreviewProfile(scope, status, {
        url: "https://example.com/",
        reuseExistingTab: false,
      }).pipe(
        Effect.provideService(
          AccountsService,
          fakeAccounts({
            accounts: [account],
            profiles: [defaultBrowserProfileRecord(defaultId), defaultBrowserProfileRecord(workId)],
            profileChoices: { projects: { [scope.projectId]: workId }, threads: {} },
          }).service,
        ),
        Effect.map((picked) => picked.profileId),
      );
    expect(yield* pick(signedIn)).toBe(workId);
    expect(yield* pick({ ...signedIn, controls: { ...signedIn.controls, access: "off" } })).toBe(
      defaultId,
    );
  }),
);

it.effect(
  "reports the checkbox preference only for visible agent tabs and remembers a profile opt-out",
  () =>
    Effect.gen(function* () {
      const storage = memoryStore();
      const { service } = yield* makeHarness({ storage });
      const target = { type: "profile" as const, profileId: workId };
      const url = "https://example.org/article";
      const visible = {
        ...status,
        url,
        visible: true,
        accountsNote: "Profile selected.",
        control: { owner: "agent" as const, ownedByCaller: true, generation: 1 },
        tabs: [
          {
            tabId: "tab-current",
            url,
            profileId: workId,
            owner: "agent" as const,
            ownedByCaller: true,
            visible: true,
          },
        ],
      };
      const read = (overrides: Partial<PreviewAutomationStatus> = {}, unattended = false) =>
        filterPreviewProfiles({ ...scope, unattended }, { ...visible, ...overrides }).pipe(
          Effect.provideService(AccountsService, service),
        );
      const main = { tabs: [{ ...visible.tabs[0]!, profileId: defaultId }] };
      expect((yield* read(main)).accountsNote).toContain("verification checkbox");
      yield* service.setControls({
        target: { type: "profile", profileId: defaultId },
        verificationCheckbox: false,
      });
      yield* service.setControls({ target, scriptSignIn: false });
      const record = (yield* service.snapshot).profiles.find((row) => row.profileId === workId);
      expect(record?.verificationCheckbox).toBeUndefined();
      expect((yield* read()).accountsNote).toContain("Profile selected.");
      expect((yield* read()).accountsNote).toContain("verification checkbox");
      const desktop = { tabId: "tab-current", url, profileId: workId };
      for (const result of [
        yield* read({ tabs: [desktop] }),
        yield* read({ tabs: [{ ...visible.tabs[0]!, ownedByCaller: false }] }),
        yield* read({ tabs: [{ ...visible.tabs[0]!, visible: false }] }),
        yield* read({ profileWarning: "No desktop profile" }),
        yield* read({ tabs: [{ ...desktop, owner: "human" }] }),
        yield* read({ loading: true }),
        yield* read({ visible: false }),
        yield* read({}, true),
        yield* read({ control: { owner: "human", ownedByCaller: false, generation: 1 } }),
        yield* read(main),
      ]) {
        expect(result.accountsNote).not.toContain("verification checkbox");
      }
      yield* service.setControls({ target, verificationCheckbox: false });
      expect((yield* read()).accountsNote).toBe("Profile selected.");
      const latest = (yield* service.snapshot).profiles.find((row) => row.profileId === workId)!;
      expect(latest.verificationCheckbox).toBe(false);
      expect(latest.updatedAt).not.toBe(record?.updatedAt);
      const restored = yield* makeHarness({ storage });
      expect(
        (yield* filterPreviewProfiles(scope, visible).pipe(
          Effect.provideService(AccountsService, restored.service),
        )).accountsNote,
      ).toBe("Profile selected.");
      expect(
        (yield* service
          .agentControls({ target, verificationCheckbox: true }, latest.updatedAt!, {
            threadId: scope.threadId,
            projectId: scope.projectId,
          })
          .pipe(Effect.flip)).reason,
      ).toBe("denied");
      yield* service.setControls({ target, verificationCheckbox: true });
      expect((yield* read()).accountsNote).toContain("verification checkbox");
      yield* service.setAgentAccess(false);
      expect((yield* read()).accountsNote).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect("opens a journal on OpenAthens' managed proxy, and never a university's sign-in", () =>
  Effect.gen(function* () {
    const read = (url: string) =>
      authorizePreviewTab(
        scope,
        { ...status, url, tabs: [{ ...status.tabs![0]!, url }] },
        undefined,
      ).pipe(
        Effect.provideService(
          AccountsService,
          fakeAccounts({ profiles: [defaultBrowserProfileRecord(workId)] }).service,
        ),
        Effect.result,
      );
    // regression: an agent reading the article was told the user was signing in there.
    for (const host of ["www-chronicle-com.eu1", "ijmed.org.us1"])
      expect(
        (yield* read(`https://${host}.proxy.openathens.net/article/politics`))._tag,
        host,
      ).toBe("Success");
    for (const url of [
      "https://go.openathens.net/redirector/example.edu?url=https%3A%2F%2Fwww.chronicle.com",
      "https://login.openathens.net/saml/2/sso",
      "https://my.openathens.net/app/research",
      "https://proxy.openathens.net/login?qurl=https%3A%2F%2Fwww.chronicle.com",
      "https://eu1.proxy.openathens.net/session",
      "https://www-chronicle-com.eu1.proxy.openathens.net/login",
      "https://www-chronicle-com.eu1.proxy.openathens.net.example.org.openathens.net/article",
    ])
      expect(yield* read(url), url).toMatchObject({
        _tag: "Failure",
        failure: {
          reason: "denied",
          message: expect.stringContaining("university sign-in page"),
        },
      });
  }),
);

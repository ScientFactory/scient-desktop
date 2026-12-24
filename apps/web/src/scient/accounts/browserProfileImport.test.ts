import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserImportResult } from "@t3tools/contracts/browserImport";
import type { BrowserProfile } from "@t3tools/contracts/browserProfile";
import { importBrowserCookiesIntoTarget } from "~/components/settings/IntegrationsSettings";

const state = vi.hoisted(() => ({
  profiles: [] as ReadonlyArray<BrowserProfile>,
  defaultProfileId: "default",
  filledFrom: [] as string[],
  googleCopies: [] as Array<[string, string]>,
  mainUnits: [
    { sites: ["github.com"], outcome: "copied" },
    { sites: ["gitlab.com"], outcome: "conflict" },
  ] as ReadonlyArray<{ sites: ReadonlyArray<string>; outcome: string }>,
  mainSummary: undefined as
    | {
        imported: number;
        skipped: number;
        skippedByReason: Record<
          "appBoundEncryption" | "decryptFailed" | "partitionUnsupported" | "writeFailed",
          number
        >;
      }
    | undefined,
}));
vi.mock("./googleCopyObservation", () => ({
  noteGoogleCopy: (_environmentId: string, profileId: string, source: string) =>
    void state.googleCopies.push([profileId, source]),
}));
vi.mock("./mainFill", () => ({
  fillMainFromProfile: async (_environmentId: string, profileId: string) =>
    void state.filledFrom.push(profileId),
  importIntoMain: async () => ({
    units: state.mainUnits,
    unsupported: 1,
    ...(state.mainSummary ? { importSummary: state.mainSummary } : {}),
  }),
}));
vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => ({ browserProfiles: state.profiles }),
  persistClientSettingsUpdate: async (
    update: (current: {
      browserProfiles: ReadonlyArray<BrowserProfile>;
      browserDefaultProfileId: string;
    }) => { browserProfiles: ReadonlyArray<BrowserProfile>; browserDefaultProfileId: string },
  ) => {
    const next = update({
      browserProfiles: state.profiles,
      browserDefaultProfileId: state.defaultProfileId,
    });
    state.profiles = next.browserProfiles;
    state.defaultProfileId = next.browserDefaultProfileId;
    return next;
  },
}));

const reasons = (appBoundEncryption: number, decryptFailed = 0) => ({
  appBoundEncryption,
  decryptFailed,
  partitionUnsupported: 0,
  writeFailed: 0,
});

const bridgeReturning = (result: BrowserImportResult) => ({
  importBrowserCookies: async () => result,
  clearCookies: async () => undefined,
  clearCache: async () => undefined,
});

it("keeps an import into Main's cookie rows apart from the sites it copied", async () => {
  const importIntoMain = () =>
    importBrowserCookiesIntoTarget(
      bridgeReturning({ imported: 0, skipped: 0, skippedDomains: [] }),
      { id: "helium", name: "Helium", profiles: [] },
      EnvironmentId.make("synthetic"),
      {
        sourceProfileDirectory: "Default",
        target: { kind: "existing", profileId: "default", name: "Main" },
      },
    );
  state.mainSummary = { imported: 9, skipped: 6, skippedByReason: reasons(6) };
  state.mainUnits = [
    { sites: ["google.com", "youtube.com"], outcome: "copied" },
    { sites: ["gitlab.com"], outcome: "conflict" },
  ];
  state.googleCopies = [];
  // One site copied; skipped counts the six protected cookies and the one Scient can't carry.
  expect(await importIntoMain()).toMatchObject({
    kind: "imported",
    imported: 1,
    importedSites: 1,
    skipped: 7,
    protectedSkipped: 6,
  });
  expect(state.googleCopies).toEqual([["default", "browser_import"]]);

  state.mainSummary = { imported: 0, skipped: 6, skippedByReason: reasons(6) };
  state.mainUnits = [];
  state.googleCopies = [];
  expect(await importIntoMain()).toMatchObject({ kind: "blocked", reason: "appBoundEncryption" });
  expect(state.googleCopies).toEqual([]);
  state.mainSummary = undefined;
});

it("refuses an import that left every cookie behind instead of making an empty profile", async () => {
  state.profiles = [];
  state.googleCopies = [];
  const source = { id: "helium" as const, name: "Helium", profiles: [] };
  const environmentId = EnvironmentId.make("synthetic");
  const importAll = (result: BrowserImportResult) =>
    importBrowserCookiesIntoTarget(bridgeReturning(result), source, environmentId, {
      sourceProfileDirectory: "Default",
      target: { kind: "new", profileId: "profile-protected" },
      profileName: "Work",
    });
  const blocked = await importAll({
    imported: 0,
    skipped: 5,
    skippedDomains: ["google.com"],
    skippedByReason: reasons(4, 1),
  });
  expect(blocked).toMatchObject({
    kind: "blocked",
    reason: "appBoundEncryption",
    protectedSkipped: 4,
  });
  expect(state.profiles).toEqual([]);
  // Nothing could be written into the profile, or keyed for it: a failure too.
  for (const skippedByReason of [
    { ...reasons(0), writeFailed: 3 },
    { ...reasons(0), partitionUnsupported: 3 },
  ])
    expect(
      await importAll({ imported: 0, skipped: 3, skippedDomains: [], skippedByReason }),
    ).toMatchObject({ kind: "blocked", reason: "writeFailed" });
  expect(state.profiles).toEqual([]);

  const partial = await importAll({
    imported: 3,
    skipped: 2,
    skippedDomains: ["bound.example"],
    importedSites: 1,
    skippedByReason: reasons(2),
    importedGoogle: true,
  });
  expect(partial).toMatchObject({ kind: "imported", imported: 3, protectedSkipped: 2 });
  expect(state.profiles.map((profile) => profile.id)).toEqual(["profile-protected"]);
  expect(state.googleCopies).toEqual([["profile-protected", "browser_import"]]);
});

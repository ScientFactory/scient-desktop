import type {
  BrowserImportInput,
  BrowserImportResult,
  BrowserImportSource,
  BrowserImportUnavailableReason,
} from "@t3tools/contracts";
import {
  BrowserImportFailureReason,
  type ManagedPolicyDocument,
  managedPolicyDeniedMessage,
  // SCIENT-FORK:START — Scient Accounts: whether an import brought Google's cookies.
  GOOGLE_SITE,
  // SCIENT-FORK:END
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type { Session } from "electron";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";

// SCIENT-FORK:START — Scient Accounts: authorize each interactive Mac import in the main process.
import { authorizeBrowserImport } from "../../scient/accounts/browserConsent.ts";
// SCIENT-FORK:END
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ManagedPolicyFileError } from "@t3tools/shared/managedPolicyFile";

import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as BrowserSession from "../BrowserSession.ts";
import { ChromiumCookieReadError, readChromiumCookies } from "./ChromiumCookies.ts";
import type { CookieReadResult } from "./CookieDatabase.ts";
// SCIENT-FORK:START — Scient Accounts: partitioned cookies keep their key.
import type { ImportedCookie } from "./CookieDatabase.ts";
import { sessionCookieFromImported, setCookies } from "@t3tools/shared/scientSessionCookies";
import { withCookieDebugger } from "../../scient/accounts/sessionCookies.ts";
// SCIENT-FORK:END
import { FirefoxCookieReadError, readFirefoxCookies } from "./FirefoxCookies.ts";
import { readSafariCookies, safariAccessDenied, SafariCookieReadError } from "./SafariCookies.ts";
import {
  BROWSER_IMPORT_SOURCES,
  resolveCookieDatabase,
  isSourceInstalled,
  isSourceRunning,
  listSourceProfiles,
  sourcePathContext,
  type BrowserImportPathContext,
  type BrowserImportSourceDefinition,
  // SCIENT-FORK:START — Scient Accounts: Windows keeps Chromium sign-ins from other apps.
  windowsImportBlockReason,
  // SCIENT-FORK:END
} from "./Sources.ts";
// SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
import {
  listedThroughBrowser,
  readThroughBrowser,
} from "../../scient/accounts/browserConnectionImport.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Accounts: the sites an import brought cookies for.
import { countSites } from "../../scient/accounts/signedInSites.ts";
// SCIENT-FORK:END

export class BrowserImportFailedError extends Schema.TaggedError<BrowserImportFailedError>()(
  "BrowserImportFailedError",
  {
    sourceId: Schema.String,
    reason: BrowserImportFailureReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // IPC preserves only the message; the renderer needs its reason token for user-facing copy.
  override get message(): string {
    return `Importing cookies from ${this.sourceId} failed: ${this.reason}.`;
  }
}

/** An administrator's policy forbids the import, or the policy file could not be checked. */
export class BrowserImportPolicyError extends Schema.TaggedError<BrowserImportPolicyError>()(
  "BrowserImportPolicyError",
  {
    policyPath: Schema.String,
    /** Absent when the policy could not be read or decoded. */
    organization: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.organization === undefined
      ? `The managed policy at ${this.policyPath} could not be read, so importing browser cookies is not allowed.`
      : managedPolicyDeniedMessage(this.organization, "importing browser cookies");
  }
}

/**
 * A policy that cannot be read or decoded denies the import: cookies are credentials, and the
 * server refuses to start on the same policy anyway.
 */
export const checkBrowserImportPolicy = Effect.fn("BrowserImport.checkPolicy")(function* <R>(
  readPolicy: Effect.Effect<
    { readonly source: string; readonly document: ManagedPolicyDocument } | undefined,
    ManagedPolicyFileError,
    R
  >,
) {
  const policy = yield* readPolicy.pipe(
    Effect.mapError((cause) => new BrowserImportPolicyError({ policyPath: cause.path, cause })),
  );
  if (policy?.document.limits?.browserCookieImport === false) {
    return yield* new BrowserImportPolicyError({
      policyPath: policy.source,
      organization: policy.document.organization,
    });
  }
});

class BrowserCookieFlushError extends Schema.TaggedError<BrowserCookieFlushError>()(
  "BrowserCookieFlushError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Imported cookies could not be flushed to disk.";
  }
}

export class BrowserCookieWriteError extends Schema.TaggedError<BrowserCookieWriteError>()(
  "BrowserCookieWriteError",
  {
    url: Schema.String,
    cookieName: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not write imported cookie ${this.cookieName} for ${this.url}.`;
  }
}

export class BrowserImport extends Context.Service<
  BrowserImport,
  {
    readonly listSources: Effect.Effect<ReadonlyArray<BrowserImportSource>>;
    readonly importCookies: (input: {
      readonly input: BrowserImportInput;
      readonly scope: string;
      readonly persistent: boolean;
      readonly namespace?: BrowserSession.BrowserSessionPartitionNamespace;
      // SCIENT-FORK:START — Scient Accounts: an agent's refresh asks, as it writes, if it stands.
      readonly mayWrite?: Effect.Effect<boolean>;
      readonly automatic?: boolean;
      // SCIENT-FORK:END
    }) => Effect.Effect<BrowserImportResult, BrowserImportFailedError | BrowserImportPolicyError>;
  }
>()("@t3tools/desktop/preview/BrowserImport/BrowserImport") {}

const unavailableReason = Effect.fn("BrowserImport.unavailableReason")(function* (
  definition: BrowserImportSourceDefinition,
  context: BrowserImportPathContext,
): Effect.fn.Return<
  BrowserImportUnavailableReason | undefined,
  never,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> {
  if (!definition.platforms.includes(context.platform)) {
    // SCIENT-FORK:START — Scient Accounts: Windows keeps Chromium sign-ins from other apps.
    return (yield* windowsImportBlockReason(definition, context)) ?? "unsupportedPlatform";
    // SCIENT-FORK:END
  }
  if (!(yield* isSourceInstalled(definition, context))) return "notInstalled";
  // SCIENT-FORK:START — Scient Accounts: Chromium on macOS and Linux is read from a copy while it runs.
  const readWhileRunning = definition.engine === "chromium" && context.platform !== "win32";
  if (!readWhileRunning && (yield* isSourceRunning(definition, context))) return "browserRunning";
  // SCIENT-FORK:END
  // TCC permits stat without Full Disk Access, so a listed Safari jar may still be unreadable.
  if (definition.engine === "safari") {
    const jar = yield* resolveCookieDatabase(definition, context, ".");
    if (jar !== undefined && (yield* safariAccessDenied(jar))) return "needsFullDiskAccess";
  }
  return undefined;
});

const cookieHost = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

// SCIENT-FORK:START — Scient Accounts: a refresh leaves working sign-ins alone.
const coveredBySite = (url: string, sites: ReadonlyArray<string>) => {
  const host = cookieHost(url);
  return sites.some((site) => {
    const kept = site.startsWith("https://") ? cookieHost(site) : site;
    return host === kept || host.endsWith(`.${kept}`) || kept.endsWith(`.${host}`);
  });
};
// SCIENT-FORK:END

export const writeCookies = Effect.fn("BrowserImport.writeCookies")(function* (
  session: { readonly cookies: Pick<Session["cookies"], "set" | "flushStore"> },
  read: CookieReadResult,
  // SCIENT-FORK:START — Scient Accounts: a refresh leaves working sign-ins alone.
  keepSites: ReadonlyArray<string> = [],
  /** Electron's cookie API has no partition key, so partitioned cookies need their own writer. */
  writePartitioned: (cookie: ImportedCookie) => Effect.Effect<boolean> = () =>
    Effect.succeed(false),
  // SCIENT-FORK:END
) {
  let imported = 0;
  // SCIENT-FORK:START — Scient Accounts: the sites an import brought cookies for.
  const importedHosts = new Set<string>();
  let writeFailed = 0;
  // SCIENT-FORK:END
  let skipped = read.undecryptable;
  const skippedDomains = new Set(read.undecryptableHosts);
  for (const cookie of read.cookies) {
    // SCIENT-FORK:START — Scient Accounts: a refresh leaves working sign-ins alone.
    if (coveredBySite(cookie.url, keepSites)) continue;
    if (cookie.partitionKey) {
      if (yield* writePartitioned(cookie)) {
        imported += 1;
        importedHosts.add(cookieHost(cookie.url));
      } else {
        skipped += 1;
        writeFailed += 1;
        skippedDomains.add(cookieHost(cookie.url));
      }
      continue;
    }
    const written = yield* Effect.tryPromise({
      try: () =>
        session.cookies.set({
          url: cookie.url,
          name: cookie.name,
          value: cookie.value,
          // Electron widens any supplied domain; omit it for host-only cookies.
          ...(cookie.domain === undefined ? {} : { domain: cookie.domain }),
          path: cookie.path,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          sameSite: cookie.sameSite,
          ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
        }),
      catch: (cause) =>
        new BrowserCookieWriteError({ url: cookie.url, cookieName: cookie.name, cause }),
    }).pipe(
      Effect.as(true),
      Effect.tapError((error) => Effect.logDebug(error.message, { cause: error.cause })),
      Effect.catchTags({ BrowserCookieWriteError: () => Effect.succeed(false) }),
    );
    if (written) {
      imported += 1;
      // SCIENT-FORK:START — Scient Accounts: the sites an import brought cookies for.
      importedHosts.add(cookieHost(cookie.url));
      // SCIENT-FORK:END
    } else {
      skipped += 1;
      // SCIENT-FORK:START — Scient Accounts: say why cookies were left behind.
      writeFailed += 1;
      // SCIENT-FORK:END
      skippedDomains.add(cookieHost(cookie.url));
    }
  }
  // Cookie writes settle in memory; flush to disk before reporting a durable import.
  if (imported > 0) {
    yield* Effect.tryPromise({
      try: () => session.cookies.flushStore(),
      catch: (cause) => new BrowserCookieFlushError({ cause }),
    }).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Imported cookies could not be flushed to disk", { cause: error.cause }),
      ),
      Effect.ignore,
    );
  }
  return {
    imported,
    skipped,
    skippedDomains: [...skippedDomains].slice(0, 20),
    // SCIENT-FORK:START — Scient Accounts: the sites an import brought cookies for.
    importedSites: countSites(importedHosts),
    skippedByReason: {
      appBoundEncryption: read.skippedByReason?.appBoundEncryption ?? 0,
      decryptFailed: read.skippedByReason?.decryptFailed ?? 0,
      partitionUnsupported: read.skippedByReason?.partitionUnsupported ?? 0,
      writeFailed,
    },
    importedGoogle: [...importedHosts].some(
      (host) => host === GOOGLE_SITE || host.endsWith(`.${GOOGLE_SITE}`),
    ),
    // SCIENT-FORK:END
  } satisfies BrowserImportResult;
});

/** @public */
export const make = Effect.gen(function* BrowserImportMake() {
  const browserSession = yield* BrowserSession.BrowserSession;
  const managedPolicy = yield* DesktopManagedPolicy.DesktopManagedPolicy;
  const platform = yield* HostProcess.Platform;
  const executablePath = yield* HostProcess.ExecutablePath;
  // SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
  const environment = yield* HostProcess.Environment;
  // SCIENT-FORK:END
  const platformServices = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();
  const pathContext = yield* sourcePathContext;

  const listSources: Effect.Effect<ReadonlyArray<BrowserImportSource>> = Effect.forEach(
    BROWSER_IMPORT_SOURCES,
    Effect.fnUntraced(function* (definition) {
      const unavailable = yield* unavailableReason(definition, pathContext);
      // SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
      const throughBrowser = yield* listedThroughBrowser(definition, pathContext, unavailable);
      if (throughBrowser) return throughBrowser;
      // SCIENT-FORK:END
      return {
        id: definition.id,
        name: definition.name,
        profiles:
          unavailable === undefined ? yield* listSourceProfiles(definition, pathContext) : [],
        ...(unavailable === undefined ? {} : { unavailable }),
      } satisfies BrowserImportSource;
    }),
  ).pipe(Effect.provide(platformServices));

  // SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
  /** Writes what was read into the target profile, whichever way it was read. */
  const store = Effect.fn("BrowserImport.store")(function* (
    definition: BrowserImportSourceDefinition,
    result: CookieReadResult,
    input: {
      readonly input: BrowserImportInput;
      readonly scope: string;
      readonly persistent: boolean;
      readonly namespace?: BrowserSession.BrowserSessionPartitionNamespace;
      readonly mayWrite?: Effect.Effect<boolean>;
    },
  ) {
    // Read, and maybe waited on the OS meanwhile: asked once more at the write (round 6f).
    if (input.mayWrite && !(yield* input.mayWrite))
      return yield* new BrowserImportFailedError({
        sourceId: definition.id,
        reason: "writeFailed",
        cause: "It no longer stands.",
      });
    const session = yield* browserSession
      .getSession(input.scope, input.persistent, input.namespace)
      .pipe(
        Effect.mapError(
          (cause) =>
            new BrowserImportFailedError({
              sourceId: definition.id,
              reason: "sessionUnavailable",
              cause,
            }),
        ),
      );

    // Chromium serializes writes; a rejected cookie should not prevent the others.
    // A refresh leaves working sign-ins alone.
    return yield* writeCookies(session, result, input.input.keepSites, (cookie) =>
      Effect.tryPromise({
        try: () =>
          withCookieDebugger(session, (send) =>
            setCookies(send, [sessionCookieFromImported(cookie)]),
          ),
        catch: (cause) =>
          new BrowserCookieWriteError({ url: cookie.url, cookieName: cookie.name, cause }),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
  });
  // SCIENT-FORK:END

  const importCookies = Effect.fn("BrowserImport.importCookies")(function* (input: {
    readonly input: BrowserImportInput;
    readonly scope: string;
    readonly persistent: boolean;
    readonly namespace?: BrowserSession.BrowserSessionPartitionNamespace;
    // SCIENT-FORK:START — Scient Accounts: background jobs may never trigger browser prompts.
    readonly mayWrite?: Effect.Effect<boolean>;
    readonly automatic?: boolean;
    // SCIENT-FORK:END
  }) {
    yield* checkBrowserImportPolicy(managedPolicy.read);
    const definition = BROWSER_IMPORT_SOURCES.find(
      (candidate) => candidate.id === input.input.sourceId,
    );
    if (!definition) {
      return yield* new BrowserImportFailedError({
        sourceId: input.input.sourceId,
        reason: "unknownSource",
      });
    }

    const blocked = yield* unavailableReason(definition, pathContext).pipe(
      Effect.provide(platformServices),
    );
    // SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
    const throughBrowser = yield* readThroughBrowser(definition, pathContext, {
      unavailable: blocked,
      sourceProfileDirectory: input.input.sourceProfileDirectory,
      environment,
    }).pipe(Effect.provide(platformServices));
    if (throughBrowser?.ok === false)
      return yield* new BrowserImportFailedError({
        sourceId: definition.id,
        reason: throughBrowser.reason,
      });
    if (throughBrowser) return yield* store(definition, throughBrowser.read, input);
    // SCIENT-FORK:END
    if (blocked !== undefined) {
      return yield* new BrowserImportFailedError({ sourceId: definition.id, reason: blocked });
    }

    if (platform === "darwin" && definition.engine === "chromium") {
      // macOS attributes Keychain prompts and ACL grants to the executable, which differs in dev and packaged builds.
      yield* Effect.logInfo("Reading browser cookie key from the keychain", {
        sourceId: definition.id,
        executablePath,
      });
    }

    // IPC profile paths must match the source's listing to prevent traversal outside browser user-data.
    const sourceProfiles = yield* listSourceProfiles(definition, pathContext).pipe(
      Effect.provide(platformServices),
    );
    const requestedProfile = sourceProfiles.find(
      (profile) => profile.directory === input.input.sourceProfileDirectory,
    );
    if (requestedProfile === undefined) {
      return yield* new BrowserImportFailedError({
        sourceId: definition.id,
        reason: "unknownSourceProfile",
      });
    }

    // SCIENT-FORK:START — Scient Accounts: require a native decision for this listed profile.
    if (
      platform === "darwin" &&
      definition.engine === "chromium" &&
      !(yield* authorizeBrowserImport(
        { browser: definition.name, directory: requestedProfile.directory, kind: "sign-ins" },
        input.automatic === true || input.mayWrite !== undefined,
      ))
    ) {
      return yield* new BrowserImportFailedError({
        sourceId: definition.id,
        reason: "needsKeychainApproval",
      });
    }
    // SCIENT-FORK:END

    // Re-resolve listed paths because Chromium jars may be under Network/.
    const databasePath = yield* resolveCookieDatabase(
      definition,
      pathContext,
      requestedProfile.directory,
    ).pipe(Effect.provide(platformServices));
    if (databasePath === undefined) {
      return yield* new BrowserImportFailedError({ sourceId: definition.id, reason: "readFailed" });
    }

    const userDataDirectory = definition.userDataDirectory(pathContext);
    const read: Effect.Effect<
      CookieReadResult,
      ChromiumCookieReadError | FirefoxCookieReadError | SafariCookieReadError,
      FileSystem.FileSystem | Path.Path | Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
    > =
      definition.engine === "safari"
        ? readSafariCookies(databasePath).pipe(
            Effect.map((cookies) => ({ cookies, undecryptable: 0, undecryptableHosts: [] })),
          )
        : definition.engine === "firefox"
          ? readFirefoxCookies(databasePath).pipe(
              Effect.map((cookies) => ({ cookies, undecryptable: 0, undecryptableHosts: [] })),
            )
          : readChromiumCookies({
              cookieDatabasePath: databasePath,
              keychainService: definition.keychainService,
              keychainAccount: definition.keychainAccount,
              linuxSecretApplication: definition.linuxSecretApplication,
              ...(platform === "win32" && userDataDirectory !== undefined
                ? {
                    windowsLocalStatePath: pathContext.path.join(userDataDirectory, "Local State"),
                  }
                : {}),
              platform,
            });

    const result = yield* read.pipe(
      Effect.scoped,
      Effect.provide(platformServices),
      Effect.catchTags({
        ChromiumCookieReadError: (cause) =>
          Effect.fail(
            new BrowserImportFailedError({ sourceId: definition.id, reason: cause.reason, cause }),
          ),
        FirefoxCookieReadError: (cause) =>
          Effect.fail(
            new BrowserImportFailedError({ sourceId: definition.id, reason: "readFailed", cause }),
          ),
        SafariCookieReadError: (cause) =>
          Effect.fail(
            new BrowserImportFailedError({ sourceId: definition.id, reason: cause.reason, cause }),
          ),
      }),
    );

    // SCIENT-FORK:START — Scient Accounts: Windows Chromium sign-ins come through the browser itself.
    return yield* store(definition, result, input);
    // SCIENT-FORK:END
  });

  return BrowserImport.of({ listSources, importCookies });
});

export const layer = Layer.effect(BrowserImport, make);

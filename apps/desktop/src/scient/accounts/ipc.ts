import { makeDetailDelivery, signatureThumbnail } from "./detailDelivery.ts";
import { prepareOperationBrowser } from "./operationBrowser.ts";
import {
  Enrollment,
  enrollHuji,
  finishHujiTrial,
  hujiClosedAt,
  type HujiStage,
} from "./hujiEnrollment.ts";
import { previewOwner } from "../multiWindow/previewHostWindows.ts";
import { previewSurfaceFrame, previewSurfaceLayouts } from "../multiWindow/nativePreview.ts";
import { decodeCodeOffer, makeCodeOffers } from "./codeOffers.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Local restart request binds the vault marker to a native confirmation.
import {
  AccountPageOffer,
  AccountSetupPage,
  HujiTrialStop,
  ProfileOperationId,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId, DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { BrowserImportSourceId } from "@t3tools/contracts/browserImport";
import { PRIMARY_LOCAL_ENVIRONMENT_ID, DesktopPreviewTabInputSchema } from "@t3tools/contracts/ipc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopCapturedSignIn,
  DesktopHujiIdTyped,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import * as Electron from "electron";
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { readBrowserPasswords } from "./browserPasswords.ts";
import { inJarTurn } from "./jarTurns.ts";
import { importPasswordsHere, writeCheckFor } from "./ownBackend.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DesktopIpc, type DesktopIpcInvokeEvent } from "../../ipc/DesktopIpc.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { appWindowForSender } from "../multiWindow/appWindows.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { BrowserDownloads } from "../browser/BrowserDownloads.ts";
import { safeHttpOrigin } from "../../preview/FaviconCapture.ts";
import { resolvePartitionScope } from "../../ipc/methods/preview.ts";
import { chromeRegistries } from "@t3tools/shared/scientChromeRelay";
import {
  existingChromeExtension,
  prepareChromeExtension,
  revealChromeExtension,
} from "./chromeSetup.ts";
import { chromeProfiles, openChromeSettings } from "./chromeProfiles.ts";
import { discoverSourceProfiles } from "./sourceProfiles.ts";
import { BROWSER_IMPORT_SOURCES, sourcePathContext } from "../../preview/BrowserImport/Sources.ts";
import { throughBrowserIsOn } from "./browserConnectionImport.ts";
import { makeSiteIcons } from "./siteIcons.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { groupSignedInSites } from "./signedInSites.ts";
import {
  FillMainInput,
  ReadSessionsInput,
  fillMain,
  readSessions,
  removeSiteCookies,
  signOutMainSite,
  startAfresh,
  underMainLock,
  WithdrawMainInput,
  withdrawFromMain,
} from "./mainFill.ts";
import {
  loginFillScript,
  loginFormReportScript,
  pageSecretsScript,
  PRELOAD_WORLD_ID,
  signInPageReportScript,
  staySignedInScript,
  submitPageLookScript,
} from "./loginFields.ts";
import { walkToPasswordPage, type WalkTab } from "./passwordPageWalk.ts";
import { passwordPageScript } from "@t3tools/shared/scientSetupPage";
import { pageSealKey, sealPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import { watchBeforeRequest } from "../../preview/sessionWebRequest.ts";
import {
  armFill,
  submitAnswer,
  submitSeen,
  type SubmitLook,
  type SubmitTab,
} from "./submitAnswers.ts";
import {
  ChromeSignInInput,
  chromeSignIn,
  chromeSignInBrowser,
  endChromeSignIn,
  signInFolder,
  type SignInHost,
} from "./chromeSignIn.ts";
import { forgetSignInWindow, WINDOW_SIZE } from "./chromeWindow.ts";
import { accountsSessionIdentity } from "./sessionIdentity.ts";
import { browserExtensions } from "../browserExtensions/current.ts";
import {
  copyProfileCookies,
  undoProfileCopy,
  signOutSiteKept,
  loadProfileGenerations,
  profileGeneration,
  restoreSignOutCookies,
  setProfileGenerations,
  setSaveDeadlines,
  sweepSignOutSaves,
} from "./profileData.ts";
import { siteCookieRemovals } from "./signedInSites.ts";
import { withCookieDebugger } from "./sessionCookies.ts";
import { undoEncryption } from "./protectedStore.ts";
import { cookieDigest } from "./cookieDigest.ts";
import { DesktopAccountsError } from "./errors.ts";
import { accountsOwner } from "./accountsOwner.ts";
import { onGoogleActivity, readGoogleSessions } from "./googleSessions.ts";
import { isPublicHttps, quietVisit } from "./quietVisit.ts";
import * as Channels from "./protocol.ts";
import { hasMacPermissionBundle, MacPermissions } from "../../permissions/MacPermissions.ts";
import { appBundleOf, askForMessages, FULL_DISK_ACCESS_URL } from "./fullDiskAccess.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";

const Value = Schema.String.check(Schema.isMaxLength(65_536));
const Fill = Schema.Struct({
  tabId: DesktopPreviewTabInputSchema.fields.tabId,
  expectedOrigin: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
  username: Schema.optional(Value),
  usernameExpected: Schema.optional(Value),
  otherUsername: Schema.optional(Value),
  password: Schema.optional(Value),
  otp: Schema.optional(Value),
  otpExpected: Schema.optional(Schema.String.check(Schema.isMaxLength(16))),
  passwordExpected: Schema.optional(Value),
  newPassword: Schema.optional(Value),
  documentId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  automatic: Schema.optional(Schema.Boolean),
  submit: Schema.optional(Schema.Boolean),
  hujiStep: Schema.optional(Schema.Literals(["sms", "otp"])),
  hujiId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  hujiEmail: Schema.optional(Schema.String.check(Schema.isMaxLength(320))),
  hujiCode: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  hujiCodeExpected: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
const Sites = Schema.Struct({
  profileId: BrowserProfileId,
  environmentId: Schema.optional(EnvironmentId),
  /** Round 6d: the data an operation was done in, and its destination's; its writes go there. */
  generation: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  intoGeneration: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
const Capture = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(2048)),
  path: Schema.String.check(Schema.isMaxLength(2048)),
  step: Schema.Literals(["password", "username", "huji-id", "huji-confirmed", "huji-page"]),
  username: Value,
  password: Value,
  newPassword: Schema.optional(Value),
  hujiId: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{9}$/))),
  page: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
});

const decodeTrialResult = Schema.decodeUnknownOption(
  Schema.Struct({
    trialId: Schema.String,
    success: Schema.Boolean,
    stop: Schema.optionalKey(HujiTrialStop),
  }),
);
const decodeEnrollment = Schema.decodeUnknownOption(Enrollment);
const decodeFill = Schema.decodeUnknownOption(Fill);
const decodeSites = Schema.decodeUnknownOption(Sites);
const SignOut = Schema.Struct({
  ...Sites.fields,
  site: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253)),
});
const decodeSignOut = Schema.decodeUnknownOption(SignOut);
const decodeQuietVisit = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Sites.fields,
    url: Schema.String.check(Schema.isMaxLength(2048), Schema.isPattern(/^https:\/\//)),
  }),
);
const decodeCapture = Schema.decodeUnknownOption(Capture);

type AccountsInvokeEvent = DesktopIpcInvokeEvent & { readonly senderFrame?: unknown };

const appWindowSender = Effect.fn("DesktopAccounts.appWindowSender")(function* (
  event?: AccountsInvokeEvent,
) {
  const sender = yield* appWindowForSender(yield* ElectronWindow, event?.sender.id);
  return (
    event !== undefined &&
    Option.isSome(sender) &&
    "senderFrame" in event &&
    event.senderFrame === sender.value.webContents.mainFrame
  );
});

const unavailable = () => new DesktopAccountsError({});

/** A script's result, from the guest page's isolated world. */
const inPage = (contents: Electron.WebContents, code: string) =>
  Effect.tryPromise({
    try: () => contents.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code }]),
    catch: unavailable,
  });

/** The session of a profile's partition, in its current generation unless one is named. */
const profileSession = Effect.fn("DesktopAccounts.profileSession")(function* (
  environmentId: string | undefined,
  profileId: string,
  generation?: number,
) {
  const manager = yield* PreviewManager;
  const scope = resolvePartitionScope(
    environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID,
    profileId,
    ...(generation === undefined ? [] : [generation]),
  );
  return yield* manager.getBrowserSession(scope.scope, scope.persistent, scope.namespace);
});

export const fill = Effect.fn("DesktopAccounts.fill")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeFill(raw);
  if (Option.isNone(input)) return false;
  const manager = yield* PreviewManager;
  return yield* Effect.gen(function* () {
    const contents = yield* manager.accountsWebContents(input.value.tabId);
    if (contents.isDestroyed() || contents.getType() !== "webview") return false;
    if (input.value.automatic && accountsSessionIdentity(contents.session)?.persistent !== true)
      return false;
    const origin = safeHttpOrigin(contents.getURL());
    if (
      origin === null ||
      (input.value.expectedOrigin !== undefined && input.value.expectedOrigin !== origin)
    )
      return false;
    // A saved password typed into a sign-in form: its submit's own request is watched for from
    // before the fill, since the fill may submit the form itself.
    const { newPassword, password, documentId } = input.value;
    if (newPassword === undefined && password !== undefined && documentId !== undefined)
      armFill(
        submitTab(contents),
        contents.session,
        (urls, look) => watchBeforeRequest(contents.session, urls, look),
        { origin, documentId, password },
      );
    const filled = yield* Effect.tryPromise({
      try: () =>
        contents
          .executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [
            { code: loginFillScript(input.value, origin, input.value) },
          ])
          .then((result: unknown) => {
            const filled =
              result === true || result === "submitted" ? (result as true | "submitted") : false;
            if (filled && input.value.password !== undefined)
              answerStaySignedInNext(contents, origin);
            return filled;
          }),
      catch: unavailable,
    });
    // A new password the desktop typed: its own request is watched for from now on.
    if (filled && newPassword !== undefined && documentId !== undefined)
      armFill(
        submitTab(contents),
        contents.session,
        (urls, look) => watchBeforeRequest(contents.session, urls, look),
        { origin, documentId, password: newPassword },
      );
    return filled;
  }).pipe(Effect.orElseSucceed(() => false));
});

/** How long after a fill Microsoft's "Stay signed in?" counts as that sign-in's next step. */
const STAY_SIGNED_IN_WINDOW_MS = 120_000;

/** The page loads that follow a password Scient filled: the first "Stay signed in?" gets Yes. */
const answerStaySignedInNext = (contents: Electron.WebContents, origin: string) => {
  const stop = () => {
    clearTimeout(expiry);
    if (!contents.isDestroyed()) contents.removeListener("did-finish-load", onLoad);
  };
  const onLoad = () => {
    if (contents.isDestroyed()) return stop();
    void contents
      .executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: staySignedInScript(origin) }])
      .then(
        (answered: unknown) => answered === true && stop(),
        () => undefined,
      );
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- Electron's page events run outside Effect.
  const expiry = setTimeout(stop, STAY_SIGNED_IN_WINDOW_MS);
  expiry.unref?.();
  contents.on("did-finish-load", onLoad);
};

export const signedInSites = Effect.fn("DesktopAccounts.signedInSites")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return [];
  const input = decodeSites(raw);
  if (Option.isNone(input)) return [];
  return yield* profileSession(input.value.environmentId, input.value.profileId).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({ try: () => session.cookies.get({}), catch: unavailable }),
    ),
    Effect.map((cookies) =>
      groupSignedInSites(
        cookies.flatMap((cookie) =>
          cookie.domain === undefined ? [] : [{ domain: cookie.domain }],
        ),
      ),
    ),
    Effect.orElseSucceed(() => []),
  );
});

const visitQuietly = Effect.fn("DesktopAccounts.visitQuietly")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeQuietVisit(raw);
  if (Option.isNone(input) || !isPublicHttps(input.value.url)) return null;
  return yield* profileSession(input.value.environmentId, input.value.profileId).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({
        try: () =>
          quietVisit(
            (url) =>
              Electron.net.request({
                url,
                session,
                credentials: "include",
                useSessionCookies: true,
                redirect: "manual",
              }),
            input.value.url,
          ),
        catch: unavailable,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );
});

const googleSessions = Effect.fn("DesktopAccounts.googleSessions")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeSites(raw);
  if (Option.isNone(input)) return null;
  return yield* profileSession(input.value.environmentId, input.value.profileId).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({ try: () => readGoogleSessions(session), catch: unavailable }),
    ),
    Effect.orElseSucceed(() => null),
  );
});

export const cookieMetadata = Effect.fn("DesktopAccounts.cookieMetadata")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeSites(raw);
  if (Option.isNone(input)) return null;
  return yield* profileSession(input.value.environmentId, input.value.profileId).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({ try: () => session.cookies.get({}), catch: unavailable }),
    ),
    Effect.map((cookies) =>
      cookies.flatMap((cookie) =>
        cookie.domain === undefined
          ? []
          : [
              {
                domain: cookie.domain,
                httpOnly: cookie.httpOnly === true,
                ...(cookie.expirationDate === undefined ? {} : { expires: cookie.expirationDate }),
                name: cookie.name,
                path: cookie.path ?? "/",
                digest: cookieDigest(cookie.value),
              },
            ],
      ),
    ),
    Effect.orElseSucceed(() => null),
  );
});

const signOutSite = Effect.fn("DesktopAccounts.signOutSite")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeSignOut(raw);
  if (Option.isNone(input)) return false;
  return yield* profileSession(input.value.environmentId, input.value.profileId).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({
        try: () => removeSiteCookies(session, input.value.site),
        catch: unavailable,
      }),
    ),
    Effect.orElseSucceed(() => false),
  );
});

// Round 6b: Clear's generations, a sign-out kept for Undo, and the purge after the hour.
const decodeGenerations = Schema.decodeUnknownOption(
  Schema.Struct({
    environmentId: Schema.optional(EnvironmentId),
    generations: Schema.Record(Schema.String, Schema.Int),
  }),
);
const profileGenerations = Effect.fn("DesktopAccounts.profileGenerations")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeGenerations(raw);
  if (Option.isNone(input)) return false;
  return setProfileGenerations(
    input.value.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID,
    input.value.generations,
  );
});
// Round 6e: Undo saves go by their receipts' deadlines, never by their age.
const decodeDeadlines = Schema.decodeUnknownOption(
  Schema.Struct({
    deadlines: Schema.Record(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
      Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
    ),
  }),
);
export const undoDeadlines = Effect.fn("DesktopAccounts.undoDeadlines")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeDeadlines(raw);
  if (Option.isNone(input)) return false;
  const entries = Object.entries(input.value.deadlines).slice(0, 1000);
  const deadlines: Record<string, number | null> = {};
  for (const [operationId, until] of entries) {
    const ms = until === null ? null : Date.parse(until);
    if (ms === null || Number.isFinite(ms)) deadlines[operationId] = ms;
  }
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.try({
    try: () => {
      setSaveDeadlines(environment.stateDir, deadlines, now);
      return true;
    },
    catch: () => new DesktopAccountsError({}),
  }).pipe(Effect.orElseSucceed(() => false));
});
const decodeKeptSignOut = Schema.decodeUnknownOption(
  Schema.Struct({
    ...SignOut.fields,
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
);
const encryption = undoEncryption;

/** Sign-out with Undo: the site's cookies are kept, encrypted, for the hour, then removed. */
/** Whether a cookie is one a site's sign-out removes, as Sign out decides it. */
const inSiteOf = (cookie: { readonly domain: string }, site: string) =>
  siteCookieRemovals([{ ...cookie, name: "" }], site).length > 0;
export const signOutKept = Effect.fn("DesktopAccounts.signOutKept")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeKeptSignOut(raw);
  if (Option.isNone(input)) return null;
  const { environmentId, profileId, site, operationId } = input.value;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const mayWrite = yield* writeCheckFor(environmentId, operationId, "do");
  return yield* profileSession(environmentId, profileId, input.value.generation).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({
        try: () => {
          // Through the partition's CDP: partitioned cookies are signed out and kept too.
          const signOut = () =>
            inJarTurn([session], () =>
              withCookieDebugger(session, (send) =>
                signOutSiteKept({
                  stateDir: environment.stateDir,
                  operationId,
                  send,
                  site,
                  inSite: inSiteOf,
                  encrypt: encryption()?.encrypt,
                  ...(mayWrite ? { mayWrite } : {}),
                }),
              ),
            );
          // Main's under the lock it shares with every copy into it, and starts the site afresh.
          return profileId === DEFAULT_BROWSER_PROFILE_ID
            ? underMainLock(environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID, async () => {
                const done = await signOut();
                startAfresh(session, site);
                return done;
              })
            : signOut();
        },
        catch: unavailable,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );
});
const decodeRestore = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Sites.fields,
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
);
const restoreSignOut = Effect.fn("DesktopAccounts.restoreSignOut")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeRestore(raw);
  const crypto = encryption();
  if (Option.isNone(input) || !crypto) return null;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const mayWrite = yield* writeCheckFor(input.value.environmentId, input.value.operationId, "undo");
  return yield* profileSession(
    input.value.environmentId,
    input.value.profileId,
    input.value.generation,
  ).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({
        try: () => {
          const restore = () =>
            inJarTurn([session], () =>
              withCookieDebugger(session, (send) =>
                restoreSignOutCookies(
                  environment.stateDir,
                  input.value.operationId,
                  send,
                  crypto.decrypt,
                  mayWrite,
                ),
              ),
            );
          // Main's, under the lock it shares with every copy into it.
          return input.value.profileId === DEFAULT_BROWSER_PROFILE_ID
            ? underMainLock(input.value.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID, restore)
            : restore();
        },
        catch: unavailable,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );
});
const decodePurge = Schema.decodeUnknownOption(
  Schema.Struct({ ...Sites.fields, generation: Schema.Int }),
);
/** A generation Clear or Remove left, once its Undo hour is over: emptied for good. */
const purgeProfileData = Effect.fn("DesktopAccounts.purgeProfileData")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodePurge(raw);
  if (Option.isNone(input)) return false;
  const purged = resolvePartitionScope(
    input.value.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID,
    input.value.profileId,
    input.value.generation,
  );
  (yield* BrowserDownloads).list.forget((key) => key === purged.scope);
  return yield* profileSession(
    input.value.environmentId,
    input.value.profileId,
    input.value.generation,
  ).pipe(
    Effect.flatMap((session) =>
      Effect.tryPromise({
        try: async () => {
          const { profileId, generation } = input.value;
          const environmentId = input.value.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID;
          // Clear leaves an earlier generation; only a removed profile loses its current one.
          const removed = generation === profileGeneration(environmentId, profileId);
          await browserExtensions()?.release(session, { environmentId, profileId }, removed);
          await session.clearStorageData();
          await session.clearCache();
          return true;
        },
        catch: unavailable,
      }),
    ),
    Effect.orElseSucceed(() => false),
  );
});

const decodeCopy = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Sites.fields,
    into: BrowserProfileId,
    sites: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(253)))),
    move: Schema.optional(Schema.Boolean),
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
);
/** Copy, move and merge between two of this desktop's partitions (round 6b). */
const copyProfileSites = Effect.fn("DesktopAccounts.copyProfileSites")(
  function* (raw: unknown, event?: AccountsInvokeEvent) {
    if (!(yield* appWindowSender(event))) return null;
    const input = decodeCopy(raw);
    if (Option.isNone(input)) return null;
    const { environmentId, profileId, into, sites, move, operationId } = input.value;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const from = yield* profileSession(environmentId, profileId, input.value.generation);
    const to = yield* profileSession(environmentId, into, input.value.intoGeneration);
    const mayWrite = yield* writeCheckFor(environmentId, operationId, "do");
    return yield* Effect.tryPromise({
      // Each partition through its own CDP: Electron's cookie API can't name a partition.
      try: () =>
        inJarTurn([from, to], () =>
          withCookieDebugger(from, (fromSend) =>
            withCookieDebugger(to, (intoSend) =>
              copyProfileCookies({
                stateDir: environment.stateDir,
                operationId,
                from: fromSend,
                into: intoSend,
                sites,
                inSite: inSiteOf,
                move: move === true,
                crypto: encryption(),
                ...(mayWrite ? { mayWrite } : {}),
              }),
            ),
          ),
        ),
      catch: unavailable,
    }).pipe(Effect.orElseSucceed(() => null));
  },
  Effect.orElseSucceed(() => null),
);
const decodeUndoCopy = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Sites.fields,
    into: BrowserProfileId,
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
);
const undoProfileCopyHandler = Effect.fn("DesktopAccounts.undoProfileCopy")(
  function* (raw: unknown, event?: AccountsInvokeEvent) {
    if (!(yield* appWindowSender(event))) return null;
    const input = decodeUndoCopy(raw);
    const crypto = encryption();
    if (Option.isNone(input) || !crypto) return null;
    const { environmentId, profileId, into, operationId } = input.value;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const from = yield* profileSession(environmentId, profileId, input.value.generation);
    const to = yield* profileSession(environmentId, into, input.value.intoGeneration);
    const mayWrite = yield* writeCheckFor(environmentId, operationId, "undo");
    return yield* Effect.tryPromise({
      try: () =>
        inJarTurn([from, to], () =>
          withCookieDebugger(from, (fromSend) =>
            withCookieDebugger(to, (intoSend) =>
              undoProfileCopy({
                stateDir: environment.stateDir,
                operationId,
                from: fromSend,
                into: intoSend,
                decrypt: crypto.decrypt,
                ...(mayWrite ? { mayWrite } : {}),
              }),
            ),
          ),
        ),
      catch: unavailable,
    }).pipe(Effect.orElseSucceed(() => null));
  },
  Effect.orElseSucceed(() => null),
);

const decodeFillMain = Schema.decodeUnknownOption(FillMainInput);
export const fillMainHandler = Effect.fn("DesktopAccounts.fillMainHandler")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeFillMain(raw);
  if (Option.isNone(input)) return null;
  const { operationId } = input.value;
  return yield* fillMain(
    input.value,
    operationId === undefined
      ? undefined
      : yield* writeCheckFor(input.value.environmentId, operationId, "do"),
  );
});

const decodeReadSessions = Schema.decodeUnknownOption(ReadSessionsInput);
const readSessionsHandler = Effect.fn("DesktopAccounts.readSessionsHandler")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeReadSessions(raw);
  if (Option.isNone(input)) return null;
  return yield* readSessions(input.value);
});

const decodeSignOutMain = Schema.decodeUnknownOption(
  Schema.Struct({ site: SignOut.fields.site, environmentId: Schema.optional(EnvironmentId) }),
);
const signOutMainHandler = Effect.fn("DesktopAccounts.signOutMainHandler")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeSignOutMain(raw);
  if (Option.isNone(input)) return false;
  return yield* signOutMainSite(
    input.value.site,
    input.value.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID,
  ).pipe(Effect.orElseSucceed(() => false));
});

const decodeWithdrawMain = Schema.decodeUnknownOption(WithdrawMainInput);
export const withdrawFromMainHandler = Effect.fn("DesktopAccounts.withdrawFromMainHandler")(
  function* (raw: unknown, event?: AccountsInvokeEvent) {
    if (!(yield* appWindowSender(event))) return null;
    const input = decodeWithdrawMain(raw);
    if (Option.isNone(input)) return null;
    return yield* withdrawFromMain(input.value);
  },
);

const decodeChromeSignIn = Schema.decodeUnknownOption(ChromeSignInInput);
const decodeEndChromeSignIn = Schema.decodeUnknownOption(
  Schema.Struct({
    keep: Schema.Boolean,
    attemptId: Schema.String.check(Schema.isMaxLength(128)),
  }),
);
const chromeSignInHandler = Effect.fn("DesktopAccounts.chromeSignInHandler")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  const input = decodeChromeSignIn(raw);
  if (!(yield* appWindowSender(event)) || Option.isNone(input)) return { outcome: "failed" };
  const window = yield* appWindowForSender(yield* ElectronWindow, event?.sender.id);
  const platform = yield* HostProcess.Platform;
  return yield* chromeSignIn(
    input.value,
    Option.isSome(window) ? signInHost(window.value, platform) : undefined,
  );
});

/**
 * The browser opens centred over Scient's window; full screen, macOS switches to it instead, as no
 * other app's window can cover a full-screen one. Scient comes back when the sign-in ends.
 */
const signInHost = (window: Electron.BrowserWindow, platform: NodeJS.Platform): SignInHost => {
  const bounds = window.getBounds();
  return {
    position: window.isFullScreen()
      ? undefined
      : {
          x: bounds.x + (bounds.width - WINDOW_SIZE.width) / 2,
          y: bounds.y + (bounds.height - WINDOW_SIZE.height) / 2,
        },
    focus: () => {
      if (window.isDestroyed()) return;
      if (platform === "darwin") Electron.app.focus({ steal: true });
      window.focus();
    },
  };
};

const decodeForget = Schema.decodeUnknownOption(
  Schema.Struct({ profileId: BrowserProfileId, since: Schema.optional(Schema.String) }),
);
/** Forget the sign-in window of a profile: its folder, and the sign-ins the browser kept there. */
const forgetChromeSignIn = Effect.fn("DesktopAccounts.forgetChromeSignIn")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeForget(raw);
  if (Option.isNone(input)) return false;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const folder = signInFolder(environment.stateDir, input.value.profileId);
  // Not while its window is open, and not over a sign-in made there since `since`.
  return yield* Effect.promise(() => forgetSignInWindow(folder, input.value.since));
});

const localChromeDirectories = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  return yield* Effect.promise(() => chromeRegistries(home, env, environment.stateDir));
});

const existingChrome = Effect.fn("DesktopAccounts.existingChromeExtension")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || raw !== undefined) return null;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  return yield* Effect.promise(() => existingChromeExtension(environment, env));
});

const prepareChrome = Effect.fn("DesktopAccounts.prepareChromeExtension")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || raw !== undefined) return { status: "failed" } as const;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  return yield* Effect.promise((signal) => prepareChromeExtension(environment, env, signal));
});

const revealChrome = Effect.fn("DesktopAccounts.revealChromeExtension")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || raw !== undefined) return false;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  return yield* Effect.promise(() =>
    revealChromeExtension(environment, (folder) => Electron.shell.showItemInFolder(folder), env),
  );
});

const listChrome = Effect.fn("DesktopAccounts.chromeProfiles")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || raw !== undefined) return [];
  const directories = yield* localChromeDirectories;
  return yield* Effect.promise((signal) => chromeProfiles(directories, signal));
});

const openChrome = Effect.fn("DesktopAccounts.openChromeSettings")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || typeof raw !== "string") return false;
  const directories = yield* localChromeDirectories;
  return yield* Effect.promise((signal) => openChromeSettings(directories, raw, signal));
});

const sourceProfiles = Effect.fn("DesktopAccounts.discoverProfiles")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event)) || raw !== undefined) return [];
  return yield* discoverSourceProfiles();
});

const decodeSourceId = Schema.decodeUnknownOption(BrowserImportSourceId);
/** Whether a browser that hands its cookies over itself has remote debugging on; never asks. */
const browserConnection = Effect.fn("DesktopAccounts.browserConnection")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const sourceId = decodeSourceId(raw);
  const definition = Option.isSome(sourceId)
    ? BROWSER_IMPORT_SOURCES.find(({ id }) => id === sourceId.value)
    : undefined;
  if (definition === undefined) return null;
  const on = yield* throughBrowserIsOn(definition, yield* sourcePathContext);
  return on === undefined ? null : { on };
});

/**
 * Sign-in codes' one-click way to Full Disk Access, on the Mac that reads them: Messages is asked
 * first so macOS lists Scient. The helper closes once Messages is readable.
 */
const openFullDiskAccess = Effect.fn("DesktopAccounts.openFullDiskAccess")(function* (
  _raw: unknown,
  event?: AccountsInvokeEvent,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (!(yield* appWindowSender(event)) || environment.platform !== "darwin") return false;
  const owner = Electron.BrowserWindow.getFocusedWindow();
  yield* Effect.promise(() => askForMessages());
  const opened = yield* Effect.promise(() =>
    Electron.shell.openExternal(FULL_DISK_ACCESS_URL).then(
      () => true,
      () => false,
    ),
  );
  if (opened && hasMacPermissionBundle(environment)) {
    yield* (yield* MacPermissions).showHelper("full-disk-access", owner, () => askForMessages());
  } else {
    const bundle = appBundleOf(process.execPath);
    if (bundle !== undefined) yield* Effect.sync(() => Electron.shell.showItemInFolder(bundle));
  }
  return opened;
});

/** Restart Scient: for the rare grant a fresh reader still doesn't see. */
const relaunch = Effect.fn("DesktopAccounts.relaunch")(function* (
  _raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch("full-disk-access");
  return true;
});

const decodePasswordSource = Schema.decodeUnknownOption(
  Schema.Struct({
    sourceId: BrowserImportSourceId,
    directory: Schema.String.check(Schema.isMaxLength(256)),
    profileId: Schema.optional(BrowserProfileId),
    refresh: Schema.optional(Schema.Literal(true)),
    operationId: Schema.optional(ProfileOperationId),
  }),
);
/**
 * A Chromium profile's saved passwords, read from a snapshot and handed by this process straight
 * to its own backend's Accounts (round 6f): the page never holds them, nor picks where they go.
 */
export const importBrowserPasswordsHere = Effect.fn("DesktopAccounts.importBrowserPasswords")(
  function* (raw: unknown, event?: AccountsInvokeEvent) {
    if (!(yield* appWindowSender(event))) return null;
    const decoded = decodePasswordSource(raw);
    if (Option.isNone(decoded)) return null;
    const { sourceId, directory, profileId, refresh, operationId } = decoded.value;
    const csv = yield* readBrowserPasswords(sourceId, directory).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!csv) return null;
    const reply = yield* importPasswordsHere({
      format: "chrome",
      content: csv.content,
      origin: "browser",
      ...(profileId ? { profileId } : {}),
      ...(refresh ? { refresh } : {}),
      ...(operationId ? { operationId } : {}),
    });
    return reply ? { ...reply, skipped: csv.skipped } : null;
  },
);

const decodeSite = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253)),
);

export const requestVaultMove = Effect.fn("DesktopAccounts.requestVaultMove")(function* (
  file: string,
  request: string,
  confirm: (legacy: boolean) => Effect.Effect<boolean>,
) {
  const marker = yield* Effect.try({
    try: () => NodeFS.readFileSync(file),
    catch: unavailable,
  }).pipe(Effect.option);
  if (Option.isNone(marker) || marker.value.length !== 30) return false;
  const version = marker.value[0];
  if (version !== 0 && version !== 1) return false;
  if (!(yield* confirm(version === 1))) return false;
  // The restart window begins at confirmation, even if the dialog sat open for minutes.
  const now = yield* Clock.currentTimeMillis;
  const hash = NodeCrypto.createHash("sha256").update(marker.value).digest("hex");
  return yield* Effect.try({
    try: () =>
      NodeFS.writeFileSync(request, String(now + 120000) + " " + hash, {
        mode: 0o600,
        flag: "wx",
        flush: true,
      }),
    catch: unavailable,
  }).pipe(Effect.isSuccess);
});

export const installAccountsIpc = Effect.fn("DesktopAccounts.installIpc")(function* () {
  const ipc = yield* DesktopIpc;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  // Each profile's partition as its last Clear left it; sign-out saves past their hour go.
  loadProfileGenerations(environment.stateDir);
  const startedAt = yield* Clock.currentTimeMillis;
  yield* Effect.sync(() => sweepSignOutSaves(environment.stateDir, startedAt)).pipe(Effect.ignore);
  const siteIcons = yield* makeSiteIcons(
    environment.path.join(environment.stateDir, "scient", "site-icons.json"),
  );
  yield* ipc.handle({
    channel: Channels.SITE_ICON,
    handler: Effect.fn("DesktopAccounts.siteIcon")(function* (
      raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      const site = decodeSite(raw);
      if (!(yield* appWindowSender(event)) || Option.isNone(site)) return null;
      return yield* siteIcons(site.value);
    }),
  });
  yield* ipc.handle({
    channel: Channels.IMPORT_BROWSER_PASSWORDS,
    handler: importBrowserPasswordsHere,
  });
  yield* ipc.handle({ channel: Channels.EXISTING_CHROME_EXTENSION, handler: existingChrome });
  yield* ipc.handle({ channel: Channels.PREPARE_CHROME_EXTENSION, handler: prepareChrome });
  yield* ipc.handle({ channel: Channels.REVEAL_CHROME_EXTENSION, handler: revealChrome });
  yield* ipc.handle({ channel: Channels.CHROME_PROFILES, handler: listChrome });
  yield* ipc.handle({ channel: Channels.OPEN_CHROME_SETTINGS, handler: openChrome });
  yield* ipc.handle({ channel: Channels.SOURCE_PROFILES, handler: sourceProfiles });
  yield* ipc.handle({ channel: Channels.BROWSER_CONNECTION, handler: browserConnection });
  yield* ipc.handle({ channel: Channels.OPEN_FULL_DISK_ACCESS, handler: openFullDiskAccess });
  yield* ipc.handle({ channel: Channels.RELAUNCH, handler: relaunch });
  yield* ipc.handle({
    channel: Channels.MOVE_VAULT,
    handler: Effect.fn("DesktopAccounts.moveVault")(function* (
      _raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!(yield* appWindowSender(event)) || (yield* HostProcess.Platform) !== "darwin")
        return false;
      const owner = Electron.BrowserWindow.getFocusedWindow();
      if (!owner || owner.webContents.id !== event?.sender.id) return false;
      const file = environment.path.join(environment.stateDir, "secrets", "accounts-vault.bin");
      const request = environment.path.join(environment.stateDir, ".move-accounts-request");
      const accepted = yield* requestVaultMove(file, request, (legacy) =>
        Effect.tryPromise({
          try: async () => {
            const answer = await Electron.dialog.showMessageBox(owner, {
              type: "question",
              message: legacy
                ? "Restart Scient and switch this vault to Scient Credentials?"
                : "Restart Scient and move this file vault to Scient Credentials?",
              detail:
                "Your Mac will ask you to confirm. Scient will encrypt this vault with a new Keychain key and verify the copy before replacing the original. Older versions of Scient and the CLI can’t open the upgraded vault. Existing backups keep their original protection.",
              buttons: ["Cancel", legacy ? "Restart and switch" : "Restart and move"],
              defaultId: 0,
              cancelId: 0,
            });
            return answer.response === 1 && !owner.isDestroyed();
          },
          catch: () => false,
        }).pipe(Effect.orElseSucceed(() => false)),
      );
      if (!accepted) return false;
      yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch("accounts-keychain");
      return true;
    }),
  });
  yield* ipc.handle({ channel: Channels.SIGNED_IN_SITES, handler: signedInSites });
  yield* ipc.handle({ channel: Channels.COOKIE_METADATA, handler: cookieMetadata });
  yield* ipc.handle({ channel: Channels.GOOGLE_SESSIONS, handler: googleSessions });
  yield* ipc.handle({ channel: Channels.QUIET_VISIT, handler: visitQuietly });
  yield* ipc.handle({ channel: Channels.SIGN_OUT_SITE, handler: signOutSite });
  yield* ipc.handle({ channel: Channels.PROFILE_GENERATIONS, handler: profileGenerations });
  yield* ipc.handle({ channel: Channels.SAVE_DEADLINES, handler: undoDeadlines });
  yield* ipc.handle({ channel: Channels.SIGN_OUT_KEPT, handler: signOutKept });
  yield* ipc.handle({ channel: Channels.RESTORE_SIGN_OUT, handler: restoreSignOut });
  yield* ipc.handle({ channel: Channels.PURGE_PROFILE_DATA, handler: purgeProfileData });
  yield* ipc.handle({ channel: Channels.COPY_PROFILE_SITES, handler: copyProfileSites });
  yield* ipc.handle({ channel: Channels.UNDO_PROFILE_COPY, handler: undoProfileCopyHandler });
  yield* ipc.handle({ channel: Channels.FILL_MAIN, handler: fillMainHandler });
  yield* ipc.handle({ channel: Channels.READ_SESSIONS, handler: readSessionsHandler });
  yield* ipc.handle({ channel: Channels.SIGN_OUT_MAIN_SITE, handler: signOutMainHandler });
  yield* ipc.handle({ channel: Channels.WITHDRAW_FROM_MAIN, handler: withdrawFromMainHandler });
  yield* ipc.handle({
    channel: Channels.ACCOUNTS_OWNER,
    handler: Effect.fn("DesktopAccounts.accountsOwner")(function* (
      _raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!(yield* appWindowSender(event))) return false;
      return accountsOwner(yield* (yield* ElectronWindow).appWindows) === event?.sender.id;
    }),
  });
  yield* ipc.handle({
    channel: Channels.CHROME_SIGN_IN_BROWSER,
    handler: Effect.fn("DesktopAccounts.chromeSignInBrowser")(function* (
      _raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!(yield* appWindowSender(event))) return null;
      return yield* chromeSignInBrowser;
    }),
  });
  yield* ipc.handle({ channel: Channels.CHROME_SIGN_IN, handler: chromeSignInHandler });
  yield* ipc.handle({ channel: Channels.FORGET_CHROME_SIGN_IN, handler: forgetChromeSignIn });
  yield* ipc.handle({
    channel: Channels.END_CHROME_SIGN_IN,
    handler: Effect.fn("DesktopAccounts.endChromeSignInHandler")(function* (
      raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!(yield* appWindowSender(event))) return false;
      if (typeof raw === "boolean") return yield* endChromeSignIn(raw);
      const ending = decodeEndChromeSignIn(raw);
      if (Option.isNone(ending)) return false;
      return yield* endChromeSignIn(ending.value.keep, ending.value.attemptId);
    }),
  });
  yield* ipc.handle({ channel: Channels.FILL, handler: fill });
  yield* ipc.handle({ channel: Channels.INSERT_DETAIL, handler: insertDetail });
  yield* ipc.handle({ channel: Channels.OFFER_CODES, handler: offerCodes });
  yield* ipc.handle({ channel: Channels.LOGIN_FORM, handler: inspectLoginForm });
  yield* ipc.handle({ channel: Channels.SIGN_IN_PAGE, handler: inspectSignInPage });
  yield* ipc.handle({
    channel: Channels.ENROLL_HUJI,
    handler: Effect.fn("DesktopAccounts.enrollHuji")(function* (
      raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!(yield* appWindowSender(event))) return null;
      const owner = Electron.BrowserWindow.getFocusedWindow();
      const input = decodeEnrollment(raw);
      if (!owner || owner.webContents.id !== event?.sender.id || Option.isNone(input)) return null;
      const config = yield* (yield* (yield* DesktopBackendPool.DesktopBackendPool).primary)
        .currentConfig;
      const secret = Option.isSome(config)
        ? config.value.bootstrap.desktopPageSealSecret
        : undefined;
      if (!secret) return null;
      const clock = yield* Clock.Clock;
      const platform = yield* HostProcess.Platform;
      const native = (yield* HostProcess.Environment).SCIENT_HUJI_BROWSER !== "managed";
      const stages = new Set<HujiStage>();
      let lastStage: HujiStage | undefined;
      const dispose = native
        ? Option.getOrUndefined(
            yield* Effect.try({
              try: () => prepareOperationBrowser(Electron),
              catch: unavailable,
            }).pipe(Effect.option),
          )
        : undefined;
      return yield* Effect.tryPromise({
        try: () =>
          enrollHuji(
            owner,
            input.value,
            pageSealKey(secret),
            () => clock.currentTimeMillisUnsafe(),
            (stage) => {
              stages.add(stage);
              lastStage = stage;
            },
            platform,
          ),
        catch: unavailable,
      }).pipe(
        // A blank page does no network work. Failure to warm never prevents enrollment.
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (exit._tag === "Failure" || !exit.value?.trialId) dispose?.();
          }),
        ),
        // Older renderers expect null on close.
        Effect.map((result) =>
          result === null && input.value.reportClose
            ? { closedAt: hujiClosedAt(lastStage) }
            : result,
        ),
        Effect.ensuring(
          Effect.suspend(() =>
            Effect.annotateCurrentSpan({
              "huji.stages": [...stages].join(","),
              "huji.lastStage": lastStage ?? "starting",
            }),
          ),
        ),
      );
    }),
  });
  yield* ipc.handle({
    channel: Channels.FINISH_HUJI_TRIAL,
    handler: Effect.fn("DesktopAccounts.finishHujiTrial")(function* (
      raw: unknown,
      event?: AccountsInvokeEvent,
    ) {
      if (!event || !(yield* appWindowSender(event))) return;
      const result = decodeTrialResult(raw);
      if (Option.isSome(result)) {
        const answer = finishHujiTrial(event.sender.id, result.value);
        if (answer) return yield* Effect.promise(() => answer);
      }
    }),
  });
  yield* ipc.handle({ channel: Channels.PAGE_SECRETS, handler: readPageSecrets });
  yield* ipc.handle({ channel: Channels.SEEK_PASSWORD_PAGE, handler: seekPasswordPage });
  if (!Electron.app.isPackaged)
    yield* ipc.handle({
      channel: Channels.QUALIFY_SESSION_COPY,
      handler: Effect.fn("DesktopAccounts.qualifySessionCopyHandler")(function* (
        _raw: unknown,
        event?: AccountsInvokeEvent,
      ) {
        if (!(yield* appWindowSender(event))) return null;
        // Loaded only here: a packaged build never registers this channel.
        const { qualifySessionCopy } = yield* Effect.promise(
          () => import("./qualifySessionCopy.ts"),
        );
        return yield* Effect.promise(qualifySessionCopy);
      }),
    });
  const manager = yield* PreviewManager;
  const context = yield* Effect.context<PreviewManager | ElectronWindow>();
  const runPromise = Effect.runPromiseWith(context);
  const runSync = Effect.runSyncWith(context);
  const allowed = (event: Electron.IpcMainEvent) => {
    event.returnValue =
      isCaptureGuest(event) &&
      runSync(manager.accountsTabIdForWebContents(event.sender.id)) !== null;
  };
  const capture = (event: Electron.IpcMainEvent, raw: unknown) => {
    void runPromise(forwardCapturedSignIn(event, raw).pipe(Effect.ignore)).catch(() => undefined);
  };
  const focus = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isCaptureGuest(event) || !raw || typeof raw !== "object") return;
    void runPromise(
      Effect.gen(function* () {
        const tabId = yield* manager.accountsTabIdForWebContents(event.sender.id);
        const owner = yield* appWindowForSender(
          yield* ElectronWindow,
          previewOwner(event.sender)?.id,
        );
        const identity = accountsSessionIdentity(event.sender.session);
        const origin = safeHttpOrigin(event.sender.getURL());
        if (
          !origin ||
          !identity?.persistent ||
          !tabId ||
          Option.isNone(owner) ||
          !isCaptureGuest(event)
        )
          return;
        detailDelivery.focus(event.sender, raw);
        owner.value.webContents.send(Channels.DETAIL_FOCUS, {
          ...raw,
          tabId,
          origin,
          profileId: identity.profileId,
        });
      }),
    ).catch(() => undefined);
  };
  const codeBox = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (isCaptureGuest(event)) codeOffers.moved(event.sender, raw);
  };
  const detected = (event: Electron.IpcMainEvent) => {
    void runPromise(forwardLoginForm(event).pipe(Effect.ignore)).catch(() => undefined);
  };
  const toAppWindows = (channel: string) =>
    void runPromise(
      Effect.gen(function* () {
        for (const open of yield* (yield* ElectronWindow).appWindows)
          if (!open.webContents.isDestroyed()) open.webContents.send(channel);
      }),
    ).catch(() => undefined);
  // A window closing may move the background work: every window asks again.
  const ownerMayChange = (_event: unknown, window: Electron.BrowserWindow) =>
    window.once("closed", () => toAppWindows(Channels.ACCOUNTS_OWNER_CHANGED));
  yield* Effect.acquireRelease(
    Effect.sync(() => onGoogleActivity(() => toAppWindows(Channels.GOOGLE_ACTIVITY))),
    (off) => Effect.sync(off),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const window of Electron.BrowserWindow.getAllWindows()) ownerMayChange(null, window);
      Electron.app.on("browser-window-created", ownerMayChange);
    }),
    () => Effect.sync(() => Electron.app.removeListener("browser-window-created", ownerMayChange)),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      Electron.ipcMain.on(Channels.CAPTURE_ALLOWED, allowed);
      Electron.ipcMain.on(Channels.CAPTURE, capture);
      Electron.ipcMain.on(Channels.DETAIL_FOCUS, focus);
      Electron.ipcMain.on(Channels.CODE_BOX, codeBox);
      previewSurfaceLayouts.add(codeOffers.redraw);
      Electron.ipcMain.on(Channels.LOGIN_FORM_REPORT, detected);
    }),
    () =>
      Effect.sync(() => {
        Electron.ipcMain.removeListener(Channels.CAPTURE_ALLOWED, allowed);
        Electron.ipcMain.removeListener(Channels.CAPTURE, capture);
        Electron.ipcMain.removeListener(Channels.DETAIL_FOCUS, focus);
        Electron.ipcMain.removeListener(Channels.CODE_BOX, codeBox);
        previewSurfaceLayouts.delete(codeOffers.redraw);
        Electron.ipcMain.removeListener(Channels.LOGIN_FORM_REPORT, detected);
      }),
  );
});

const isCaptureGuest = (event: Electron.IpcMainEvent) => {
  const contents = event.sender;
  const identity = accountsSessionIdentity(contents.session);
  return (
    !contents.isDestroyed() &&
    contents.getType() === "webview" &&
    event.senderFrame === contents.mainFrame &&
    identity?.persistent === true
  );
};

/** A guest tab as the submit watch reads it: its loads, its main-frame moves, its page. */
const submitTab = (contents: Electron.WebContents): SubmitTab => ({
  id: contents.id,
  isLoading: () => contents.isDestroyed() || contents.isLoading(),
  look: async () =>
    contents.isDestroyed()
      ? null
      : ((await contents.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [
          { code: submitPageLookScript },
        ])) as SubmitLook | null),
  onNavigated: (listener) => {
    const navigated = (_event: unknown, url: string) => listener(url);
    contents.on("did-navigate", navigated);
    return () => contents.off("did-navigate", navigated);
  },
  onDestroyed: (listener) => {
    contents.once("destroyed", listener);
    return () => contents.off("destroyed", listener);
  },
});

export const forwardCapturedSignIn = Effect.fn("DesktopAccounts.forwardCapturedSignIn")(function* (
  event: Electron.IpcMainEvent,
  raw: unknown,
) {
  if (!isCaptureGuest(event)) return;
  const decoded = decodeCapture(raw);
  if (Option.isNone(decoded)) return;
  const identity = accountsSessionIdentity(event.sender.session);
  if (!identity) return;
  const manager = yield* PreviewManager;
  const windows = yield* ElectronWindow;
  const tabId = yield* manager.accountsTabIdForWebContents(event.sender.id);
  const hostWindow = yield* appWindowForSender(windows, previewOwner(event.sender)?.id);
  if (tabId === null || Option.isNone(hostWindow)) return;
  const contents = yield* manager.accountsWebContents(tabId);
  if (contents !== event.sender || !isCaptureGuest(event)) return;
  const origin = safeHttpOrigin(contents.getURL());
  if (origin === null || decoded.value.url !== origin) return;
  const { step, username, password, path, newPassword, hujiId, page } = decoded.value;
  // A typed HUJI ID is never a password. It is kept only if the next HUJI document in this tab
  // asks for HUJI's texted code (HUJI's match of ID and email). Anything else sent or shown, a
  // history restore, leaving HUJI, or closing the tab drops it; the sender's own late load doesn't.
  const hujiKey = `${tabId}\u0000${origin}`;
  const now = yield* Clock.currentTimeMillis;
  if (step === "huji-id" || step === "huji-confirmed" || step === "huji-page") {
    for (const [stale, { at }] of hujiIdsSent)
      if (now - at >= HUJI_CONFIRM_MS) hujiIdsSent.delete(stale);
    const sent = hujiIdsSent.get(hujiKey);
    if (step !== "huji-id" && sent && page !== undefined && page === sent.page) return;
    hujiIdsSent.delete(hujiKey);
    if (origin !== "https://idp.cc.huji.ac.il") return;
    if (step === "huji-id") {
      if (!hujiId || !username || !page) return;
      hujiIdsSent.set(hujiKey, { hujiId, email: username, page, at: now });
      if (!hujiTabsWatched.has(contents)) {
        hujiTabsWatched.add(contents);
        const drop = () => {
          for (const key of hujiIdsSent.keys())
            if (key.startsWith(`${tabId}\u0000`)) hujiIdsSent.delete(key);
        };
        contents.on("did-navigate", (_event, url) => {
          if (safeHttpOrigin(url) !== "https://idp.cc.huji.ac.il") drop();
        });
        contents.once("destroyed", drop);
      }
      return;
    }
    if (step === "huji-confirmed" && sent)
      hostWindow.value.webContents.send(Channels.HUJI_ID_TYPED, {
        tabId,
        profileId: identity.profileId,
        url: origin,
        hujiId: sent.hujiId,
        email: sent.email,
      } satisfies DesktopHujiIdTyped);
    return;
  }
  // A change or sign-in form was sent: its own request is looked for (see `armFill`), briefly.
  if (newPassword || password) submitSeen(contents.id);
  const key = hujiKey;
  // A username step is kept for the password step that follows, in this process: a page's own
  // memory ends with the page. It is never sent on its own.
  if (step === "username" && !newPassword) {
    // A step past its window is never carried (below), so it is not kept either.
    for (const [stale, { at }] of earlierUsernames) {
      if (now - at >= USERNAME_STEP_MS) earlierUsernames.delete(stale);
    }
    if (username) earlierUsernames.set(key, { username, at: now });
    return;
  }
  if (!password && !newPassword) return;
  const earlier = earlierUsernames.get(key);
  earlierUsernames.delete(key);
  const carried = !username && earlier && now - earlier.at < USERNAME_STEP_MS;
  hostWindow.value.webContents.send(Channels.CAPTURED, {
    url: origin,
    path,
    step: "password",
    username: carried ? earlier.username : username,
    password,
    ...(newPassword ? { newPassword } : {}),
    usernameFrom: carried ? "earlier-step" : "form",
    tabId,
    profileId: identity.profileId,
  } satisfies DesktopCapturedSignIn);
});

const USERNAME_STEP_MS = 10 * 60_000;
/** How long a HUJI texted-code request waits for HUJI's next page, a captcha included. */
const HUJI_CONFIRM_MS = 3 * 60_000;
const hujiTabsWatched = new WeakSet<Electron.WebContents>();
/** The ID and email a HUJI texted-code request sent from each tab, until HUJI's next page. */
const hujiIdsSent = new Map<
  string,
  { readonly hujiId: string; readonly email: string; readonly page: string; readonly at: number }
>();
const earlierUsernames = new Map<string, { readonly username: string; readonly at: number }>();

const FormReport = Schema.Struct({
  url: Schema.String,
  documentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  userEdited: Schema.Boolean,
  hasPassword: Schema.Boolean,
  hasValues: Schema.Boolean,
  prefilledUsername: Schema.optional(Value),
  boxes: Schema.Array(
    Schema.Struct({
      email: Schema.Boolean,
      minLength: Schema.Number,
      maxLength: Schema.Number,
      pattern: Schema.String.check(Schema.isMaxLength(1024)),
    }),
  ).check(Schema.isMaxLength(2)),
  offer: Schema.optional(AccountPageOffer),
  code: Schema.optional(Schema.Literal(true)),
  oneTimeCode: Schema.optional(Schema.Literal(true)),
  hujiStep: Schema.optional(Schema.Literals(["sms", "otp"])),
  newPassword: Schema.optional(
    Schema.Struct({
      minLength: Schema.Number,
      maxLength: Schema.Number,
      pattern: Schema.String.check(Schema.isMaxLength(1024)),
      passwordRules: Schema.String.check(Schema.isMaxLength(1024)),
      statedMinLength: Schema.Number,
      statedMaxLength: Schema.Number,
      required: Schema.Array(Schema.Literals(["lower", "upper", "digit", "symbol"])).check(
        Schema.isMaxLength(4),
      ),
      noSymbols: Schema.Boolean,
      refusal: Schema.Boolean,
    }),
  ),
});
const decodeFormReport = Schema.decodeUnknownOption(FormReport);
const TabInput = Schema.Struct({ tabId: DesktopPreviewTabInputSchema.fields.tabId });
const decodeTabInput = Schema.decodeUnknownOption(TabInput);
const readLoginForm = Effect.fn("DesktopAccounts.readLoginForm")(function* (tabId: string) {
  const manager = yield* PreviewManager;
  const contents = yield* manager.accountsWebContents(tabId);
  const identity = accountsSessionIdentity(contents.session);
  if (contents.isDestroyed() || contents.getType() !== "webview" || identity?.persistent !== true)
    return null;
  const result = yield* inPage(contents, loginFormReportScript);
  const report = decodeFormReport(result);
  if (Option.isNone(report) || report.value.url !== safeHttpOrigin(contents.getURL())) return null;
  return { ...report.value, pageUrl: contents.getURL(), tabId, profileId: identity.profileId };
});
const inspectLoginForm = Effect.fn("DesktopAccounts.inspectLoginForm")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeTabInput(raw);
  if (Option.isNone(input)) return null;
  return yield* readLoginForm(input.value.tabId).pipe(Effect.orElseSucceed(() => null));
});
const decodeSignInPageReport = Schema.decodeUnknownOption(
  Schema.Struct({
    state: Schema.Literals(["loading", "login", "code", "done"]),
    failed: Schema.Unknown,
    limited: Schema.Unknown,
    documentId: Schema.Unknown,
  }),
);
/** Where the sign-in on a Scient tab stands now, and the page it is on. */
const inspectSignInPage = Effect.fn("DesktopAccounts.inspectSignInPage")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodeTabInput(raw);
  if (Option.isNone(input)) return null;
  return yield* Effect.gen(function* () {
    const manager = yield* PreviewManager;
    const contents = yield* manager.accountsWebContents(input.value.tabId);
    if (contents.isDestroyed() || contents.getType() !== "webview") return null;
    // The answer to its last change form's own request, as read right after it came.
    const submitted = submitAnswer(contents.id);
    // Still loading by Electron's account too: the page may yet show a code box.
    if (contents.isLoading())
      return {
        state: "loading" as const,
        url: contents.getURL(),
        ...(submitted ? { submitted } : {}),
      };
    // One evaluation: each one is a round trip into the guest renderer, repeated every look.
    const report = decodeSignInPageReport(yield* inPage(contents, signInPageReportScript));
    if (Option.isNone(report)) return null;
    // `limited`: a lockout or rate-limit page, where a form shown again says nothing of the
    // password. `documentId`: an answer counts only on a page that replaced the form's own.
    const { state, failed, limited, documentId } = report.value;
    return {
      state,
      url: contents.getURL(),
      ...(failed === true ? { failed: true as const } : {}),
      ...(limited === true ? { limited: true as const } : {}),
      ...(typeof documentId === "string" ? { documentId: documentId.slice(0, 64) } : {}),
      ...(submitted ? { submitted } : {}),
    };
  }).pipe(Effect.orElseSucceed(() => null));
});
const PageSecretsInput = Schema.Struct({
  tabId: DesktopPreviewTabInputSchema.fields.tabId,
  offer: AccountPageOffer,
  documentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
const PageSecrets = Schema.Union([
  Schema.Struct({ origin: Schema.String.check(Schema.isMaxLength(2048)), setup: AccountSetupPage }),
  Schema.Struct({
    origin: Schema.String.check(Schema.isMaxLength(2048)),
    codes: Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(20)),
  }),
]);
const decodePageSecretsInput = Schema.decodeUnknownOption(PageSecretsInput);
const decodePageSecrets = Schema.decodeUnknownOption(PageSecrets);
const encodeSealedPage = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
/**
 * What a 2FA setup or backup-code page in the person's own tab shows (never an incognito one),
 * read in the isolated world, in the document its form report named only; sealed here for the
 * local backend, once, with the page's origin, the tab's profile and the document bound to it.
 */
const readPageSecrets = Effect.fn("DesktopAccounts.readPageSecrets")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return null;
  const input = decodePageSecretsInput(raw);
  if (Option.isNone(input)) return null;
  return yield* Effect.gen(function* () {
    const manager = yield* PreviewManager;
    const contents = yield* manager.accountsWebContents(input.value.tabId);
    const identity = accountsSessionIdentity(contents.session);
    if (
      contents.isDestroyed() ||
      contents.getType() !== "webview" ||
      identity?.persistent !== true ||
      !safeHttpOrigin(contents.getURL())?.startsWith("https://")
    )
      return null;
    const read = decodePageSecrets(
      yield* inPage(contents, pageSecretsScript(input.value.offer, input.value.documentId)),
    );
    // The origin the page had as it was read, which must still be the tab's: a page that moved
    // meanwhile seals nothing.
    if (Option.isNone(read)) return null;
    const { origin, ...secrets } = read.value;
    if (!origin.startsWith("https://") || safeHttpOrigin(contents.getURL()) !== origin) return null;
    // Only for the primary backend this desktop runs: the only one given the page-seal secret.
    const backend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
    const config = yield* backend.currentConfig;
    const secret = Option.isSome(config) ? config.value.bootstrap.desktopPageSealSecret : undefined;
    if (secret === undefined) return null;
    const text = yield* encodeSealedPage(secrets);
    const sealed = sealPageSecrets(
      pageSealKey(secret),
      {
        at: yield* Clock.currentTimeMillis,
        origin,
        profileId: identity.profileId,
        documentId: input.value.documentId,
        offer: input.value.offer,
      },
      text,
    );
    return sealed === undefined ? null : { sealed };
  }).pipe(Effect.orElseSucceed(() => null));
});
const SeekInput = Schema.Struct({
  tabId: DesktopPreviewTabInputSchema.fields.tabId,
  origin: Schema.String.check(Schema.isMaxLength(2048)),
});
const decodeSeekInput = Schema.decodeUnknownOption(SeekInput);
/** A Fix's walk to the site's change-password page, in the tab and on the origin it opened. */
const seekPasswordPage = Effect.fn("DesktopAccounts.seekPasswordPage")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  if (!(yield* appWindowSender(event))) return false;
  const input = decodeSeekInput(raw);
  if (Option.isNone(input)) return false;
  const origin = URL.parse(input.value.origin)?.origin;
  if (!origin?.startsWith("https://")) return false;
  return yield* Effect.gen(function* () {
    const manager = yield* PreviewManager;
    const contents = yield* manager.accountsWebContents(input.value.tabId);
    if (contents.isDestroyed() || contents.getType() !== "webview") return false;
    // A main-frame navigation's start, as a walk listener: stopping it stops the tab.
    const started = new Map<
      Parameters<WalkTab["on"]>[1],
      (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => void
    >();
    const tab: WalkTab = {
      getURL: () => contents.getURL(),
      read: () =>
        contents.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: passwordPageScript }]),
      loadURL: (url) => contents.loadURL(url),
      on: (name, listener) => {
        if (name !== "did-start-navigation") {
          contents.on(name as "will-redirect", listener);
          return;
        }
        const onStart = (
          details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
        ) => {
          if (details.isMainFrame) listener({ preventDefault: () => contents.stop() }, details.url);
        };
        started.set(listener, onStart);
        contents.on("did-start-navigation", onStart);
      },
      off: (name, listener) => {
        if (name !== "did-start-navigation") {
          contents.off(name as "will-redirect", listener);
          return;
        }
        const onStart = started.get(listener);
        if (onStart) contents.off("did-start-navigation", onStart);
        started.delete(listener);
      },
    };
    return yield* Effect.tryPromise({
      try: () => walkToPasswordPage(tab, origin),
      catch: unavailable,
    });
  }).pipe(Effect.orElseSucceed(() => false));
});
const forwardLoginForm = Effect.fn("DesktopAccounts.forwardLoginForm")(function* (
  event: Electron.IpcMainEvent,
) {
  if (!isCaptureGuest(event)) return;
  const manager = yield* PreviewManager;
  const windows = yield* ElectronWindow;
  const tabId = yield* manager.accountsTabIdForWebContents(event.sender.id);
  const hostWindow = yield* appWindowForSender(windows, previewOwner(event.sender)?.id);
  if (tabId === null || Option.isNone(hostWindow)) return;
  if ((yield* manager.accountsWebContents(tabId)) !== event.sender) return;
  const form = yield* readLoginForm(tabId);
  if (form && isCaptureGuest(event))
    hostWindow.value.webContents.send(Channels.LOGIN_FORM_DETECTED, form);
});

// Send through the frame's preload channel. Never interpolate a personal value into executable source.
function deliverDetail(wc: Electron.WebContents, token: string, value: string) {
  return new Promise<string>((resolve) => {
    const frame = wc.mainFrame;
    const finish = (result: string) => {
      clearTimeout(timer);
      Electron.ipcMain.removeListener(Channels.DETAIL_RESULT, receive);
      wc.removeListener("destroyed", gone);
      resolve(result);
    };
    const gone = () => finish("unknown");
    const receive = (event: Electron.IpcMainEvent, id: unknown, status: unknown) => {
      if (event.sender !== wc || event.senderFrame !== frame || id !== token) return;
      finish(
        status === "filled" || status === "changed" || status === "invalid" || status === "stale"
          ? status
          : "unknown",
      );
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- Bound the lifetime of these Electron event listeners.
    const timer = setTimeout(() => finish("timeout"), 5000);
    wc.once("destroyed", gone);
    Electron.ipcMain.on(Channels.DETAIL_RESULT, receive);
    try {
      frame.send(Channels.INSERT_DETAIL, token, value);
    } catch {
      finish("unknown");
    }
  });
}
const detailDelivery = makeDetailDelivery((data) => signatureThumbnail(Electron.nativeImage, data));
const decodeInsert = Schema.decodeUnknownOption(
  Schema.Struct({
    tabId: DesktopPreviewTabInputSchema.fields.tabId,
    origin: Schema.String,
    profileId: Schema.String,
    token: Schema.String,
    delivery: Schema.String.check(Schema.isMaxLength(500000)),
    review: Schema.Boolean,
  }),
);
const codeOffers = makeCodeOffers(previewSurfaceFrame);
const offerCodes = Effect.fn("DesktopAccounts.offerCodes")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  const input = decodeCodeOffer(raw);
  if (Option.isNone(input) || !event || !(yield* appWindowSender(event))) return;
  const { tabId, offer } = input.value;
  if (offer === null) {
    codeOffers.end(tabId, event.sender.id);
    return;
  }
  const guest = yield* (yield* PreviewManager)
    .accountsWebContents(tabId)
    .pipe(Effect.orElseSucceed(() => null));
  if (!guest || guest.isDestroyed()) return;
  const host = previewOwner(guest);
  if (host?.id === event.sender.id) codeOffers.offer(tabId, host, guest, offer);
});

const insertDetail = Effect.fn("DesktopAccounts.insertDetail")(function* (
  raw: unknown,
  event?: AccountsInvokeEvent,
) {
  const decoded = decodeInsert(raw);
  if (Option.isNone(decoded) || !event || !(yield* appWindowSender(event))) return "stale";
  const { tabId, origin, profileId } = decoded.value;
  const manager = yield* PreviewManager;
  return yield* Effect.gen(function* () {
    const backend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
    const config = yield* backend.currentConfig;
    const secret = Option.isSome(config) ? config.value.bootstrap.desktopPageSealSecret : undefined;
    if (!secret) return "stale";
    const wc = yield* manager.accountsWebContents(tabId);
    if (wc.isDestroyed()) return "stale";
    const owner = previewOwner(wc);
    if (
      wc.getType() !== "webview" ||
      owner?.id !== event.sender.id ||
      !Electron.BrowserWindow.fromWebContents(owner)?.isVisible() ||
      safeHttpOrigin(wc.getURL()) !== origin
    )
      return "stale";
    const identity = accountsSessionIdentity(wc.session);
    if (!identity?.persistent || identity.profileId !== profileId) return "stale";
    const now = yield* Clock.currentTimeMillis;
    const delivery = yield* Effect.try({
      try: () => detailDelivery.open(wc, decoded.value, pageSealKey(secret), now),
      catch: unavailable,
    });
    if (!delivery) return "stale";
    if (delivery.preview !== undefined) return { preview: delivery.preview };
    return yield* Effect.promise(() => deliverDetail(wc, decoded.value.token, delivery.value));
  }).pipe(Effect.orElseSucceed(() => "stale"));
});

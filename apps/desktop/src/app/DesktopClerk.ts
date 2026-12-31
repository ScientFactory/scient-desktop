import * as Clock from "effect/Clock";
import { SCIENT_CODEX_SUBSCRIPTION_SHARING_ENABLED } from "@t3tools/shared/scientCodexPolicy";
import { createClerkBridge } from "@clerk/electron";
import * as NodeURL from "node:url";
import { storage } from "@clerk/electron/storage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { msg } from "gt-i18n";

import { codexAuthDeliveryUrl, readCodexAuthHandoff } from "@t3tools/shared/codexAuthHandoff";
import { receiveCodexAuthCallback, CodexAuthCallbackError } from "./CodexAuthCallback.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { m } from "../i18n/messages.ts";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";
// SCIENT-FORK:START — registered app identity and local draft-link policy.
import { scientPromptLinkAppPath as promptLinkAppPath } from "@t3tools/shared/scientPromptLinks";
// SCIENT-FORK:END
import { readPairingAppLink } from "@t3tools/shared/remote";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isExecutableFileWithNode } from "@t3tools/shared/shell";
import { clerkFrontendApiHostnameFromPublishableKey } from "@t3tools/shared/relayAuth";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopUserData from "./DesktopUserData.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopState from "./DesktopState.ts";
// SCIENT-FORK:START clerk-sign-in-return
import { clerkSignInReturnPort, createClerkBridgeWithSignInReturn } from "./ClerkSignInReturn.ts";
// SCIENT-FORK:END clerk-sign-in-return
// SCIENT-FORK:START — a window opened while running in the background is shown once ready.
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import { isAwaitingFirstReveal } from "../scient/backgroundRunning/firstReveal.ts";
// SCIENT-FORK:END
// SCIENT-FORK: an activation this run must keep holds off an install at launch.
import { noteExternalActivation } from "../scient/automaticUpdates/launchActivation.ts";
import {
  appendPendingActivation,
  evaluateSessionLiveness,
  mutateUpdateInstallSessionSync,
  readUpdateInstallSessionSync,
  sessionFilePath,
} from "../scient/updateCoordination/session.ts";
import * as DesktopUpdateCoordinator from "../scient/updateCoordination/DesktopUpdateCoordinator.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

declare const __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: string | undefined;

export class DesktopClerkBridgeInitializationError extends Schema.TaggedError<DesktopClerkBridgeInitializationError>()(
  "DesktopClerkBridgeInitializationError",
  {
    stateDir: Schema.String,
    isDevelopment: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to initialize the desktop Clerk bridge for state directory "${this.stateDir}" (development: ${this.isDevelopment}).`;
  }
}

export class DesktopClerkBridgeCleanupError extends Schema.TaggedError<DesktopClerkBridgeCleanupError>()(
  "DesktopClerkBridgeCleanupError",
  {
    stateDir: Schema.String,
    isDevelopment: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to clean up the desktop Clerk bridge for state directory "${this.stateDir}" (development: ${this.isDevelopment}).`;
  }
}

export class DesktopClerk extends Context.Service<
  DesktopClerk,
  {
    readonly isPrimaryInstance: boolean;
    readonly configure: (options?: {
      readonly relaunch?: (
        reason: string,
        execPath: string,
        reportFailure: Effect.Effect<void>,
      ) => Effect.Effect<void>;
      readonly awaitLanguageReady?: Effect.Effect<void>;
    }) => Effect.Effect<
      void,
      never,
      | ElectronApp.ElectronApp
      | ElectronDialog.ElectronDialog
      | ElectronWindow.ElectronWindow
      | DesktopState.DesktopState
      | DesktopWebLinks.DesktopWebLinks
      | Scope.Scope
    >;
  }
>()("@t3tools/desktop/app/DesktopClerk") {}

function resolveDesktopClerkFrontendApiHostname(
  publishableKey: string | undefined,
): string | undefined {
  const normalizedKey = publishableKey?.trim();
  if (!normalizedKey) return undefined;

  try {
    return clerkFrontendApiHostnameFromPublishableKey(normalizedKey);
  } catch {
    return undefined;
  }
}

export const desktopClerkFrontendApiHostname = resolveDesktopClerkFrontendApiHostname(
  typeof __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__ === "undefined"
    ? undefined
    : __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__,
);

const decodeLaunchInstanceMetadata = Schema.decodeUnknownOption(
  Schema.Struct({
    stageLabel: Schema.Literals(["Dev", "Alpha", "Beta", "Nightly"]),
    execPath: Schema.String,
  }),
);

function createDesktopClerkBridge(tokenDirectory: string, isDevelopment: boolean) {
  return createClerkBridge({
    storage: storage({ path: tokenDirectory }),
    manageSingleInstanceLock: false,
    passkeys: true,
    renderer: {
      scheme: ElectronProtocol.getDesktopScheme(isDevelopment),
      host: ElectronProtocol.DESKTOP_HOST,
    },
  });
}

// Matches devSupervisedLaunchFlag in apps/desktop/scripts/dev-electron.mjs.
const DEV_SUPERVISED_LAUNCH_FLAG = "--t3code-dev-supervised";

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const shell = yield* ElectronShell.ElectronShell;
  const path = yield* Path.Path;
  const preReady = yield* DesktopPreReadyPlatform.DesktopPreReadyElectronOptions;

  // SCIENT-FORK:START - resolve the established profile before acquiring its lock.
  const userDataPath = yield* DesktopAppIdentity.resolveUserDataPath;
  yield* electronApp.setPath("userData", userDataPath);
  // SCIENT-FORK:END

  const env = yield* HostProcess.Environment;
  const execPath =
    (environment.platform === "linux" ? env.APPIMAGE?.trim() : undefined) ||
    (yield* HostProcess.ExecutablePath);
  const { baseName, stageLabel } = environment.branding;
  // SCIENT-FORK:START — if the old version is launched while an update install is actively running,
  // record the user's activation atomically, ensure detached native progress is visible, and exit
  // immediately BEFORE acquiring Electron's single-instance lock so we never deadlock target launch
  // or hold Windows file locks against the installer.
  const preReadySessionPath =
    typeof environment.baseDir === "string" && environment.baseDir.length > 0
      ? sessionFilePath(environment.baseDir)
      : null;
  if (preReadySessionPath !== null) {
    const preReadyDisk = readUpdateInstallSessionSync(preReadySessionPath);
    const preReadyNow = yield* Clock.currentTimeMillis;
    const preReadyDecision = evaluateSessionLiveness({
      session: preReadyDisk,
      now: preReadyNow,
      runningVersion: environment.appVersion,
      currentPid: process.pid,
    });
    if (preReadyDecision.kind === "active-old-version") {
      const launchArgs = yield* HostProcess.Arguments;
      const schemePrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://`;
      const recordPreReadyActivation = (
        kind: "open-url" | "open-file" | "activate",
        value?: string,
        source?: string,
      ) =>
        mutateUpdateInstallSessionSync(preReadySessionPath, (current) => {
          const base = current ?? preReadyDecision.session;
          return appendPendingActivation(
            base,
            {
              kind,
              ...(value !== undefined ? { value } : {}),
              ...(source !== undefined ? { source } : {}),
              receivedAt: preReadyNow,
            },
            { revealProgress: true },
          );
        });
      let recordedFromArgv = false;
      for (const arg of launchArgs.slice(1)) {
        if (arg.toLowerCase().startsWith(schemePrefix)) {
          recordPreReadyActivation("open-url", arg, "pre-ready-argv");
          recordedFromArgv = true;
        } else if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".scic")) {
          recordPreReadyActivation("open-file", arg, "pre-ready-argv");
          recordedFromArgv = true;
        }
      }
      if (!recordedFromArgv) {
        recordPreReadyActivation("activate", undefined, "pre-ready-launch");
      }
      // On real macOS Electron launches, Finder delivers open-file / open-url via AppleEvents
      // shortly after startup without passing them in argv; listen briefly WITHOUT acquiring the
      // single-instance lock so those activations are captured before exiting.
      if (
        environment.platform === "darwin" &&
        !recordedFromArgv &&
        typeof process.versions.electron === "string"
      ) {
        yield* electronApp.on("open-url", (event: { preventDefault: () => void }, url: string) => {
          event.preventDefault();
          recordPreReadyActivation("open-url", url, "pre-ready-open-url");
        });
        yield* electronApp.on(
          "open-file",
          (event: { preventDefault: () => void }, file: string) => {
            event.preventDefault();
            recordPreReadyActivation("open-file", file, "pre-ready-open-file");
          },
        );
        yield* Effect.sleep("100 millis");
      }
      const updatedSession =
        readUpdateInstallSessionSync(preReadySessionPath) ?? preReadyDecision.session;
      DesktopUpdateCoordinator.ensureDetachedNativeProgress({
        platform: environment.platform,
        isPackaged: environment.isPackaged,
        resourcesPath: environment.resourcesPath,
        execPath,
        envInstallDir: env.SCIENT_INSTALL_DIR,
        logDir: environment.logDir,
        sessionPath: preReadySessionPath,
        session: updatedSession,
        ownerWasShowingProgress: preReadyDecision.session.visibleProgress,
      });
      yield* electronApp.exit(0);
      return yield* Effect.interrupt;
    }
  }
  // SCIENT-FORK:END
  // Clerk skips the profile lock on macOS. Interrupt before runtime construction because quit is asynchronous.
  if (!(yield* electronApp.requestSingleInstanceLock({ stageLabel, execPath }))) {
    yield* preReady.completeForwardedLaunch;
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }
  // Chromium opens these caches at the first event-loop turn, before ready.
  yield* DesktopUserData.clearStaleGpuCaches({
    userDataPath,
    electronVersion: process.versions.electron,
  });

  const pendingSecondInstances: Array<readonly [readonly string[], unknown]> = [];
  let handleSecondInstance = (argv: readonly string[], additionalData?: unknown) => {
    pendingSecondInstances.push([argv, additionalData]);
  };
  yield* electronApp.on(
    "second-instance",
    (_event: unknown, argv: readonly string[], _cwd?: string, additionalData?: unknown) => {
      handleSecondInstance(argv, additionalData);
    },
  );
  // macOS hands a launch link to open-url, which can fire before configure runs.
  const pendingOpenUrls: Array<string> = [];
  let handleOpenUrl = (url: string) => {
    pendingOpenUrls.push(url);
    return true;
  };
  yield* electronApp.on("open-url", (event: { preventDefault: () => void }, url: string) => {
    if (handleOpenUrl(url)) event.preventDefault();
  });
  // open-file can too, and a remote managed policy can hold configure back for seconds.
  const pendingOpenFiles: Array<string> = [];
  let handleOpenFile = (file: string): void => {
    pendingOpenFiles.push(file);
  };
  yield* electronApp.on("open-file", (event: { preventDefault: () => void }, file: string) => {
    if (!DesktopWebLinks.desktopWebLinksEnabled || !DesktopWebLinks.isWebPageFile(file)) return;
    event.preventDefault();
    handleOpenFile(file);
  });

  yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        // SCIENT-FORK:START clerk-sign-in-return
        createClerkBridgeWithSignInReturn(
          () =>
            createDesktopClerkBridge(
              path.resolve(environment.stateDir, "clerk"),
              environment.isDevelopment,
            ),
          {
            scheme: ElectronProtocol.getDesktopScheme(environment.isDevelopment),
            host: ElectronProtocol.DESKTOP_HOST,
            port: clerkSignInReturnPort(environment.isDevelopment),
          },
        ),
      // SCIENT-FORK:END clerk-sign-in-return
      catch: (cause) =>
        new DesktopClerkBridgeInitializationError({
          stateDir: environment.stateDir,
          isDevelopment: environment.isDevelopment,
          cause,
        }),
    }),
    (bridge) =>
      Effect.try({
        try: () => bridge.cleanup(),
        catch: (cause) =>
          new DesktopClerkBridgeCleanupError({
            stateDir: environment.stateDir,
            isDevelopment: environment.isDevelopment,
            cause,
          }),
      }).pipe(Effect.orDie),
  );

  return DesktopClerk.of({
    // SCIENT-FORK: the profile lock above already rejected secondary instances.
    isPrimaryInstance: true,
    configure: Effect.fn("desktop.clerk.configure")(function* (options) {
      const electronApp = yield* ElectronApp.ElectronApp;
      const electronDialog = yield* ElectronDialog.ElectronDialog;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      // SCIENT-FORK:START — a second launch can return to an existing tray window.
      const { quitClosedWindows, background } = yield* DesktopState.DesktopState;
      const facts = yield* Effect.serviceOption(DesktopBackgroundFacts.DesktopBackgroundFacts);
      // SCIENT-FORK:END
      const context = yield* Effect.context<ElectronWindow.ElectronWindow>();
      const runPromise = Effect.runPromiseWith(context);
      let channelSwitchPromptOpen = false;

      const promptChannelSwitch = (additionalData: unknown) => {
        const incoming = decodeLaunchInstanceMetadata(additionalData);
        if (
          Option.isNone(incoming) ||
          incoming.value.stageLabel === stageLabel ||
          !path.isAbsolute(incoming.value.execPath)
        )
          return false;
        if (channelSwitchPromptOpen) return true;
        channelSwitchPromptOpen = true;
        const requestedApp =
          incoming.value.stageLabel === "Alpha"
            ? baseName
            : `${baseName} (${incoming.value.stageLabel})`;
        const runningApp = environment.displayName;
        const targetExecPath = incoming.value.execPath;
        let switching = false;
        void runPromise(
          Effect.gen(function* () {
            yield* electronApp.whenReady;
            if (options?.awaitLanguageReady) yield* options.awaitLanguageReady;
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            if (Option.isSome(mainWindow)) yield* electronWindow.reveal(mainWindow.value);
            const { response } = yield* electronDialog.showMessageBox(
              {
                type: "question",
                message: m(msg`Switch to ${{ requestedApp }}?`),
                detail: m(
                  msg`Switching will close ${{ runningApp }}. Commands in local terminals will stop, and running agents may be interrupted.`,
                ),
                buttons: [m(msg`Switch to ${{ requestedApp }}`), m(msg("Cancel"))],
                defaultId: 1,
                cancelId: 1,
              },
              Option.getOrUndefined(mainWindow),
            );
            if (response !== 0 || !options?.relaunch) return;
            const cannotSwitch = m(msg`Can't switch to ${{ requestedApp }}`);
            if (!(yield* Effect.promise(() => isExecutableFileWithNode(targetExecPath)))) {
              return yield* electronDialog.showErrorBox(
                cannotSwitch,
                m(msg("Check that the app is still installed and you have permission to open it.")),
              );
            }
            switching = true;
            yield* options.relaunch(
              `switch channel to ${requestedApp}`,
              targetExecPath,
              electronDialog.showErrorBox(
                cannotSwitch,
                m(
                  msg`${{ runningApp }} will close after this message. Open ${{ requestedApp }} yourself to continue.`,
                ),
              ),
            );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not prompt to switch desktop channel", cause),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (!switching) channelSwitchPromptOpen = false;
              }),
            ),
          ),
        );
        return true;
      };

      const startProviderAuthHandoff = (value: string | undefined) => {
        if (!SCIENT_CODEX_SUBSCRIPTION_SHARING_ENABLED) return false;
        if (!value) return false;
        const request = readCodexAuthHandoff(value, environment.isDevelopment);
        if (!request) return false;
        // SCIENT-FORK: this process receives the sign-in; an install at launch must not restart it.
        noteExternalActivation();
        void runPromise(
          Effect.gen(function* () {
            yield* electronApp.whenReady;
            yield* Effect.tryPromise({
              try: (signal) =>
                receiveCodexAuthCallback(
                  request.authorizationUrl,
                  (url) => runPromise(shell.openExternal(url)),
                  (callbackUrl) => codexAuthDeliveryUrl(request, callbackUrl),
                  signal,
                ),
              catch: () =>
                new CodexAuthCallbackError({
                  detail:
                    "Could not receive hosted web ChatGPT sign-in. Retry or use the redirect URL in the web app.",
                }),
            });
          }).pipe(
            Effect.catch(() => Effect.logWarning("Could not complete ChatGPT desktop handoff.")),
          ),
        );
        return true;
      };
      const resumeProviderAuth = (value: string | undefined) => {
        if (!SCIENT_CODEX_SUBSCRIPTION_SHARING_ENABLED) return false;
        const destination = providerAuthReturnUrl(value);
        const expectedOrigin = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://app`;
        if (!destination?.startsWith(`${expectedOrigin}/`)) return false;
        void runPromise(
          Effect.gen(function* () {
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            if (Option.isNone(mainWindow)) return;
            yield* Effect.promise(() => mainWindow.value.loadURL(destination));
            yield* electronWindow.reveal(mainWindow.value);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not return to provider setup", cause),
            ),
          ),
        );
        return true;
      };
      // SCIENT-FORK: app links reach the renderer while browser activation stays held.
      const openAppLink = (value: string | undefined) => {
        if (!value || (promptLinkAppPath(value) === null && readPairingAppLink(value) === null))
          return false;
        void runPromise(webLinks.receive(value));
        return true;
      };
      const args = yield* HostProcess.Arguments;
      args.some((value) => startProviderAuthHandoff(value) || openAppLink(value));
      // Compatible default-browser routing remains subject to Scient's activation hold.
      const openWebLink = (url: string) => {
        if (!DesktopWebLinks.desktopWebLinksEnabled || !DesktopWebLinks.isWebLink(url))
          return false;
        void runPromise(webLinks.receive(url));
        return true;
      };
      const coordinatorOption = yield* Effect.serviceOption(
        DesktopUpdateCoordinator.DesktopUpdateCoordinator,
      );
      const updateSessionPath =
        typeof environment.baseDir === "string" && environment.baseDir.length > 0
          ? sessionFilePath(environment.baseDir)
          : null;
      const interceptActiveUpdateActivation = (
        kind: "open-url" | "open-file" | "activate",
        value?: string,
        source?: string,
      ): boolean => {
        if (updateSessionPath === null) return false;
        // oxlint-disable-next-line effecttsgo/global-date -- synchronous Electron activation handler
        const nowMs = Date.now();
        let intercepted = false;
        mutateUpdateInstallSessionSync(updateSessionPath, (disk) => {
          const decision = evaluateSessionLiveness({
            session: disk,
            now: nowMs,
            runningVersion: environment.appVersion,
            currentPid: process.pid,
          });
          if (decision.kind !== "active-old-version") return disk;
          intercepted = true;
          return appendPendingActivation(
            decision.session,
            {
              kind,
              ...(value !== undefined ? { value } : {}),
              ...(source !== undefined ? { source } : {}),
              receivedAt: nowMs,
            },
            { revealProgress: true },
          );
        });
        if (!intercepted) return false;
        if (Option.isSome(coordinatorOption)) {
          void runPromise(coordinatorOption.value.revealProgressIfActive.pipe(Effect.ignore));
        }
        return true;
      };
      handleOpenUrl = (url) => {
        if (interceptActiveUpdateActivation("open-url", url, "open-url")) return true;
        return (
          startProviderAuthHandoff(url) ||
          resumeProviderAuth(url) ||
          openWebLink(url) ||
          openAppLink(url)
        );
      };
      for (const url of pendingOpenUrls.splice(0)) handleOpenUrl(url);
      handleOpenFile = (file) => {
        if (interceptActiveUpdateActivation("open-file", file, "open-file")) return;
        void runPromise(webLinks.receive(NodeURL.pathToFileURL(file).href));
      };
      for (const file of pendingOpenFiles.splice(0)) handleOpenFile(file);
      const appSchemePrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://`;
      let relaunchAfterQuit = false;
      handleSecondInstance = (argv, additionalData) => {
        // dev-electron.mjs tags its launches. One that lost the single-instance lock to a
        // window still running must not pull that window forward.
        if (argv?.includes(DEV_SUPERVISED_LAUNCH_FLAG)) return;
        // SCIENT-FORK:START — during an active update install, never open or focus the old
        // workspace; capture every URL/file argument and reveal progress instead.
        const activeSession =
          updateSessionPath === null
            ? { kind: "inactive" as const }
            : evaluateSessionLiveness({
                session: readUpdateInstallSessionSync(updateSessionPath),
                // oxlint-disable-next-line effecttsgo/global-date -- synchronous second-instance handler
                now: Date.now(),
                runningVersion: environment.appVersion,
                currentPid: process.pid,
              });
        if (activeSession.kind === "active-old-version") {
          let queued = false;
          for (const arg of argv?.slice(1) ?? []) {
            if (arg.toLowerCase().startsWith(appSchemePrefix)) {
              interceptActiveUpdateActivation("open-url", arg, "second-instance");
              queued = true;
            } else if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".scic")) {
              interceptActiveUpdateActivation("open-file", arg, "second-instance");
              queued = true;
            }
          }
          if (!queued) interceptActiveUpdateActivation("activate", undefined, "second-instance");
          return;
        }
        // SCIENT-FORK:END
        // Quit has closed every window but still holds the lock, so this launch already quit.
        // Electron starts it again once this process exits.
        if (Ref.getUnsafe(quitClosedWindows)) {
          if (relaunchAfterQuit) return;
          relaunchAfterQuit = true;
          const incoming = decodeLaunchInstanceMetadata(additionalData);
          void runPromise(
            electronApp.relaunch({
              execPath:
                Option.isSome(incoming) && path.isAbsolute(incoming.value.execPath)
                  ? incoming.value.execPath
                  : execPath,
              args: argv?.slice(1) ?? [],
            }),
          );
          return;
        }
        if (
          argv?.some(
            (value) =>
              startProviderAuthHandoff(value) || resumeProviderAuth(value) || openAppLink(value),
          )
        )
          return;
        // Clerk handles its own app-scheme OAuth callbacks; never treat them as a channel switch.
        const hasAppSchemeUrl = argv?.some((value) =>
          value.toLowerCase().startsWith(appSchemePrefix),
        );
        if (!hasAppSchemeUrl && promptChannelSwitch(additionalData)) return;
        void runPromise(
          Effect.gen(function* () {
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            // SCIENT-FORK:START — DesktopWindow handles the first reveal. A hidden tray window
            // fires show during reveal, so identify ordinary launches before showing it.
            if (Option.isSome(mainWindow) && !isAwaitingFirstReveal(mainWindow.value)) {
              if (!hasAppSchemeUrl && Option.isSome(facts) && (yield* Ref.get(background))) {
                yield* facts.value.windowRequested.pipe(
                  Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "second-launch"),
                );
              }
              yield* electronWindow.reveal(mainWindow.value);
            }
            // SCIENT-FORK:END
          }),
        );
      };
      for (const [argv, additionalData] of pendingSecondInstances.splice(0)) {
        handleSecondInstance(argv, additionalData);
      }
    }),
  });
});

export const layer = Layer.effect(DesktopClerk, make);

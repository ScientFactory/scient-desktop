import { ScientAnswerBadgeCoordinator } from "../scient/answerAttention/ScientAnswerBadgeCoordinator";
import { ComputeQuitGuardReport } from "../scient/compute/ComputeQuitGuardReport";
import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import { reportClientError } from "~/lib/clientErrorReporting";
import type { ServerLifecycleWelcomePayload } from "@t3tools/contracts/server";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  Outlet,
  Link,
  redirect,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPaletteHost";
import { CustomSnoozeDialogHost, UseInAnotherAppDialogHost } from "../components/LazyRootDialogs";
import { AddProjectToMachineDialogHost } from "../components/AddProjectToMachineDialog";
import { ThreadHandoffDialogHost } from "../components/chat/ThreadHandoffDialog";
import { ThreadGroupDialogHost } from "../components/ThreadGroupDialog";
import { ThreadPopoutHost } from "../components/ThreadPopoutHost";
import { LazyThreadRouteView } from "../components/LazyThreadRouteView"; // SCIENT-FORK
// SCIENT-FORK: conversation export dialog.
import { ConversationExportDialogHost } from "../scient/conversationExport/ConversationExportDialog";
import { WhatsAppConnectDialogHost } from "../scient/extensions/WhatsAppConnections";
import { ConversationImportDialogHost } from "../scient/conversationImport/ConversationImportDialog";
// SCIENT-FORK:START — the What's new state and dialog, shared by the sidebar card and About.
import {
  ScientReleaseNotesDialogHost,
  ScientReleaseNotesProvider,
} from "../scient/releaseNotes/ScientReleaseNotes";
// SCIENT-FORK:END
// SCIENT-FORK:START — sign-in pages open for the starting client from one app-level watcher,
// and a sign-in that waits for a code says so when no setup view shows it.
import { ProviderSignInPageCoordinator } from "../scient/providerConnection/ProviderSignInPageCoordinator";
import { ProviderSignInInputReminder } from "../scient/providerConnection/ProviderSignInInputReminder";
// SCIENT-FORK:END
// SCIENT-FORK:START — Add project ▸ Overleaf project's dialog outlives the palette.
import { OverleafNewProjectDialogHost } from "../scient/overleaf/OverleafNewProject";
// SCIENT-FORK:END
// SCIENT-FORK:START — browser availability notices reuse the shared update owners.
import { BrowserProviderUpdateNotification } from "../scient/providerConnection/BrowserProviderUpdateNotification";
// SCIENT-FORK:END
// SCIENT-FORK: a personal handoff can belong to a background browser.
import { BackgroundBrowserHost } from "../scient/accounts/BackgroundBrowser";
// SCIENT-FORK: thread rooms replace T3's single-guest dialog.
import { RoomDialogHost } from "../scient/room/RoomDialog";
// SCIENT-FORK:START — the Share link dialog.
import { ShareLinkDialogHost } from "../scient/cloud/ShareLinkDialog";
// SCIENT-FORK:END
import { ThreadWorkspaceDialogHost } from "../components/chat/ThreadWorkspaceDialog";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { WorktreeLayoutApprovalDialogHost } from "../components/WorktreeLayoutApprovalDialogHost";
import { DevReplayHost } from "../components/DevReplayHost";
import { ChatGptWelcomeCoordinator } from "../components/settings/ChatGptWelcomeCoordinator";
import { FirstRunGate } from "../components/onboarding/FirstRunGate";
import { ConnectOnboardingDialogHost } from "../components/cloud/ConnectOnboardingDialogHost";
// SCIENT-FORK:START — on the desktop, signing in sets up Scient Connect.
import { ScientConnectBridge } from "../scient/connect/ScientConnectBridge";
// SCIENT-FORK:END
import { RelayClientInstallDialog } from "../components/cloud/RelayClientInstallDialog";
import { SshPasswordPromptDialog } from "../components/desktop/SshPasswordPromptDialog";
import { SnapShotCoordinator } from "../components/desktop/SnapShotCoordinator";
import { DesktopAppActivationCoordinator } from "../components/desktop/DesktopAppActivationCoordinator";
import { DesktopWebLinkCoordinator } from "../components/desktop/DesktopWebLinkCoordinator";
import { RunningThreadKeepAlive } from "../components/desktop/RunningThreadKeepAlive";
// SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
import { useDesktopUpdateSaveHandling } from "../components/desktop/useDesktopUpdateSaveHandling";
// SCIENT-FORK:END
import { SettingsAnalyticsObserver } from "../scient/analytics/SettingsAnalyticsObserver";
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { isShellLessPage } from "../components/sidebar/mainAppLocation";
import { ProjectCloneToastCoordinator } from "../components/ProjectCloneToastCoordinator";
import { DesktopHostRequestNotice } from "../components/cloud/HostRequests";
import { ConnectDeviceApprovalCoordinator } from "../components/ConnectDeviceApprovalCoordinator";
import { ThemeEditorHost } from "../components/settings/ThemeEditorHost";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AppToastProviders } from "../components/ui/toast";
import { isElectron } from "../env";
// SCIENT-FORK:START — route recovery respects the file save barrier.
import { requestDesktopReload } from "../lib/desktopReload";
// SCIENT-FORK:END
import { useClientSettings } from "../hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useUiStateStore } from "../uiStateStore";
import { configureClientTracing } from "../observability/clientTracing";
import { resolveInitialServerAuthGateState } from "../environments/primary";
import {
  fetchSessionState,
  isPrimaryEnvironmentRequestError,
  isTransientBootstrapError,
} from "../environments/primary/auth";
import { GUEST_PAGE_PATH } from "../guestPage";
import { hasHostedPairingRequest, isHostedStaticApp } from "../hostedPairing";
import { useHostedPromptLinkLanding } from "../components/promptLinks/HostedPromptLinkLanding";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { useAtomValue } from "@effect/atom-react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerConfigAtom, primaryServerWelcomeAtom } from "../state/server";
import { readProject } from "../state/entities";

import { getDesktopSnapShotBridge } from "../lib/desktopSnapShot";
import { isChunkLoadError } from "../lib/chunkReloadGuard";
import { shouldResumeSnapShotSetupOnStartup } from "../lib/snapShotSetupResume";

// SCIENT-FORK:START hosted-landing
import { useHostedLandingActive } from "~/scient/hosted/hostedLandingActive";
// SCIENT-FORK:END hosted-landing
// SCIENT-FORK:START — feedback reports to the Scient team.
import { FeedbackCoordinator } from "~/scient/feedback/FeedbackCoordinator";
import { FeedbackDialogHost, feedbackAvailable } from "~/scient/feedback/FeedbackDialog";
import { requestFeedback } from "~/scient/feedback/feedbackStore";
// SCIENT-FORK:END

// Confirming a hosted pairing link strips its token from the URL, which reloads the routes; the
// page must stay on its result instead of falling through to the hosted app.
let hostedPairingPageOpened = false;

export const Route = createRootRoute({
  beforeLoad: async ({ location, matches }) => {
    if (location.pathname !== "/pair") hostedPairingPageOpened = false;
    // Guest links open on the owner's tunnel host in a browser with no T3 session, and must
    // not trigger pairing or an environment connection.
    if (
      location.pathname === GUEST_PAGE_PATH ||
      // SCIENT-FORK: a tunnel sign-in has no app session. Hosted links use paired computers.
      (/^\/finish\/?$/.test(location.pathname) && !isHostedStaticApp())
    ) {
      return {
        authGateState: {
          status: "guest",
        } as const,
      };
    }

    if (
      location.pathname === "/pair" &&
      (hostedPairingPageOpened || hasHostedPairingRequest(new URL(window.location.href)))
    ) {
      hostedPairingPageOpened = true;
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    // SCIENT-FORK:START — fetch only the matched conversation's code in parallel
    // with authentication. The chat layout still gates mounting and data access.
    if (
      matches.some(
        ({ routeId }) =>
          routeId === "/_chat/$environmentId/$threadId" || routeId === "/_chat/draft/$draftId",
      )
    ) {
      LazyThreadRouteView.preload();
    }
    // SCIENT-FORK:END

    if (isLocalEnvironmentDisabled() || isHostedStaticApp(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    const authGateState = await resolveInitialServerAuthGateState();
    if (authGateState.status === "authenticated") {
      // Idempotent, so every navigation can ask for it.
      void configureClientTracing();
    }
    if (
      authGateState.status === "authenticated" &&
      getDesktopSnapShotBridge() &&
      shouldResumeSnapShotSetupOnStartup() &&
      location.pathname !== "/settings/snap-shot"
    ) {
      throw redirect({ to: "/settings/snap-shot", replace: true });
    }
    return {
      authGateState,
    };
  },
  // SCIENT-FORK:START — page-lifetime notices survive root errors and retry.
  shellComponent: AppToastProviders,
  // SCIENT-FORK:END
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  onCatch: (error) => reportClientError("router.error", error),
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to choose a
            project or start a thread.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  useBroadcastMode(window);
  // SCIENT-FORK: the toasts sit around the whole page in the shell (AppToastProviders).
  return (
    // One tooltip for every trigger in the app: mounting a tooltip per trigger made opening a
    // thread, panel or message pay for tooltips nobody hovers.
    <SharedTooltipProvider>
      <RootRouteBranch />
    </SharedTooltipProvider>
  );
}

function RootRouteBranch() {
  // SCIENT-FORK: every window saves before a consented update restart.
  useDesktopUpdateSaveHandling();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  const isWelcome = /^\/welcome\/?$/.test(pathname);
  // Once true, stays true: a visit to /welcome means the bootstrap already chose a route.
  const [returningFromWelcome, setReturningFromWelcome] = useState(isWelcome);
  if (isWelcome && !returningFromWelcome) setReturningFromWelcome(true);
  const hostedPromptLinkLanding = useHostedPromptLinkLanding(
    authGateState.status === "hosted-static",
  );
  // SCIENT-FORK:START hosted-landing
  const hostedLandingActive = useHostedLandingActive(
    authGateState.status === "hosted-static",
    pathname,
  );
  // SCIENT-FORK:END hosted-landing

  if (isShellLessPage(pathname)) return <Outlet />;

  // Handle links before onboarding redirects lose them.
  if (hostedPromptLinkLanding !== null) {
    return hostedPromptLinkLanding;
  }

  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return <Outlet />;
  }

  // Settings can reopen /welcome mid-session, so it mounts everything the app does except the
  // first-run gate and the event router, whose first navigation would leave the page.
  const appHosts = (
    <>
      {/* Pairing links confirm through ConfirmDialogHost, so this mounts alongside it. */}
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <DesktopWebLinkCoordinator />
      ) : null}
      {isElectron ? <RunningThreadKeepAlive /> : null}
      <RelayClientInstallDialog />
      {/* SCIENT-FORK:START — on the desktop, signing in sets up Scient Connect; no wizard. */}
      {isElectron ? <ScientConnectBridge /> : <ConnectOnboardingDialogHost />}
      {/* SCIENT-FORK:END */}
      <SshPasswordPromptDialog />
      <SnapShotCoordinator />
      <ScientAnswerBadgeCoordinator />
      <ComputeQuitGuardReport />
      <ReopenClosedViewShortcut />
      {/* Each of these draws in the window the user works in when it opens: see DialogWindow. */}
      <ConfirmDialogHost />
      <WorktreeLayoutApprovalDialogHost />
      <CustomSnoozeDialogHost />
      <ThreadGroupDialogHost />
      {/* SCIENT-FORK: conversation export dialog; imports wait while /welcome is open. */}
      <ConversationExportDialogHost />
      <WhatsAppConnectDialogHost />
      <ConversationImportDialogHost suspended={isWelcome} />
      {/* SCIENT-FORK:START — What's new dialog; the sidebar card and About both open it. */}
      <ScientReleaseNotesDialogHost />
      {/* SCIENT-FORK:END */}
      {/* SCIENT-FORK:START — app-level sign-in page opener and code reminder. */}
      <ProviderSignInPageCoordinator />
      <ProviderSignInInputReminder />
      {/* SCIENT-FORK:END */}
      {/* SCIENT-FORK: the share commands open the room dialog in place of T3's guest link one. */}
      <RoomDialogHost />
      {/* SCIENT-FORK: the original publisher or account tab. */}
      <BackgroundBrowserHost />
      {/* SCIENT-FORK:START — the Share link dialog. */}
      <ShareLinkDialogHost />
      {/* SCIENT-FORK:END */}
      <ThreadHandoffDialogHost />
      <ThreadWorkspaceDialogHost />
      <ProjectCloneToastCoordinator />
      <ConnectDeviceApprovalCoordinator />
      {isElectron ? <DesktopHostRequestNotice /> : null}
      <AddProjectToMachineDialogHost />
      <UseInAnotherAppDialogHost />
      {import.meta.env.DEV && primaryEnvironmentAuthenticated ? <DevReplayHost /> : null}
      {/* SCIENT-FORK:START — Add project ▸ Overleaf project. */}
      <OverleafNewProjectDialogHost />
      {/* SCIENT-FORK:END */}
      {/* SCIENT-FORK:START — Help ▸ Send Feedback and the feedback dialog. */}
      <FeedbackCoordinator />
      {/* SCIENT-FORK:END */}
    </>
  );
  const appShell = (
    <CommandPalette>
      {/* Setup starts with an empty workspace, so the Welcome page has no thread list. */}
      {/* SCIENT-FORK:START hosted-landing — the hosted landing is a page of its own. */}
      <AppSidebarLayout showSidebar={!isWelcome && !hostedLandingActive}>
        {/* SCIENT-FORK:END hosted-landing */}
        <Outlet />
      </AppSidebarLayout>
      {/* Beside the layout, so a pop-out does not read the main window's sidebar state. */}
      <ThreadPopoutHost />
    </CommandPalette>
  );

  // Hosted clients retain upstream connection onboarding. ScientGettingStartedGate
  // owns local assisted setup; a second first-run wizard must not intercept it.
  // SCIENT-FORK:START — the release notes provider wraps both shells, so the sidebar card and
  // the app-level What's new dialog share one state.
  return (
    <ScientReleaseNotesProvider>
      {/* SCIENT-FORK:END */}
      <ChatGptWelcomeCoordinator />
      {/* Outside the Welcome/app branch: leaving Welcome remounts that subtree, which would drop
          an activation in flight, such as the one that opens a project from Welcome. */}
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <DesktopAppActivationCoordinator />
      ) : null}
      {isWelcome ? (
        <>
          {appHosts}
          {appShell}
        </>
      ) : (
        <FirstRunGate enabled={false} hostedStatic={authGateState.status === "hosted-static"}>
          {appHosts}
          {primaryEnvironmentAuthenticated ? (
            <EventRouter skipInitialBootstrapNavigation={returningFromWelcome} />
          ) : null}
          {/* SCIENT-FORK:START — desktop availability stays in the update circle. */}
          {primaryEnvironmentAuthenticated ? <BrowserProviderUpdateNotification /> : null}
          {/* SCIENT-FORK:END */}
          {primaryEnvironmentAuthenticated ? <SettingsAnalyticsObserver /> : null}
          {appShell}
        </FirstRunGate>
      )}
      {/* Above both shells and the router, so drafts survive navigation, including to /welcome. */}
      <ThemeEditorHost />
      {/* SCIENT-FORK:START — closes the release notes provider. */}
    </ScientReleaseNotesProvider>
  );
  // SCIENT-FORK:END
}

function isTransientSessionError(error: unknown) {
  return (
    isPrimaryEnvironmentRequestError(error) &&
    error.operation === "fetch-session-state" &&
    isTransientBootstrapError(error)
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  useBroadcastMode(window);
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error, useMessages()) ?? gt`An unexpected router error occurred.`;
  const reconnecting = isTransientSessionError(error);
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);
  const restoreBundledFrontend = window.desktopBridge?.isCustomFrontend?.()
    ? window.desktopBridge.restoreBundledFrontend
    : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the backend on a timer until a transient session outage clears
  useEffect(() => {
    if (!isTransientSessionError(error)) return;
    let disposed = false;
    let retryTimeout: number;
    const retry = async () => {
      try {
        // Keep this page visible until the backend answers; invalidating an
        // unavailable route repeatedly would replace it with a blank pending view.
        await fetchSessionState();
        if (!disposed) await router.invalidate();
      } catch (error) {
        if (!isTransientBootstrapError(error)) {
          // Let the route surface authentication or server failures normally.
          if (!disposed) await router.invalidate().catch(() => undefined);
        }
      }
      if (!disposed) retryTimeout = window.setTimeout(() => void retry(), 3_000);
    };
    retryTimeout = window.setTimeout(() => void retry(), 3_000);
    return () => {
      disposed = true;
      window.clearTimeout(retryTimeout);
    };
  }, [error, router]);

  return (
    <StandalonePage>
      {/* SCIENT-FORK:START — a transient session outage reads as reconnecting, not a failure. */}
      <StandalonePageHeader
        title={reconnecting ? gt`Connecting to your server` : gt`Something went wrong.`}
        description={
          reconnecting
            ? gt`The server is temporarily unavailable. Scient will reconnect automatically when it is ready.`
            : message
        }
      />
      {/* SCIENT-FORK:END */}

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => requestDesktopReload(false)}>
          <T>Reload app</T>
        </Button>
        {restoreBundledFrontend ? (
          <Button size="sm" variant="outline" onClick={() => void restoreBundledFrontend()}>
            <T>Use bundled frontend</T>
          </Button>
        ) : null}
        <CopyErrorButton report={report} />
        {/* SCIENT-FORK:START — report the error to the Scient team from the page. */}
        {feedbackAvailable() ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              requestFeedback({
                source: "error-page",
                error: { message: `${message}\n\n${report}`.slice(0, 8000) },
              })
            }
          >
            <T>Report problem</T>
          </Button>
        ) : null}
        {/* SCIENT-FORK:END */}
      </div>
      {/* SCIENT-FORK:START — the error page replaces the app, so it hosts its own dialog. */}
      <FeedbackDialogHost />
      {/* SCIENT-FORK:END */}

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt`Copied` : gt`Copy error`}
    </Button>
  );
}

function errorMessage(error: unknown, m: M): string | null {
  const detail = errorDisplayMessage(error, m);
  if (detail !== null) return detail;

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}

function EventRouter({
  skipInitialBootstrapNavigation,
}: {
  readonly skipInitialBootstrapNavigation: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverWelcome = useAtomValue(primaryServerWelcomeAtom);
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;

    void (async () => {
      if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
        return;
      }
      const serverConfig = appAtomRegistry.get(primaryServerConfigAtom);
      const bootstrapProject = readProject(
        scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
      );
      const bootstrapProjectKey =
        (bootstrapProject
          ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
          : null) ??
        (serverConfig?.cwd
          ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
          : null) ??
        scopedProjectKey(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

      if (readPathname() !== "/") {
        return;
      }
      if (skipInitialBootstrapNavigationRef.current) {
        skipInitialBootstrapNavigationRef.current = false;
        handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
        return;
      }
      if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: payload.environment.environmentId,
          threadId: payload.bootstrapThreadId,
        },
        replace: true,
      });
      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
    })().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the bootstrap project in the UI store and navigates the router on a server welcome
  useEffect(() => {
    handleWelcome(serverWelcome);
  }, [serverWelcome]);

  return null;
}

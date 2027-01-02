import { RecordingCapture } from "../scient/recordings/RecordingCapture";
import { VoiceRecordingIndicator } from "../scient/voice/VoiceRecordingIndicator"; // SCIENT-FORK
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { ChatLoadingState } from "../components/ChatLoadingState";
import { lazyPanel } from "../lib/lazyPanel";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

// SCIENT-FORK:START — setup and settings share this layout without needing the chat renderer.
const ThreadRouteView = lazyPanel(
  async () => ({ default: (await import("../components/ThreadRouteView")).ThreadRouteView }),
  <ChatLoadingState />,
);
// SCIENT-FORK:END

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <RecordingCapture />
      {/* SCIENT-FORK: an open modal makes the page inert, so it shows its own. */}
      <VoiceRecordingIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location, params }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    // SCIENT-FORK:START — starting this import in the root competes with authentication.
    // Home selects its draft after project discovery, so start loading chat alongside it.
    if (location.pathname === "/" || resolveThreadRouteTarget(params)) ThreadRouteView.preload();
    // SCIENT-FORK:END
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}

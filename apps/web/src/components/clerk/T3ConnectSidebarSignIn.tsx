import { UserButton, useAuth } from "@clerk/react";
// SCIENT-FORK:START — the icon rail's account item labels itself with gt().
import { T, useGT, useMessages } from "gt-react";
// SCIENT-FORK:END
// SCIENT-FORK:START — the icon rail's signed-out account item is an account, not a disconnect.
import { CircleUserRoundIcon, LogInIcon, RotateCwIcon } from "lucide-react";
// SCIENT-FORK:END

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
// SCIENT-FORK:START — the icon rail's account item.
import { isElectron } from "../../env";
import {
  describeScientConnectHostWhileSignedOut,
  useScientConnectHost,
} from "../../scient/connect/connectHost";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
// SCIENT-FORK:END
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
// SCIENT-FORK:START — the account pages Scient offers (no T3 Chat).
import { SCIENT_ACCOUNT_PAGES as T3_CONNECT_ACCOUNT_PAGES } from "./T3ConnectAccountPages";
// SCIENT-FORK:END
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

// SCIENT-FORK:START — `compact` is the icon rail's smaller avatar, sized to sit with its icons.
function ConfiguredT3ConnectSidebarAvatar({ compact = false }: { compact?: boolean }) {
  // SCIENT-FORK:END
  const { isLoaded, isSignedIn } = useAuth();
  const m = useMessages();

  if (!isLoaded || !isSignedIn) return null;

  return (
    <UserButton
      appearance={{
        elements: {
          // SCIENT-FORK:START — the icon rail's compact avatar.
          avatarBox: compact ? "size-6 ring-1 ring-sidebar-border" : "size-7",
          // SCIENT-FORK:END
          // Clerk's unlayered trigger reset (padding, radius, background) beats layered utilities.
          userButtonTrigger: "mb-1! rounded-lg! p-1! hover:bg-sidebar-row-hover!",
        },
      }}
    >
      {T3_CONNECT_ACCOUNT_PAGES.map((page) => (
        <UserButton.UserProfilePage
          key={page.url}
          label={m(page.label)}
          labelIcon={page.icon}
          url={page.url}
        >
          {page.content}
        </UserButton.UserProfilePage>
      ))}
    </UserButton>
  );
}

// SCIENT-FORK:START — the icon rail's account item.
/**
 * The sidebar icon rail's account item: the avatar when signed in, otherwise an account icon that
 * signs in. The window's sign-in can lapse while this computer stays on Scient Connect (its server
 * keeps its own link), so the signed-out item says what the computer is doing instead of looking
 * like a disconnect. Renders a menu item for the rail's own list.
 */
export function T3ConnectRailAccount() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectRailAccount />;
}

/** Sets the account apart from the rail's other buttons; it shows only with the account item. */
const RAIL_ACCOUNT_DIVIDER = (
  <div aria-hidden className="mt-0.5 mb-1.5 h-px w-6 bg-sidebar-border" />
);

function ConfiguredT3ConnectRailAccount() {
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const gt = useGT();
  const messages = useMessages();
  // Only the desktop app's own computer has a Scient Connect host; elsewhere this stays null.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const host = useScientConnectHost(isElectron ? primaryEnvironmentId : null);

  if (!loadFailed && isSignedIn) {
    return (
      <SidebarMenuItem className="flex flex-col items-center">
        {RAIL_ACCOUNT_DIVIDER}
        <ConfiguredT3ConnectSidebarAvatar compact />
      </SidebarMenuItem>
    );
  }
  if (!loadFailed && !isLoaded) return null;
  const label = loadFailed
    ? gt`Couldn't load your Scient account. Retry`
    : gt`Sign in to your Scient account`;
  const hostNote = host === null ? null : describeScientConnectHostWhileSignedOut(host, messages);
  return (
    <SidebarMenuItem className="flex shrink-0 flex-col items-center">
      {RAIL_ACCOUNT_DIVIDER}
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={label}
              aria-description={hostNote ?? undefined}
              onClick={loadFailed ? retryClerkLoad : openAuthPrompt}
              size="icon"
            >
              {loadFailed ? <RotateCwIcon /> : <CircleUserRoundIcon />}
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="inline-end">
          <div className="flex max-w-64 flex-col gap-0.5">
            <span>{label}</span>
            {hostNote === null ? null : <span className="text-muted-foreground">{hostNote}</span>}
          </div>
        </TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

// SCIENT-FORK:END
function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retryClerkLoad}>
            <RotateCwIcon />
            <span>
              <T>Retry Scient Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openAuthPrompt}>
          <LogInIcon />
          <span>
            <T>Sign in to Scient Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

import { useAuth, useClerk } from "@clerk/react";
import { MessageSquareIcon, ServerIcon, SmartphoneIcon } from "lucide-react";
import { msg, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
// SCIENT-FORK:START — the phone-app switch for the account pages.
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
// SCIENT-FORK:END

import { MobileClientsUserProfilePage } from "./MobileClientsUserProfilePage";
import { T3ChatUserProfilePage } from "./T3ChatUserProfilePage";
import { T3ConnectUserProfilePage } from "./T3ConnectUserProfilePage";

// SCIENT-FORK:START — not exported; consumers use SCIENT_ACCOUNT_PAGES.
const T3_CONNECT_ACCOUNT_PAGES = [
  // SCIENT-FORK:END
  {
    label: msg("Mobile clients"),
    url: "mobile-clients",
    icon: <SmartphoneIcon className="size-4" />,
    content: <MobileClientsUserProfilePage />,
  },
  {
    label: "Scient Connect",
    url: "t3-connect",
    icon: <ServerIcon className="size-4" />,
    content: <T3ConnectUserProfilePage />,
  },
  {
    label: "T3 Chat",
    url: "t3-chat",
    icon: <MessageSquareIcon className="size-4" />,
    content: <T3ChatUserProfilePage />,
  },
] as const;

export type T3ConnectAccountPageUrl = (typeof T3_CONNECT_ACCOUNT_PAGES)[number]["url"];

// SCIENT-FORK:START — no T3 Chat link on Scient's relay, and mobile clients require notification support.
export const SCIENT_ACCOUNT_PAGES = T3_CONNECT_ACCOUNT_PAGES.filter(
  (page) =>
    page.url !== "t3-chat" &&
    (page.url !== "mobile-clients" || SCIENT_DESKTOP_IDENTITY.mobileAppEnabled),
);
// SCIENT-FORK:END

type PortalTargets = Readonly<Record<string, HTMLDivElement | undefined>>;

/** Keep portals rendered while the modal can open; Clerk owns the custom-page DOM nodes. */
export function useT3ConnectAccountPage(): {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} {
  const clerk = useClerk();
  const { isSignedIn } = useAuth();
  const m = useMessages();
  const [targets, setTargets] = useState<PortalTargets>({});

  const open = (page: T3ConnectAccountPageUrl = "t3-connect") => {
    const setTarget = (key: string, element: HTMLDivElement | undefined) =>
      setTargets((current) => ({ ...current, [key]: element }));
    clerk.openUserProfile({
      __experimental_startPath: `/${page}`,
      // SCIENT-FORK:START — only the pages Scient offers.
      customPages: SCIENT_ACCOUNT_PAGES.map((page) => ({
        // SCIENT-FORK:END
        label: m(page.label),
        url: page.url,
        mount: (element: HTMLDivElement) => setTarget(`content:${page.url}`, element),
        unmount: () => setTarget(`content:${page.url}`, undefined),
        mountIcon: (element: HTMLDivElement) => setTarget(`icon:${page.url}`, element),
        unmountIcon: () => setTarget(`icon:${page.url}`, undefined),
      })),
    });
  };

  // SCIENT-FORK:START — only the pages Scient offers.
  const portals = SCIENT_ACCOUNT_PAGES.flatMap((page) => {
    // SCIENT-FORK:END
    const content = targets[`content:${page.url}`];
    const icon = targets[`icon:${page.url}`];
    return [
      content ? createPortal(page.content, content, `content:${page.url}`) : null,
      icon ? createPortal(page.icon, icon, `icon:${page.url}`) : null,
    ];
  });

  return { open: isSignedIn ? open : null, portals };
}

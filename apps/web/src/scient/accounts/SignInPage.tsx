import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GuestSignInResult } from "@t3tools/contracts/scient/accounts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T } from "gt-react";
import { LockKeyholeIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { formatShortTimestamp } from "~/timestampFormat";

type SignInLocation = { site: string; computer: string; profileName?: string };

export function SignInDetails({
  site,
  computer,
  profileName,
  expiresAt,
  clock = "locale",
}: SignInLocation & { expiresAt: string; clock?: TimestampFormat }) {
  return (
    <dl className="mt-5 grid grid-cols-[fit-content(48%)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm text-muted-foreground">
      <dt className="col-span-2 sm:col-span-1">
        <T>Site</T>
      </dt>
      <dd className="col-span-2 font-medium wrap-anywhere text-foreground max-sm:-mt-1 max-sm:mb-2 max-sm:text-base sm:col-span-1">
        <bdi dir="ltr">{site}</bdi>
      </dd>
      <dt>
        <T>Computer</T>
      </dt>
      <dd className="wrap-anywhere text-foreground">
        <bdi>{computer}</bdi>
      </dd>
      {profileName && (
        <>
          <dt>
            <T>Browser profile</T>
          </dt>
          <dd className="wrap-anywhere text-foreground">
            <bdi>{profileName}</bdi>
          </dd>
        </>
      )}
      <dt>
        <T>Expires</T>
      </dt>
      <dd className="wrap-anywhere text-foreground">
        <time dateTime={expiresAt}>{formatShortTimestamp(expiresAt, clock)}</time>
      </dd>
    </dl>
  );
}

export function SignInViewer({
  site,
  computer,
  profileName,
  environmentId,
  claim,
  guestSignIn = false,
  children,
}: SignInLocation & {
  environmentId: EnvironmentId;
  claim: Extract<GuestSignInResult, { state: "claimed" }>;
  guestSignIn?: boolean;
  children: ReactNode;
}) {
  return (
    <main className="flex h-full flex-col bg-background pr-safe pb-safe pl-safe text-foreground">
      <header className="flex flex-wrap items-center gap-3 border-b px-3 py-2">
        <LockKeyholeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-medium wrap-anywhere">
            <bdi dir="ltr">{site}</bdi>
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            <bdi>{computer}</bdi>
            {profileName && (
              <>
                {" "}
                · <bdi>{profileName}</bdi>
              </>
            )}
          </p>
        </div>
        {children}
      </header>
      <ServerBrowserSurface
        environmentId={environmentId}
        guestSignIn={guestSignIn}
        threadId={claim.threadId}
        tabId={claim.tabId}
        privateSignIn={claim.viewerKey}
        visible
        controlPosition="bottom"
        className="min-h-0 flex-1"
      />
    </main>
  );
}

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "~/components/ui/button";
import { isMacPlatform } from "~/lib/utils";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { usePrimaryEnvironmentId } from "~/state/environments";

// Keep Accounts and browser import out of the first-run bundle until requested.
const AccessSetup = lazy(() => import("./AccessSetup"));

export function AccessSetupButton({ environmentId }: { environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const local = useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId);
  const primary = usePrimaryEnvironmentId();
  if (
    !local ||
    environmentId !== primary ||
    !window.desktopBridge?.accounts ||
    !isMacPlatform(navigator.platform)
  )
    return null;
  return (
    <>
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>
        <T>Set up access</T>
      </Button>
      {open && (
        <Suspense
          fallback={
            <span role="status" className="text-xs">
              <T>Loading…</T>
            </span>
          }
        >
          <AccessSetup environmentId={environmentId} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

import { useAtomValue } from "@effect/atom-react";
import type { DesktopAccountsBridge, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";

const command = "scient-agent browser-relay install --no-chrome";
type ListProfiles = NonNullable<DesktopAccountsBridge["chromeProfiles"]>;

function Setup() {
  const { copyToClipboard, isCopied } = useCopyToClipboard({});
  return (
    <div className="space-y-3 text-sm">
      <p>
        <T>
          Open the Chrome profile you want to share. If the Scient Agent extension is already
          enabled, refresh the list.
        </T>
      </p>
      <p>
        <T>To install it, run this command in a terminal with Scient Agent installed.</T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 break-words text-xs">{command}</code>
        <Button size="xs" variant="outline" focus="edge" onClick={() => copyToClipboard(command)}>
          {isCopied ? <T>Copied</T> : <T>Copy command</T>}
        </Button>
      </div>
      <p>
        <T>
          In Chrome, go to chrome://extensions, turn on Developer mode, choose Load unpacked and
          select the folder printed by the command.
        </T>
      </p>
    </div>
  );
}

function Sharing({
  list,
  manage,
}: {
  list: ListProfiles;
  manage: NonNullable<DesktopAccountsBridge["openChromeSettings"]>;
}) {
  const gt = useGT();
  const [profiles, setProfiles] = useState<Awaited<ReturnType<ListProfiles>>>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);
  const load = useStableCallback((failedOpen: boolean) => {
    const request = ++latest.current;
    void list().then(
      (rows) => {
        if (request !== latest.current) return;
        setProfiles(rows);
        setError(failedOpen);
      },
      () => {
        if (request === latest.current) setError(true);
      },
    );
  });

  const refresh = useStableCallback(() => load(false));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Chrome owns these grants. Read them on open and after returning from its settings.
  useEffect(() => {
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      latest.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  async function open(id: string) {
    setPending(true);
    const opened = await manage(id).catch(() => false);
    if (!opened) load(true);
    else setError(false);
    setPending(false);
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Chrome tabs</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Scient uses its own browser by default. Agents can use open tabs and sign-ins in shared
            profiles when a task needs them, without asking again.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">
            <T>On this computer</T>
          </span>
          <Button size="xs" variant="outline" focus="edge" disabled={pending} onClick={refresh}>
            <T>Refresh</T>
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            <T>Couldn’t reach Chrome. Open the profile and refresh the list.</T>
          </p>
        ) : null}
        {!profiles && !error ? (
          <p role="status">
            <T>Checking Chrome…</T>
          </p>
        ) : null}
        {profiles?.length ? (
          <>
            <ul className="divide-y">
              {profiles.map(({ id, name }, i) => {
                const label = name ?? gt`Chrome profile ${{ number: i + 1 }}`;
                return (
                  <li key={id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="break-words text-sm font-medium">{label}</div>
                      <div className="text-xs text-muted-foreground">
                        {name ? <T>Shared</T> : <T>Not shared</T>}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      focus="edge"
                      disabled={pending}
                      aria-label={gt`Open sharing settings for ${{ label }}`}
                      onClick={() => void open(id)}
                    >
                      {name ? <T>Manage in Chrome</T> : <T>Set up in Chrome</T>}
                    </Button>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted-foreground">
              <T>
                In Chrome, choose Allow access or Turn off access. Sharing stays on until you turn
                it off.
              </T>
            </p>
            <details className="text-sm">
              <summary className="mb-2 cursor-pointer">
                <T>Add another profile</T>
              </summary>
              <Setup />
            </details>
          </>
        ) : profiles ? (
          <Setup />
        ) : null}
      </DialogPanel>
    </>
  );
}

export function ChromeProfiles({
  environmentId,
  disabled,
}: {
  environmentId: EnvironmentId;
  disabled: boolean;
}) {
  const local = useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId);
  const [open, setOpen] = useState(false);
  const { chromeProfiles: list, openChromeSettings: manage } = window.desktopBridge?.accounts ?? {};
  if (!local || !list || !manage) return null;
  return (
    <>
      <SettingsRow
        title={<T>Chrome tabs</T>}
        description={<T>Let agents use tabs already open in Chrome.</T>}
        control={
          <Button
            size="sm"
            variant="outline"
            focus="edge"
            disabled={disabled}
            onClick={() => setOpen(true)}
          >
            <T>Manage Chrome</T>
          </Button>
        }
      />
      {open && !disabled ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup data-accounts-dialog>
            <Sharing list={list} manage={manage} />
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

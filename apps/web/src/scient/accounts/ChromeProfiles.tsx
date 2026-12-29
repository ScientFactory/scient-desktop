import { useAtomValue } from "@effect/atom-react";
import type { BrowserProfileRecord } from "@t3tools/contracts/scient/accounts";
import type {
  DesktopAccountsBridge,
  DesktopChromeSetup,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { SharedChromeProfiles } from "./SharedChromeProfiles";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";

type ListProfiles = NonNullable<DesktopAccountsBridge["chromeProfiles"]>;

function ExtensionSteps({ folder }: { folder: string | null }) {
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  const reveal = window.desktopBridge?.accounts?.revealChromeExtension;
  return (
    <div className="space-y-2 text-sm">
      <ol className="list-decimal space-y-1 ps-5">
        <li>
          <T>
            In the Chrome profile you want to connect, go to{" "}
            <code dir="ltr">chrome://extensions</code>.
          </T>
        </li>
        <li>
          <T>
            Turn on Developer mode. Choose Load unpacked and select the Scient Agent extension
            folder. If it’s already there, turn it on or reload it.
          </T>
        </li>
        <li>
          <T>
            Return here and open that profile’s sharing settings. Check the profile in Chrome before
            you allow access.
          </T>
        </li>
      </ol>
      {folder ? (
        <>
          <code dir="ltr" className="block select-all break-all text-xs">
            {folder}
          </code>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              focus="edge"
              onClick={() => copyToClipboard(folder)}
            >
              {isCopied ? <T>Copied</T> : <T>Copy folder path</T>}
            </Button>
            {reveal ? (
              <Button
                size="sm"
                variant="outline"
                focus="edge"
                onClick={async () => setFailed(!(await reveal().catch(() => false)))}
              >
                <T>Show folder</T>
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Paste the path in Chrome’s folder picker. On Mac, press Shift + Command + G first.
            </T>
          </p>
          {failed ? (
            <p role="alert">
              <T>Select and copy the path above manually.</T>
            </p>
          ) : null}
        </>
      ) : (
        <p>
          <T>Use the same folder you loaded in the connected profile.</T>
        </p>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        <T>
          Waiting for Chrome. If the profile doesn’t appear, check that Scient Agent is enabled and
          refresh.
        </T>
      </p>
    </div>
  );
}

function Setup({ additional, refresh }: { additional: boolean; refresh: () => Promise<void> }) {
  const [setup, setSetup] = useState<DesktopChromeSetup | { status: "ready"; folder: null }>();
  const [busy, setBusy] = useState(false);
  const { prepareChromeExtension: prepare, existingChromeExtension: existing } =
    window.desktopBridge?.accounts ?? {};

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Watch for a new Chrome connection only while the manual steps are visible.
  useEffect(() => {
    if (setup?.status !== "ready") return;
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(timer);
  }, [setup, refresh]);

  if (setup?.status === "ready") return <ExtensionSteps folder={setup.folder} />;
  if (!additional && !prepare)
    return (
      <p className="text-sm">
        <T>Update Scient Desktop to set up the Chrome extension.</T>
      </p>
    );
  async function start() {
    setBusy(true);
    const result = additional
      ? { status: "ready" as const, folder: (await existing?.().catch(() => null)) ?? null }
      : await prepare?.().catch(() => ({ status: "failed" }) as const);
    setSetup(result);
    setBusy(false);
    if (result?.status === "ready") void refresh();
  }
  return (
    <div className="space-y-2 text-sm">
      {!additional ? (
        <p>
          <T>
            Open the Chrome profile you want to connect. If Scient Agent is already enabled, refresh
            the list.
          </T>
        </p>
      ) : null}
      {setup ? (
        <p role="alert" className="text-destructive">
          {setup.status === "missing" ? (
            <T>Install Scient Agent in Settings → Providers on this computer, then try again.</T>
          ) : setup.status === "outdated" ? (
            <T>
              This version of Scient Agent can’t connect Chrome. Update it in Settings → Providers,
              then try again.
            </T>
          ) : setup.status === "invalid" ? (
            <T>
              Scient couldn’t verify Scient Agent. Repair it in Settings → Providers, then try
              again.
            </T>
          ) : (
            <T>
              Couldn’t prepare the extension or register its Chrome host. Check folder permissions
              or repair Scient Agent in Settings → Providers, then try again.
            </T>
          )}
        </p>
      ) : null}
      {!additional ? (
        <p>
          <T>
            Scient can prepare the extension and register its helper on this computer. You’ll load
            it and choose access in Chrome.
          </T>
        </p>
      ) : null}
      <Button size="sm" variant="outline" focus="edge" disabled={busy} onClick={start}>
        {busy ? (
          <T>Preparing…</T>
        ) : setup ? (
          <T>Try again</T>
        ) : additional ? (
          <T>Add another profile</T>
        ) : (
          <T>Prepare extension</T>
        )}
      </Button>
    </div>
  );
}

interface ChromeProfilesProps {
  environmentId: EnvironmentId;
  disabled: boolean;
  records?: readonly BrowserProfileRecord[];
  setup?: readonly [boolean, (open: boolean) => void];
}

function LocalChromeProfiles({
  list,
  manage,
  environmentId,
  disabled,
  records,
  setup,
}: ChromeProfilesProps & {
  list: ListProfiles;
  manage: NonNullable<DesktopAccountsBridge["openChromeSettings"]>;
}) {
  const localSetup = useState(false);
  const [showDialog, setShowDialog] = setup ?? localSetup;
  const gt = useGT();
  const [profiles, setProfiles] = useState<Awaited<ReturnType<ListProfiles>>>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);
  const load = useStableCallback((failedOpen: boolean) => {
    const request = ++latest.current;
    return list().then(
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

  const showRows = records !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the visible profile rows in sync with Chrome on open and return from its settings.
  useEffect(() => {
    if (!showRows && !showDialog) return;
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      latest.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, showRows, showDialog]);

  async function open(id: string) {
    setPending(true);
    const opened = await manage(id).catch(() => false);
    if (!opened) load(true);
    else setError(false);
    setPending(false);
  }
  return (
    <>
      {records && profiles ? (
        <SharedChromeProfiles
          environmentId={environmentId}
          disabled={disabled}
          profiles={profiles}
          records={records}
        />
      ) : null}
      <SettingsRow
        title={<T>Chrome tabs</T>}
        description={
          <T>Let agents open new tabs or use existing ones in shared Chrome profiles.</T>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            focus="edge"
            disabled={disabled}
            onClick={() => setShowDialog(true)}
          >
            <T>Connect Chrome</T>
          </Button>
        }
      />
      {showDialog && !disabled ? (
        <Dialog open onOpenChange={setShowDialog}>
          <DialogPopup data-accounts-dialog>
            <DialogHeader>
              <DialogTitle>
                <T>Connect Chrome</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Choose which profiles to share in Chrome. Agents can use open tabs and sign-ins in
                  shared profiles, subject to your access settings.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">
                  <T>On this computer</T>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  focus="edge"
                  disabled={pending}
                  onClick={refresh}
                >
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
                        <li
                          key={id}
                          className="flex flex-wrap items-center justify-between gap-3 py-2"
                        >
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
                      In Chrome, choose Allow access or Turn off access. Sharing stays on until you
                      turn it off.
                    </T>
                  </p>
                  <Setup key={profiles.map((row) => row.id).join()} additional refresh={refresh} />
                </>
              ) : profiles ? (
                <Setup additional={false} refresh={refresh} />
              ) : null}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

export function useCanConnectChrome(environmentId: EnvironmentId) {
  const local = useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId);
  return (
    local &&
    !!window.desktopBridge?.accounts?.chromeProfiles &&
    !!window.desktopBridge.accounts.openChromeSettings
  );
}

export function ChromeProfiles(props: ChromeProfilesProps) {
  const local = useCanConnectChrome(props.environmentId);
  const { chromeProfiles: list, openChromeSettings: manage } = window.desktopBridge?.accounts ?? {};
  if (!local || !list || !manage) return null;
  return <LocalChromeProfiles key={props.environmentId} {...props} list={list} manage={manage} />;
}

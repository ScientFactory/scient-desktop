import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import {
  BROWSER_PROFILE_MAX_COUNT,
  resolveBrowserProfiles,
} from "@t3tools/contracts/browserProfile";
import type { AccountHandoff, AccountSignInLinkResult } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { browserSite } from "@t3tools/shared/scientBrowserSite";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { useContext, useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { persistClientSettingsUpdate } from "~/hooks/useSettings";
import { accountsState } from "./accountsState";
import { importProfileName } from "./accountsView";
import { useAccountCommand } from "./useAccounts";

type Saved = Extract<AccountSignInLinkResult, { state: "saved" }>;
type Invitation = { site: string; handoffId: string; expiresAt: string; saved?: Saved };

// The Accounts page can close while the recipient signs in. Only the host knows when
// they consented to save. Keep the pending id per computer, never the link or the code.
const pendingInvitation = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<Invitation | null>(null).pipe(Atom.keepAlive),
);

async function addSavedProfile({ profileId, name }: Saved) {
  const settings = await persistClientSettingsUpdate((current) => {
    const profiles = resolveBrowserProfiles(current.browserProfiles);
    if (
      profiles.some(({ id }) => id === profileId) ||
      current.browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT
    )
      return current;
    return {
      ...current,
      browserProfiles: [
        ...current.browserProfiles,
        {
          id: profileId,
          name: importProfileName(
            name,
            profiles.map((p) => p.name),
          ),
          kind: "persistent",
        },
      ],
    };
  }).catch(() => null);
  return settings?.browserProfiles.some(({ id }) => id === profileId) ?? false;
}

type Owner = { environmentId: EnvironmentId; canWrite: boolean };
type DialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

function useSignInLink(environmentId: EnvironmentId) {
  const run = useAccountCommand(accountsState.signInLink, environmentId);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const request = async (input: Parameters<typeof run>[0]) => {
    const result = await run(input, { quiet: true });
    return result.ok ? result.value : null;
  };
  const copy = async (url: string) => {
    const ok = await writeTextToClipboard(url).catch(() => false);
    setCopied(ok);
    if (!ok) setError(gt`Couldn't copy the link. Try again.`);
  };
  const reset = () => {
    setError("");
    setCopied(false);
  };
  const act = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    reset();
    await action();
    setBusy(false);
  };
  const needsConnect = gt`Links need Scient Connect. Turn it on in Settings > Sharing & access.`;
  return { request, act, copy, busy, error, setError, copied, reset, needsConnect };
}

// Chat and Accounts can open the same handoff. Closing either dialog clears its input.
const sharingState = Atom.family((_key: string) =>
  Atom.make<"shared" | "approved" | null>(null).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export function HandoffSignInLink({
  environmentId,
  handoff,
  canWrite,
}: Owner & { handoff: AccountHandoff }) {
  const [open, setOpen] = useState(false);
  if (!handoff.tabId) return null;
  return (
    <>
      <Button size="xs" variant="outline" disabled={!canWrite} onClick={() => setOpen(true)}>
        <T>Sign in on another device</T>
      </Button>
      {open ? (
        <HandoffLinkDialog
          key={JSON.stringify([environmentId, handoff.handoffId])}
          environmentId={environmentId}
          handoff={handoff}
          canWrite={canWrite}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function HandoffLinkDialog({
  environmentId,
  handoff,
  canWrite,
  onClose,
}: Owner & {
  handoff: AccountHandoff;
  onClose: () => void;
}) {
  const gt = useGT();
  const { request, act, copy, busy, error, setError, copied, needsConnect } =
    useSignInLink(environmentId);
  const [code, setCode] = useState("");
  const { handoffId } = handoff;
  const [sharing, setSharing] = useAtom(sharingState(JSON.stringify([environmentId, handoffId])));
  const approved = sharing === "approved";
  const disabled = !canWrite || busy;
  const share = async () => {
    const result = await request({ action: "share", handoffId });
    if (result?.state === "ready") {
      setSharing("shared");
      await copy(result.url);
    } else if (result?.state === "offline") setError(needsConnect);
    else setError(gt`Can't share this sign-in. You can still sign in here.`);
  };
  const approve = async () => {
    setCode("");
    const result = await request({ action: "approve", handoffId, code });
    if (result?.state === "approved") setSharing("approved");
    else setError(gt`Couldn't approve this device. Check the code and try again.`);
  };
  const revoke = async () => {
    const result = await request({ action: "cancel", handoffId });
    // A link that already ended has nothing left to revoke.
    if (result) {
      setSharing(null);
      onClose();
    } else setError(gt`Couldn't revoke the link. Try again.`);
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <DialogTitle>
            <T>Sign in on another device</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Only share this link with someone you trust. They can see and control this sign-in
              tab. The session stays on this computer.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <bdi dir="ltr" className="text-sm font-medium wrap-anywhere">
              {handoff.site}
            </bdi>
            {!approved ? (
              <Button variant="outline" disabled={disabled} onClick={() => void act(share)}>
                {copied ? gt`Link copied` : gt`Copy link`}
              </Button>
            ) : null}
          </div>
          {approved ? (
            <p role="status" className="text-sm">
              <T>Device approved. Revoke the link to stop access.</T>
            </p>
          ) : (
            <label className="grid gap-2 text-sm">
              <T>Approve only if you recognize the device. Enter the code it shows.</T>
              <Input
                dir="ltr"
                font="mono"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                aria-label={gt`8-digit code`}
                placeholder={gt`8-digit code`}
                value={code}
                disabled={disabled}
                onChange={(event) => setCode(event.target.value.replace(/\s/g, ""))}
              />
            </label>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {sharing ? (
            <Button variant="ghost" disabled={disabled} onClick={() => void act(revoke)}>
              <T>Revoke link</T>
            </Button>
          ) : null}
          {approved ? (
            <Button onClick={onClose}>
              <T>Done</T>
            </Button>
          ) : (
            <Button disabled={disabled || !/^\d{8}$/.test(code)} onClick={() => void act(approve)}>
              <T>Approve device</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function publicSite(value: string) {
  const url = URL.parse(value.trim());
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.href.length > 2048
  )
    return null;
  return browserSite(url.href)?.includes(".") ? url : null;
}

export function NewProfileSignIn({
  environmentId,
  canWrite,
  open,
  onOpenChange,
}: Owner & DialogProps) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const atom = pendingInvitation(environmentId);
  const pending = useAtomValue(atom);
  const { request, act, copy, busy, error, setError, copied, reset, needsConnect } =
    useSignInLink(environmentId);
  const [address, setAddress] = useState("");
  const site = publicSite(address);
  const saved = pending?.saved;
  const disabled = busy || !canWrite;

  const finish = async (invitation: Invitation, saved: Saved) => {
    const added = await addSavedProfile(saved);
    if (registry.get(atom) !== invitation) return;
    registry.set(atom, added ? null : { ...invitation, saved });
    if (added) onOpenChange(false);
  };
  const watch = (invitation: Invitation) => {
    const check = async (wasUnavailable = false) => {
      if (registry.get(atom) !== invitation) return;
      const result = await request({ action: "status", handoffId: invitation.handoffId });
      if (registry.get(atom) !== invitation) return;
      if (result?.state === "saved") return finish(invitation, result);
      // Allow the host to finish saving if the challenge just disappeared.
      const unavailable = result?.state === "unavailable";
      if (
        result?.state === "cancelled" ||
        (unavailable && wasUnavailable) ||
        Date.now() >= Date.parse(invitation.expiresAt)
      ) {
        registry.set(atom, null);
        setError(gt`This invitation ended.`);
        return;
      }
      setTimeout(() => void check(unavailable), 2000);
    };
    void check();
  };
  const share = async () => {
    const result = pending
      ? await request({ action: "status", handoffId: pending.handoffId })
      : site && (await request({ action: "new", url: site.href }));
    if (pending && registry.get(atom) !== pending) return;
    if (pending && result?.state === "saved") return finish(pending, result);
    if (result?.state !== "ready") {
      setError(
        result?.state === "offline"
          ? needsConnect
          : gt`Can't create a link for this site. Check the address and try again.`,
      );
      return;
    }
    if (!pending && site) {
      const invitation = {
        site: site.host,
        handoffId: result.handoffId,
        expiresAt: result.expiresAt,
      };
      registry.set(atom, invitation);
      setAddress("");
      watch(invitation);
    }
    await copy(result.url);
  };
  const revoke = async () => {
    if (!pending) return;
    const result = await request({ action: "cancel", handoffId: pending.handoffId });
    if (registry.get(atom) !== pending) return;
    if (result?.state === "saved") return finish(pending, result);
    if (result?.state === "cancelled") {
      registry.set(atom, null);
      onOpenChange(false);
    } else setError(gt`Couldn't revoke the link. Try again.`);
  };
  return (
    <>
      {pending ? (
        <SettingsRow
          title={<bdi dir="ltr">{pending.site}</bdi>}
          description={
            pending.saved
              ? gt`Sign-in saved. Couldn't add the profile to this list.`
              : gt`Waiting for sign-in on another device`
          }
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => onOpenChange(true)}
            >
              <T>Review</T>
            </Button>
          }
        />
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          reset();
          setAddress("");
          onOpenChange(next);
        }}
      >
        <DialogPopup data-accounts-dialog>
          <DialogHeader>
            <DialogTitle>
              <T>Sign in on another device</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Share the link privately. If the recipient chooses Finish, you can use their sign-in
                in a new browser profile on this computer. Agent access is off by default.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {pending ? (
              <div className="grid gap-2 text-sm">
                <bdi dir="ltr" className="font-medium wrap-anywhere">
                  {pending.site}
                </bdi>
                {pending.saved ? (
                  <T>
                    Couldn't add the saved profile. Check that there's room in your profile list.
                  </T>
                ) : (
                  <T>You can close this dialog. Return to Browser profiles to revoke the link.</T>
                )}
              </div>
            ) : (
              <label className="grid gap-2 text-sm">
                <T>Public HTTPS sign-in page</T>
                <Input
                  type="url"
                  dir="ltr"
                  autoComplete="off"
                  maxLength={2048}
                  placeholder="https://example.org/login"
                  disabled={disabled}
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
              </label>
            )}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {pending && saved ? (
              <Button disabled={disabled} onClick={() => void act(() => finish(pending, saved))}>
                <T>Retry adding profile</T>
              </Button>
            ) : (
              <>
                {pending ? (
                  <Button variant="ghost" disabled={disabled} onClick={() => void act(revoke)}>
                    <T>Revoke link</T>
                  </Button>
                ) : null}
                <Button disabled={disabled || (!pending && !site)} onClick={() => void act(share)}>
                  {pending ? (copied ? gt`Link copied` : gt`Copy link`) : gt`Create and copy link`}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

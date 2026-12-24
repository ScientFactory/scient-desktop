import { T, useGT, useMessages } from "gt-react";
import { BrowserProfileId, DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useAccounts } from "./useAccounts";
import { AccessChip, useChangeAccess } from "./AccountControls";
import { useLoginActions } from "./loginActions";
import { loginState, type SavedLogin } from "./savedLogins";

/**
 * A login opened in place in Saved passwords: its username, password with Show and Copy, sites,
 * profiles and how it last did, with Edit and Remove. No dialog opens for any of it.
 */
export function SavedLoginDetails({
  environmentId,
  login,
  profileName,
  canWrite,
  onEdit,
}: {
  environmentId: EnvironmentId;
  login: SavedLogin;
  profileName: (profileId: string) => string | undefined;
  canWrite: boolean;
  onEdit: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const actions = useLoginActions(environmentId);
  const [shown, setShown] = useState<string | null>(null);
  const { account, copies } = login;
  const details = account.details;
  const state = loginState(copies);
  const { data } = useAccounts(environmentId);
  const { saving, apply } = useChangeAccess(environmentId);
  const profiles = [
    ...new Set(
      login.profileIds.map((id) => (id ? BrowserProfileId.make(id) : DEFAULT_BROWSER_PROFILE_ID)),
    ),
  ].map((profileId) => ({
    profileId,
    access:
      data?.profiles?.find((profile) => profile.profileId === profileId)?.access ??
      ("allowed" as const),
  }));
  const [confirm, setConfirm] = useState(false);
  const label = (text: string) => <dt className="text-muted-foreground">{text}</dt>;
  return (
    <div className="border-t bg-muted/20 px-4 py-3 text-sm">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
        {label(gt`Username`)}
        <dd className="truncate">
          {(details.kind === "website" ? details.username : undefined) ?? gt`No username`}
        </dd>
        {label(gt`Password`)}
        <dd className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{shown ?? "••••••••"}</span>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!canWrite}
            aria-label={shown === null ? gt`Show password` : gt`Hide password`}
            onClick={async () => {
              if (shown !== null) return setShown(null);
              const password = await actions.reveal(account.accountId);
              if (password !== undefined) setShown(password);
            }}
          >
            {shown === null ? <EyeIcon /> : <EyeOffIcon />}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!canWrite}
            aria-label={gt`Copy password`}
            onClick={() => void actions.copy(account.accountId)}
          >
            <CopyIcon />
          </Button>
        </dd>
        {label(gt`Site`)}
        <dd className="truncate">{"sites" in details ? details.sites.join(", ") : ""}</dd>
        {label(gt`Profiles`)}
        <dd className="truncate">
          {login.profileIds
            .map((id) => profileName(id) || id)
            .filter(Boolean)
            .join(", ") || gt`New tabs profile`}
        </dd>
        {state.refused || state.workedAt ? (
          <>
            {label(gt`Status`)}
            <dd>
              {state.refused
                ? gt`Refused`
                : gt`Worked ${{ time: formatRelativeTimeLabel(state.workedAt!, messages) }}`}
            </dd>
          </>
        ) : null}
      </dl>
      {data?.agentAccess && profiles.length ? (
        <div className="mt-3 border-t pt-2 text-xs">
          <p className="text-muted-foreground">
            <T>
              Agents can use existing sessions in allowed profiles even when the password is off.
            </T>
          </p>
          {profiles.map(({ profileId, access }) => (
            <div className="flex items-center justify-between gap-2" key={profileId}>
              <span className="truncate">
                {profileName(profileId) ||
                  (profileId === DEFAULT_BROWSER_PROFILE_ID ? gt`Main` : profileId)}
              </span>
              <AccessChip
                environmentId={environmentId}
                target={{ type: "profile", profileId }}
                access={access}
                disabled={!canWrite || saving}
              />
            </div>
          ))}
          {canWrite &&
          (login.access !== "off" || profiles.some((profile) => profile.access !== "off")) ? (
            confirm ? (
              <div className="mt-1 space-y-1">
                <p>
                  <T>
                    This turns off agent access to the saved login and every site in these profiles.
                    Running programs may keep values they already read.
                  </T>
                </p>
                <div className="flex gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={async () => {
                      await apply(
                        [
                          ...copies.map((copy) => ({
                            type: "account" as const,
                            accountId: copy.accountId,
                            updatedAt: copy.updatedAt,
                          })),
                          ...profiles.map(({ profileId }) => ({
                            type: "profile" as const,
                            profileId,
                          })),
                        ],
                        "off",
                      );
                      setConfirm(false);
                    }}
                  >
                    <T>Turn off access</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setConfirm(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="xs" variant="outline" className="mt-1" onClick={() => setConfirm(true)}>
                <T>Turn off login and profile access</T>
              </Button>
            )
          ) : null}
        </div>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button size="xs" variant="outline" disabled={!canWrite} onClick={onEdit}>
          <T>Edit</T>
        </Button>
        {actions.remove ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canWrite}
            onClick={() =>
              void actions.remove?.(
                copies,
                (details.kind === "website" ? details.username : undefined) ?? account.name,
              )
            }
          >
            <T>Remove</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

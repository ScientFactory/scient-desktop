import { T, useGT, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import {
  observeGoogleSession,
  missingGoogleAddresses,
  type googleAddresses,
  type GoogleAnswer,
} from "./googleRecovery";

interface Props {
  environmentId: EnvironmentId;
  name: string;
  profileId: string;
  addresses: readonly string[];
  states?: ReturnType<typeof googleAddresses>;
  onChecked: (sessions: GoogleAnswer) => Promise<boolean | "pending">;
  disabled: boolean;
  newProfile?: (() => void) | undefined;
  connectChrome?: (() => void) | undefined;
  signIn?: (() => void) | undefined;
  copy?: { label: string; run: () => void } | undefined;
}

export function GoogleProfileRecovery({
  environmentId,
  name,
  profileId,
  addresses,
  states,
  onChecked,
  disabled,
  newProfile,
  connectChrome,
  signIn,
  copy,
}: Props) {
  const gt = useGT();
  // Keep the original question visible even when the check clears the warning.
  const [requested, setRequested] = useState<readonly string[]>([]);
  const [answer, setAnswer] = useState<GoogleAnswer>();
  const [confirmed, setConfirmed] = useState<boolean | "pending">(false);
  const generation = useRef(0);
  const pending = useRef<(() => void) | undefined>(undefined);
  const check = async (emails: readonly string[]) => {
    const id = ++generation.current;
    setRequested(emails);
    setAnswer(undefined);
    const observation = observeGoogleSession(profileId, environmentId, true);
    pending.current = observation.forget;
    const sessions = await observation.read;
    if (generation.current !== id) return;
    const recorded = await onChecked(sessions).catch(() => false);
    if (generation.current !== id) return;
    setConfirmed(recorded);
    setAnswer(sessions);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An imported or replaced session invalidates the open question and pending desktop reply.
  useEffect(() => {
    const discard = () => {
      generation.current++;
      pending.current?.();
      pending.current = undefined;
    };
    const invalidate = () => {
      if (!pending.current) return;
      discard();
      setRequested([]);
    };
    window.addEventListener("scient-accounts-session-changed", invalidate);
    return () => {
      discard();
      window.removeEventListener("scient-accounts-session-changed", invalidate);
    };
  }, []);
  const close = () => {
    generation.current++;
    pending.current?.();
    pending.current = undefined;
    setRequested([]);
  };
  const rows = new Map(requested.map((email) => [email.toLowerCase(), email]));
  for (const { valid, email } of answer ?? [])
    if (valid && !rows.has(email.toLowerCase())) rows.set(email.toLowerCase(), email);
  const absent = missingGoogleAddresses(requested, answer ?? null);
  // A second check may be outstanding for just one address. Follow the live
  // account rows until it finishes, including when the dialog stays open.
  const status = (email: string) => {
    if (!absent) return "unknown";
    if (!absent.includes(email)) return "signed-in";
    if (confirmed === "pending")
      return (
        states?.find((row) => row.email.toLowerCase() === email.toLowerCase())?.state ?? "unknown"
      );
    return confirmed ? "signed-out" : "unknown";
  };
  const statuses = [...rows.values()].map(status);
  const missing = statuses.includes("signed-out");
  const working = statuses.includes("signed-in");
  const busy = answer === undefined;
  const recover = (action: () => void) => () => {
    close();
    action();
  };
  return (
    <>
      {addresses.length > 0 ? (
        <Button
          type="button"
          size="micro"
          variant="link"
          className="-my-0.5 min-w-0"
          disabled={disabled}
          onClick={() => void check(addresses)}
        >
          <span className="truncate">{gt`Check Google sign-in`}</span>
        </Button>
      ) : null}
      {requested.length > 0 ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <DialogPopup data-accounts-dialog>
            <DialogHeader>
              <DialogTitle>
                <T>
                  Google in <Var>{name}</Var>
                </T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3 text-sm">
                <div role="status">
                  {[...rows.values()].map((email) => (
                    <div
                      key={email}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1"
                    >
                      <span className="break-all">{email}</span>
                      <span className="text-muted-foreground">
                        {busy ? (
                          <T>Checking…</T>
                        ) : status(email) === "signed-in" ? (
                          <T>Signed in</T>
                        ) : status(email) === "pending" ? (
                          <T>Checking again within a minute</T>
                        ) : status(email) === "signed-out" ? (
                          <T>Signed out</T>
                        ) : (
                          <T>Couldn't check</T>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                {!busy && (missing || statuses.includes("unknown")) ? (
                  <>
                    <p className="text-muted-foreground">
                      {!missing ? (
                        <T>Google didn’t confirm the sign-in. Try again before replacing it.</T>
                      ) : working ? (
                        <T>
                          Another Google account is signed in here. To keep it, use a separate
                          profile for the missing account.
                        </T>
                      ) : (
                        <T>
                          This only affects Google in this Scient profile. You may still be signed
                          in to Chrome.
                        </T>
                      )}
                    </p>
                    {connectChrome ? (
                      <p className="text-muted-foreground">
                        <T>
                          To use an existing sign-in, share that Chrome profile and ask the agent to
                          use it.
                        </T>
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter className="flex-wrap">
              {!busy && statuses.every((state) => state === "signed-in") ? (
                <Button size="sm" onClick={close}>
                  <T>Done</T>
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || disabled}
                    onClick={() => void check(requested)}
                  >
                    <T>Check again</T>
                  </Button>
                  {missing && working && newProfile ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={recover(newProfile)}
                    >
                      <T>New profile</T>
                    </Button>
                  ) : null}
                  {missing && !working && copy ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={recover(copy.run)}
                    >
                      {copy.label}
                    </Button>
                  ) : null}
                  {missing && !working && signIn ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={recover(signIn)}
                    >
                      <T>New Google sign-in</T>
                    </Button>
                  ) : null}
                  {connectChrome ? (
                    <Button size="sm" disabled={disabled} onClick={recover(connectChrome)}>
                      <T>Connect Chrome</T>
                    </Button>
                  ) : null}
                </>
              )}
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

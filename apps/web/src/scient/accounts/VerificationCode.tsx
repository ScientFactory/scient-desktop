import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import type { AccountSummary, EnvironmentId } from "@t3tools/contracts";
import { Button } from "~/components/ui/button";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { toastManager } from "~/components/ui/toast";
import { accountsState } from "./accountsState";
import { useAccountCommand } from "./useAccounts";

// A reveal is deliberate and lasts at most one code. Never stream successive
// codes, fetch on mount, or send the setup key to the renderer.
export function VerificationCode({
  account,
  environmentId,
  profileName,
}: {
  profileName?: string | undefined;
  account: AccountSummary;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const reveal = useAccountCommand(accountsState.reveal, environmentId);
  const [shown, setShown] = useState<{ value: string; until: number } | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ignore pending reveals after leaving the window or closing the dialog.
  useEffect(() => {
    const hide = () => {
      generation.current++;
      setShown(null);
    };
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      generation.current++;
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the visible lifetime in sync with the server's remaining interval and hide on focus loss.
  useEffect(() => {
    if (!shown) return;

    const timer = window.setInterval(() => {
      const left = shown.until - Date.now();
      if (left <= 0) setShown(null);
      else setSeconds(Math.ceil(left / 1000));
    }, 250);

    return () => {
      window.clearInterval(timer);
    };
  }, [shown]);
  const readCode = async (copy: boolean) => {
    const request = generation.current;
    const start = Date.now();
    const result = await reveal({ accountId: account.accountId, field: "verification" });
    if (!result.ok || !result.value.remainingMs || request !== generation.current) return;
    const until = start + result.value.remainingMs;
    if (until <= Date.now()) {
      toastManager.add({ type: "info", title: gt`That code expired. Try again.` });
      return;
    }
    if (copy) {
      await writeTextToClipboard(result.value.value);
      toastManager.add({ type: "success", title: gt`Copied` });
    } else {
      setSeconds(Math.ceil((until - Date.now()) / 1000));
      setShown({ value: result.value.value, until });
    }
  };
  const read = (copy: boolean) => {
    setBusy(true);
    return readCode(copy).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3 text-sm">
      <span className="grid min-w-0 flex-1 basis-36">
        <span className="truncate">{account.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {account.details.kind === "website" &&
            [account.details.username, profileName].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-1">
        <span className="inline-flex items-center gap-2 tabular-nums" dir="ltr">
          {shown ? (
            <>
              <span className="whitespace-nowrap text-xl font-medium tracking-[0.03em]">
                {shown.value.length === 6 ? (
                  <>
                    {shown.value.slice(0, 3)}
                    <span className="ms-1.5">{shown.value.slice(3)}</span>
                  </>
                ) : (
                  shown.value
                )}
              </span>
              <span className="min-w-[3ch] text-xs text-muted-foreground">{seconds}s</span>
            </>
          ) : (
            <span className="font-mono text-base">••• •••</span>
          )}
        </span>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => (shown ? setShown(null) : void read(false))}
        >
          {shown ? gt`Hide` : gt`Show`}
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => void read(true)}
        >{gt`Copy`}</Button>
      </span>
    </div>
  );
}

import { useEffect, useEffectEvent, useState } from "react";
import { useGT } from "gt-react";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Button } from "~/components/ui/button";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";
import { accountsState } from "./accountsState";
import { useAccountCommand } from "./useAccounts";

// Only mounted in the open Verification codes dialog. The setup key stays on the server.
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
  const [verificationViewId] = useState(randomUUID);
  const request = useEffectEvent(() =>
    reveal(
      { accountId: account.accountId, field: "verification", verificationViewId },
      { quiet: true },
    ),
  );
  const [shown, setShown] = useState<{ value: string; until: number; seconds: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const failure = gt`Account action failed`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the authenticator's own deadline while the dialog is visible, including when another window has focus.
  useEffect(() => {
    if (error !== null) return;
    let closed = false;
    let timer: number | undefined;
    let code: { value: string; until: number } | undefined;
    let loading = false;
    let missedDeadline = false;
    const update = async () => {
      window.clearTimeout(timer);
      if (document.hidden || loading) return;
      if (!code || code.until <= Date.now()) {
        setShown(null);
        loading = true;
        const start = Date.now();
        const result = await request();
        if (closed) return;
        loading = false;
        if (!result.ok || !result.value.remainingMs) {
          setError(result.ok ? failure : (result.message ?? failure));
          return;
        }
        code = { value: result.value.value, until: start + result.value.remainingMs };
      }
      const left = code.until - Date.now();
      // A request sent just before rollover can arrive after its code expired.
      if (left <= 0) {
        if (missedDeadline) setError(failure);
        else {
          missedDeadline = true;
          timer = window.setTimeout(update, 250);
        }
        return;
      }
      missedDeadline = false;
      setShown({ ...code, seconds: Math.ceil(left / 1000) });
      timer = window.setTimeout(update, left % 1000 || 1000);
    };
    void update();
    document.addEventListener("visibilitychange", update);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [error, failure]);
  const copy = async () => {
    if (!shown || shown.until <= Date.now()) {
      toastManager.add({ type: "info", title: gt`That code expired. Try again.` });
      return;
    }
    try {
      await writeTextToClipboard(shown.value);
      toastManager.add({ type: "success", title: gt`Copied` });
    } catch {
      toastManager.add({ type: "error", title: gt`Failed to copy text to the clipboard.` });
    }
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
              <span className="min-w-[3ch] text-xs text-muted-foreground">{shown.seconds}s</span>
            </>
          ) : error !== null ? null : (
            <span className="text-muted-foreground">…</span>
          )}
        </span>
        {error !== null ? (
          <>
            <span className="text-xs text-muted-foreground">{error}</span>
            <Button size="xs" variant="ghost-muted" onClick={() => setError(null)}>
              {gt`Retry`}
            </Button>
          </>
        ) : (
          <Button size="xs" variant="ghost-muted" disabled={!shown} onClick={() => void copy()}>
            {gt`Copy`}
          </Button>
        )}
      </span>
    </div>
  );
}

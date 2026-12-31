import { antigravityLoginResponse } from "@t3tools/shared/scientAntigravityLogin";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import {
  ProviderAuthorizationCodeDisclosure,
  ProviderAuthorizationCodeForm,
} from "./ProviderAuthorizationCodeForm";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

const countdownSeconds = 120;

function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

export function AntigravityProgress({
  operation,
}: {
  operation: ProviderConnectionOperation | null;
}) {
  const gt = useGT();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine);
  const [now, setNow] = useState(Date.now);
  const starting = operation?.status === "starting";
  const startedAt = starting ? Date.parse(operation.startedAt) : undefined;
  const deadline =
    operation?.status === "waiting_for_browser" && operation.responseExpiresAt
      ? Date.parse(operation.responseExpiresAt)
      : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize with the host's deadline even after sleep or a hidden window
  useEffect(() => {
    if (startedAt === undefined && deadline === undefined) return;
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      // Sleep until the next visible change while the user is in the browser.
      if (deadline !== undefined && deadline > time) {
        const remaining = deadline - time;
        const untilCountdown = remaining - countdownSeconds * 1000;
        const delay = untilCountdown > 0 ? untilCountdown : Math.min(1000, remaining);
        timer = window.setTimeout(refresh, Math.min(delay, 2_147_483_647));
      } else if (startedAt !== undefined) {
        const elapsed = time - startedAt;
        if (elapsed < 20_000)
          timer = window.setTimeout(
            refresh,
            (elapsed < 5_000 ? 5_000 : 20_000) - Math.max(0, elapsed),
          );
      }
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearTimeout(timer);
    };
  }, [startedAt, deadline]);
  const elapsed = startedAt === undefined ? 0 : now - startedAt;
  const seconds =
    deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now) / 1000));
  const guidance = !online
    ? gt`This device is offline. Reconnect to continue this sign-in.`
    : starting && elapsed >= 20_000
      ? gt`A slow disk or network can delay the Google link. Check the connection on the computer running Antigravity.`
      : starting && elapsed >= 5_000
        ? gt`Preparing Antigravity. You can close this panel while you wait.`
        : null;
  const showCountdown = seconds !== undefined && seconds <= countdownSeconds;
  if (!showCountdown && !guidance) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {guidance && <p role="status">{guidance}</p>}
      {showCountdown && (
        <p className="tabular-nums" role="timer">
          {seconds === 0
            ? gt`The response time has ended. Check the sign-in status.`
            : gt`${{ time: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") }} remaining`}
        </p>
      )}
    </div>
  );
}

/** Key by operation so neither a late clipboard read nor a failed RPC can affect another attempt. */
export function AntigravityResponse({
  operation,
  controller,
  name,
}: {
  operation: ProviderConnectionOperation;
  controller: ProviderLifecycleController;
  name: string;
}) {
  const gt = useGT();
  const [value, setValue] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [sending, setSending] = useState(false);
  const revision = useRef(0);
  const callback = operation.authorizationResponseKind === "callback_url";
  const change = (next: string) => {
    revision.current++;
    setError(null);
    setInvalid(false);
    setValue(next);
  };
  const wrongResponse = gt`Use the code or the full return URL from this attempt. A link from an earlier sign-in won't work.`;
  const acceptPaste = (text: string) => {
    revision.current++;
    const request = operation.authorizationUrl ? URL.parse(operation.authorizationUrl) : null;
    const state = request?.searchParams.get("state");
    const redirectUri = request?.searchParams.get("redirect_uri");
    const response = antigravityLoginResponse(
      state && redirectUri ? { state, redirectUri } : undefined,
      text,
    );
    if (!response) {
      // Don't submit the previous draft after an unsuccessful replacement.
      setInvalid(true);
      setError(
        text.trim()
          ? wrongResponse
          : gt`The clipboard is empty. Copy the code from the Antigravity page first.`,
      );
      return;
    }
    change(response);
  };
  const paste = async () => {
    const current = ++revision.current;
    try {
      const text = await navigator.clipboard.readText();
      if (current !== revision.current) return;
      acceptPaste(text);
    } catch {
      if (current === revision.current)
        setError(gt`Clipboard access is unavailable. Paste directly into the field.`);
    }
  };
  const submit = async () => {
    if (sending || invalid || !value.trim()) return;
    revision.current++;
    setError(null);
    setSending(true);
    try {
      await controller.submitAuthorizationCode(operation.operationId, value.trim());
      setValue("");
    } catch (cause) {
      // Never show a transport exception: it may contain the URL or the submitted code.
      const rejected =
        cause instanceof Error &&
        cause.message.includes("Paste the code from the Antigravity page");
      setError(
        callback
          ? gt`Check the full return URL from this sign-in, including everything after the question mark.`
          : rejected
            ? wrongResponse
            : gt`Scient couldn't confirm the response. Check your connection and the code from this sign-in before trying again.`,
      );
      setSending(false);
    }
  };
  const form = {
    authorizationCode: value,
    disabled: sending,
    submitting: sending,
    onAuthorizationCodeChange: change,
    onSubmit: () => void submit(),
    providerName: name,
  };
  return (
    <div className="w-full space-y-2">
      {callback ? (
        <ProviderAuthorizationCodeDisclosure
          {...form}
          expanded={expanded}
          onExpandedChange={setExpanded}
          responseKind="callback_url"
        />
      ) : (
        <ProviderAuthorizationCodeForm
          {...form}
          placeholder={gt`Code or URL`}
          invalid={invalid}
          onPasteClick={() => void paste()}
          onPasteText={acceptPaste}
        />
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

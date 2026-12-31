import {
  hasAuthenticatorPeriod,
  singleAuthenticatorEntry,
} from "@t3tools/shared/scientAuthenticatorExport";
import { useId, useRef, useState } from "react";
import {
  ACCOUNTS_PROTOCOL_10,
  ACCOUNTS_PROTOCOL_11,
  type AccountsSnapshot,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT, useLocale, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  ChevronLeftIcon,
  XIcon,
  LoaderCircleIcon,
  CheckCircle2Icon,
  GraduationCapIcon,
  SmartphoneIcon,
  ImageIcon,
  KeyRoundIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Dialog,
  DialogHeader,
  DialogClose,
  DialogTitle,
  DialogPopup,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { DiscoveryList, DiscoveryListRow } from "~/components/ui/discovery-list";
import {
  beginAccountBrowserObservation,
  recordAccountBrowserEvent,
} from "../analytics/accountBrowserAnalytics";
import { useSignIn } from "./useSignIn";
import { readImageQr } from "./imageQr";
import { useAccountCommand } from "./useAccounts";
import { accountsState } from "./accountsState";
import { suggestedHujiEmail } from "./accountsView";

const numericField = "mx-auto max-w-56 [&_input]:text-center";

type Stage = "start" | "enroll" | "existing" | "review";
type Capture = { sealed: string; hasPin: boolean; needsSample?: boolean; trialId?: string };
export function HujiSetup({
  account,
  snapshot,
  environmentId,
  onClose,
  onSaved,
  canEnroll,
  accountsProtocol,
}: {
  account: AccountSummary;
  snapshot: AccountsSnapshot;
  environmentId: EnvironmentId;
  onClose: () => void;
  onSaved: () => void;
  canEnroll: boolean;
  accountsProtocol: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const hebrew = useLocale().startsWith("he");
  const setupHelp =
    accountsProtocol >= ACCOUNTS_PROTOCOL_11
      ? gt`After a private test, Scient saves your setup and signs you in.`
      : gt`Scient saves this setup only after a successful sign-in.`;
  const reuse = useAccountCommand(accountsState.reveal, environmentId);
  const signIn = useSignIn(environmentId);
  const test = useAccountCommand(accountsState.signInAsPerson, environmentId);
  const [step, setStep] = useState<Stage>("start");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [captured, setCaptured] = useState<Capture | null>(null);
  const [hasQr, setHasQr] = useState(false);
  // Undefined means the form has not tried the saved value yet. An intentional
  // empty edit must stay empty on Back.
  const [draftId, setDraftId] = useState<string>();
  const currentId = draftId?.trim() ?? "";
  const pin = useRef<HTMLInputElement>(null);
  const sample = useRef<HTMLInputElement>(null);
  const emailId = useId();
  const identityId = useId();
  const keyId = useId();
  const key = useRef<HTMLInputElement>(null);
  const qr = useRef("");
  const file = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState(() => suggestedHujiEmail(snapshot, account));
  const [editEmail, setEditEmail] = useState(!email);
  const [needsSample, setNeedsSample] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [enrolledId, setEnrolledId] = useState("");
  const [revision, setRevision] = useState(account.updatedAt);
  // Never transfer a capture or draft to a changed login. A successful save
  // also advances the revision while the request is still in flight.
  if (!busy && revision !== account.updatedAt) {
    setRevision(account.updatedAt);
    setCaptured(null);
    setEnrolledId("");
    setDraftId(undefined);
    setShowPin(false);
    setHasQr(false);
    setNeedsSample(false);
    const suggested = suggestedHujiEmail(snapshot, account);
    setEmail(suggested);
    setEditEmail(!suggested);
    setStep("start");
    setError(gt`This account changed. Check the details and start again.`);
  }
  const go = (next: Stage) => {
    setError("");
    setStep(next);
  };
  const reset = () => {
    qr.current = "";
    setCaptured(null);
    setHasQr(false);
    setShowPin(false);
    setNeedsSample(false);
    setEnrolledId("");
    go("start");
  };
  const badId = gt`Enter all nine digits of your ID number.`;
  const read = async (image: File) => {
    setBusy(true);
    setError("");
    const observation = beginAccountBrowserObservation(environmentId);
    const data =
      image.size <= 10_000_000 ? await readImageQr(image).catch(() => undefined) : undefined;
    setBusy(false);
    if (!data || !/^otpauth(?:-migration)?:\/\//.test(data)) {
      observation.record("accounts.huji_setup", { variant: "import", stage: "invalid_image" });
      setError(gt`Choose a clear image of the HUJI setup QR under 10 MB.`);
      return;
    }
    if (!singleAuthenticatorEntry(data)) {
      observation.record("accounts.huji_setup", { variant: "import", stage: "multiple_entries" });
      setError(gt`Export only the HUJI entry from your authenticator.`);
      return;
    }
    const needsCode = !hasAuthenticatorPeriod(data);
    observation.record("accounts.huji_setup", {
      variant: "import",
      stage: needsCode ? "sample_required" : "ready",
    });
    setNeedsSample(needsCode);
    qr.current = data;
    setHasQr(true);
    go("review");
  };
  const start = async (next: "enroll" | "existing") => {
    if (busy) return;
    recordAccountBrowserEvent(environmentId, "accounts.huji_setup", {
      variant: next === "enroll" ? "guided" : "import",
      stage: "started",
    });
    if (
      draftId !== undefined ||
      accountsProtocol < ACCOUNTS_PROTOCOL_10 ||
      !account.secrets.hujiKey?.verifiedAt ||
      account.secrets.hujiId?.source.type !== "scient"
    ) {
      go(next);
      return;
    }
    setBusy(true);
    const result = await reuse(
      { accountId: account.accountId, field: "huji-enrollment", version: revision },
      { quiet: true },
    ).catch(() => undefined);
    setBusy(false);
    go(next);
    if (result?.ok && /^\d{9}$/.test(result.value.value)) setDraftId(result.value.value);
    else if (!result || (!result.ok && !result.message))
      setError(messages(msg("Could not reach the server.")));
    else if (!result.ok && result.conflict)
      setError(gt`This account changed. Check the details and start again.`);
    else setError(badId);
  };
  const open = async () => {
    const value = currentId;
    if (!/^\d{9}$/.test(value)) {
      setError(badId);
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError(gt`Enter your university email.`);
      return;
    }
    setBusy(true);
    setError("");
    const observation = beginAccountBrowserObservation(environmentId);
    observation.record("accounts.huji_setup", { variant: "guided", stage: "opening" });
    const data = await window.desktopBridge?.accounts
      ?.enrollHuji?.({
        reportClose: true,
        accountId: account.accountId,
        updatedAt: account.updatedAt,
        email: email.trim(),
        ...(hebrew ? { hebrew: true as const } : {}),
        id: value,
      })
      .catch(() => undefined);
    setBusy(false);
    if (data === undefined) {
      observation.record("accounts.huji_setup", { variant: "guided", stage: "unavailable" });
      setError(gt`Could not open HUJI. Try importing your setup QR instead.`);
      return;
    }
    if (!data || "closedAt" in data) {
      // A null result may be an older desktop's close or a window that never opened.
      observation.record("accounts.huji_setup", {
        variant: "guided",
        ...(data ? { stage: "closed", closedAt: data.closedAt } : { stage: "no_result" }),
      });
      go("start");
      if (!data) setError(gt`Open HUJI again or use your existing setup.`);
      return;
    }
    observation.record("accounts.huji_setup", {
      variant: "guided",
      ...(data.reveal ? { reveal: data.reveal } : {}),
      stage: !data.hasPin ? "manual_pin" : data.needsSample ? "sample_required" : "captured",
    });
    setEnrolledId(value);
    setCaptured(data);
    setNeedsSample(!!data.needsSample);
    go("review");
    if (data.hasPin && !data.needsSample) await verify(data, value);
  };
  const verify = async (capture = captured, enteredId = enrolledId): Promise<void> => {
    const value = enteredId || currentId;
    const fixed = pin.current?.value.trim();
    const setupKey = hasQr ? qr.current : key.current?.value.trim();
    const code = sample.current?.value.trim() ?? "";
    if (!/^\d{9}$/.test(value)) {
      setError(badId);
      return;
    }
    if ((!capture?.hasPin || fixed) && !/^\d{4}$/.test(fixed ?? "")) {
      setError(gt`Enter the four-digit PIN issued by HUJI.`);
      return;
    }
    if (setupKey && !singleAuthenticatorEntry(setupKey)) {
      setError(gt`Export only the HUJI entry from your authenticator.`);
      return;
    }
    if (!capture && !setupKey) {
      setError(gt`Enter your original setup key.`);
      return;
    }
    if ((needsSample || code) && !/^\d{6}$/.test(code)) {
      setError(gt`Enter the six digits currently on your phone.`);
      return;
    }
    setBusy(true);
    setError("");
    if (sample.current) sample.current.value = "";
    const result = await test(
      {
        accountId: account.accountId,
        threadId: ThreadId.make("scient-accounts-check"),
        hujiSetup: {
          updatedAt: account.updatedAt,
          id: value,
          ...(fixed ? { pin: fixed } : {}),
          ...(code ? { sample: code } : {}),
          ...(capture ? { sealed: capture.sealed, email: email.trim() } : { key: setupKey! }),
        },
      },
      { quiet: true },
    ).catch(() => undefined);
    setBusy(false);
    if (capture?.trialId) {
      const choice = await window.desktopBridge?.accounts
        ?.finishHujiTrial?.({
          trialId: capture.trialId,
          ...(result && !result.ok && result.hujiTrialStop ? { stop: result.hujiTrialStop } : {}),
          success: !!(result?.ok && result.value.finished),
        })
        .catch(() => undefined);
      if (
        choice === "retry" &&
        result &&
        !result.ok &&
        (result.hujiTrialStop === "loading" || result.hujiTrialStop === "preparing") &&
        !result.resetHujiSetup
      ) {
        // Only this foreground choice authorizes another test of the same sealed capture.
        return verify(capture, value);
      }
    }
    if (result?.ok && result.value.finished) {
      qr.current = "";
      setCaptured(null);
      setEnrolledId("");
      setDraftId("");
      onSaved();
      // A private test can verify the setup, but only a normal sign-in opens the
      // account's own profile. Older servers only support the test.
      if (result.value.hujiSetupVersion) {
        void signIn(account.accountId, {
          university: true,
          threadId: ThreadId.make("scient-accounts-check"),
          hujiSetupVersion: result.value.hujiSetupVersion,
        });
      }
    } else if (capture && result && (result.ok || result.resetHujiSetup)) {
      reset();
      setError((!result.ok && result.message) || gt`Open HUJI again or use your existing setup.`);
    } else {
      setError(
        (result && !result.ok && result.message) ||
          gt`Setup wasn’t confirmed. Check the details before trying again.`,
      );
    }
  };
  const idInput = (
    <Input
      id={identityId}
      value={draftId ?? ""}
      onChange={(event) => setDraftId(event.target.value)}
      autoFocus={step === "enroll" && !editEmail}
      focusTone="neutral"
      className={numericField}
      type="text"
      dir="ltr"
      inputMode="numeric"
      autoComplete="off"
      disabled={busy}
    />
  );
  const pinInput = (
    <label className="grid gap-1.5 text-center">
      {gt`Fixed HUJI PIN`}
      <Input
        type="password"
        ref={pin}
        className={numericField}
        dir="ltr"
        inputMode="numeric"
        autoComplete="new-password"
        disabled={busy}
      />
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPopup
        className={step === "enroll" ? "max-w-[452px]" : undefined}
        onPaste={(e) => {
          const image = e.clipboardData.files[0];
          if (step === "existing" && image && !busy) {
            e.preventDefault();
            void read(image);
          }
        }}
        data-accounts-dialog
        showCloseButton={!busy && step !== "enroll"}
      >
        <DialogHeader size={step === "enroll" ? "compact" : "default"}>
          {step === "enroll" ? (
            <div className="flex items-center gap-2 max-sm:-mx-2 max-sm:gap-1">
              <Button
                size="icon"
                variant="ghost-inset"
                aria-label={gt`Back`}
                disabled={busy}
                onClick={reset}
              >
                <ChevronLeftIcon className="rtl:rotate-180" />
              </Button>
              <DialogTitle size="large">{gt`Sign in with HUJI`}</DialogTitle>
              <div className="ms-auto">
                <DialogClose
                  aria-label={gt({ context: "button, closes the dialog" })`Close`}
                  disabled={busy}
                  render={<Button size="icon" variant="ghost-inset" />}
                >
                  <XIcon />
                </DialogClose>
              </div>
            </div>
          ) : (
            <DialogTitle>{gt`Sign in with HUJI`}</DialogTitle>
          )}
          {step === "start" && (
            <p className="text-sm text-muted-foreground">
              {account.secrets.hujiKey
                ? gt`Your saved setup stays in Scient until a new one works. Enrolling again may replace it at HUJI.`
                : gt`Set up once so Scient can sign you in when needed.`}
            </p>
          )}
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            {step === "start" && (
              <>
                <DiscoveryList>
                  {canEnroll && (
                    <DiscoveryListRow
                      icon={<GraduationCapIcon />}
                      title={gt`Continue with HUJI`}
                      description={gt`Use Scient as your authenticator`}
                      onClick={() => void start("enroll")}
                    />
                  )}
                  <DiscoveryListRow
                    icon={<SmartphoneIcon />}
                    title={gt`Use existing setup`}
                    description={gt`Import a QR image or setup key`}
                    onClick={() => void start("existing")}
                  />
                </DiscoveryList>
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer">{gt`Not sure which to choose?`}</summary>
                  <p className="mt-2">{gt`Have the original QR or setup key? Choose Use existing setup. If you only have a changing code in Apple Passwords or another app, keep that entry and sign in manually. Enrolling again may replace it.`}</p>
                </details>
                {!canEnroll && (
                  <p>{gt`For new enrollment, use the latest Scient desktop app on the computer that stores this account.`}</p>
                )}
              </>
            )}
            {step === "enroll" && (
              <form
                className="grid min-w-0 gap-y-3 min-[440px]:grid-cols-[32%_minmax(0,1fr)] min-[440px]:gap-x-2"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy) void open();
                }}
              >
                <div className="col-span-full grid grid-cols-subgrid min-h-8 items-center gap-y-1">
                  {editEmail ? (
                    <>
                      <label
                        className="font-medium"
                        htmlFor={emailId}
                      >{gt`University email`}</label>
                      <Input
                        id={emailId}
                        autoFocus
                        type="email"
                        dir="ltr"
                        value={email}
                        autoComplete="off"
                        disabled={busy}
                        onChange={(event) => {
                          setEmail(event.target.value);
                        }}
                      />
                    </>
                  ) : (
                    <>
                      <span className="font-medium">{gt`University email`}</span>
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <bdi className="wrap-anywhere" dir="ltr">
                          {email}
                        </bdi>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-inset"
                          disabled={busy}
                          onClick={() => {
                            setDraftId("");
                            setEditEmail(true);
                          }}
                        >
                          <span className="text-primary">{gt`Change`}</span>
                        </Button>
                      </div>
                    </>
                  )}
                </div>
                <div className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 border-t pt-3">
                  <label className="font-medium" htmlFor={identityId}>{gt`ID number (ת״ז)`}</label>
                  <div className="flex min-w-0 items-center gap-2">
                    {idInput}
                    <Button
                      type="submit"
                      variant="ghost-inset"
                      disabled={busy}
                      aria-label={busy ? gt`Waiting for HUJI…` : undefined}
                    >
                      <span className="inline-flex items-center gap-1.5 text-primary">
                        {gt`Continue`}
                        {busy ? (
                          <LoaderCircleIcon className="animate-spin text-current" />
                        ) : (
                          <ArrowRightIcon className="text-current rtl:rotate-180" />
                        )}
                      </span>
                    </Button>
                  </div>
                </div>
                <p className="col-span-full mt-1 text-muted-foreground">{setupHelp}</p>
              </form>
            )}
            {step === "existing" && (
              <>
                <p>{gt`Choose or paste a QR image for just your HUJI entry.`}</p>
                <input
                  hidden
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  ref={file}
                  onChange={(e) => {
                    const first = e.target.files?.[0];
                    e.target.value = "";
                    if (first) void read(first);
                  }}
                />
                <DiscoveryList>
                  <DiscoveryListRow
                    disabled={busy}
                    icon={<ImageIcon />}
                    title={gt`Choose QR image`}
                    description={gt`Only the HUJI entry`}
                    onClick={() => file.current?.click()}
                  />
                </DiscoveryList>
                <details>
                  <summary className="cursor-pointer text-muted-foreground">{gt`Advanced`}</summary>
                  <div className="mt-2">
                    <DiscoveryList>
                      <DiscoveryListRow
                        disabled={busy}
                        icon={<KeyRoundIcon />}
                        title={gt`Enter setup key`}
                        description={gt`Use the long key or setup link`}
                        onClick={() => {
                          setNeedsSample(true);
                          go("review");
                        }}
                      />
                    </DiscoveryList>
                  </div>
                </details>
                <p className="text-muted-foreground">{gt`Only have a rotating code? Keep your current setup and sign in manually.`}</p>
              </>
            )}
            {step === "review" && (
              <>
                {captured || hasQr ? (
                  <p className="flex items-center gap-2">
                    <CheckCircle2Icon className="size-4" />
                    {captured?.hasPin
                      ? gt`QR code and PIN received from HUJI`
                      : gt`QR image received`}
                  </p>
                ) : (
                  <div className="grid gap-1.5">
                    <label htmlFor={keyId}>{gt`Authenticator setup key`}</label>
                    <Input
                      type="password"
                      onChange={(e) =>
                        setNeedsSample(!hasAuthenticatorPeriod(e.target.value.trim()))
                      }
                      id={keyId}
                      ref={key}
                      autoComplete="new-password"
                      disabled={busy}
                    />
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">{gt`What’s this?`}</summary>
                      <p className="mt-1">{gt`The long key inside HUJI’s original QR code generates your changing codes. Your PIN and six-digit code can’t replace it. Keep this key private.`}</p>
                    </details>
                  </div>
                )}
                {!captured && (
                  <label className="grid gap-1.5 text-center">
                    {gt`ID number (ת״ז)`}
                    {idInput}
                  </label>
                )}
                {!captured?.hasPin && pinInput}
                {needsSample && (
                  <label className="grid gap-1.5 text-center">
                    {gt`Current code from your authenticator`}
                    <Input
                      type="password"
                      ref={sample}
                      className={numericField}
                      dir="ltr"
                      inputMode="numeric"
                      autoComplete="off"
                      disabled={busy}
                    />
                  </label>
                )}
                {captured?.hasPin &&
                  (showPin ? (
                    pinInput
                  ) : (
                    <Button
                      disabled={busy}
                      variant="ghost-muted"
                      size="xs"
                      onClick={() => setShowPin(true)}
                    >{gt`Replace imported PIN`}</Button>
                  ))}
                {needsSample && !busy && (
                  <p className="text-muted-foreground">{gt`A current code lets Scient check the timing on this device.`}</p>
                )}
                <p className="text-muted-foreground" role="status">
                  {busy ? gt`Checking your HUJI connection…` : setupHelp}
                </p>
              </>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        {step !== "enroll" && (
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={step === "start" ? onClose : reset}>
              {step === "start" ? gt`Cancel` : gt`Back`}
            </Button>
            {step === "review" && !busy && (
              <Button disabled={busy} onClick={() => void verify()}>
                {gt`Test and save`}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}

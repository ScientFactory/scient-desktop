import {
  hasAuthenticatorPeriod,
  singleAuthenticatorEntry,
} from "@t3tools/shared/scientAuthenticatorExport";
import { useId, useRef, useState } from "react";
import { ThreadId, type AccountSummary, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import {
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
  DialogTitle,
  DialogPopup,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { DiscoveryList, DiscoveryListRow } from "~/components/ui/discovery-list";
import { readImageQr } from "./imageQr";
import { useAccountCommand } from "./useAccounts";
import { accountsState } from "./accountsState";

const numericField = "mx-auto max-w-56 [&_input]:text-center";

type Stage = "start" | "enroll" | "existing" | "review" | "done";
type Capture = { sealed: string; hasPin: boolean; needsSample?: boolean; trialId?: string };
export function HujiSetup({
  account,
  environmentId,
  onClose,
  onSaved,
  canEnroll,
}: {
  account: AccountSummary;
  environmentId: EnvironmentId;
  onClose: () => void;
  onSaved: () => void;
  canEnroll: boolean;
}) {
  const gt = useGT();
  const hebrew = useLocale().startsWith("he");
  const test = useAccountCommand(accountsState.signInAsPerson, environmentId);
  const [step, setStep] = useState<Stage>("start");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [captured, setCaptured] = useState<Capture | null>(null);
  const [hasQr, setHasQr] = useState(false);
  const id = useRef<HTMLInputElement>(null);
  const pin = useRef<HTMLInputElement>(null);
  const sample = useRef<HTMLInputElement>(null);
  const keyId = useId();
  const key = useRef<HTMLInputElement>(null);
  const qr = useRef("");
  const file = useRef<HTMLInputElement>(null);
  const username = account.details.kind === "website" ? (account.details.username ?? "") : "";
  const [email, setEmail] = useState(
    /^\S+@(?:[a-z0-9-]+\.)*huji\.ac\.il$/i.test(username) ? username : "",
  );
  const [editEmail, setEditEmail] = useState(!email);
  const [needsSample, setNeedsSample] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [enrolledId, setEnrolledId] = useState("");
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
    const data =
      image.size <= 10_000_000 ? await readImageQr(image).catch(() => undefined) : undefined;
    setBusy(false);
    if (!data || !/^otpauth(?:-migration)?:\/\//.test(data)) {
      setError(gt`Choose a clear image of the HUJI setup QR under 10 MB.`);
      return;
    }
    if (!singleAuthenticatorEntry(data)) {
      setError(gt`Export only the HUJI entry from your authenticator.`);
      return;
    }
    setNeedsSample(!hasAuthenticatorPeriod(data));
    qr.current = data;
    setHasQr(true);
    go("review");
  };
  const open = async () => {
    const value = id.current?.value.trim() ?? "";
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
    const data = await window.desktopBridge?.accounts
      ?.enrollHuji?.({
        accountId: account.accountId,
        updatedAt: account.updatedAt,
        email: email.trim(),
        ...(hebrew ? { hebrew: true as const } : {}),
        id: value,
      })
      .catch(() => undefined);
    setBusy(false);
    if (data === undefined) {
      setError(gt`Could not open HUJI. Try importing your setup QR instead.`);
      return;
    }
    if (!data) {
      go("start");
      return;
    }
    setEnrolledId(value);
    setCaptured(data);
    setNeedsSample(!!data.needsSample);
    go("review");
    if (data.hasPin && !data.needsSample) await verify(data, value);
  };
  const verify = async (capture = captured, enteredId = enrolledId) => {
    const value = enteredId || id.current?.value.trim() || "";
    const fixed = pin.current?.value.trim();
    const setupKey = qr.current || key.current?.value.trim();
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
          ...(capture ? { sealed: capture.sealed } : { key: setupKey! }),
        },
      },
      { quiet: true },
    ).catch(() => undefined);
    setBusy(false);
    if (capture?.trialId) {
      void window.desktopBridge?.accounts
        ?.finishHujiTrial?.({
          trialId: capture.trialId,
          success: !!(result?.ok && result.value.finished),
        })
        .catch(() => undefined);
    }
    if (result?.ok && result.value.finished) {
      qr.current = "";
      setCaptured(null);
      setEnrolledId("");
      go("done");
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
  const identity = (
    <label className="grid gap-1.5 text-center">
      {gt`ID number (ת״ז)`}
      <Input
        ref={id}
        className={numericField}
        type="text"
        dir="ltr"
        inputMode="numeric"
        autoComplete="off"
        disabled={busy}
      />
    </label>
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
  const close = step === "done" ? onSaved : onClose;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogPopup
        onPaste={(e) => {
          const image = e.clipboardData.files[0];
          if (step === "existing" && image && !busy) {
            e.preventDefault();
            void read(image);
          }
        }}
        data-accounts-dialog
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {step === "done" ? gt`Automatic sign-in is ready` : gt`Automatic HUJI sign-in`}
          </DialogTitle>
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
                      onClick={() => go("enroll")}
                    />
                  )}
                  <DiscoveryListRow
                    icon={<SmartphoneIcon />}
                    title={gt`Use existing setup`}
                    description={gt`Import a QR image or setup key`}
                    onClick={() => go("existing")}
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
              <>
                {editEmail ? (
                  <label className="grid gap-1.5">
                    {gt`University email`}
                    <Input
                      type="email"
                      value={email}
                      autoComplete="off"
                      disabled={busy}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="truncate">{email}</span>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={busy}
                      onClick={() => setEditEmail(true)}
                    >{gt`Change`}</Button>
                  </div>
                )}
                {identity}
                <p className="text-muted-foreground">{gt`Scient fills in your ID and email. After SMS verification, it tests one sign-in and saves your setup only if it works.`}</p>
              </>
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
                {!captured && identity}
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
                <p className="text-muted-foreground" role="status">
                  {busy
                    ? gt`Testing sign-in… This can take up to a minute.`
                    : needsSample
                      ? gt`A current code lets Scient check the timing on this device.`
                      : gt`Scient saves this setup only after a successful sign-in.`}
                </p>
              </>
            )}
            {step === "done" && <p>{gt`Scient can now sign you in to HUJI automatically.`}</p>}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {step !== "done" && (
            <Button variant="ghost" disabled={busy} onClick={step === "start" ? onClose : reset}>
              {step === "start" ? gt`Cancel` : gt`Back`}
            </Button>
          )}
          {step === "enroll" && (
            <Button disabled={busy} onClick={() => void open()}>
              {busy ? gt`Waiting for HUJI…` : gt`Set up automatic sign-in`}
            </Button>
          )}
          {step === "review" && !busy && (
            <Button disabled={busy} onClick={() => void verify()}>
              {gt`Test and save`}
            </Button>
          )}
          {step === "done" && <Button onClick={onSaved}>{gt`Done`}</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

import { singleAuthenticatorEntry } from "@t3tools/shared/scientAuthenticatorExport";
import { useRef, useState } from "react";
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

type Stage = "start" | "enroll" | "existing" | "review" | "done";
type Capture = { sealed: string; hasPin: boolean };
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
  const key = useRef<HTMLInputElement>(null);
  const qr = useRef("");
  const file = useRef<HTMLInputElement>(null);
  const email = account.details.kind === "website" ? (account.details.username ?? "") : "";
  const [enrolledId, setEnrolledId] = useState("");
  const go = (next: Stage) => {
    setError("");
    setStep(next);
  };
  const reset = () => {
    qr.current = "";
    setCaptured(null);
    setHasQr(false);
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
    setBusy(true);
    setError("");
    const data = await window.desktopBridge?.accounts
      ?.enrollHuji?.({
        accountId: account.accountId,
        updatedAt: account.updatedAt,
        email,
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
      setError(gt`No setup was imported. If you already enrolled, use your authenticator instead.`);
      return;
    }
    setEnrolledId(value);
    setCaptured(data);
    go("review");
  };
  const missedScan = gt`If you missed the scan, go back and choose “No, help me get started”. Keep your PIN and scan the QR before importing.`;
  const verify = async () => {
    const value = enrolledId || id.current?.value.trim() || "";
    const fixed = pin.current?.value.trim();
    const setupKey = qr.current || key.current?.value.trim();
    const code = sample.current?.value.trim() ?? "";
    if (!/^\d{9}$/.test(value)) {
      setError(badId);
      return;
    }
    if ((!captured?.hasPin || fixed) && !/^\d{4}$/.test(fixed ?? "")) {
      setError(gt`Enter the four-digit PIN issued by HUJI.`);
      return;
    }
    if (setupKey && !singleAuthenticatorEntry(setupKey)) {
      setError(gt`Export only the HUJI entry from your authenticator.`);
      return;
    }
    if (!captured && !setupKey) {
      setError(gt`Enter your original setup key.`);
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError(
        [gt`Enter the six digits currently on your phone.`, captured && missedScan]
          .filter(Boolean)
          .join(" "),
      );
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
          sample: code,
          ...(captured ? { sealed: captured.sealed } : { key: setupKey! }),
        },
      },
      { quiet: true },
    ).catch(() => undefined);
    setBusy(false);
    if (result?.ok && result.value.finished) {
      qr.current = "";
      setCaptured(null);
      setEnrolledId("");
      go("done");
    } else if (captured && result && (result.ok || result.resetHujiSetup)) {
      reset();
      setError(
        [
          !result.ok && result.message,
          gt`Already scanned? Choose “Use my authenticator”. Otherwise, choose “No, help me get started”.`,
        ]
          .filter(Boolean)
          .join(" "),
      );
    } else if (result && !result.ok && result.message)
      setError(
        [result.message, captured && result.invalidInput && missedScan].filter(Boolean).join(" "),
      );
    else setError(gt`Setup wasn’t confirmed. Check the details before trying again.`);
  };
  const identity = (
    <label className="grid gap-1.5 text-sm">
      {gt`ID number (ת״ז)`}
      <Input
        ref={id}
        type="password"
        inputMode="numeric"
        autoComplete="new-password"
        disabled={busy}
      />
    </label>
  );
  const pinInput = (
    <label className="grid gap-1.5">
      {gt`Fixed HUJI PIN`}
      <Input
        type="password"
        ref={pin}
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
            {step === "done"
              ? gt`Automatic sign-in is ready`
              : step === "review"
                ? gt`Verify your authenticator`
                : gt`Set up automatic HUJI sign-in`}
          </DialogTitle>
          <p className="truncate text-sm text-muted-foreground">
            {account.name}
            {email ? " · " + email : ""}
          </p>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            {step === "start" && (
              <>
                <p>{gt`Do you already get HUJI codes in an authenticator app?`}</p>
                <DiscoveryList>
                  {canEnroll && (
                    <DiscoveryListRow
                      icon={<GraduationCapIcon />}
                      title={gt`No, help me get started`}
                      description={gt`Open HUJI inside Scient`}
                      onClick={() => go("enroll")}
                    />
                  )}
                  <DiscoveryListRow
                    icon={<SmartphoneIcon />}
                    title={gt`Use my authenticator`}
                    description={gt`Keep my existing setup`}
                    onClick={() => go("existing")}
                  />
                </DiscoveryList>
                {!canEnroll && (
                  <p>{gt`For new enrollment, use the latest Scient desktop app on the computer that stores this account.`}</p>
                )}
              </>
            )}
            {step === "enroll" && (
              <>
                <p>{gt`Scient will fill your ID and university email on gauth.huji.ac.il. Review them there, then enter the SMS code yourself.`}</p>
                {identity}
                <p className="text-muted-foreground">{gt`Keep the PIN HUJI gives you. Scan the QR with your phone before importing it into Scient. Already receiving codes? Use your existing setup instead.`}</p>
              </>
            )}
            {step === "existing" && (
              <>
                <p>{gt`Choose a setup QR or export just the HUJI entry from Google Authenticator. You can also paste a QR image here.`}</p>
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
                  <DiscoveryListRow
                    disabled={busy}
                    icon={<KeyRoundIcon />}
                    title={gt`Enter setup key`}
                    description={gt`Use the long key or setup link`}
                    onClick={() => go("review")}
                  />
                </DiscoveryList>

                <p className="text-muted-foreground">{gt`Only have the rotating code? You can still sign in manually without changing your phone setup.`}</p>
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
                  <label className="grid gap-1.5">
                    {gt`Authenticator setup key`}
                    <Input type="password" ref={key} autoComplete="new-password" disabled={busy} />
                  </label>
                )}
                {!captured && identity}
                {!captured?.hasPin && pinInput}
                <label className="grid gap-1.5">
                  {gt`Current code from your authenticator`}
                  <Input
                    type="password"
                    ref={sample}
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={busy}
                  />
                </label>
                <p className="text-muted-foreground" role="status">
                  {busy
                    ? gt`Trying one private sign-in. HUJI may take up to a minute to respond.`
                    : gt`Enter the six digits next to HUJI on your phone. Scient saves this setup only if sign-in succeeds. Your password stays separate.`}
                </p>
                {captured?.hasPin && (
                  <details className="text-muted-foreground">
                    <summary className="cursor-pointer">
                      {gt`Replace imported PIN (optional)`}
                    </summary>
                    <div className="mt-2 text-foreground">{pinInput}</div>
                  </details>
                )}
              </>
            )}
            {step === "done" && (
              <p>{gt`HUJI accepted the code. Scient saved this setup for future sign-ins.`}</p>
            )}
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
              {busy ? gt`Waiting for HUJI…` : gt`Open HUJI and fill details`}
            </Button>
          )}
          {step === "review" && (
            <Button disabled={busy} onClick={() => void verify()}>
              {busy ? gt`Testing sign-in…` : gt`Test and save`}
            </Button>
          )}
          {step === "done" && <Button onClick={onSaved}>{gt`Done`}</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

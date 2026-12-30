import { useScientAnalyticsView } from "../analytics/client";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WhatsAppFailureReason,
  WhatsAppNumber,
  WhatsAppStatus,
} from "@t3tools/contracts/scient/whatsapp";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ArrowRightIcon, CheckIcon, CopyIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { QRCodeSvg } from "../../components/ui/qr-code";
import { Spinner } from "../../components/ui/spinner";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironment, useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type AccountService,
  accountServiceTagline,
  WHATSAPP_BUSINESS_SERVER,
} from "./accountServices";
import {
  AboutCard,
  CardRow,
  DetailHeader,
  DetailLayout,
  DetailSection,
  RELATED_EXTENSION_LINK_CLASS,
  RelatedExtension,
} from "./ExtensionDetailPages";
import { ConnectOnPage } from "./ConnectService";
import { ActionError } from "./ExtensionsFeedback";
import { ExtensionRow } from "./ExtensionRow";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { whatsAppFailureMessage } from "./whatsAppFailure";
import { runsOnThisComputer } from "./whatsAppHost";
import {
  cancelWhatsAppLink,
  isWhatsAppInstalled,
  startWhatsAppLink,
  unlinkWhatsApp,
  useWhatsAppLink,
  useWhatsAppStatus,
} from "./whatsAppState";
import { WhatsAppTalkSection } from "./WhatsAppTalk";
import { whatsAppTalk } from "./whatsAppTalkState";

/**
 * The label of the machine running this environment's Scient server when it is not this
 * computer: WhatsApp then sees the link coming from there.
 */
function useElsewhereLabel(environmentId: EnvironmentId): string | null {
  const environment = useEnvironment(environmentId);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  if (environment === null) return null;
  return runsOnThisComputer(
    environment.entry.target,
    httpBaseUrl,
    typeof window !== "undefined" && window.desktopBridge !== undefined,
  ) === false
    ? environment.label
    : null;
}

function ElsewhereWarning({ label }: { readonly label: string }) {
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertDescription>
        <T>
          Scient is running on <Var>{label}</Var>, not this computer. This raises the risk.
        </T>
      </AlertDescription>
    </Alert>
  );
}

/** One step of linking. The code, or what stands in for it, keeps its place beside the text. */
function StepCard({
  title,
  text,
  code,
  codeTitle = "",
  children,
}: {
  readonly title: ReactNode;
  readonly text?: ReactNode;
  /** The code to scan; null while it is on its way. */
  readonly code: string | null;
  readonly codeTitle?: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border bg-card p-5">
      {code === null ? (
        <div className="grid size-40 shrink-0 place-items-center rounded-lg bg-muted">
          <Spinner size="md" tone="muted" />
        </div>
      ) : (
        <div className="shrink-0 overflow-hidden rounded-lg bg-white">
          <QRCodeSvg value={code} size={160} marginSize={3} title={codeTitle} />
        </div>
      )}
      <div className="grid min-w-56 flex-1 gap-4">
        <div className="grid gap-1">
          <p className="text-base font-medium">{title}</p>
          {text ? (
            <div className="grid max-w-prose gap-1 text-sm text-muted-foreground">{text}</div>
          ) : null}
        </div>
        {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

/** The world's one- and two-digit country codes; every other one has three digits. */
const COUNTRY_CODE = /^\+(1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\d{3})(?=\d)/u;

/** A phone number to read, set apart from its country code: `+972-501234567`. */
const readableNumber = (account: string) => account.replace(COUNTRY_CODE, "+$1-");

/** One part of what the owner sends by hand, with its own copy button. */
function CopyRow({
  label,
  value,
  copyLabel,
  children,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly copyLabel: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500 });
  return (
    <div className="flex items-center gap-2 py-2 ps-3 pe-3">
      <div className="grid min-w-0 flex-1 justify-items-start gap-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        {children}
      </div>
      <Button
        size="compact"
        variant="soft"
        aria-label={isCopied ? gt`Copied` : copyLabel}
        onClick={() => copyToClipboard(value, undefined)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
        {isCopied ? <T>Copied</T> : <T>Copy</T>}
      </Button>
    </div>
  );
}

/** The code the owner sends Scient's number to show it is theirs: scanned, or written by hand. */
function HelloCard({ account, link }: { readonly account: string; readonly link: string }) {
  const gt = useGT();
  const code = new URL(link).searchParams.get("text") ?? "";
  return (
    <div className="grid gap-6 rounded-xl border bg-card p-6">
      <div className="grid gap-1 text-center">
        <p className="text-base font-medium">
          <T>Say hello to Scient</T>
        </p>
        <p className="text-sm text-muted-foreground">
          <T>
            Send this code from <span className="font-medium text-foreground">your own number</span>
            , so Scient knows it's you.
          </T>
        </p>
      </div>
      <div className="flex flex-col items-center justify-center gap-5 md:flex-row md:items-stretch md:gap-8">
        <div className="grid w-72 content-start justify-items-center gap-3 text-center">
          <p className="text-sm font-medium">
            <T>Scan with your phone's camera</T>
          </p>
          <div className="overflow-hidden rounded-lg bg-white">
            <QRCodeSvg value={link} size={144} marginSize={2} title={gt`Confirm the number`} />
          </div>
          <p className="text-xs text-muted-foreground">
            <T>The code is already written. Just send it.</T>
          </p>
        </div>
        <div className="flex w-72 items-center gap-3 md:w-auto md:flex-col">
          <span aria-hidden className="h-px flex-1 bg-border md:h-auto md:w-px" />
          <span className="text-sm font-medium text-muted-foreground">
            <T context="between two ways to do the same thing">or</T>
          </span>
          <span aria-hidden className="h-px flex-1 bg-border md:h-auto md:w-px" />
        </div>
        <div className="grid w-72 content-start gap-3">
          <p className="text-center text-sm font-medium">
            <T>Write it yourself</T>
          </p>
          <div className="grid min-h-36 auto-rows-fr divide-y divide-border rounded-lg border">
            <CopyRow
              label={<T context="a short code that confirms a phone number">Code</T>}
              value={code}
              copyLabel={gt`Copy code`}
            >
              {/* Inline, so a code selected by hand still copies as one word. */}
              <p
                dir="ltr"
                className="font-mono text-lg font-semibold whitespace-nowrap select-text"
              >
                {Array.from(code, (letter, index) => (
                  <span
                    key={index}
                    className="inline-block w-6 rounded-md bg-foreground/5 py-0.5 text-center not-first:ms-1"
                  >
                    {letter}
                  </span>
                ))}
              </p>
            </CopyRow>
            <CopyRow
              label={<T context="label above the phone number a message goes to">Send to</T>}
              value={account}
              copyLabel={gt`Copy number`}
            >
              <p className="font-mono text-sm font-medium tracking-wide select-text">
                <bdi>{readableNumber(account)}</bdi>
              </p>
            </CopyRow>
          </div>
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground">
        <T>After that, Scient answers only you, with full access to this computer.</T>
      </p>
    </div>
  );
}

function UnlinkDialog({
  scients,
  ownLinked,
  disabled,
  onUnlink,
  onClose,
}: {
  readonly scients: boolean;
  /** The user's number is linked and can answer instead. */
  readonly ownLinked: boolean;
  readonly disabled: boolean;
  readonly onUnlink: () => void;
  readonly onClose: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {scients ? <T>Unlink Scient's number?</T> : <T>Unlink WhatsApp?</T>}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {scients && !ownLinked ? (
              <T>Scient stops answering on WhatsApp. Its copy of that account is deleted.</T>
            ) : scients ? (
              <T>Scient answers from your number again. Its copy of that account is deleted.</T>
            ) : (
              <T>This also deletes Scient's copy of your chats.</T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" disabled={disabled} onClick={onUnlink}>
            <T>Unlink</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

const FAILURE_TEXT: Readonly<Record<Exclude<WhatsAppFailureReason, "failed">, string>> = {
  "passkey-required": msg("WhatsApp asked for a passkey, which Scient doesn't support yet."),
  "scan-timed-out": msg("The code expired."),
  "unsupported-platform": msg("WhatsApp isn't available on this computer yet."),
  "install-failed": msg("Couldn't set up WhatsApp. Check your connection and try again."),
  "client-outdated": msg("Update Scient and try again."),
  "unlink-incomplete": msg("Scient couldn't delete its copy of your chats. Unlink again."),
};

/** How often an open card replaces a code nobody scanned: about half an hour's worth. */
const MAX_RENEWALS = 10;

/** One account's link: its card while linking, what to say about it, and its controls. */
function useDeviceLink(
  environmentId: EnvironmentId,
  status: WhatsAppStatus | null,
  account?: "scient",
  /** For Scient's number: the user's is linked too. */
  ownLinked = false,
) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const { canWrite } = useExtensionsEnvironment();
  const canStart = useAtomValue(startWhatsAppLink.permissionAtom(environmentId));
  const canCancel = useAtomValue(cancelWhatsAppLink.permissionAtom(environmentId));
  const canUnlink = useAtomValue(unlinkWhatsApp.permissionAtom(environmentId));
  const start = useAtomCommand(startWhatsAppLink, { reportFailure: false });
  const cancel = useAtomCommand(cancelWhatsAppLink, { reportFailure: false });
  const unlink = useAtomCommand(unlinkWhatsApp, { reportFailure: false });
  const [unlinking, setUnlinking] = useState(false);
  // Picked on this page: its card stays open, with a working code, until Back, a scan or a failure.
  const [open, setOpen] = useState<{
    /** What the link said when this code was asked for; the same again is not an answer yet. */
    readonly before: WhatsAppStatus["state"] | undefined;
    readonly renewals: number;
    /** Asking again after a hiccup, until a code shows. */
    readonly retried: boolean;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (command: typeof start | typeof cancel | typeof unlink) => {
    setUnlinking(false);
    setError(null);
    setPending(true);
    const result = await command({ environmentId, input: account ? { account } : {} });
    setPending(false);
    const failure = whatsAppFailureMessage(result, messages);
    setError(failure);
    if (failure) setOpen(null);
  };

  const state = status?.state;
  const kept =
    state?._tag === "Linked" ||
    state?._tag === "Restricted" ||
    (state?._tag === "Failed" && state.reason === "unlink-incomplete");
  const canLink =
    status?.platformSupported === true &&
    (state?._tag === "Unlinked" ||
      state?._tag === "RemovedByPhone" ||
      (state?._tag === "Failed" && state.reason !== "unsupported-platform" && !kept));
  const linking = isLinking(state);
  // Kept or scanned: from here on, what WhatsApp says stands.
  if (open && (kept || state?._tag === "Syncing")) setOpen(null);
  if (open?.retried && state?._tag === "AwaitingScan") setOpen({ ...open, retried: false });
  const waiting = open !== null && canLink && (pending || state === open.before);
  const renewing =
    open !== null &&
    !waiting &&
    open.renewals < MAX_RENEWALS &&
    state?._tag === "Failed" &&
    (state.reason === "scan-timed-out" || (state.reason === "failed" && !open.retried));

  const ask = (renewals: number, retried: boolean) => {
    setOpen({ before: state, renewals, retried });
    void run(start);
  };
  const renew = useEffectEvent(() => {
    if (open) ask(open.renewals + 1, state?._tag === "Failed" && state.reason !== "scan-timed-out");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- WhatsApp's codes expire; replace one while its card is open
  useEffect(() => {
    if (!renewing) return;
    const timer = window.setTimeout(renew, 500);
    return () => window.clearTimeout(timer);
  }, [renewing]);

  const back = () => {
    setOpen(null);
    if (linking || pending) void run(cancel);
  };

  const stepCard = (code: string | null, title: ReactNode, text?: ReactNode) => (
    <StepCard title={title} text={text} code={code} codeTitle={gt`WhatsApp code`}>
      <Button size="sm" variant="outline" disabled={!canWrite || !canCancel} onClick={back}>
        <T>Back</T>
      </Button>
    </StepCard>
  );
  const card =
    state?._tag === "AwaitingScan"
      ? account
        ? stepCard(
            state.qr,
            <T>Scan from Scient's account</T>,
            <>
              <p>
                <T>
                  No account yet? In WhatsApp → Settings, tap Add account, register the number and
                  name it Scient.
                </T>
              </p>
              <p>
                <T>Then, in that account: Settings → Linked devices → Link a device</T>
              </p>
              {/* Without the owner's account to confirm it from, the next step says so. */}
              {ownLinked ? (
                <p>
                  <T>After that, Scient answers only you, with full access to this computer.</T>
                </p>
              ) : null}
            </>,
          )
        : stepCard(
            state.qr,
            <T>Scan with your phone</T>,
            <>
              <p>
                <T>WhatsApp → Settings → Linked devices → Link a device</T>
              </p>
              <p>
                <T>After that, Scient answers only you, with full access to this computer.</T>
              </p>
            </>,
          )
      : state?._tag === "Syncing"
        ? stepCard(null, <T>Bringing in your chats…</T>)
        : linking || waiting || renewing
          ? stepCard(null, <T>Getting WhatsApp ready…</T>)
          : null;

  const message = ((): string | null => {
    switch (state?._tag) {
      case "Restricted":
        return state.until === undefined
          ? gt`WhatsApp has restricted this account for now.`
          : gt`WhatsApp has restricted this account until ${{
              date: new Date(state.until).toLocaleString(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            }}.`;
      case "RemovedByPhone":
        return account
          ? gt`WhatsApp removed this link. Open Scient's account on your phone at least every two weeks.`
          : gt`Your phone removed this link.`;
      case "Failed":
        return state.reason === "failed" ? state.message : messages(FAILURE_TEXT[state.reason]);
      default:
        return null;
    }
  })();

  const connection =
    state?._tag === "Restricted"
      ? gt`Restricted`
      : state?._tag !== "Linked"
        ? undefined
        : state.connection === "connected"
          ? gt`Connected`
          : state.connection === "connecting"
            ? gt`Reconnecting…`
            : gt`Offline`;

  const action = card ? null : kept ? (
    <Button
      size="sm"
      variant="destructive-outline"
      disabled={!canWrite || !canUnlink || pending}
      onClick={() => setUnlinking(true)}
    >
      <T>Unlink</T>
    </Button>
  ) : canLink ? (
    <Button
      size="sm"
      variant="outline"
      disabled={!canWrite || !canStart || pending}
      onClick={() => ask(0, false)}
      aria-label={account ? gt`Add Scient's own number` : gt`Add your number`}
    >
      {state?._tag === "RemovedByPhone" ? <T>Link again</T> : <T>Add</T>}
    </Button>
  ) : null;

  const dialog =
    unlinking && kept ? (
      <UnlinkDialog
        scients={account !== undefined}
        ownLinked={ownLinked}
        disabled={!canWrite || !canUnlink || pending}
        onUnlink={() => void run(unlink)}
        onClose={() => setUnlinking(false)}
      />
    ) : null;

  return {
    kept,
    card,
    message,
    connection,
    action,
    dialog,
    error,
    pick: () => ask(0, false),
    canPick: canWrite && canStart && canLink && !pending,
  };
}

const isLinking = (state: WhatsAppStatus["state"] | undefined) =>
  state?._tag === "Installing" || state?._tag === "AwaitingScan" || state?._tag === "Syncing";

/** One way to talk to Scient. The whole card is the button; its "Link" only shows that. */
function Choice({
  title,
  text,
  needs,
  disabled,
  onPick,
}: {
  readonly title: ReactNode;
  readonly text: ReactNode;
  readonly needs: ReactNode;
  readonly disabled: boolean;
  readonly onPick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onPick}
      className="group/choice flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-xl border bg-card p-4 text-start transition-colors outline-none hover:border-foreground/20 focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
    >
      <span className="text-base font-medium">{title}</span>
      <span className="text-sm text-muted-foreground">{text}</span>
      <span className="mt-auto flex w-full items-center justify-between gap-3 pt-2">
        <span className="min-w-0 text-xs text-muted-foreground">{needs}</span>
        <Button
          size="compact"
          variant="soft"
          className="pointer-events-none group-hover/choice:bg-foreground/10"
          render={<span />}
        >
          <T context="verb, button that links a WhatsApp number to Scient">Link</T>
          <ArrowRightIcon
            aria-hidden
            className="transition-transform group-hover/choice:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover/choice:-translate-x-0.5"
          />
        </Button>
      </span>
    </button>
  );
}

function NumberRow({
  title,
  status,
  text,
  children,
}: {
  readonly title: ReactNode;
  readonly status: string | undefined;
  readonly text: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <CardRow>
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-medium">{title}</span>
          {status ? <span className="ms-2 text-muted-foreground">{status}</span> : null}
        </p>
        <p className="text-xs leading-5 text-muted-foreground">{text}</p>
      </div>
      {children}
    </CardRow>
  );
}

/**
 * The numbers Scient works with: the user's, one of its own, or both. Until one is linked, the
 * user chooses between them as equals.
 */
function NumbersSection({
  environmentId,
  status,
  scientStatus,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: WhatsAppStatus;
  readonly scientStatus: WhatsAppStatus | null;
  /** Which chat is the owner's private one may have changed. */
  readonly onChanged: (number: WhatsAppNumber | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const mine = useDeviceLink(environmentId, status);
  const scients = useDeviceLink(environmentId, scientStatus, "scient", mine.kept);
  const allowed = useAtomValue(whatsAppTalk.permissionAtom(environmentId));
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const [loaded, setNumber] = useState<WhatsAppNumber | null>(null);
  const [error, setError] = useState<string | null>(null);
  const linked = scientStatus?.state._tag === "Linked";
  const number = linked ? loaded : null;
  type Answer = Awaited<ReturnType<typeof send>>;
  const receive = (result: Answer) => {
    setError(whatsAppFailureMessage(result, messages));
    if (result._tag !== "Success") return;
    const next = result.value.number ?? null;
    setNumber(next);
    onChanged(next);
  };
  const received = useEffectEvent(receive);
  const waiting = linked && !number?.owner;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server notices the owner's message; ask until it has
  useEffect(() => {
    if (!allowed || !linked) return;
    const ask = () => void send({ environmentId, input: { action: "inspect" } }).then(received);
    ask();
    if (!waiting) return;
    const timer = window.setInterval(ask, 3000);
    return () => window.clearInterval(timer);
  }, [allowed, linked, waiting, environmentId, send]);
  if (!status.platformSupported && !mine.kept && !scients.kept)
    return (
      <MutedLine>
        <T>WhatsApp isn't available on this computer yet.</T>
      </MutedLine>
    );
  const feedback = (
    <>
      <ActionError message={mine.error ?? scients.error ?? error} />
      {mine.dialog}
      {scients.dialog}
    </>
  );
  if (!mine.kept && !scients.kept) {
    if (mine.card || scients.card)
      return (
        <DetailSection title={mine.card ? gt`From your number` : gt`From its own number`}>
          <div className="max-w-180">{mine.card ?? scients.card}</div>
          {feedback}
        </DetailSection>
      );
    const problem = mine.message ?? scients.message;
    return (
      <DetailSection title={gt`How do you want to talk to Scient?`}>
        {problem ? <MutedLine>{problem}</MutedLine> : null}
        <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
          <Choice
            title={<T>From your number</T>}
            text={
              <T>
                Tag @scient in any chat. It answers there from your number, and can find and read
                your messages.
              </T>
            }
            needs={<T>Needs only your phone</T>}
            disabled={!mine.canPick}
            onPick={mine.pick}
          />
          <Choice
            title={<T>From its own number</T>}
            text={
              <T>
                Scient is a contact you write to or add to groups. It sees only the chats it's in.
              </T>
            }
            needs={<T>Needs a second number, SIM or eSIM</T>}
            disabled={!scients.canPick}
            onPick={scients.pick}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          <T>You can add the other one later.</T>
        </p>
        {feedback}
      </DetailSection>
    );
  }
  return (
    <DetailSection title={gt`Numbers`}>
      <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
        <NumberRow
          title={<T>Your number</T>}
          status={mine.connection}
          text={
            mine.message ??
            (status.state._tag === "Linked" ? (
              <bdi>{readableNumber(status.state.account)}</bdi>
            ) : (
              <T>Let Scient find messages and answer in all your chats</T>
            ))
          }
        >
          {mine.action}
        </NumberRow>
        {scientStatus?.platformSupported ? (
          <NumberRow
            title={<T>Scient's own number</T>}
            status={scients.connection}
            text={
              scients.message ??
              (scientStatus.state._tag === "Linked" ? (
                <bdi>{readableNumber(scientStatus.state.account)}</bdi>
              ) : (
                <T>Let Scient answer as itself</T>
              ))
            }
          >
            {scients.action}
          </NumberRow>
        ) : null}
      </div>
      {mine.card}
      {scients.card}
      {linked && number?.confirm ? (
        <>
          <HelloCard account={number.account} link={number.confirm} />
          {number.problem ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {number.problem === "same-number" ? (
                  <T>That came from Scient's own account. Switch to yours and send the new code.</T>
                ) : (
                  <T>
                    That came from another number. Send the new code from the WhatsApp linked above.
                  </T>
                )}
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      ) : null}
      {linked && number && !number.owner && !number.confirm ? (
        <StepCard code={null} title={<T>Connecting it to you…</T>} />
      ) : null}
      {feedback}
    </DetailSection>
  );
}

/**
 * WhatsApp's page: the numbers Scient is linked to as a device, driven by the server's live
 * status, and Meta's WhatsApp Business tools as the second, labelled way.
 */
export function WhatsAppDetail({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, canWrite } = useExtensionsEnvironment();
  useScientAnalyticsView(
    canWrite ? { name: "feature.viewed", properties: { feature: "whatsapp.setup" } } : null,
    environmentId,
    undefined,
    true,
  );
  const { status, error: statusError } = useWhatsAppStatus(canWrite ? environmentId : null);
  const { status: scientStatus } = useWhatsAppStatus(canWrite ? environmentId : null, "scient");
  const elsewhere = useElsewhereLabel(environmentId);
  const own =
    status?.state._tag === "Linked" || status?.state._tag === "Restricted"
      ? status.state.account
      : undefined;
  const [number, setNumber] = useState<WhatsAppNumber | null>(null);
  const numberOn = scientStatus?.state._tag === "Linked" && number?.owner !== undefined;
  const unavailable =
    status === null
      ? canWrite
        ? (statusError ?? gt`Checking WhatsApp…`)
        : gt`This connection needs permission to change settings to link WhatsApp.`
      : null;
  return (
    <DetailLayout
      back="installed"
      header={
        <DetailHeader
          name={service.name}
          tagline={accountServiceTagline(service, messages) || undefined}
          actions={null}
        />
      }
      description={messages(service.description)}
      feedback={
        <>
          {elsewhere && !own ? <ElsewhereWarning label={elsewhere} /> : null}
          {unavailable ? <MutedLine>{unavailable}</MutedLine> : null}
        </>
      }
    >
      {canWrite && status ? (
        <NumbersSection
          // Another account has to confirm Scient's number again.
          key={`${environmentId}:${own}`}
          environmentId={environmentId}
          status={status}
          scientStatus={scientStatus}
          onChanged={setNumber}
        />
      ) : null}
      {status?.state._tag === "Linked" || numberOn ? (
        <WhatsAppTalkSection
          // Which chats and numbers it offers depends on what is linked.
          key={`${environmentId}:${own}:${numberOn}`}
          environmentId={environmentId}
          ownLinked={status?.state._tag === "Linked"}
        />
      ) : null}
      <Link
        to="/settings/extensions/item/server/$"
        params={{ _splat: WHATSAPP_BUSINESS_SERVER }}
        className={RELATED_EXTENSION_LINK_CLASS}
      >
        <RelatedExtension name="WhatsApp Business" />
      </Link>
      {service.websiteUrl ? (
        <AboutCard rows={[[gt`Website`, service.websiteUrl.replace(/^https:\/\//, "")]]} />
      ) : null}
    </DetailLayout>
  );
}

/** WhatsApp's row in Discover and Installed: its link state, or a Connect that opens its page. */
export function WhatsAppServiceItem({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, canWrite } = useExtensionsEnvironment();
  const state = useWhatsAppLink(canWrite ? environmentId : null);
  const status =
    state?._tag === "Linked"
      ? gt`Linked`
      : state?._tag === "Restricted"
        ? gt`Restricted`
        : isWhatsAppInstalled(state)
          ? gt`Linking…`
          : null;
  return (
    <ExtensionRow
      target={{ kind: "account", serviceId: service.id }}
      name={service.name}
      type={messages(msg({ context: "extension type" })`Built in`)}
      {...(state?._tag === "Linked" ? { audience: { layer: "scient" } as const } : {})}
      status={status}
      tagline={accountServiceTagline(service, messages) || undefined}
      trailing={canWrite && status === null ? <ConnectOnPage service={service} /> : null}
    />
  );
}

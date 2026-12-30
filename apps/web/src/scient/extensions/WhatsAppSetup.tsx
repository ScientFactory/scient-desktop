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
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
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
import { Switch } from "../../components/ui/switch";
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
  PrimaryAction,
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
  step,
  title,
  text,
  code,
  codeTitle = "",
  children,
}: {
  readonly step?: ReactNode;
  readonly title: ReactNode;
  readonly text?: ReactNode;
  /** The code to scan; null while it is on its way. A step without a code leaves it out. */
  readonly code?: string | null;
  readonly codeTitle?: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border bg-card p-5">
      {code === undefined ? null : code === null ? (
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
          {step === undefined ? null : <p className="text-xs text-muted-foreground">{step}</p>}
          <p className="text-base font-medium">{title}</p>
          {text ? <p className="max-w-prose text-sm text-muted-foreground">{text}</p> : null}
        </div>
        {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

function UnlinkDialog({
  scients,
  disabled,
  onUnlink,
  onClose,
}: {
  readonly scients: boolean;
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
            {scients ? (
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

/**
 * The link's controls and what it shows. The header carries Link or Unlink, as Add and Remove
 * on other pages; the section appears only while there is something to show.
 */
function useDeviceLink(
  environmentId: EnvironmentId,
  status: WhatsAppStatus | null,
  account?: "scient",
  /** Without the user's own link, they confirm the number themselves in one more step. */
  steps: 2 | 3 = 2,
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
  // Scient's number first has to exist on the phone.
  const [preparing, setPreparing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (command: typeof start | typeof cancel | typeof unlink) => {
    setUnlinking(false);
    setPreparing(false);
    setError(null);
    setPending(true);
    const result = await command({ environmentId, input: account ? { account } : {} });
    setPending(false);
    setError(whatsAppFailureMessage(result, messages));
  };

  const state = status?.state;
  const canLinkFromState =
    status?.platformSupported === true &&
    (state?._tag === "Unlinked" ||
      state?._tag === "RemovedByPhone" ||
      (state?._tag === "Failed" &&
        state.reason !== "unsupported-platform" &&
        state.reason !== "unlink-incomplete"));
  const canUnlinkFromState =
    state?._tag === "Linked" ||
    state?._tag === "Restricted" ||
    (state?._tag === "Failed" && state.reason === "unlink-incomplete");
  const linkDisabled = !canWrite || !canStart || pending;
  const unlinkDisabled = !canWrite || !canUnlink || pending;

  const showsPreparing = preparing && canLinkFromState;
  const actions = showsPreparing ? null : canLinkFromState ? (
    account ? (
      <Button
        size="sm"
        variant="outline"
        disabled={linkDisabled}
        onClick={() => (state?._tag === "Unlinked" ? setPreparing(true) : void run(start))}
      >
        {state?._tag === "Unlinked" ? <T>Set up</T> : <T>Link again</T>}
      </Button>
    ) : (
      <PrimaryAction icon={PlusIcon} disabled={linkDisabled} onClick={() => void run(start)}>
        {gt({ context: "verb, links WhatsApp to Scient" })`Link`}
      </PrimaryAction>
    )
  ) : canUnlinkFromState ? (
    <Button
      size="sm"
      variant="destructive-outline"
      disabled={unlinkDisabled}
      onClick={() => setUnlinking(true)}
    >
      <T>Unlink</T>
    </Button>
  ) : null;

  const cancelButton = (
    <Button
      size="sm"
      variant="outline"
      disabled={!canWrite || !canCancel || pending}
      onClick={() => void run(cancel)}
    >
      <T>Cancel</T>
    </Button>
  );
  /** The same card from the first click until the chats are in. */
  const linkCard = (code: string | null, title: ReactNode, text?: ReactNode) => (
    <StepCard
      {...(account ? { step: gt`Step ${{ step: 2 }} of ${{ steps }}` } : {})}
      title={title}
      text={text}
      code={code}
      codeTitle={gt`WhatsApp code`}
    >
      {cancelButton}
    </StepCard>
  );

  const body = ((): ReactNode => {
    if (status === null) return null;
    if (!status.platformSupported && !canUnlinkFromState)
      return (
        <MutedLine>
          <T>WhatsApp isn't available on this computer yet.</T>
        </MutedLine>
      );
    if (showsPreparing)
      return (
        <StepCard
          step={gt`Step ${{ step: 1 }} of ${{ steps }}`}
          title={<T>Add Scient's number to your phone</T>}
          text={
            <T>
              Use a SIM or eSIM that can receive a code. In WhatsApp → Settings, tap Add account
              next to your name, register the number and name it Scient.
            </T>
          }
        >
          <Button size="sm" disabled={linkDisabled} onClick={() => void run(start)}>
            <T>Continue</T>
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPreparing(false)}>
            <T>Cancel</T>
          </Button>
        </StepCard>
      );
    switch (state?._tag) {
      case "Installing":
        return linkCard(null, <T>Getting WhatsApp ready…</T>);
      case "AwaitingScan":
        return account
          ? linkCard(
              state.qr,
              <T>Scan from Scient's account</T>,
              <T>Stay in that account: WhatsApp → Settings → Linked devices → Link a device</T>,
            )
          : linkCard(
              state.qr,
              <T>Scan with your phone</T>,
              <T>WhatsApp → Settings → Linked devices → Link a device</T>,
            );
      case "Syncing":
        return linkCard(null, <T>Bringing in your chats…</T>);
      case "Linked":
        return account ? null : (
          <p className="text-sm">
            <T>
              Linked to <Var>{state.account}</Var>
            </T>
          </p>
        );
      case "Restricted":
        return (
          <p className="text-sm">
            {state.until === undefined
              ? gt`WhatsApp has restricted this account for now.`
              : gt`WhatsApp has restricted this account until ${{
                  date: new Date(state.until).toLocaleString(locale, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                }}.`}
          </p>
        );
      case "RemovedByPhone":
        return (
          <MutedLine>
            {account ? (
              <T>
                WhatsApp removed this link. Open Scient's account on your phone at least every two
                weeks.
              </T>
            ) : (
              <T>Your phone removed this link.</T>
            )}
          </MutedLine>
        );
      case "Failed":
        return (
          <MutedLine>
            {state.reason === "failed" ? state.message : messages(FAILURE_TEXT[state.reason])}
          </MutedLine>
        );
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

  const dialogs =
    unlinking && canUnlinkFromState ? (
      <UnlinkDialog
        scients={account !== undefined}
        disabled={unlinkDisabled}
        onUnlink={() => void run(unlink)}
        onClose={() => setUnlinking(false)}
      />
    ) : null;

  return { actions, body, connection, dialogs, error };
}

/** Scient's own number: link it, confirm whose it is, and choose whether Scient answers from it. */
function ScientNumberSection({
  environmentId,
  own,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  /** The user's linked number. */
  readonly own: string | undefined;
  /** Which chat is the owner's private one may have changed. */
  readonly onChanged: (number: WhatsAppNumber | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { status } = useWhatsAppStatus(environmentId, "scient");
  const link = useDeviceLink(environmentId, status, "scient", own ? 2 : 3);
  const allowed = useAtomValue(whatsAppTalk.permissionAtom(environmentId));
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const [loaded, setNumber] = useState<WhatsAppNumber | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linked = status?.state._tag === "Linked";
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
  const setOn = async (on: boolean) => {
    setBusy(true);
    receive(await send({ environmentId, input: { action: "number", on } }));
    setBusy(false);
  };
  if (!status?.platformSupported) return null;
  return (
    <DetailSection title={gt`Scient's own number`} status={link.connection} action={link.actions}>
      {link.body}
      {status.state._tag === "Unlinked" && !link.body ? (
        <MutedLine>
          <T>Optional. Scient answers as itself, and its messages notify you like anyone else's.</T>
        </MutedLine>
      ) : null}
      {linked && number?.confirm ? (
        <>
          <StepCard
            {...(own ? {} : { step: gt`Step ${{ step: 3 }} of ${{ steps: 3 }}` })}
            title={<T>Confirm it's yours</T>}
            text={
              <T>
                Switch back to your own account in WhatsApp, scan this with your phone's camera and
                send the message.
              </T>
            }
            code={number.confirm}
            codeTitle={gt`Confirm the number`}
          />
          {number.problem ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {number.problem === "same-number" ? (
                  <T>
                    That came from Scient's own account. Switch to yours and scan the code again.
                  </T>
                ) : (
                  <T>
                    That came from another number. Scan the code again and send it from the WhatsApp
                    linked above.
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
      {linked && number?.owner ? (
        <div className="overflow-hidden rounded-xl border bg-card">
          <CardRow>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                <bdi>{number.account}</bdi>
              </p>
              <p className="text-xs leading-5 text-muted-foreground">
                {number.on ? (
                  <T>
                    Write to Scient here, no tag needed. It answers from this number in every chat
                    it's in, and from yours elsewhere.
                  </T>
                ) : own ? (
                  <T>Scient answers from your number.</T>
                ) : (
                  <T>Paused. Turn on to let Scient answer from this number.</T>
                )}
              </p>
            </div>
            <Switch
              aria-label={gt`Answer from this number`}
              checked={number.on}
              disabled={busy || !allowed}
              onCheckedChange={(on) => void setOn(on)}
            />
          </CardRow>
        </div>
      ) : null}
      <ActionError message={link.error ?? error} />
      {link.dialogs}
    </DetailSection>
  );
}

/**
 * WhatsApp's page: Scient's own link as a device, driven by the server's live status, and Meta's
 * WhatsApp Business tools as the second, labelled way.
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
  const elsewhere = useElsewhereLabel(environmentId);
  const link = useDeviceLink(environmentId, status);
  const linked = status?.state._tag === "Linked" || status?.state._tag === "Restricted";
  // Just linked or confirmed on this page: go on to the setup, which is usually what it was for.
  const [fresh, setFresh] = useState(false);
  const linking =
    status?.state._tag === "Installing" ||
    status?.state._tag === "AwaitingScan" ||
    status?.state._tag === "Syncing";
  const own =
    status?.state._tag === "Linked" || status?.state._tag === "Restricted"
      ? status.state.account
      : undefined;
  if (linking && !fresh) setFresh(true);
  const scient = useWhatsAppStatus(canWrite ? environmentId : null, "scient").status?.state;
  const [number, setNumber] = useState<WhatsAppNumber | null>(null);
  const numberOn = scient?._tag === "Linked" && number?.on === true;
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
          actions={link.actions}
        />
      }
      description={messages(service.description)}
      feedback={
        <>
          {elsewhere && !linked ? <ElsewhereWarning label={elsewhere} /> : null}
          {unavailable ? <MutedLine>{unavailable}</MutedLine> : null}
          <ActionError message={link.error} />
        </>
      }
    >
      {link.body ? (
        <DetailSection title={gt`Your WhatsApp`} status={link.connection}>
          {link.body}
        </DetailSection>
      ) : null}
      {status?.state._tag === "Linked" || numberOn ? (
        <WhatsAppTalkSection
          key={`${environmentId}:${numberOn}`}
          environmentId={environmentId}
          ownLinked={status?.state._tag === "Linked"}
          setUp={fresh}
          onSetUp={() => setFresh(false)}
        />
      ) : null}
      {/* One thing at a time: the optional second number waits while the first is being linked. */}
      {canWrite && status && !(linking && scient?._tag === "Unlinked") ? (
        <ScientNumberSection
          // Another account has to confirm the number again.
          key={`${environmentId}:${own}`}
          environmentId={environmentId}
          own={own}
          onChanged={(next) => {
            // Confirmed just now, rather than already so when the page opened.
            if (number && !number.owner && next?.owner) setFresh(true);
            setNumber(next);
          }}
        />
      ) : null}
      {link.dialogs}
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
  const state = useWhatsAppStatus(canWrite ? environmentId : null).status?.state;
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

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
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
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

/** Before every new link: the risk, and what keeps it low. */
function RiskDialog({
  elsewhere,
  busy,
  onLink,
  onClose,
}: {
  readonly elsewhere: string | null;
  readonly busy: boolean;
  readonly onLink: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Before you link</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              WhatsApp doesn't officially support apps like Scient, so your account could be
              temporarily restricted. The risk is lower when you:
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <ul className="grid list-disc gap-1 ps-5">
              <li>
                <T>Run Scient on your own computer, not a server or the cloud.</T>
              </li>
              <li>
                <T>Use a number you've had for a while.</T>
              </li>
              <li>
                <T>Don't send many messages at once, or to people who haven't messaged you.</T>
              </li>
            </ul>
            {elsewhere ? <ElsewhereWarning label={elsewhere} /> : null}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button disabled={busy} onClick={onLink}>
            <T>Link WhatsApp</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** What it takes to give Scient a number, before its account is linked like any other. */
function NumberDialog({
  busy,
  onLink,
  onClose,
}: {
  readonly busy: boolean;
  readonly onLink: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Give Scient its own number</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <ol className="grid list-decimal gap-2 ps-5">
              <li>
                <T>
                  Get a number only for Scient: a SIM or eSIM that can receive a code. Internet
                  numbers usually don't work.
                </T>
              </li>
              <li>
                <T>
                  On your phone, open WhatsApp → Settings and tap Add account next to your name.
                  Register the number and name it Scient.
                </T>
              </li>
              <li>
                <T>Stay in that account and continue here.</T>
              </li>
            </ol>
            <p className="text-muted-foreground">
              <T>
                WhatsApp may restrict a new number that writes to many people. Let others write to
                Scient first.
              </T>
            </p>
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button disabled={busy} onClick={onLink}>
            <T>Continue</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
  elsewhere: string | null,
  account?: "scient",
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
  const [dialog, setDialog] = useState<"risk" | "unlink" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (command: typeof start | typeof cancel | typeof unlink) => {
    setDialog(null);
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

  const actions = canLinkFromState ? (
    account ? (
      <Button size="sm" variant="outline" disabled={linkDisabled} onClick={() => setDialog("risk")}>
        {state?._tag === "Unlinked" ? <T>Set up</T> : <T>Link again</T>}
      </Button>
    ) : (
      <PrimaryAction icon={PlusIcon} disabled={linkDisabled} onClick={() => setDialog("risk")}>
        {gt({ context: "verb, links WhatsApp to Scient" })`Link`}
      </PrimaryAction>
    )
  ) : canUnlinkFromState ? (
    <Button
      size="sm"
      variant="destructive-outline"
      disabled={unlinkDisabled}
      onClick={() => setDialog("unlink")}
    >
      <T>Unlink</T>
    </Button>
  ) : null;

  const cancelButton = (
    <div>
      <Button
        size="sm"
        variant="outline"
        disabled={!canWrite || !canCancel || pending}
        onClick={() => void run(cancel)}
      >
        <T>Cancel</T>
      </Button>
    </div>
  );
  const working = (label: ReactNode) => (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner size="md" tone="muted" />
      {label}
    </p>
  );

  const body = ((): ReactNode => {
    if (status === null) return null;
    if (!status.platformSupported && !canUnlinkFromState)
      return (
        <MutedLine>
          <T>WhatsApp isn't available on this computer yet.</T>
        </MutedLine>
      );
    switch (state?._tag) {
      case "Installing":
        return (
          <>
            {working(<T>Getting WhatsApp ready…</T>)}
            {cancelButton}
          </>
        );
      case "AwaitingScan":
        return (
          <>
            <div className="w-fit rounded-xl border bg-white p-2">
              <QRCodeSvg value={state.qr} size={208} marginSize={4} title={gt`WhatsApp code`} />
            </div>
            <p className="text-sm">
              {account ? (
                <T>
                  With Scient's account open on your phone: WhatsApp → Settings → Linked devices →
                  Link a device.
                </T>
              ) : (
                <T>Scan with your phone: WhatsApp → Settings → Linked devices → Link a device.</T>
              )}
            </p>
            {cancelButton}
          </>
        );
      case "Syncing":
        return (
          <>
            {working(<T>Bringing in your chats…</T>)}
            {cancelButton}
          </>
        );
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
    dialog === "risk" && canLinkFromState && account ? (
      <NumberDialog
        busy={linkDisabled}
        onLink={() => void run(start)}
        onClose={() => setDialog(null)}
      />
    ) : dialog === "risk" && canLinkFromState ? (
      <RiskDialog
        elsewhere={elsewhere}
        busy={linkDisabled}
        onLink={() => void run(start)}
        onClose={() => setDialog(null)}
      />
    ) : dialog === "unlink" && canUnlinkFromState ? (
      <UnlinkDialog
        scients={account !== undefined}
        disabled={unlinkDisabled}
        onUnlink={() => void run(unlink)}
        onClose={() => setDialog(null)}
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
  const link = useDeviceLink(environmentId, status, null, "scient");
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
      {status.state._tag === "Unlinked" ? (
        <MutedLine>
          <T>Optional. Scient answers as itself, and its messages notify you like anyone else's.</T>
        </MutedLine>
      ) : null}
      {linked && number?.confirm ? (
        <>
          <div className="w-fit rounded-xl border bg-white p-2">
            <QRCodeSvg
              value={number.confirm}
              size={208}
              marginSize={4}
              title={gt`Confirm the number`}
            />
          </div>
          <p className="text-sm">
            <T>
              Last step. Switch back to your own account in WhatsApp, scan this with your phone's
              camera and send the message.
            </T>
          </p>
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
  const link = useDeviceLink(environmentId, status, elsewhere);
  const linked = status?.state._tag === "Linked" || status?.state._tag === "Restricted";
  const own =
    status?.state._tag === "Linked" || status?.state._tag === "Restricted"
      ? status.state.account
      : undefined;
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
        />
      ) : null}
      {canWrite && status ? (
        <ScientNumberSection
          // Another account has to confirm the number again.
          key={`${environmentId}:${own}`}
          environmentId={environmentId}
          own={own}
          onChanged={setNumber}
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

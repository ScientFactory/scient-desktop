import { Link } from "@tanstack/react-router";
import { LegendList } from "@legendapp/list/react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  ScheduledTaskId,
  type AccountId,
  type AccountSet,
  type AccountSummary,
  type AccountTaskPin,
  type AccountsSnapshot,
  type AccountWayRef,
  type ConnectorSummary,
  type EnvironmentId,
} from "@t3tools/contracts";
import { wayKey } from "@t3tools/shared/scientAccountIdentity";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CalendarClockIcon,
  ChevronRightIcon,
  DatabaseIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyRoundIcon,
  type LucideIcon,
  PlugIcon,
  TerminalIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { MenuCheckboxItem, MenuItem } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { updateConnector } from "~/scient/extensions/extensionsState";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { ControlsMenu } from "./AccountControls";
import { AccountLogo, SiteFavicon } from "./AccountLogo";
import { ownAccount, sameAccount, wayMark, type Sorting } from "./accountSorting";
import {
  controllableWays,
  matchesServiceAccount,
  matchingServices,
  namingWay,
  serviceAccountName,
  serviceNames,
  wayIsOff,
  wayName,
  type ServiceAccountView,
  type ServiceView,
  type ServiceWay,
} from "./accountServicesView";
import { accountsState } from "./accountsState";
import { accountIconUrl, KIND_LABELS } from "./accountsView";
import { clickableAccountRow, INLINE_ROW } from "./clickableAccountRow";
import { useAccountCommand } from "./useAccounts";
import { useAgentsAccess } from "./useAgentsAccess";

const UNDO_NOTICE_MS = 30_000;

type RenderAccount = (
  account: AccountSummary,
  detail: string,
  icon: ReactNode,
  menu: ReactNode,
) => ReactNode;

/** Whose way `way` is, to be said by choosing an account. */
interface Choosing {
  readonly way: AccountWayRef;
  /** Who it was when the person began. */
  readonly as: string | undefined;
  readonly name: string;
  readonly service: string;
}

/**
 * Every service, the accounts at it, and every way into each: saved sign-ins, sessions, keys and
 * connectors, wherever they are kept. The person says here which ways are one account.
 */
export function ServicesDialog({
  environmentId,
  services,
  snapshot,
  connectors,
  profileName,
  canWrite,
  initialQuery,
  renderAccount,
  onClose,
}: {
  environmentId: EnvironmentId;
  services: ReadonlyArray<ServiceView>;
  snapshot: AccountsSnapshot;
  connectors: ReadonlyArray<ConnectorSummary>;
  profileName: (profileId: string) => string | undefined;
  canWrite: boolean;
  initialQuery: string;
  /** A saved row as Accounts shows it anywhere, with its line and more menu items. */
  renderAccount: RenderAccount;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChoosing] = useState<Choosing | null>(null);
  const sort = useAccountCommand(accountsState.sort, environmentId);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).data?.tasks;
  const sets: ReadonlyArray<AccountSet> = snapshot.accountSets ?? [];
  const sortable = { accounts: snapshot.accounts, connectors, sets };
  // Someone else's meanwhile, it is no longer what the person is sorting.
  const choosing = chosen && wayMark(sortable, chosen.way) === chosen.as ? chosen : null;
  const apply = async (sorting: Sorting | undefined, title: string) => {
    if (!sorting || !(await sort(sorting.change)).ok) return;
    toastManager.add({
      type: "success",
      title,
      timeout: UNDO_NOTICE_MS,
      actionProps: { children: m(msg("Undo")), onClick: () => void sort(sorting.undo) },
    });
  };
  const search = (text: string) => {
    setQuery(text);
    // One service found is the one looked for.
    const found = matchingServices(services, text);
    if (text.trim() && found.length === 1) setOpen(new Set([found[0]!.service]));
  };
  const shown = matchingServices(services, query);
  const toggle = (service: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(service)) next.add(service);
      return next;
    });
  // Two sign-ins of one site that say no username differ only by where they are.
  const placeOf = ({ ways: [way] }: ServiceAccountView) => {
    const profileId = way?.type === "account" ? profileOf(way.account) : undefined;
    return profileId && profileName(profileId);
  };
  const listClass = "max-h-[60vh] rounded-lg border";
  const none = (
    <div role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
      <T>No matches</T>
    </div>
  );
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogPopup
        data-accounts-dialog
        data-agent-access={snapshot.agentAccess}
        className="max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>
            {choosing ? gt`Same account as ${{ name: choosing.name }}` : gt`Services`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <div className="flex items-center gap-2">
              <Input
                key={choosing ? "choose" : "find"}
                type="search"
                autoComplete="off"
                autoFocus={choosing !== null}
                aria-label={choosing ? gt`Find an account` : gt`Find a service or account`}
                placeholder={gt`Search`}
                value={query}
                onChange={(event) => search(event.target.value)}
              />
              {choosing ? (
                <Button size="sm" variant="ghost" onClick={() => setChoosing(null)}>
                  <T>Cancel</T>
                </Button>
              ) : null}
            </div>
            {choosing ? (
              <LegendList
                key="choose"
                className={listClass}
                data={choices(services, choosing, query)}
                keyExtractor={({ service, account }) => `${service}:${account.id}`}
                estimatedItemSize={60}
                recycleItems={false}
                ListEmptyComponent={none}
                renderItem={({ item: { service, account } }) => (
                  <SettingsRow
                    {...clickableAccountRow(() => {
                      const target = namingWay(account);
                      if (!target) return;
                      setChoosing(null);
                      void apply(
                        sameAccount(sortable, choosing.way, target),
                        m(
                          msg`${{ name: choosing.name }} is the same account as ${{ account: serviceAccountName(account) }}`,
                        ),
                      );
                    })}
                    title={
                      <ServiceTitle
                        service={service}
                        title={serviceAccountName(account)}
                        detail={[service, account.username ? "" : placeOf(account)]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                    }
                  />
                )}
              />
            ) : (
              <LegendList
                key="services"
                className={listClass}
                data={shown}
                extraData={{ open, snapshot, connectors, tasks, canWrite }}
                keyExtractor={({ service }) => service}
                estimatedItemSize={60}
                recycleItems={false}
                ListEmptyComponent={none}
                renderItem={({ item: { service, accounts }, index }) => {
                  const expanded = open.has(service);
                  return (
                    <div className={cn(index > 0 && "border-t")}>
                      <SettingsRow
                        {...clickableAccountRow(() => toggle(service))}
                        className={INLINE_ROW}
                        aria-expanded={expanded}
                        title={
                          <ServiceTitle
                            service={service}
                            title={service}
                            detail={serviceNames({ service, accounts })}
                          />
                        }
                        control={
                          <ChevronRightIcon
                            aria-hidden
                            className={cn(
                              "size-4 shrink-0 text-muted-foreground transition-transform rtl:-scale-x-100",
                              expanded && "rotate-90 rtl:rotate-90",
                            )}
                          />
                        }
                      />
                      {expanded
                        ? accounts.map((account) => (
                            <AccountWays
                              key={account.id}
                              environmentId={environmentId}
                              account={account}
                              snapshot={snapshot}
                              tasks={tasks}
                              profileName={profileName}
                              canWrite={canWrite}
                              renderAccount={renderAccount}
                              onSame={(way) => {
                                setQuery("");
                                setChoosing({
                                  way: way.ref,
                                  as: wayMark(sortable, way.ref),
                                  name: wayName(way),
                                  service,
                                });
                              }}
                              onOwn={(way) =>
                                void apply(
                                  ownAccount(sortable, way.ref),
                                  m(msg`${{ name: wayName(way) }} is an account of its own`),
                                )
                              }
                            />
                          ))
                        : null}
                    </div>
                  );
                }}
              />
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** The accounts a way may be said to belong to, its own service's first; not the one it is in. */
function choices(services: ReadonlyArray<ServiceView>, choosing: Choosing, query: string) {
  const key = wayKey(choosing.way);
  return services
    .flatMap(({ service, accounts }) =>
      accounts
        .filter(
          (account) =>
            account.ways.some((way) => way.type !== "source-control") &&
            !account.ways.some((way) => way.type !== "source-control" && wayKey(way.ref) === key) &&
            matchesServiceAccount(service, account, query),
        )
        .map((account) => ({ service, account })),
    )
    .sort(
      (a, b) => Number(b.service === choosing.service) - Number(a.service === choosing.service),
    );
}

function ServiceTitle({
  service,
  title,
  detail,
}: {
  service: string;
  title: string;
  detail: string;
}) {
  const icon = accountIconUrl([service]);
  return (
    <span className="flex min-w-0 items-center gap-3">
      {icon ? (
        <AccountLogo src={icon} className="size-8 rounded-[25%]" />
      ) : (
        <SiteFavicon site={service} className="size-8" />
      )}
      <span className="grid min-w-0 justify-items-start">
        <span className="max-w-full truncate" dir="auto">
          {title}
        </span>
        {detail ? (
          <span
            className="max-w-full truncate text-xs font-normal text-muted-foreground"
            dir="auto"
          >
            {detail}
          </span>
        ) : null}
      </span>
    </span>
  );
}

type Sorted = Exclude<ServiceWay, { type: "source-control" }>;
const profileOf = ({ details }: AccountSummary) =>
  details.kind === "website" ? (details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) : undefined;
type ScheduledTaskRef = { readonly id: string; readonly title: string };

function AccountWays({
  environmentId,
  account,
  snapshot,
  tasks,
  profileName,
  canWrite,
  renderAccount,
  onSame,
  onOwn,
}: {
  environmentId: EnvironmentId;
  account: ServiceAccountView;
  snapshot: AccountsSnapshot;
  tasks: ReadonlyArray<ScheduledTaskRef> | undefined;
  profileName: (profileId: string) => string | undefined;
  canWrite: boolean;
  renderAccount: RenderAccount;
  onSame: (way: Sorted) => void;
  onOwn: (way: Sorted) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const setAgents = useAgentsAccess(environmentId);
  const setConnector = useAccountCommand(updateConnector, environmentId);
  const name = serviceAccountName(account);
  const controllable = controllableWays(account.ways);
  const allOff = controllable.every(wayIsOff);
  const detailOf = (row: AccountSummary) => {
    const profileId = profileOf(row);
    const profile = profileId && (profileName(profileId) ?? profileId);
    const peers =
      row.details.kind === "website"
        ? (row.details.passwordPeers ?? []).flatMap(
            ({ accountId }) =>
              snapshot.accounts.find((other) => other.accountId === accountId)?.name ?? [],
          )
        : [];
    // Off keeps agents from signing in; a session in a profile they may open is still theirs.
    const stillOpen =
      profile &&
      row.controls.access === "off" &&
      row.signIn?.state === "signed-in" &&
      snapshot.agentAccess &&
      snapshot.profiles.find((each) => each.profileId === profileId)?.access !== "off";
    return [
      row.details.kind === "website"
        ? row.secrets.password
          ? gt`Password`
          : gt`Browser sign-in`
        : m(KIND_LABELS[row.details.kind]),
      profile,
      peers.length ? gt`Shares its password with ${{ names: [...new Set(peers)].join(", ") }}` : "",
      stillOpen ? gt`Agents can still open ${{ profile }}, signed in` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const sorting = (way: Sorted) => (
    <>
      <MenuItem disabled={!canWrite} onClick={() => onSame(way)}>
        <T>Same account as…</T>
      </MenuItem>
      {account.ways.length > 1 ? (
        <MenuItem disabled={!canWrite} onClick={() => onOwn(way)}>
          <T>Not the same account</T>
        </MenuItem>
      ) : null}
    </>
  );
  return (
    <div role="group" aria-label={name} className="border-t bg-muted/20">
      {account.username || account.ways.length > 1 ? (
        <div className="flex min-h-9 items-center justify-between gap-2 ps-15 pe-4 pt-1">
          <span className="min-w-0 truncate text-xs font-medium text-muted-foreground" dir="auto">
            {name}
          </span>
          {/* One way has the same choice on its own row. */}
          {controllable.length > 1 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canWrite}
              onClick={() => void setAgents(account.ways, name, allOff)}
            >
              {allOff ? gt`Turn on for agents` : gt`Turn off for agents`}
            </Button>
          ) : null}
        </div>
      ) : null}
      {account.ways.map((way) =>
        way.type === "account" ? (
          <div key={wayKey(way.ref)}>
            {renderAccount(
              way.account,
              detailOf(way.account),
              <WayIcon icon={accountIcon(way.account)} />,
              sorting(way),
            )}
          </div>
        ) : way.type === "connector" ? (
          <SettingsRow
            key={wayKey(way.ref)}
            className="accounts-inline"
            title={
              <WayTitle
                icon={PlugIcon}
                title={wayName(way)}
                detail={[
                  gt`Connector`,
                  way.connector.status === "needs-auth"
                    ? gt`Needs sign-in`
                    : way.connector.status === "needs-credential"
                      ? gt`Key missing`
                      : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            }
            control={
              <span className="flex items-center gap-2">
                <Switch
                  aria-label={gt`Agents can use ${{ name: wayName(way) }}`}
                  checked={way.connector.enabled}
                  disabled={!canWrite}
                  onCheckedChange={(enabled) =>
                    void setConnector({ connectorId: way.connector.connectorId, enabled })
                  }
                />
                <ControlsMenu disabled={false}>
                  <MenuItem
                    render={
                      <Link
                        to="/settings/extensions/item/connector/$connectorId"
                        params={{ connectorId: way.connector.connectorId }}
                      />
                    }
                  >
                    <T>Open in Extensions</T>
                  </MenuItem>
                  {sorting(way)}
                </ControlsMenu>
              </span>
            }
          />
        ) : (
          <SettingsRow
            key={way.identity.id}
            className="accounts-inline"
            title={
              <WayTitle
                icon={GitBranchIcon}
                title={gt`Source Control`}
                detail={
                  way.identity.sourceControl?.signedOut
                    ? gt`Signed out`
                    : way.identity.sourceControl?.via === "app"
                      ? // oxlint-disable-next-line t3code/no-untranslated-copy -- the app's own name
                        "Scient for GitHub"
                      : way.identity.sourceControl?.via === "gh"
                        ? // oxlint-disable-next-line t3code/no-untranslated-copy -- the tool's own name
                          "GitHub CLI"
                        : way.identity.host
                }
              />
            }
            control={
              <Button
                size="xs"
                variant="ghost-muted"
                render={<Link to="/settings/source-control" />}
              >
                <T>Open</T>
              </Button>
            }
          />
        ),
      )}
      {account.pins.map((pin) => {
        const task = tasks?.find(({ id }) => id === pin.scheduledTaskId);
        const row = snapshot.accounts.find(({ accountId }) => accountId === pin.accountId);
        const profileId = row && profileOf(row);
        return task && pin.accountId ? (
          <TaskRow
            key={pin.scheduledTaskId}
            environmentId={environmentId}
            pin={pin}
            accountId={pin.accountId}
            title={task.title}
            canWrite={canWrite}
            place={[row?.name, profileId && profileName(profileId)].filter(Boolean).join(" · ")}
          />
        ) : null;
      })}
    </div>
  );
}

/** What kind of way in it is; the service's own logo is on the row above. */
const accountIcon = ({ details, secrets }: AccountSummary): LucideIcon =>
  details.kind === "database"
    ? DatabaseIcon
    : details.kind === "cli-login"
      ? TerminalIcon
      : details.kind === "website" && !secrets.password
        ? GlobeIcon
        : KeyRoundIcon;

function WayIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center">
      <Icon aria-hidden className="size-4 text-muted-foreground" />
    </span>
  );
}

function WayTitle({ icon, title, detail }: { icon: LucideIcon; title: string; detail: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <WayIcon icon={icon} />
      <span className="grid min-w-0 justify-items-start gap-1">
        <span className="max-w-full truncate" dir="auto">
          {title}
        </span>
        <span className="max-w-full truncate text-xs font-normal text-muted-foreground" dir="auto">
          {detail}
        </span>
      </span>
    </span>
  );
}

/** A scheduled task that runs as this account. */
function TaskRow({
  environmentId,
  pin,
  accountId,
  title,
  place,
  canWrite,
}: {
  environmentId: EnvironmentId;
  pin: AccountTaskPin;
  accountId: AccountId;
  title: string;
  /** The sign-in it was given. */
  place: string;
  canWrite: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const pinTask = useAccountCommand(accountsState.pinTask, environmentId);
  const { scheduledTaskId } = pin;
  const set = (only: boolean) => pinTask({ scheduledTaskId, accountId, only, was: pin.mark });
  return (
    <SettingsRow
      className="accounts-inline"
      title={
        <WayTitle
          icon={CalendarClockIcon}
          title={title}
          detail={[
            pin.anyWay ? gt`Runs as this account` : gt`Runs only with ${{ place }}`,
            pin.waiting ? gt`Waiting for a sign-in` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      }
      control={
        <ControlsMenu disabled={!canWrite}>
          <MenuItem
            render={
              <Link
                to="/settings/scheduled-tasks"
                search={{ environmentId, taskId: ScheduledTaskId.make(scheduledTaskId) }}
              />
            }
          >
            <T>Open task</T>
          </MenuItem>
          <MenuCheckboxItem
            variant="switch"
            checked={!pin.anyWay}
            onCheckedChange={(only) => void set(only)}
          >
            {gt`Only with ${{ place }}`}
          </MenuCheckboxItem>
          <MenuItem
            onClick={async () => {
              if (!(await pinTask({ scheduledTaskId, accountId: null, was: pin.mark })).ok) return;
              toastManager.add({
                type: "success",
                title: m(msg`${{ title }} no longer runs as this account`),
                timeout: UNDO_NOTICE_MS,
                actionProps: {
                  children: m(msg("Undo")),
                  onClick: () =>
                    void pinTask({
                      scheduledTaskId,
                      accountId,
                      only: !pin.anyWay,
                      was: null,
                      undo: pin.mark,
                    }),
                },
              });
            }}
          >
            <T>Stop running as this account</T>
          </MenuItem>
        </ControlsMenu>
      }
    />
  );
}

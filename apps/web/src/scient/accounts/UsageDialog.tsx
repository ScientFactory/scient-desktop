import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { ScheduledTaskId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  AccountSummary,
  AccountPlainKey,
  AccountsSnapshot,
  DetailSummary,
} from "@t3tools/contracts/scient/accounts";
import { useGT, useMessages } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useProjects } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { accountsState } from "./accountsState";
import type { ApiKeyRow, mergeProfiles } from "./accountsView";
import { keyUseLabel, keyUseLink } from "./keyUses";
import { useAccountCommand } from "./useAccounts";
import { Collection, useKinds } from "./personalDetails/SavedDetails";

interface Usage {
  key: string;
  title: string;
  terms: readonly (string | undefined)[];
  description: ReactNode;
  open?: () => void;
}

/** Read only the metadata these owners disclose. Never infer a link from equal text or service grouping. */
export default function UsageDialog({
  environmentId,
  snapshot,
  profiles,
  keys,
  plainKeys,
  canWrite,
  localDetails,
  incomplete,
  edit,
  onClose,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  profiles: ReturnType<typeof mergeProfiles>;
  keys: readonly ApiKeyRow[];
  plainKeys: readonly AccountPlainKey[];
  canWrite: boolean;
  localDetails: boolean;
  incomplete: boolean;
  edit: (account: AccountSummary) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const kinds = useKinds();
  const host = useEnvironment(environmentId)?.label;
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [limit, setLimit] = useState(30);
  const eligible =
    useAtomValue(accountsState.details.permissionAtom(environmentId)) && localDetails;
  const [summary, setSummary] = useState<readonly DetailSummary[] | null>();
  const load = useAccountCommand(accountsState.details, environmentId);
  const fetchItems = useEffectEvent(() => load({ action: "list" }, { quiet: true }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read metadata only while the local owner opens this panel, and after returning from its editor.
  useEffect(() => {
    if (!eligible || target) return;
    let current = true;
    void fetchItems().then((result) => {
      if (current) setSummary(result.ok ? result.value.items : null);
    });
    return () => {
      current = false;
    };
  }, [eligible, target]);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.isScratch);
  const projectNames = new Map<string, string>(projects.map((p) => [p.id, p.title]));
  const profileNames = new Map(profiles.map((profile) => [profile.id, profile.name]));
  const accounts = new Map(snapshot.accounts.map((a) => [a.accountId, a]));
  const selected = eligible && target;
  const machine = host ?? gt`this computer`;
  const queryText = query.trim().toLowerCase();
  const accountName = (account: AccountSummary) =>
    [account.name, account.details.kind === "website" ? account.details.username : undefined]
      .filter(Boolean)
      .join(" · ");
  const details: Usage[] = ((eligible && summary) || []).map((item) => {
    const labels = item.accounts.map((id) => {
      const account = accounts.get(id);
      return account ? accountName(account) : gt`Account unavailable`;
    });
    const browsers = item.profiles.map(
      (id) => profileNames.get(id) ?? gt`Browser profile unavailable`,
    );
    const shared = item.projects.map((id) => projectNames.get(id) ?? gt`Project unavailable`);
    const names = [...labels, ...browsers].join(", ");
    const visibility = shared.length
      ? snapshot.agentAccess
        ? gt`Agents can read in ${{ projects: shared.join(", ") }}`
        : gt`Agent access is off · ${{ projects: shared.join(", ") }}`
      : gt`Private`;
    return {
      key: item.id,
      title: item.label,
      terms: [kinds[item.kind], item.purpose, ...item.cards, ...labels, ...browsers, ...shared],
      description: (
        <>
          {[kinds[item.kind], ...item.cards, item.purpose].filter(Boolean).join(" · ")}
          <span className="block">{visibility}</span>
          {names && <span className="block">{gt`Suggestion links · ${{ names }}`}</span>}
        </>
      ),
      open: () => {
        setSummary(undefined);
        setTarget(item.id);
      },
    };
  });
  const uses: Usage[] = keys
    .filter((row) => row.stored !== "files")
    .map((row) => {
      const account = row.stored === "accounts" ? row.account : undefined;
      const consumers = row.uses.map((use) => keyUseLabel(use, messages));
      return {
        key: row.id,
        title: row.name,
        terms: [row.service, ...consumers],
        description: (
          <>
            {row.service && <span className="block">{row.service}</span>}
            {row.uses.map((use, index) => (
              <span
                className="block"
                key={JSON.stringify([use.href, use.consumerId, use.link, use.consumerName, index])}
              >
                <Link className="underline" {...keyUseLink(use, environmentId)}>
                  {consumers[index]}
                </Link>
                {use.link && <span> · {gt`Restart running agents after changes`}</span>}
              </span>
            ))}
            {!consumers.length && gt`No known connections here`}
          </>
        ),
        ...(account && canWrite ? { open: () => edit(account) } : {}),
      };
    });
  // The legacy file scan only says that the value is kept somewhere. A matching variable
  // name cannot identify which key it is, so files remain independent consumers.
  const files: Usage[] = plainKeys.map(({ name, file }, index) => ({
    key: String(index),
    title: name,
    terms: [],
    description: gt`Separate file copy · ${{ path: file }}`,
  }));
  const scheduled = new Map<string, string>(tasks.data?.tasks.map((task) => [task.id, task.title]));
  const pins: Usage[] = (snapshot.taskPins ?? []).map((pin) => {
    const account = pin.accountId ? accounts.get(pin.accountId) : undefined;
    const name = scheduled.get(pin.scheduledTaskId);
    const remote = pin.environmentId && pin.environmentId !== environmentId;
    const label = account
      ? accountName(account)
      : remote
        ? gt`Another computer`
        : gt`Account unavailable`;
    return {
      key: pin.scheduledTaskId,
      title: label,
      terms: [name],
      description: (
        <>
          {name ? (
            <Link
              className="underline"
              to="/settings/scheduled-tasks"
              search={{ environmentId, taskId: ScheduledTaskId.make(pin.scheduledTaskId) }}
            >
              {name}
            </Link>
          ) : (
            gt`Task unavailable`
          )}
          {account && (pin.anyWay ? gt` · Any confirmed sign-in` : gt` · Only this sign-in`)}
          {pin.waiting && gt` · Waiting for a sign-in`}
        </>
      ),
      ...(account && canWrite ? { open: () => edit(account) } : {}),
    };
  });
  const defaults: Usage[] = Object.entries(snapshot.profileChoices?.projects ?? {}).map(
    ([project, id]) => {
      const title = projectNames.get(project);
      return {
        key: project,
        title: profileNames.get(id) ?? gt`Browser profile unavailable`,
        terms: [title],
        description: (
          <>
            {title ?? gt`Project unavailable`} · {gt`Default for new tabs`}
          </>
        ),
      };
    },
  );
  const sections = [
    { title: gt`Scheduled tasks`, rows: pins },
    { title: gt`API keys`, rows: [...uses, ...files] },
    { title: gt`Browser profiles`, rows: defaults },
    { title: gt`Personal details`, rows: details },
  ].map((group) => ({
    ...group,
    rows: group.rows.filter(
      (row) =>
        !queryText ||
        [row.title, ...row.terms].some((value) => value?.toLowerCase().includes(queryText)),
    ),
  }));
  const count = sections.reduce((total, section) => total + section.rows.length, 0);
  const waiting = eligible && summary === undefined;
  let shown = 0;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{selected ? gt`Personal details` : gt`Used by`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {selected ? (
            <div className="grid gap-4">
              <div>
                <Button variant="ghost" size="sm" onClick={() => setTarget("")}>
                  <ArrowLeftIcon />
                  {gt`Back to connections`}
                </Button>
              </div>
              <Collection key={selected} environmentId={environmentId} onlyId={selected} />
            </div>
          ) : (
            <div className="grid min-w-0 gap-4">
              <p className="text-sm text-muted-foreground">{gt`Known connections on ${{ computer: machine }}. Running programs and copies elsewhere may keep access after a change.`}</p>
              <Input
                type="search"
                autoComplete="off"
                aria-label={gt`Search connections`}
                placeholder={gt`Search connections`}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(30);
                }}
              />
              {(incomplete ||
                tasks.error ||
                snapshot.keyConsumersIncomplete ||
                (eligible && summary === null)) && (
                <p
                  role="status"
                  className="text-sm text-muted-foreground"
                >{gt`Some connections couldn’t be checked.`}</p>
              )}
              {waiting && (
                <p
                  role="status"
                  className="text-sm text-muted-foreground"
                >{gt`Reading saved details…`}</p>
              )}
              {!waiting && !count && (
                <p className="text-sm text-muted-foreground">
                  {queryText ? gt`No matches` : gt`No connections to show yet.`}
                </p>
              )}
              {sections.map(({ title, rows }) => {
                const group = rows.slice(0, Math.max(0, limit - shown));
                shown += group.length;
                return group.length ? (
                  <SettingsSection key={title} title={title}>
                    {group.map((row) => (
                      <SettingsRow
                        key={row.key}
                        title={<span className="wrap-anywhere">{row.title}</span>}
                        description={<span className="wrap-anywhere">{row.description}</span>}
                        control={
                          row.open && (
                            <Button
                              variant="outline"
                              size="compact"
                              onClick={row.open}
                            >{gt`Manage`}</Button>
                          )
                        }
                      />
                    ))}
                  </SettingsSection>
                ) : null;
              })}
              {count > limit && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit((n) => n + 30)}
                >{gt`Show more`}</Button>
              )}
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

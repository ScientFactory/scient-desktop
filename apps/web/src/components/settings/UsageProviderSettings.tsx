import {
  type UsageSourceKind,
  usageSourceKindLabel,
  usageSourceName,
} from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { ResetActivity } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, useGT, useMessages, Var } from "gt-react";
import { LinkIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
// SCIENT-FORK:START
import { Switch } from "../ui/switch";
import { AddUsageAccountingSourceDialog } from "./AddUsageAccountingSourceDialog";
// SCIENT-FORK:END
import { useServerConfigs } from "../../state/entities";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { UsageLimitSourceDialog, type UsageSourceTarget } from "./AddUsageLimitSourceDialog";
import {
  RemoveSettingsItemDialog,
  SettingsItemRow,
  useSaveEnvironmentSettings,
} from "./SettingsItemRow";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const OPENROUTER_NAME = "OpenRouter";
const KIND_ICONS = { cliproxy: NetworkIcon, http: LinkIcon };

/** Rows that list, add, edit, and remove the places one environment reads usage limits from. */
export function UsageProviderSettings({
  environmentId,
  environmentLabel,
  sources,
  resetActivity,
  autoUseExpiringResets, // SCIENT-FORK
  accountingSources,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly resetActivity: ResetActivity | undefined;
  readonly autoUseExpiringResets: boolean; // SCIENT-FORK
  readonly accountingSources: UnifiedSettings["usageAccountingSources"];
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  // SCIENT-FORK:START
  const [addingAccounting, setAddingAccounting] = useState(false);
  const [removingBilling, setRemovingBilling] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  // SCIENT-FORK:END
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const readings = useServerConfigs().get(environmentId)?.usageLimitSources;
  const [editing, setEditing] = useState<UsageSourceTarget | null>(null);
  const [removing, setRemoving] = useState<{
    readonly id: UsageLimitSourceId;
    readonly name: string;
  } | null>(null);
  const kinds: ReadonlyArray<{ readonly kind: UsageSourceKind; readonly description: string }> = [
    { kind: "cliproxy", description: gt`Limits of every account a hub pools` },
    { kind: "http", description: gt`Limits your own endpoint reports as JSON` },
  ];

  return (
    <>
      <SettingsSection
        {...searchableSetting("usage-providers")}
        description={gt`Other places to read subscription limits from. They show in Usage → Limits.`}
        headerAction={
          !readOnly ? (
            <Menu>
              <MenuTrigger render={<Button size="xs" variant="outline" />}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add source</T>
              </MenuTrigger>
              <MenuPopup align="end">
                {kinds.map(({ kind, description }) => {
                  const Icon = KIND_ICONS[kind];
                  return (
                    <MenuItem key={kind} onClick={() => setEditing({ kind, saved: null })}>
                      <Icon aria-hidden />
                      <span className="grid py-0.5">
                        <span>{usageSourceKindLabel(kind, m)}</span>
                        <span className="text-xs text-muted-foreground">{description}</span>
                      </span>
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>
          ) : null
        }
      >
        {/* SCIENT-FORK:START */}
        <SettingsRow
          settingKeys={["autoUseExpiringResets"]}
          title={gt`Automatically use expiring resets`}
          description={gt`Use a banked reset two minutes before it expires.`}
          control={
            <Switch
              aria-label={gt`Automatically use expiring resets`}
              checked={autoUseExpiringResets}
              disabled={readOnly}
              onCheckedChange={(checked) =>
                updateSettings({ autoUseExpiringResets: Boolean(checked) })
              }
            />
          }
        />
        {autoUseExpiringResets && resetActivity?.length ? (
          <div role="status" className="space-y-1 px-3 py-2 text-xs text-muted-foreground sm:px-4">
            {resetActivity.map((entry) => {
              const status = {
                scheduled: gt`Scheduled`,
                reset: gt`Reset used`,
                alreadyRedeemed: gt`Already used`,
                noCredit: gt`Reset unavailable`,
                pending: gt`Using reset…`,
                unknown: gt`Reset unconfirmed`,
                nothingToReset: gt`Nothing to reset`,
              }[entry.outcome];
              return (
                <div key={`${entry.provider}:${entry.at}:${entry.outcome}`}>
                  {entry.provider} · {status} ·{" "}
                  {new Date(entry.at).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </div>
              );
            })}
          </div>
        ) : null}
        {/* SCIENT-FORK:END */}
        {Object.keys(sources).length === 0 ? (
          <SettingsRow title={gt`No usage sources yet`} />
        ) : null}
        {Object.entries(sources).map(([key, source]) => {
          const id = UsageLimitSourceId.make(key);
          const name = usageSourceName(source);
          const Icon = KIND_ICONS[source.kind];
          return (
            <SettingsItemRow
              key={id}
              environmentId={environmentId}
              settingPath={`usageLimitSources.${id}`}
              icon={<Icon aria-hidden />}
              name={name}
              detail={
                <>
                  {usageSourceKindLabel(source.kind, m)} · <bdi dir="ltr">{source.url}</bdi>
                </>
              }
              problem={
                source.enabled ? readings?.find((reading) => reading.id === id)?.error : undefined
              }
              enabled={source.enabled}
              readOnly={readOnly}
              onEnabledChange={(enabled) =>
                updateSettings({ usageLimitSources: { [id]: { ...source, enabled } } })
              }
              onEdit={() => setEditing({ kind: source.kind, saved: { id, source } })}
              onRemove={() => setRemoving({ id, name })}
            />
          );
        })}
      </SettingsSection>
      {/* SCIENT-FORK:START — billing sources are separate from usage limits. */}
      <SettingsSection
        title={gt`Provider billing`}
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setAddingAccounting(true)}>
              <PlusIcon className="size-3" aria-hidden />
              <T>
                Connect <Var>{OPENROUTER_NAME}</Var>
              </T>
            </Button>
          ) : null
        }
      >
        {Object.entries(accountingSources).length === 0 ? (
          <SettingsRow
            title={gt`No billing source connected.`}
            description={gt`Connect a management key to see provider-billed spend by API key and model. Scient uses it only for read-only accounting requests.`}
          />
        ) : (
          Object.entries(accountingSources).map(([id, source]) => (
            <SettingsRow
              key={id}
              title={source.label?.trim() || OPENROUTER_NAME}
              description={
                source.enabled
                  ? gt`${{ name: OPENROUTER_NAME }} analytics · Management key stored`
                  : gt`${{ name: OPENROUTER_NAME }} analytics · Disabled · Management key stored`
              }
              control={
                !readOnly ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setRemovingBilling({ id, name: source.label?.trim() || OPENROUTER_NAME })
                    }
                  >
                    <T>Remove</T>
                  </Button>
                ) : null
              }
            />
          ))
        )}
      </SettingsSection>
      {removingBilling && !readOnly ? (
        <RemoveSettingsItemDialog
          name={removingBilling.name}
          description={gt`Its stored management key will be deleted from this server. Cached billing rows stay local but no longer appear in Usage.`}
          onRemove={() => saveSettings({ usageAccountingSources: { [removingBilling.id]: null } })}
          onClose={() =>
            setRemovingBilling((current) => (current === removingBilling ? null : current))
          }
        />
      ) : null}
      {/* SCIENT-FORK:END */}
      {editing !== null && !readOnly ? (
        <UsageLimitSourceDialog
          target={editing}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
          // A save that finishes after another dialog opened leaves that one open.
          onClose={() => setEditing((current) => (current === editing ? null : current))}
        />
      ) : null}
      {removing !== null && !readOnly ? (
        <RemoveSettingsItemDialog
          name={removing.name}
          description={
            <T>
              Its limits no longer show in Usage. Any key stored on <Var>{environmentLabel}</Var> is
              deleted.
            </T>
          }
          onRemove={() => saveSettings({ usageLimitSources: { [removing.id]: null } })}
          onClose={() => setRemoving((current) => (current === removing ? null : current))}
        />
      ) : null}
      {addingAccounting && !readOnly ? (
        <AddUsageAccountingSourceDialog
          open
          onOpenChange={setAddingAccounting}
          environmentId={environmentId}
        />
      ) : null}
    </>
  );
}

import { usageSourceKindLabel } from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { ResetActivity } from "@t3tools/contracts/server";
import { T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { textDirection } from "../../textDirection";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Switch } from "../ui/switch"; // SCIENT-FORK
import { Button } from "../ui/button";
import { AddUsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";
import { AddUsageAccountingSourceDialog } from "./AddUsageAccountingSourceDialog";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

// SCIENT-FORK: the provider billing source.
const OPENROUTER_NAME = "OpenRouter";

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
  const [adding, setAdding] = useState<"cliproxy" | "http" | null>(null);
  const [addingAccounting, setAddingAccounting] = useState(false);
  const entries = Object.entries(sources);

  return (
    <>
      <SettingsSection
        {...searchableSetting("usage-providers")}
        headerAction={
          !readOnly ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="xs" variant="outline" onClick={() => setAdding("cliproxy")}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add hub</T>
              </Button>
              <Button size="xs" variant="outline" onClick={() => setAdding("http")}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add HTTP source</T>
              </Button>
            </div>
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
        {entries.length === 0 ? (
          <SettingsRow title={gt`No usage sources configured.`} />
        ) : (
          entries.map(([id, source]) => {
            const kindLabel = usageSourceKindLabel(source.kind, m);
            const label = source.label?.trim() || source.url;
            return (
              <SettingsRow
                key={id}
                title={
                  <span dir={label === source.url ? undefined : textDirection(label)}>{label}</span>
                }
                description={
                  <span className="break-all">
                    {source.enabled ? kindLabel : gt`${{ name: kindLabel }} · Disabled`}
                    {label !== source.url ? ` · ${source.url}` : ""}
                  </span>
                }
                control={
                  !readOnly ? (
                    <RemoveUsageProviderButton
                      label={label}
                      onConfirm={() => updateSettings({ usageLimitSources: { [id]: null } })}
                    />
                  ) : null
                }
              />
            );
          })
        )}
      </SettingsSection>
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
                  <RemoveUsageProviderButton
                    label={source.label?.trim() || OPENROUTER_NAME}
                    detail={gt`Its stored management key will be deleted from this server. Cached billing rows stay local but no longer appear in Usage.`}
                    actionLabel={gt`Remove source`}
                    onConfirm={() => updateSettings({ usageAccountingSources: { [id]: null } })}
                  />
                ) : null
              }
            />
          ))
        )}
      </SettingsSection>
      {adding && !readOnly ? (
        <AddUsageLimitSourceDialog
          open
          kind={adding}
          onOpenChange={(open) => {
            if (!open) setAdding(null);
          }}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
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

function RemoveUsageProviderButton({
  label,
  detail,
  actionLabel,
  onConfirm,
}: {
  readonly label: string;
  readonly detail?: string;
  readonly actionLabel?: string;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        <T>Remove</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{label}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {detail ?? (
                <T>The saved connection and its credentials are removed from this environment.</T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {actionLabel ?? <T>Remove</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

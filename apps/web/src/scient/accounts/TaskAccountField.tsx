import { ACCOUNTS_PROTOCOL_14 } from "@t3tools/contracts/scient/accounts";
import { resolveBrowserProfiles } from "@t3tools/contracts/browserProfile";
import type { AccountsSaveTaskInput } from "@t3tools/contracts/scient/accountRpcs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { choiceMark } from "@t3tools/shared/scientAccountIdentity";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, KeyRoundIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import { Label } from "~/components/ui/label";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { taskAccountChoices, taskPinValue, type TaskAccountChoice } from "./taskAccountChoices";
import { useAccounts } from "./useAccounts";

const ANY = "none";

/** The account a scheduled task runs as, while its form is open. Kept by Accounts, not the task. */
export function useTaskAccount(
  environmentId: EnvironmentId,
  taskId: string | null,
  /** A webhook task can't wait for a sign-in, so it can only be let go of an account. */
  webhook: boolean,
) {
  const { data, canWrite } = useAccounts(environmentId);
  const profiles = resolveBrowserProfiles(
    useClientSettings((settings) => settings.browserProfiles),
  );
  // `was`: the account it ran as when the person chose; `as`: who their choice was then.
  const [chosen, setChosen] = useState<{
    on: EnvironmentId;
    value: string;
    was: string | null;
    as: string | undefined;
  } | null>(null);
  const pin =
    taskId === null ? undefined : data?.taskPins?.find((each) => each.scheduledTaskId === taskId);
  const saved = pin ? taskPinValue(pin) : ANY;
  const mark = pin?.mark ?? null;
  const picked = chosen?.on === environmentId ? chosen.value : undefined;
  const value = webhook && !pin ? ANY : (picked ?? saved);
  const choices =
    data && (data.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_14
      ? taskAccountChoices(data, pin, (id) => profiles.find((each) => each.id === id)?.name)
      : [];
  const asOf = (value: string) => {
    const choice = choices.find((each) => each.value === value);
    return choice && choiceMark(choice.row);
  };
  return {
    choices,
    value,
    canWrite,
    webhook,
    pinned: pin !== undefined,
    choose: (next: string) =>
      setChosen({ on: environmentId, value: next, was: mark, as: asOf(next) }),
    /**
     * Another window chose since the person did here, or what they chose is by now someone else:
     * shows what it runs as, for them to choose again. One no longer there is `toSave`'s to say.
     */
    reviewed: () => {
      const now = asOf(value);
      if (
        picked === undefined ||
        (chosen?.was === mark && (now === undefined || now === chosen.as))
      )
        return true;
      setChosen(null);
      return false;
    },
    /**
     * What a save says of it: nothing, unless the person chose or it goes to another project.
     * "gone" when what they chose is no longer there, or can't be saved.
     */
    toSave: (moved: boolean): Omit<AccountsSaveTaskInput, "task"> | "gone" | undefined => {
      if (picked === undefined && !moved) return undefined;
      if (!canWrite) return picked === undefined ? undefined : "gone";
      const choice = choices.find((each) => each.value === value);
      if (choice)
        return {
          accountId: choice.accountId,
          only: choice.only,
          was: mark,
          ...(picked === undefined || chosen?.as === undefined ? {} : { as: chosen.as }),
        };
      if (value === ANY) return pin && { accountId: null, was: mark };
      return picked === undefined ? undefined : "gone";
    },
  };
}

export function TaskAccountField({
  choices,
  value,
  canWrite,
  pinned,
  choose,
  webhook,
}: ReturnType<typeof useTaskAccount>) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (!pinned && (webhook || (choices.length === 0 && value === ANY))) return null;
  const label = ({ only, username, place }: TaskAccountChoice) =>
    only ? gt`Only ${{ place }}` : `${username} · ${place}`;
  // Alone, without its account above it.
  const fullLabel = (choice: TaskAccountChoice) =>
    choice.only ? `${choice.username} · ${label(choice)}` : label(choice);
  const current = choices.find((choice) => choice.value === value);
  const text = query.trim().toLowerCase();
  const shown = webhook
    ? []
    : choices.filter(
        (choice) =>
          !text ||
          [choice.username, choice.service, choice.place, choice.profile].some((part) =>
            part.toLowerCase().includes(text),
          ),
      );
  // Out of the way of a search, so Enter takes what was searched for.
  const any = text ? [] : [ANY];
  const items = [...any, ...shown.map((choice) => choice.value)];
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor="scheduled-task-account">
        <T>Runs as</T>
      </Label>
      <Combobox
        items={items}
        filteredItems={items}
        filter={null}
        autoHighlight
        open={open && canWrite}
        onOpenChange={change}
        value={value}
        onValueChange={(next) => {
          if (next !== null) choose(next);
          change(false);
        }}
      >
        <ComboboxTrigger
          id="scheduled-task-account"
          disabled={!canWrite}
          render={<Button variant="outline" size="sm" />}
          className="w-full justify-between"
        >
          <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-start">
            <bdi>
              {current
                ? fullLabel(current)
                : value === ANY
                  ? gt`Any account`
                  : gt`Sign-in unavailable`}
            </bdi>
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </ComboboxTrigger>
        <ComboboxPopup align="start" side="bottom" className="w-80">
          <ComboboxSearchInput
            aria-label={gt`Search accounts`}
            placeholder={gt`Search`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ComboboxEmpty>
            <T>No matches</T>
          </ComboboxEmpty>
          <ComboboxList scrollAreaClassName="max-h-72">
            {any.map((none) => (
              <ComboboxItem key={none} index={0} value={none}>
                <T>Any account</T>
              </ComboboxItem>
            ))}
            {shown.map((choice, index) => (
              <ComboboxItem key={choice.value} index={any.length + index} value={choice.value}>
                <span className={cn("block truncate", choice.only && !text && "ps-4")} dir="auto">
                  {text ? fullLabel(choice) : label(choice)}
                </span>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
      {value !== ANY && (
        <p className="text-xs text-muted-foreground">
          <T>Each run can use one browser profile and one saved website login across all sites.</T>
        </p>
      )}
    </div>
  );
}

import {
  ACCOUNTS_PROTOCOL_14,
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  type EnvironmentId,
  type ScheduledTask,
} from "@t3tools/contracts";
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
import { accountsState } from "./accountsState";
import { taskAccountChoices, taskPinValue, type TaskAccountChoice } from "./taskAccountChoices";
import { useAccountCommand, useAccounts } from "./useAccounts";

const ANY = "none";
type SavedTask = Pick<ScheduledTask, "id" | "projectId">;

/** The account a scheduled task runs as, while its form is open. Kept by Accounts, not the task. */
export function useTaskAccount(environmentId: EnvironmentId, taskId: string | null) {
  const { data, canWrite } = useAccounts(environmentId);
  const pinTask = useAccountCommand(accountsState.pinTask, environmentId);
  const [chosen, setChosen] = useState<{ on: EnvironmentId; value: string } | null>(null);
  const pin =
    taskId === null ? undefined : data?.taskPins?.find((each) => each.scheduledTaskId === taskId);
  const saved = pin ? taskPinValue(pin) : ANY;
  const value = chosen?.on === environmentId ? chosen.value : saved;
  const choices =
    data && (data.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_14
      ? taskAccountChoices(data, pin)
      : [];
  return {
    choices,
    value,
    canWrite,
    pinned: pin !== undefined,
    choose: (next: string) => setChosen({ on: environmentId, value: next }),
    /** Before the task saves: a task let go of its account may then become webhook-run. */
    release: async () =>
      value !== ANY ||
      saved === ANY ||
      taskId === null ||
      (await pinTask({ scheduledTaskId: taskId, accountId: null })).ok,
    /** After it saved: a pin binds the project the task is in, so a move writes it again. */
    apply: async (task: SavedTask, before: SavedTask | undefined) => {
      if (value === ANY || (value === saved && task.projectId === before?.projectId)) return true;
      const choice = choices.find((each) => each.value === value);
      return (
        choice === undefined ||
        (
          await pinTask({
            scheduledTaskId: task.id,
            accountId: choice.accountId,
            only: choice.only,
          })
        ).ok
      );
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
}: ReturnType<typeof useTaskAccount> & {
  /** A webhook task can't wait for a sign-in, so it can only be let go of an account. */
  webhook: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const profiles = resolveBrowserProfiles(
    useClientSettings((settings) => settings.browserProfiles),
  );
  if (webhook ? !pinned : !pinned && choices.length === 0) return null;
  const placeOf = ({ row, place }: TaskAccountChoice) => {
    const profileId =
      (row.details.kind === "website" ? row.details.profileId : undefined) ??
      DEFAULT_BROWSER_PROFILE_ID;
    return [place, profiles.find(({ id }) => id === profileId)?.name].filter(Boolean).join(" · ");
  };
  const label = (choice: TaskAccountChoice) =>
    choice.only ? gt`Only ${{ place: placeOf(choice) }}` : `${choice.username} · ${choice.place}`;
  const current = choices.find((choice) => choice.value === value);
  const text = query.trim().toLowerCase();
  const shown = webhook
    ? []
    : choices.filter(
        (choice) =>
          !text ||
          [choice.username, choice.service, placeOf(choice)].some((part) =>
            part.toLowerCase().includes(text),
          ),
      );
  const items = [ANY, ...shown.map((choice) => choice.value)];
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
                ? current.only
                  ? `${current.username} · ${label(current)}`
                  : label(current)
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
            <ComboboxItem index={0} value={ANY}>
              <T>Any account</T>
            </ComboboxItem>
            {shown.map((choice, index) => (
              <ComboboxItem key={choice.value} index={index + 1} value={choice.value}>
                <span className={cn("block truncate", choice.only && "ps-4")} dir="auto">
                  {label(choice)}
                </span>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

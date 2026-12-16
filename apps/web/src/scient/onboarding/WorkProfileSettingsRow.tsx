import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { SettingsRow } from "../../components/settings/settingsLayout";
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
  DialogTrigger,
} from "../../components/ui/dialog";
import { useRecordScientAnalytics } from "../analytics/client";
import { useScientWorkProfile } from "./storage";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  SCIENT_FIELD_LABELS,
  SCIENT_FIELD_VALUES,
  SCIENT_OTHER_WORK_MAX_LENGTH,
  SCIENT_ROLE_LABELS,
  SCIENT_ROLE_VALUES,
  hasSavedScientPreferences,
  profileChoices,
  type ScientWorkKind,
} from "./model";

export function WorkProfileSettingsRow() {
  const gt = useGT();
  const { profile, saveProfile } = useScientWorkProfile();
  return (
    <SettingsRow
      title={gt`Your work`}
      description={gt`Optional details about your field and role.`}
      control={
        <Dialog>
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            {hasSavedScientPreferences(profile) ? gt`Edit` : gt`Add`}
          </DialogTrigger>
          <DialogPopup>
            <WorkProfileForm profile={profile} saveProfile={saveProfile} />
          </DialogPopup>
        </Dialog>
      }
    />
  );
}

const WORK_KIND_LABELS: ReadonlyArray<{
  readonly value: ScientWorkKind;
  readonly label: string;
}> = [
  { value: "scientific", label: msg("Research & science") },
  { value: "code", label: msg("Coding & development") },
  { value: "academic", label: msg("Academic work") },
  { value: "general", label: msg("General work") },
  { value: "clinical", label: msg("Clinical medicine") },
  { value: "legal", label: msg("Legal work") },
];

const capitalizeInitialLowercase = (value: string) =>
  value.replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase());

function WorkProfileForm({ profile, saveProfile }: ReturnType<typeof useScientWorkProfile>) {
  const recordAnalytics = useRecordScientAnalytics();
  const [workKinds, setWorkKinds] = useState(profile.workKinds);
  const [otherSelected, setOtherSelected] = useState(profile.fieldOrTopic.trim().length > 0);
  const [otherWork, setOtherWork] = useState(profile.fieldOrTopic);
  const [fields, setFields] = useState(() => profileChoices(profile).fields);
  const [roles, setRoles] = useState(() => profileChoices(profile).roles);

  const save = () => {
    const fieldOrTopic = otherSelected ? otherWork.trim() : "";
    saveProfile({ workKinds, fieldOrTopic, fields, roles });
    // The existing analytics event has one field and one role.
    const [field] = fields;
    const [role] = roles;
    recordAnalytics({
      name: "install.profile_observed",
      properties: {
        workKinds: workKinds.join(","),
        ...(field === undefined ? {} : { field }),
        ...(role === undefined ? {} : { role }),
        ...(fieldOrTopic === "" ? {} : { otherWork: fieldOrTopic }),
      },
    });
  };

  const gt = useGT();
  const messages = useMessages();
  const otherInputRef = useRef<HTMLInputElement>(null);
  const wasOtherSelectedRef = useRef(otherSelected);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the 'other' input DOM node when that option becomes selected
  useEffect(() => {
    const wasJustSelected = otherSelected && !wasOtherSelectedRef.current;
    wasOtherSelectedRef.current = otherSelected;
    if (wasJustSelected) otherInputRef.current?.focus();
  }, [otherSelected]);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`How will you use Scient?`}</DialogTitle>
        <DialogDescription>{gt`Choose any that fit. You can change this later.`}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <ProfileChoice
            label={gt`Your field`}
            labels={SCIENT_FIELD_LABELS}
            onChange={setFields}
            value={fields}
            values={SCIENT_FIELD_VALUES}
          />
          <ProfileChoice
            label={gt`Your role`}
            labels={SCIENT_ROLE_LABELS}
            onChange={setRoles}
            value={roles}
            values={SCIENT_ROLE_VALUES}
          />
        </div>
        <fieldset className="grid min-w-0 gap-x-6 sm:grid-cols-2">
          <legend className="sr-only">
            <T>Kinds of work</T>
          </legend>
          {WORK_KIND_LABELS.map((option) => {
            const selected = workKinds.includes(option.value);
            return (
              <label
                key={option.value}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 border-b border-border/40 py-2 text-sm text-foreground"
              >
                <Checkbox
                  checked={selected}
                  onCheckedChange={() =>
                    setWorkKinds((current) =>
                      selected
                        ? current.filter((kind) => kind !== option.value)
                        : [...current, option.value],
                    )
                  }
                />
                <span className={selected ? "text-primary dark:text-blue-400" : undefined}>
                  {messages(option.label)}
                </span>
              </label>
            );
          })}
          <div className="flex min-h-11 min-w-0 items-center gap-2.5 py-2 text-sm text-foreground sm:col-span-2">
            <label className="flex shrink-0 cursor-pointer items-center gap-2.5">
              <Checkbox
                checked={otherSelected}
                onCheckedChange={(checked) => setOtherSelected(checked === true)}
              />
              <span className={otherSelected ? "text-primary dark:text-blue-400" : undefined}>
                <T context="another kind of work">Other</T>
              </span>
            </label>
            {otherSelected ? (
              <input
                ref={otherInputRef}
                aria-label={gt`Describe how you use Scient`}
                autoCapitalize="sentences"
                className="h-8.5 min-w-28 flex-1 rounded-none border-0 border-b border-border/60 bg-transparent px-0 leading-8.5 text-foreground outline-none placeholder:text-placeholder transition-colors focus:border-primary/75 sm:h-7.5 sm:leading-7.5"
                maxLength={SCIENT_OTHER_WORK_MAX_LENGTH}
                onChange={(event) =>
                  setOtherWork(
                    capitalizeInitialLowercase(event.currentTarget.value).slice(
                      0,
                      SCIENT_OTHER_WORK_MAX_LENGTH,
                    ),
                  )
                }
                placeholder={gt`Tell us what you do`}
                type="text"
                value={otherWork}
              />
            ) : null}
          </div>
        </fieldset>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <DialogClose render={<Button />} onClick={save}>
          <T>Save</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function ProfileChoice<Value extends string>(props: {
  readonly label: string;
  readonly values: ReadonlyArray<Value>;
  readonly labels: Readonly<Record<Value, string>>;
  readonly value: ReadonlyArray<Value>;
  readonly onChange: (value: ReadonlyArray<Value>) => void;
}) {
  const messages = useMessages();
  const labelId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-sm text-foreground" id={labelId}>
        {props.label}
      </span>
      <Select<Value, true> multiple onValueChange={props.onChange} value={props.value}>
        <SelectTrigger aria-labelledby={labelId} size="sm">
          <SelectValue>
            {props.value.length === 0 ? (
              <span className="text-muted-foreground">
                <T context="pick an option">Choose</T>
              </span>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 text-primary dark:text-blue-400">
                <span className="truncate">{messages(props.labels[props.value[0]!])}</span>
                {props.value.length > 1 ? (
                  <span dir="ltr" className="shrink-0 tabular-nums">
                    +{props.value.length - 1}
                  </span>
                ) : null}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {props.values.map((value) => {
            const checked = props.value.includes(value);
            return (
              <SelectItem key={value} value={value}>
                <span
                  className={
                    checked
                      ? "flex items-center justify-between gap-2 text-primary dark:text-blue-400"
                      : undefined
                  }
                >
                  {messages(props.labels[value])}
                  {checked ? <CheckIcon aria-hidden className="size-4 text-current" /> : null}
                </span>
              </SelectItem>
            );
          })}
        </SelectPopup>
      </Select>
    </div>
  );
}

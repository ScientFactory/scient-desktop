import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, CheckIcon, LanguagesIcon, PlusIcon } from "lucide-react";
import { type ComponentType, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { LanguageSelect } from "../../components/settings/LanguageSelect";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { ScientSymbol } from "../../components/ScientSymbol";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ProviderSetupFailureLine } from "../providerConnection/ProviderFailureInfo";
import { ProviderSettingsLifecycleAction } from "../providerConnection/ProviderSettingsLifecycleAction";
import { ProviderConnectionDialog } from "../providerConnection/ProviderConnectionDialog";
import { ProviderLifecycleSetupSurface } from "../providerConnection/ProviderOnboardingPicker";
import {
  SCIENT_FIELD_LABELS,
  SCIENT_FIELD_VALUES,
  SCIENT_OTHER_WORK_MAX_LENGTH,
  SCIENT_ROLE_LABELS,
  SCIENT_ROLE_VALUES,
  type ScientField,
  type ScientRole,
  type ScientWorkKind,
} from "./model";
import type { ScientOnboardingStep } from "./policy";

const ONBOARDING_STEP_LABELS: Readonly<Record<ScientOnboardingStep, string | Msg>> = {
  agent: msg({ context: "onboarding step: connect an AI" })`Connect`,
  preferences: msg("Your work"),
  start: msg({ context: "onboarding step: start working" })`Start`,
};

export function ScientGettingStartedShell(props: {
  readonly children: ReactNode;
  readonly currentStep: ScientOnboardingStep;
  readonly journey: ReadonlyArray<ScientOnboardingStep>;
  readonly canGoBack: boolean;
  readonly onBack: () => void;
  readonly onSkip: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const currentIndex = Math.max(0, props.journey.indexOf(props.currentStep));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto bg-background">
        <main className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-5 py-10 sm:px-8">
          <div className="w-full -translate-y-5 sm:-translate-x-3 sm:-translate-y-6">
            <div className="mb-2 flex justify-end">
              <GettingStartedLanguage />
            </div>
            <section
              className="relative isolate w-full overflow-hidden rounded-xl border border-border/70 bg-card px-5 py-5 shadow-sm sm:px-7 sm:py-6"
              data-scient-getting-started-card="true"
            >
              <ScientSymbol className="pointer-events-none absolute end-6 top-16 z-0 size-48 opacity-[0.045] ltr:[mask-image:linear-gradient(to_right,black_0%,black_88%,transparent_100%)] rtl:[mask-image:linear-gradient(to_left,black_0%,black_88%,transparent_100%)] sm:end-12 sm:top-12 sm:size-60 dark:opacity-[0.065]" />
              <div className="relative z-10">
                <p className="mx-auto w-fit text-center text-sm font-medium tracking-[-0.015em] text-foreground">
                  <T>Getting started with Scient</T>
                </p>
                <div className="mt-1 grid min-h-7 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                  <Button
                    className="-ms-2 justify-self-start"
                    disabled={!props.canGoBack}
                    onClick={props.onBack}
                    size="xs"
                    type="button"
                    variant="ghost-muted"
                  >
                    <ArrowLeftIcon aria-hidden /> <T>Back</T>
                  </Button>
                  <ol
                    aria-label={gt`Getting started steps`}
                    className="flex w-fit items-center gap-4 text-[11px]"
                  >
                    {props.journey.map((step, index) => {
                      const current = index === currentIndex;
                      return (
                        <li
                          key={step}
                          aria-current={current ? "step" : undefined}
                          className={
                            current
                              ? "border-b border-primary/70 pb-1 font-medium text-foreground"
                              : "border-b border-transparent pb-1 text-muted-foreground/75 transition-colors max-[460px]:sr-only"
                          }
                        >
                          <span className="me-1 tabular-nums">{index + 1}</span>
                          {messages(ONBOARDING_STEP_LABELS[step])}
                        </li>
                      );
                    })}
                  </ol>
                  <Button
                    className="-me-2 justify-self-end"
                    onClick={props.onSkip}
                    size="xs"
                    type="button"
                    variant="ghost-muted"
                  >
                    <T context="skip onboarding">Skip</T>
                  </Button>
                </div>
                <div className="mt-2">{props.children}</div>
              </div>
            </section>
          </div>
        </main>
      </div>
    </SidebarInset>
  );
}

function GettingStartedLanguage() {
  const language = useClientSettings((settings) => settings.language);
  return (
    <LanguageSelect
      icon={<LanguagesIcon aria-hidden />}
      language={language}
      onLanguageChange={(next) => void updateClientSettings({ language: next })}
      variant="ghost"
      width="content"
    />
  );
}

function GettingStartedStepHeading(props: {
  readonly title: string;
  readonly description: string;
}) {
  return (
    <header>
      <h1 className="text-[1.375rem] leading-tight font-semibold tracking-[-0.035em] text-foreground sm:text-2xl">
        {props.title}
      </h1>
      <p className="mt-1 max-w-lg text-sm leading-relaxed text-muted-foreground">
        {props.description}
      </p>
    </header>
  );
}

export interface GettingStartedProviderChoice {
  readonly driverKind: ProviderDriverKind;
  readonly icon: ComponentType<{ className?: string }>;
  readonly label: string;
  /** Company and account, e.g. "OpenAI · ChatGPT account"; null when the name says enough. */
  readonly detail: string | null;
  readonly status: string;
  readonly ready: boolean;
  readonly actionable: boolean;
  readonly entry: ProviderInstanceEntry | null;
}

export function GettingStartedAgentStep(props: {
  readonly choices: ReadonlyArray<GettingStartedProviderChoice>;
  readonly environmentId: EnvironmentId;
  readonly selectedEntry: ProviderInstanceEntry | null;
  readonly onSelect: (choice: GettingStartedProviderChoice) => void;
  readonly onContinue: () => void;
  readonly canContinue: boolean;
}) {
  const gt = useGT();
  const providerListId = useId();
  const [managedEntryId, setManagedEntryId] = useState<string | null>(null);
  const managedEntry = props.choices.find(
    (choice) => choice.entry?.instanceId === managedEntryId,
  )?.entry;

  if (props.selectedEntry) {
    return (
      <div>
        <GettingStartedStepHeading
          description={gt`Use the provider’s existing secure setup. Your password never passes through Scient.`}
          title={gt`Choose an AI`}
        />
        <div
          className="mt-5 border-t border-border/70 pt-5 [&_[data-antigravity-setup-surface=true]]:min-h-0 [&_[data-antigravity-setup-surface=true]]:items-start [&_[data-antigravity-setup-surface=true]]:px-0 [&_[data-antigravity-setup-surface=true]]:py-1 [&_[data-antigravity-setup-surface=true]]:text-start [&_[data-provider-onboarding-view]]:px-0 [&_[data-provider-onboarding-view]]:pb-0"
          data-scient-getting-started-provider="true"
        >
          <ProviderLifecycleSetupSurface
            entry={props.selectedEntry}
            environmentId={props.environmentId}
          />
        </div>
        {props.canContinue ? (
          <div className="mt-7 flex justify-end">
            <Button onClick={props.onContinue} size="sm" type="button">
              <T>Continue</T>
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <GettingStartedStepHeading
        description={gt`Use a ChatGPT, Claude, or Google subscription you already have.`}
        title={gt`Choose an AI`}
      />
      <div
        id={providerListId}
        role="region"
        aria-label={gt`AI providers`}
        tabIndex={0}
        className="mt-3 max-h-[14rem] overflow-y-auto overscroll-y-contain divide-y divide-border/70 border-t border-border/70"
      >
        {props.choices.map((choice) => (
          <div
            key={choice.driverKind}
            className="flex min-h-16 w-full items-center gap-3 px-1 py-3"
          >
            <GettingStartedProviderIdentity
              choice={choice}
              failure={
                choice.entry && choice.actionable ? (
                  <ProviderSetupFailureLine
                    environmentId={props.environmentId}
                    provider={choice.entry.snapshot}
                    displayName={choice.label}
                  />
                ) : null
              }
            />
            {choice.entry && choice.actionable ? (
              <ProviderSettingsLifecycleAction
                environmentId={props.environmentId}
                provider={choice.entry.snapshot}
                displayName={choice.label}
                onManage={() => setManagedEntryId(choice.entry?.instanceId ?? null)}
              />
            ) : (
              <Button
                disabled={!choice.actionable}
                onClick={() => props.onSelect(choice)}
                size="compact"
                type="button"
                variant="ghost-muted"
              >
                <T context="verb, manage the provider">Manage</T>
              </Button>
            )}
          </div>
        ))}
      </div>
      {managedEntry ? (
        <ProviderConnectionDialog
          displayName={managedEntry.displayName}
          environmentId={props.environmentId}
          provider={managedEntry.snapshot}
          open
          onOpenChange={(open) => {
            if (!open) setManagedEntryId(null);
          }}
        />
      ) : null}
      {props.canContinue ? (
        <div className="mt-1 flex justify-end">
          <Button onClick={props.onContinue} size="sm" type="button">
            <T>Continue</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function GettingStartedProviderIdentity(props: {
  readonly choice: GettingStartedProviderChoice;
  readonly failure?: ReactNode;
}) {
  const Icon = props.choice.icon;
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center">
        <Icon className="size-6" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{props.choice.label}</span>
        {props.choice.detail ? (
          <span className="mt-0.5 block text-xs text-muted-foreground">{props.choice.detail}</span>
        ) : null}
        {props.failure}
      </span>
    </>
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

export function GettingStartedPreferencesStep(props: {
  readonly workKinds: ReadonlyArray<ScientWorkKind>;
  readonly otherSelected: boolean;
  readonly otherWork: string;
  readonly fields: ReadonlyArray<ScientField>;
  readonly roles: ReadonlyArray<ScientRole>;
  readonly onFieldsChange: (fields: ReadonlyArray<ScientField>) => void;
  readonly onRolesChange: (roles: ReadonlyArray<ScientRole>) => void;
  readonly onToggleWorkKind: (kind: ScientWorkKind) => void;
  readonly onOtherSelectedChange: (selected: boolean) => void;
  readonly onOtherWorkChange: (value: string) => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const otherInputRef = useRef<HTMLInputElement>(null);
  const wasOtherSelectedRef = useRef(props.otherSelected);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the 'other' input DOM node when that option becomes selected
  useEffect(() => {
    const wasJustSelected = props.otherSelected && !wasOtherSelectedRef.current;
    wasOtherSelectedRef.current = props.otherSelected;
    if (wasJustSelected) otherInputRef.current?.focus();
  }, [props.otherSelected]);

  return (
    <div>
      <GettingStartedStepHeading
        description={gt`Choose any that fit. You can change this later.`}
        title={gt`How will you use Scient?`}
      />
      <div className="mx-auto mt-5 grid w-full gap-x-6 gap-y-3 sm:grid-cols-2">
        <GettingStartedChoice
          label={gt`Your field`}
          labels={SCIENT_FIELD_LABELS}
          onChange={props.onFieldsChange}
          value={props.fields}
          values={SCIENT_FIELD_VALUES}
        />
        <GettingStartedChoice
          label={gt`Your role`}
          labels={SCIENT_ROLE_LABELS}
          onChange={props.onRolesChange}
          value={props.roles}
          values={SCIENT_ROLE_VALUES}
        />
      </div>
      <fieldset className="mt-4 grid min-w-0 gap-x-6 sm:grid-cols-2">
        <legend className="sr-only">
          <T>Kinds of work</T>
        </legend>
        {WORK_KIND_LABELS.map((option) => {
          const selected = props.workKinds.includes(option.value);
          return (
            <label
              key={option.value}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 border-b border-border/40 py-2 text-sm text-foreground"
            >
              <Checkbox
                checked={selected}
                onCheckedChange={() => props.onToggleWorkKind(option.value)}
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
              checked={props.otherSelected}
              onCheckedChange={(checked) => props.onOtherSelectedChange(checked === true)}
            />
            <span className={props.otherSelected ? "text-primary dark:text-blue-400" : undefined}>
              <T context="another kind of work">Other</T>
            </span>
          </label>
          {props.otherSelected ? (
            <input
              ref={otherInputRef}
              aria-label={gt`Describe how you use Scient`}
              autoCapitalize="sentences"
              className="h-8.5 min-w-28 flex-1 rounded-none border-0 border-b border-border/60 bg-transparent px-0 leading-8.5 text-foreground outline-none placeholder:text-placeholder transition-colors focus:border-primary/75 sm:h-7.5 sm:leading-7.5"
              maxLength={SCIENT_OTHER_WORK_MAX_LENGTH}
              onChange={(event) =>
                props.onOtherWorkChange(
                  capitalizeInitialLowercase(event.currentTarget.value).slice(
                    0,
                    SCIENT_OTHER_WORK_MAX_LENGTH,
                  ),
                )
              }
              placeholder={gt`Tell us what you do`}
              type="text"
              value={props.otherWork}
            />
          ) : null}
        </div>
      </fieldset>
      <div className="mt-7 flex justify-end">
        <Button onClick={props.onContinue} size="sm" type="button">
          <T>Continue</T>
        </Button>
      </div>
    </div>
  );
}

function GettingStartedChoice<Value extends string>(props: {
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

export function GettingStartedStartStep(props: {
  readonly onAddProject: () => void;
  readonly importAction?: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <div>
      <GettingStartedStepHeading
        description={gt`Add a project to give your tasks a workspace.`}
        title={gt`Start working`}
      />
      <div className="mt-7 flex flex-wrap items-center gap-2">
        <Button onClick={props.onAddProject} size="sm" type="button">
          <PlusIcon aria-hidden /> <T>Add project</T>
        </Button>
        {props.importAction}
      </div>
    </div>
  );
}

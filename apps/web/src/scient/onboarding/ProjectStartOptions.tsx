import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  CheckIcon,
  FolderIcon,
  FolderOpenIcon,
  GraduationCapIcon,
  MicroscopeIcon,
  XIcon,
} from "lucide-react";
import { isScientProjectName } from "@t3tools/shared/path";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { Input } from "~/components/ui/input";

import { projectExampleName } from "./projectExampleName";

type Starter = "blank" | "study" | "research";

export function ProjectStartOptions(props: {
  transfer: "scratch" | "zip" | undefined;
  name: string;
  location: string;
  localProjectsRoot: string | undefined;
  onOpenFolder: () => void;
  preview: string;
  environments: ReadonlyArray<{ environmentId: EnvironmentId; label: string }>;
  environmentId: EnvironmentId;
  onEnvironment: (id: EnvironmentId) => void;
  onName: (name: string) => void;
  onBack: () => void;
  onClose: () => void;
  onCreate: () => void;
  canCreate: boolean;
  selection: Starter;
  disabled: boolean;
  native: boolean;
  onSelect: (value: Starter) => void;
  onLocation: (value: string) => void;
  pickFolder: () => Promise<string | null>;
}) {
  const gt = useGT();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const invalid = props.name.trim() !== "" && !isScientProjectName(props.name);
  const name = projectExampleName(props.localProjectsRoot);
  const examples = {
    blank: name ? gt`e.g. ${{ name }}’s Next Big Idea` : gt`e.g. My Next Big Idea`,
    study: gt`e.g. Finals Survival Kit`,
    research: gt`e.g. Thesis (Final Final)`,
  };
  const choices = [
    {
      value: "blank",
      icon: FolderIcon,
      title: gt`General`,
      detail: gt`A flexible space for any kind of work.`,
    },
    {
      value: "study",
      icon: GraduationCapIcon,
      title: gt`Study`,
      detail: gt`For courses, notes and exam prep.`,
    },
    {
      value: "research",
      icon: MicroscopeIcon,
      title: gt`Research`,
      detail: gt`For papers, data and analysis.`,
    },
  ] as const;
  const [editing, setEditing] = useState(false);
  const [directory, setDirectory] = useState(props.location);
  const [picking, setPicking] = useState(false);
  const change = async () => {
    if (!props.native) {
      setDirectory(props.location);
      setEditing(true);
      return;
    }
    setDirectory(props.location);
    setPicking(true);
    try {
      const picked = await props.pickFolder();
      if (picked) props.onLocation(picked);
    } catch {
      setEditing(true);
    } finally {
      setPicking(false);
    }
  };
  const apply = () => {
    if (directory.trim()) {
      props.onLocation(directory);
      input.current?.focus();
      setEditing(false);
    }
  };
  const busy = props.disabled || picking;
  return (
    <form
      data-project-start=""
      aria-label={gt`New project`}
      className="scrollbar-gutter-both min-h-0 overflow-y-auto overscroll-contain px-5 py-3 sm:px-6 sm:pt-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (editing) {
          apply();
          return;
        }
        if (props.canCreate) props.onCreate();
      }}
    >
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          focus="edge"
          aria-label={gt`Back`}
          disabled={busy}
          onClick={props.onBack}
        >
          <ArrowLeftIcon className="rtl:rotate-180" />
        </Button>
        <label htmlFor={inputId} className="text-center text-lg font-semibold tracking-tight">
          <T>Name your project</T>
        </label>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          focus="edge"
          aria-label={gt`Close`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      {props.transfer && (
        <p className="mx-auto mt-2 max-w-sm text-center text-xs text-muted-foreground">
          {props.transfer === "scratch"
            ? gt`Moves the files, all conversations sharing this folder (including archived ones), and their scheduled tasks.`
            : gt`Imports a separate copy. Your ZIP stays unchanged.`}
        </p>
      )}
      <div className="mx-auto mt-4 max-w-[22rem]">
        <Input
          id={inputId}
          ref={input}
          nativeInput
          autoFocus
          autoComplete="off"
          size="title"
          placeholder={examples[props.selection]}
          dir="auto"
          value={props.name}
          disabled={busy}
          aria-invalid={invalid}
          onChange={(event) => props.onName(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Backspace" && !props.name && !event.repeat) {
              event.preventDefault();
              props.onBack();
            }
          }}
        />
        {invalid ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            <T>Enter a folder name without a path or special characters.</T>
          </p>
        ) : null}
      </div>
      <fieldset
        className="mt-5 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3"
        disabled={busy}
      >
        <legend className="sr-only">
          <T>Start with</T>
        </legend>
        {choices.map(({ value, icon: Icon, title, detail }) => {
          const selected = props.selection === value;
          return (
            <label
              key={value}
              className="relative flex cursor-pointer items-center gap-3 rounded-xl border border-border px-3 py-3 text-start transition-colors hover:bg-muted/50 has-checked:border-primary/65 has-checked:bg-primary/5 has-focus-visible:border-primary has-disabled:cursor-default sm:flex-col sm:items-start sm:gap-2 sm:p-3.5 dark:has-checked:border-blue-400 dark:has-checked:bg-blue-400/10"
            >
              <input
                type="radio"
                className="sr-only"
                name="starter"
                value={value}
                aria-label={title}
                checked={selected}
                onClick={(event) => {
                  if (event.detail > 0) input.current?.focus();
                }}
                onChange={() => props.onSelect(value)}
              />
              <Icon
                aria-hidden
                className={
                  selected
                    ? "size-5 shrink-0 text-primary dark:text-blue-400"
                    : "size-5 shrink-0 text-muted-foreground"
                }
              />
              <span className="min-w-0 flex-1 max-sm:pe-5">
                <span className="block text-sm font-medium">{title}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground sm:mt-1">
                  {detail}
                </span>
              </span>
              {selected ? (
                <CheckIcon
                  strokeWidth={2.5}
                  aria-hidden
                  className="absolute end-3 top-3.5 size-4 text-primary dark:text-blue-400"
                />
              ) : null}
            </label>
          );
        })}
      </fieldset>
      {props.environments.length > 0 ? (
        <div className="mt-4">
          <Select
            value={props.environmentId}
            disabled={busy}
            onValueChange={(id) => {
              if (id) props.onEnvironment(id);
            }}
          >
            <SelectTrigger aria-label={gt`Environments`} size="sm">
              <SelectValue>
                {props.environments.find((e) => e.environmentId === props.environmentId)?.label ??
                  props.environmentId}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {props.environments.map((e) => (
                <SelectItem key={e.environmentId} value={e.environmentId}>
                  {e.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-52 items-center gap-2 text-xs text-muted-foreground">
          <FolderIcon aria-hidden className="size-4 shrink-0" />
          {editing ? (
            <>
              <Input
                size="sm"
                autoFocus
                value={directory}
                aria-label={gt`Parent folder`}
                onChange={(event) => setDirectory(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setEditing(false);
                    input.current?.focus();
                  }
                }}
              />
              <Button
                // Keep the submit button distinct from the Change location button that opened this editor.
                key="use-folder"
                type="submit"
                size="compact"
                variant="outline"
                disabled={!directory.trim()}
              >
                <T>Use folder</T>
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`Cancel`}
                onClick={() => {
                  setEditing(false);
                  input.current?.focus();
                }}
              >
                <XIcon />
              </Button>
            </>
          ) : (
            <>
              <Tooltip>
                <TooltipTrigger render={<span dir="auto" className="min-w-0 truncate" />}>
                  {props.location}
                </TooltipTrigger>
                <TooltipPopup dir="auto" className="max-w-xs break-all">
                  {props.preview}
                </TooltipPopup>
              </Tooltip>
              <Button
                key="change-folder"
                type="button"
                size="xs"
                variant="ghost-muted"
                focus="edge"
                disabled={busy}
                onClick={() => void change()}
              >
                <T>Change location</T>
              </Button>
            </>
          )}
        </div>
        {!editing ? (
          <Button type="submit" disabled={busy || !props.canCreate} className="max-sm:w-full">
            {props.disabled ? gt`Creating` : gt`Create project`}
          </Button>
        ) : null}
      </div>
      {!editing && !props.transfer ? (
        <div className="mt-3 flex justify-center border-t border-border/60 pt-2 sm:mt-4">
          <Button
            type="button"
            size="sm"
            variant="ghost-primary"
            disabled={busy}
            onClick={props.onOpenFolder}
          >
            <FolderOpenIcon />
            {gt`Open an existing folder`}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

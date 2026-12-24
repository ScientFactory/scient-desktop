import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import type {
  ComputeFoundTool,
  ComputeLanguageRuntimeInventory,
} from "@t3tools/contracts/scient-compute";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientificComputingLanguageSettings } from "@t3tools/contracts/settings";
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
import { MenuItem } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { ExtensionsSection } from "~/scient/extensions/ExtensionsPage";
import {
  ManagedRuntimeMaintenanceMenu,
  ManagedRuntimeNotice,
  type ComputeManagedRuntimeController,
} from "./ComputeManagedRuntimeControls";
import { computeRuntimeText } from "./computeContractCopy";
import { ComputeInstallationRow } from "./ComputeInstallationRow";
import { ComputeRuntimeTest } from "./ComputeRuntimeTest";
import {
  automaticComputeRuntimeLabel,
  computeConnectionNeedsRetarget,
  computeCurrentRuntimeSummary,
  computeLanguagePrimaryAction,
  computeManagedPrimaryAction,
  computeRuntimePickerLabel,
  computeScientPart,
  defaultComputeInstallation,
} from "./computeInstallationSettingsModel";
import type { ToolkitChange } from "./PythonToolkitSettings";
import { useComputeInstallationSelection } from "./useComputeInstallationSelection";

const AUTOMATIC_RUNTIME_OPTION = "scient-runtime:automatic";

type InstallationSelection = ReturnType<typeof useComputeInstallationSelection>;

/** What a language runs on, and everything else found on this computer. */
export function ComputeLanguagePanel({
  language,
  preference,
  runtime,
  onChange,
  environmentId,
  loading,
  refreshing,
  onRefresh,
  refreshVersion,
  toolkitChange,
}: {
  language: ComputeLanguageRuntimeInventory;
  preference: ScientificComputingLanguageSettings;
  runtime: ComputeManagedRuntimeController;
  onChange: (next: ScientificComputingLanguageSettings) => Promise<boolean>;
  environmentId: EnvironmentId | null;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  refreshVersion: number;
  toolkitChange: ToolkitChange | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const languageId = language.descriptor.languageId;
  const name = language.descriptor.displayName;
  const part = computeScientPart(languageId);
  const summary = computeCurrentRuntimeSummary({ language, preference, managed: runtime.status });
  const selected = defaultComputeInstallation(language, preference, runtime.status);
  const primary = computeLanguagePrimaryAction(
    {
      language,
      summary,
      managed: runtime.status,
      selected,
      failureRetry: runtime.failure?.retryAction,
    },
    messages,
  );
  const unavailable = loading || refreshing || !environmentId;
  const disabled = unavailable || runtime.busy;
  const selection = useComputeInstallationSelection({
    language,
    preference,
    runtime,
    onChange,
    onRefresh,
    unavailable,
  });
  const runtimeFingerprint = JSON.stringify([
    refreshVersion,
    selected?.executable,
    runtime.status?.generationId,
    runtime.status?.selection,
    runtime.status?.operation?.operationId,
    runtime.status?.installed,
    language.installations.map(({ executable, version, problem }) => [
      executable,
      version,
      problem,
    ]),
  ]);
  // A Test may reveal a version discovery did not reach. Share it with this view's labels, never
  // across environments or refreshes.
  const [observedVersions, setObservedVersions] = useState<{
    fingerprint: string;
    versions: Record<string, string>;
  } | null>(null);
  const observed =
    observedVersions?.fingerprint === runtimeFingerprint ? observedVersions.versions : {};
  const shown = {
    ...language,
    installations: language.installations.map((installation) => ({
      ...installation,
      // SQL's version would be its Python's, so it goes by what runs it.
      version:
        languageId === "sql"
          ? "DuckDB"
          : (observed[installation.executable] ?? installation.version),
    })),
  };
  const rememberVersion = (executable: string, version: string) => {
    setObservedVersions((previous) => ({
      fingerprint: runtimeFingerprint,
      versions: {
        ...(previous?.fingerprint === runtimeFingerprint ? previous.versions : {}),
        [executable]: version,
      },
    }));
  };
  const setUp = () => {
    const action = computeManagedPrimaryAction(runtime.status);
    void runtime.act(action, {
      ...(languageId === "python"
        ? {
            toolkitIds: [
              ...new Set([
                ...(runtime.status?.toolkitIds ?? []),
                ...language.toolkits
                  .filter((toolkit) => toolkit.required)
                  .map((toolkit) => toolkit.toolkitId),
              ]),
            ],
          }
        : {}),
      // Only a Python the user chose stays selected; Automatic moves to what they just set up.
      ...(part === "managed-python" && action === "install" && preference.executable.trim()
        ? { selectionAfterInstall: "existing" as const }
        : {}),
    });
  };
  const operationId = runtime.status?.operation?.operationId ?? null;
  const previousOperationId = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads runtime state over the environment connection when a managed operation ends
  useEffect(() => {
    if (previousOperationId.current !== null && operationId === null) void onRefresh();
    previousOperationId.current = operationId;
  }, [onRefresh, operationId]);
  const toolkitOwnsNotice =
    languageId === "python" &&
    (runtime.status?.toolkitChanges?.some((entry) => entry.state === "running") ||
      language.toolkits.some((toolkit) => toolkit.toolkitId === toolkitChange?.toolkitId));
  const inlineProgress = runtime.status?.operation != null && !toolkitOwnsNotice;
  const showNotice =
    !toolkitOwnsNotice &&
    (Boolean(runtime.failure) || (runtime.status?.operation != null && !inlineProgress));
  const needs =
    loading || summary.kind === "ready" || summary.kind === "update-managed"
      ? null
      : computeRuntimeText(summary.title, messages);

  return (
    <>
      <SettingsRow
        id={`${languageId}-runtime`}
        title={gt`Runtime`}
        {...(needs === null
          ? {}
          : { description: <span data-compute-summary={languageId}>{needs}</span> })}
        status={
          showNotice ? <ManagedRuntimeNotice runtime={runtime} showProgress={false} /> : undefined
        }
        control={
          loading ? (
            <p className="text-xs text-muted-foreground" role="status">
              <T>Checking…</T>
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {inlineProgress ? (
                <ManagedRuntimeNotice runtime={runtime} variant="toolbar" showFailure={false} />
              ) : primary && !runtime.busy ? (
                <Button
                  size="xs"
                  variant={primary.emphasis ? "primary-outline" : "outline"}
                  disabled={
                    disabled ||
                    (primary.run === "update" && part === "connection" && selected === undefined)
                  }
                  onClick={() => {
                    if (primary.run === "setup") setUp();
                    else void runtime.act(primary.run);
                  }}
                >
                  {primary.label}
                </Button>
              ) : null}
              {selected && needs === null ? (
                <ComputeRuntimeTest
                  key={runtimeFingerprint}
                  executable={selected.executable}
                  environmentId={environmentId}
                  languageId={languageId}
                  label={name}
                  disabled={disabled}
                  onVersion={(version) => rememberVersion(selected.executable, version)}
                />
              ) : null}
              <RuntimePicker
                language={shown}
                preference={preference}
                selection={selection}
                runtime={runtime}
              />
            </div>
          )
        }
      >
        {selection.error || language.failureMessage ? (
          <p className="mt-1 text-xs text-destructive" role="alert">
            {selection.error ?? language.failureMessage}
          </p>
        ) : null}
      </SettingsRow>
      <FoundInstallations
        language={shown}
        preference={preference}
        selectedExecutable={selected?.executable}
        selection={selection}
        environmentId={environmentId}
        disabled={unavailable}
        fingerprint={runtimeFingerprint}
        onVersion={rememberVersion}
        refresh={<RefreshRuntimesButton busy={unavailable} onRefresh={onRefresh} />}
      />
    </>
  );
}

/** A choice only exists with more than one runtime, or to leave a chosen one. */
function RuntimePicker({
  language,
  preference,
  selection,
  runtime,
}: {
  language: ComputeLanguageRuntimeInventory;
  preference: ScientificComputingLanguageSettings;
  selection: InstallationSelection;
  runtime: ComputeManagedRuntimeController;
}) {
  const gt = useGT();
  const messages = useMessages();
  const languageId = language.descriptor.languageId;
  const name = language.descriptor.displayName;
  const selected = defaultComputeInstallation(language, preference, runtime.status);
  const explicit =
    Boolean(preference.executable.trim()) ||
    (languageId === "python" && runtime.status?.selection === "managed");
  const value = explicit ? (selected?.executable ?? null) : AUTOMATIC_RUNTIME_OPTION;
  const current = !explicit
    ? computeRuntimeText(automaticComputeRuntimeLabel(selected), messages)
    : selected
      ? computeRuntimeText(
          computeRuntimePickerLabel(selected, name, language.installations),
          messages,
        )
      : gt`Choose a runtime`;
  if (language.installations.length < 2 && !preference.executable.trim()) {
    return selected ? (
      <span className="text-xs text-muted-foreground">
        {computeRuntimeText(
          computeRuntimePickerLabel(selected, name, language.installations),
          messages,
        )}
      </span>
    ) : null;
  }
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (!next || next === value) return;
        void selection.select(next === AUTOMATIC_RUNTIME_OPTION ? null : next);
      }}
      disabled={selection.disabled}
    >
      <SelectTrigger
        size="sm"
        className="w-auto max-w-64"
        aria-label={gt`Choose ${{ name }} runtime`}
        data-compute-runtime={selected?.executable ?? ""}
      >
        <SelectValue>{current}</SelectValue>
      </SelectTrigger>
      <SelectPopup
        align="end"
        alignItemWithTrigger={false}
        matchTriggerWidth={false}
        className="max-w-[calc(100vw-1rem)]"
      >
        <SelectItem
          hideIndicator
          value={AUTOMATIC_RUNTIME_OPTION}
          data-compute-runtime={AUTOMATIC_RUNTIME_OPTION}
        >
          {explicit ? gt({ context: "runtime choice" })`Automatic` : current}
        </SelectItem>
        <SelectSeparator />
        {language.installations.map((installation) => (
          <SelectItem
            key={installation.executable}
            hideIndicator
            value={installation.executable}
            data-compute-runtime={installation.executable}
          >
            <span className="block max-w-[calc(100vw-3rem)] truncate sm:max-w-80">
              {computeRuntimeText(
                computeRuntimePickerLabel(installation, name, language.installations),
                messages,
              )}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function FoundInstallations({
  language,
  preference,
  selectedExecutable,
  selection,
  environmentId,
  disabled,
  fingerprint,
  onVersion,
  refresh,
}: {
  language: ComputeLanguageRuntimeInventory;
  preference: ScientificComputingLanguageSettings;
  selectedExecutable: string | undefined;
  selection: InstallationSelection;
  environmentId: EnvironmentId | null;
  disabled: boolean;
  fingerprint: string;
  onVersion: (executable: string, version: string) => void;
  refresh: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const languageId = language.descriptor.languageId;
  const name = language.descriptor.displayName;
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const found = language.installations.filter((installation) => installation.source !== "managed");
  const tools = language.tools ?? [];
  const chosen = preference.executable.trim();
  return (
    <>
      <FoundRow
        languageId={languageId}
        label={foundCountLabel(found.length + tools.length, messages)}
        note={
          languageId === "sql" && tools.length > 0
            ? gt`Scient runs SQL in DuckDB. Agents can use these from a shell.`
            : undefined
        }
        onOpen={() => setOpen(true)}
        refresh={refresh}
      />
      {open ? (
        <FoundDialog
          name={name}
          onClose={() => setOpen(false)}
          error={selection.error}
          entries={[
            ...found.map((installation, index) => ({
              key: installation.executable,
              text: `${installation.version ?? ""} ${installation.executable}`,
              row: (
                <ComputeInstallationRow
                  key={`${installation.executable}:${fingerprint}`}
                  id={`${languageId}-installation-${index}`}
                  title={computeRuntimeText(
                    computeRuntimePickerLabel(installation, name, language.installations),
                    messages,
                  )}
                  installation={installation}
                  environmentId={environmentId}
                  languageId={languageId}
                  inUse={installation.executable === selectedExecutable}
                  disabled={disabled}
                  forgetDisabled={selection.disabled}
                  onVersion={(version) => onVersion(installation.executable, version)}
                  onForget={
                    installation.source === "configured" &&
                    (installation.configured || installation.executable === chosen) &&
                    chosen
                      ? () => void selection.select(null)
                      : undefined
                  }
                />
              ),
            })),
            ...tools.map((tool) => ({
              key: tool.executable,
              text: `${tool.name} ${tool.version ?? ""} ${tool.executable}`,
              row: <FoundToolRow languageId={languageId} tool={tool} />,
            })),
          ]}
        >
          <AddLocationForm
            name={name}
            action={gt({ context: "verb, uses a program path" })`Use`}
            path={path}
            onPathChange={setPath}
            disabled={disabled || selection.disabled}
            onAdd={selection.select}
          />
        </FoundDialog>
      ) : null}
    </>
  );
}

export function foundCountLabel(count: number, resolve: MessageResolver): string {
  return count === 0 ? resolve(msg({ context: "nothing found" })`None`) : String(count);
}

/** The one row that says what was found. Opening it shows the list. */
export function FoundRow({
  languageId,
  label,
  note,
  onOpen,
  refresh,
}: {
  languageId: string;
  label: string;
  note?: string | undefined;
  onOpen: () => void;
  refresh: ReactNode;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      id={`${languageId}-found`}
      title={gt`Found on this computer`}
      description={note}
      control={
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost-muted"
            aria-haspopup="dialog"
            aria-label={gt`Found on this computer: ${{ count: label }}`}
            onClick={onOpen}
          >
            {label}
            <ChevronRightIcon />
          </Button>
          {refresh}
        </div>
      }
    />
  );
}

/** A long list is worth searching. A short one is read at a glance. */
const SEARCH_FROM = 8;

/** Everything found for a language, and where to add what a scan cannot find. */
export function FoundDialog({
  name,
  entries,
  error,
  onClose,
  children,
}: {
  name: string;
  entries: ReadonlyArray<{ readonly key: string; readonly text: string; readonly row: ReactNode }>;
  error?: string | null | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const text = query.trim().toLowerCase();
  const shown = entries.filter((entry) => entry.text.toLowerCase().includes(text));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`${{ name }} on this computer`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            {entries.length >= SEARCH_FROM ? (
              <Input
                type="search"
                aria-label={gt`Find ${{ name }} on this computer`}
                placeholder={gt`Search ${{ count: entries.length }} installations`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            {entries.length > 0 ? (
              <div className="max-h-[60vh] overflow-y-auto rounded-lg border [&>:not(:first-child)]:border-t [&>:not(:first-child)]:border-border/50">
                {shown.map((entry) => (
                  <div key={entry.key}>{entry.row}</div>
                ))}
                {shown.length === 0 ? (
                  <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                    <T>Nothing matches</T>
                  </div>
                ) : null}
              </div>
            ) : null}
            {children}
            {error ? (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** A program a scan found: what it is, where it lives, and where it came from. */
export function FoundToolRow({
  languageId,
  tool,
  control,
}: {
  languageId: string;
  tool: ComputeFoundTool;
  control?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <SettingsRow
      id={`${languageId}-found-${tool.executable}`}
      title={tool.name}
      description={tool.problem ?? tool.executable}
      control={
        control ?? (
          <span className="text-xs text-muted-foreground">
            {[
              tool.version,
              tool.origin === null
                ? gt({ context: "where a runtime comes from" })`System`
                : computeRuntimeText(tool.origin, messages),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )
      }
    />
  );
}

/** A copy the scan cannot know about, wherever it lives. */
export function AddLocationForm({
  name,
  action,
  path,
  onPathChange,
  disabled,
  onAdd,
}: {
  name: string;
  action: string;
  path: string;
  onPathChange: (path: string) => void;
  disabled: boolean;
  onAdd: (path: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const add = async () => {
    if (await onAdd(path.trim())) onPathChange("");
  };
  return (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim()) void add();
      }}
    >
      <Input
        nativeInput
        className="min-w-0 flex-1"
        value={path}
        disabled={disabled}
        placeholder={gt`Add a program path`}
        aria-label={gt`${{ name }} program path`}
        onChange={(event) => onPathChange(event.currentTarget.value)}
      />
      <Button variant="outline" type="submit" disabled={disabled || !path.trim()}>
        {action}
      </Button>
    </form>
  );
}

/** Looks again. It belongs with the list it refreshes. */
export function RefreshRuntimesButton({
  busy,
  onRefresh,
}: {
  busy: boolean;
  onRefresh: () => Promise<void>;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={busy}
            aria-label={gt`Refresh scientific runtimes`}
            onClick={() => void onRefresh()}
          >
            <RefreshCwIcon className={cn(busy ? "animate-spin" : undefined)} />
          </Button>
        }
      />
      <TooltipPopup side="top">
        <T>Find runtimes again</T>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * What Scient itself adds to a language, as a section of its own: Scient-managed Python and its
 * Toolkits, a private kernel, or the MATLAB connection. A kernel a person already has is named too.
 */
export function ComputeScientPartSection({
  language,
  preference,
  runtime,
  environmentId,
  refreshing,
  children,
}: {
  language: ComputeLanguageRuntimeInventory;
  preference: ScientificComputingLanguageSettings;
  runtime: ComputeManagedRuntimeController;
  environmentId: EnvironmentId | null;
  refreshing: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const languageId = language.descriptor.languageId;
  const name = language.descriptor.displayName;
  const part = computeScientPart(languageId);
  const status = runtime.status;
  const ownKernel = part === "kernel" && status?.selection === "existing";
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("runtime path"),
  });
  if (part === null || (!status?.installed && !ownKernel)) return null;
  const selected = defaultComputeInstallation(language, preference, status);
  const summary = computeCurrentRuntimeSummary({ language, preference, managed: status });
  const primary = computeLanguagePrimaryAction(
    {
      language,
      summary,
      managed: status,
      selected,
      failureRetry: runtime.failure?.retryAction,
    },
    messages,
  );
  const managed =
    part === "managed-python"
      ? language.installations.find((installation) => installation.source === "managed")
      : undefined;
  const title =
    part === "connection"
      ? gt`MATLAB connection`
      : part === "kernel"
        ? (status?.displayName ?? name)
        : gt`Scient-managed Python`;
  const owner = ownKernel ? gt`Your ${{ name }}` : gt`Private to Scient`;
  const detail =
    part === "connection"
      ? gt`Connects Scient to MATLAB`
      : languageId === "sql"
        ? gt`Includes DuckDB`
        : part === "kernel" && status?.runtimeVersion
          ? `${status.runtimeVersion} · ${owner}`
          : owner;
  return (
    <ExtensionsSection
      id={`${languageId}-managed-runtime`}
      title={title}
      action={
        // While a person's own kernel runs, nothing shown here is Scient's to rebuild or remove.
        status?.installed && !ownKernel ? (
          <ManagedRuntimeMaintenanceMenu
            installationActions={
              managed ? (
                <MenuItem onClick={() => copyToClipboard(managed.executable, undefined)}>
                  {isCopied ? gt`Copied` : gt`Copy path`}
                </MenuItem>
              ) : null
            }
            runtime={runtime}
            connection={part === "connection"}
            {...(part === "kernel" ? { kernel: status.displayName ?? name } : {})}
            omitAction={
              primary?.run === "repair" || primary?.run === "install" ? primary.run : null
            }
            canProvision={selected !== undefined}
            disabled={refreshing || !environmentId}
            connectionNeedsRetarget={
              part === "connection" && computeConnectionNeedsRetarget(status, selected)
            }
          />
        ) : undefined
      }
    >
      <div className="-mt-2 grid gap-3">
        {managed?.problem ? (
          <p className="text-sm text-destructive" role="alert">
            {managed.problem}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{detail}</p>
        )}
        {children}
      </div>
    </ExtensionsSection>
  );
}

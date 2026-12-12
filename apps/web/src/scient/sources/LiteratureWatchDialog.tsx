import {
  LITERATURE_WATCH_SERVICES,
  sameLiteratureWatchSearch,
  type LiteratureWatchDefinition,
  type LiteratureWatchInstructions,
  type LiteratureWatchQueries,
  type LiteratureWatchService,
  type LiteratureWatchServiceProbe,
  type LiteratureWatchSettingsPatch,
} from "@scientfactory/scient-sources";
import type {
  EnvironmentId,
  ScientLiteratureWatchChangeResult,
  ScientLiteratureWatchCreateResult,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  LoaderCircle,
  MessageSquarePlus,
} from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { andFinally } from "../../lib/compilerSafe";
import { probeLiteratureWatch } from "./client";
import { scientSourcesErrorMessage } from "./errorMessage";

const SERVICE_NAMES: Record<LiteratureWatchService, string> = {
  pubmed: "PubMed",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

function serviceMeta(
  service: LiteratureWatchService,
  gt: ReturnType<typeof useGT>,
): { readonly name: string; readonly hint: string; readonly placeholder: string } {
  switch (service) {
    case "pubmed":
      return {
        name: SERVICE_NAMES.pubmed,
        hint: gt`Biomedicine & life sciences. Use [tiab], quotes, AND/OR/NOT.`,
        placeholder: gt`("hippocampal replay"[tiab] OR "sharp-wave ripple*"[tiab])`,
      };
    case "openalex":
      return {
        name: SERVICE_NAMES.openalex,
        hint: gt`All disciplines. Title & abstract terms, uppercase AND/OR/NOT, no commas.`,
        placeholder: gt`"hippocampal replay" OR "sharp-wave ripples"`,
      };
    case "arxiv":
      return {
        name: SERVICE_NAMES.arxiv,
        hint: gt`CS, ML, physics, maths, q-bio. Use cat:, ti:, abs:, AND/OR/ANDNOT.`,
        placeholder: gt`cat:q-bio.NC AND abs:"hippocampal replay"`,
      };
  }
}

function cadencePresets(gt: ReturnType<typeof useGT>) {
  return [
    { days: 1, label: gt`Daily` },
    { days: 7, label: gt`Weekly` },
    { days: 14, label: gt`Every 2 weeks` },
    { days: 30, label: gt`Monthly` },
  ] as const;
}

type DialogMode =
  | {
      readonly kind: "create";
      readonly onCreate: (input: {
        readonly definition: LiteratureWatchDefinition;
        readonly runNow: boolean;
      }) => Promise<ScientLiteratureWatchCreateResult | null>;
    }
  | {
      readonly kind: "edit";
      readonly settingsVersion: string;
      readonly initial: LiteratureWatchDefinition;
      readonly onSave: (
        ifMatch: string,
        patch: LiteratureWatchSettingsPatch,
      ) => Promise<ScientLiteratureWatchChangeResult | null>;
    };

export function LiteratureWatchDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly mode: DialogMode;
  readonly returnFocus?: RefObject<HTMLButtonElement | null>;
  readonly onOpenInChat?: (definition: LiteratureWatchDefinition, runNow: boolean) => boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const initial = props.mode.kind === "edit" ? props.mode.initial : null;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [request, setRequest] = useState(initial?.request ?? "");
  const [details, setDetails] = useState(initial?.details ?? "");
  const [everyDays, setEveryDays] = useState(initial?.everyDays ?? 7);
  const [queries, setQueries] = useState<LiteratureWatchQueries>(initial?.queries ?? {});
  const [runNow, setRunNow] = useState(true);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const queryRevision = useRef(0);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probes, setProbes] = useState<ReadonlyArray<LiteratureWatchServiceProbe> | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);

  const cleanedQueries: LiteratureWatchQueries = Object.fromEntries(
    LITERATURE_WATCH_SERVICES.flatMap((service) => {
      const value = queries[service]?.trim();
      return value ? [[service, value]] : [];
    }),
  );
  const hasQuery = LITERATURE_WATCH_SERVICES.some((service) => Boolean(cleanedQueries[service]));
  const clampedDays = Math.max(1, Math.min(31, Math.round(everyDays) || 7));
  const nextDefinition: LiteratureWatchDefinition = {
    title: title.trim(),
    request: request.trim(),
    ...(details.trim() ? { details: details.trim() } : {}),
    queries: cleanedQueries,
    everyDays: clampedDays,
  };
  const searchChanged = initial !== null && !sameLiteratureWatchSearch(initial, nextDefinition);
  const changed =
    initial === null
      ? Boolean(title.trim() || request.trim() || details.trim() || hasQuery)
      : searchChanged ||
        initial.title !== nextDefinition.title ||
        (initial.details ?? "") !== (nextDefinition.details ?? "") ||
        initial.everyDays !== nextDefinition.everyDays;

  const canSubmit =
    Boolean(nextDefinition.title) &&
    Boolean(nextDefinition.request) &&
    hasQuery &&
    !pending &&
    !conflict &&
    (props.mode.kind === "create" || changed);

  const runProbe = async () => {
    if (!hasQuery || probing) return;
    const revision = queryRevision.current;
    setProbing(true);
    setProbeError(null);
    await andFinally(
      async () => {
        try {
          const result = await probeLiteratureWatch(props.environmentId, {
            root: props.root,
            queries: cleanedQueries,
            days: 30,
          });
          if (revision === queryRevision.current) setProbes(result.services);
        } catch (cause) {
          if (revision !== queryRevision.current) return;
          setProbeError(scientSourcesErrorMessage(cause, import.meta.env.DEV));
          setProbes(null);
        }
      },
      () => setProbing(false),
    );
  };

  const submit = async () => {
    if (!canSubmit) return;
    setPending(true);
    if (props.mode.kind === "create") {
      const created = await props.mode.onCreate({ definition: nextDefinition, runNow });
      setPending(false);
      if (created) props.onClose();
      return;
    }
    const patch: LiteratureWatchSettingsPatch = {
      ...(nextDefinition.title !== initial!.title ? { title: nextDefinition.title } : {}),
      ...(nextDefinition.request !== initial!.request ? { request: nextDefinition.request } : {}),
      ...((nextDefinition.details ?? null) !== (initial!.details ?? null)
        ? { details: nextDefinition.details ?? null }
        : {}),
      ...(nextDefinition.everyDays !== initial!.everyDays
        ? { everyDays: nextDefinition.everyDays }
        : {}),
      ...(LITERATURE_WATCH_SERVICES.some(
        (service) => nextDefinition.queries[service] !== initial!.queries[service],
      )
        ? { queries: nextDefinition.queries }
        : {}),
    };
    const result = await props.mode.onSave(props.mode.settingsVersion, patch);
    setPending(false);
    if (result?.settingsConflict) setConflict(true);
    else if (result) props.onClose();
  };

  return (
    <Dialog
      open
      disablePointerDismissal={changed}
      onOpenChange={(open) => !open && !pending && props.onClose()}
    >
      <DialogPopup
        className="max-w-2xl"
        initialFocus={titleInput}
        {...(props.returnFocus ? { finalFocus: props.returnFocus } : {})}
        showCloseButton={false}
      >
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <DialogTitle>
                {props.mode.kind === "create" ? <T>New literature watch</T> : <T>Watch settings</T>}
              </DialogTitle>
              <DialogDescription>
                {props.mode.kind === "create" ? (
                  <T>
                    Configure a recurring literature search manually, or ask the agent to draft and
                    test the database queries in chat.
                  </T>
                ) : (
                  gt`Applies to new runs of ${{ title: initial!.title }}.`
                )}
              </DialogDescription>
            </div>
            {props.onOpenInChat ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (props.onOpenInChat?.(nextDefinition, runNow)) props.onClose();
                }}
              >
                <MessageSquarePlus />
                {props.mode.kind === "create" ? <T>Set up in chat</T> : <T>Refine in chat</T>}
              </Button>
            ) : null}
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <Field>
              <FieldLabel>
                <T>Title</T>
              </FieldLabel>
              <Input
                ref={titleInput}
                required
                maxLength={200}
                disabled={pending}
                placeholder={gt`e.g. Hippocampal replay & memory consolidation`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>

            <Field>
              <FieldLabel>
                <T>What to look for</T>
              </FieldLabel>
              <Textarea
                rows={3}
                required
                maxLength={4_000}
                disabled={pending}
                placeholder={gt`Describe the topic, key methods, and what to exclude…`}
                value={request}
                onChange={(event) => setRequest(event.target.value)}
              />
            </Field>

            <Field>
              <FieldLabel>
                <T>What to extract per paper (optional)</T>
              </FieldLabel>
              <Textarea
                rows={2}
                maxLength={2_000}
                disabled={pending}
                placeholder={gt`e.g. Species, recording method, sample size, code/data availability.`}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
              />
            </Field>

            <Field>
              <FieldLabel>
                <T>Schedule</T>
              </FieldLabel>
              <div className="flex flex-wrap items-center gap-1.5">
                {cadencePresets(gt).map((preset) => (
                  <Button
                    key={preset.days}
                    type="button"
                    size="xs"
                    aria-pressed={clampedDays === preset.days}
                    variant={clampedDays === preset.days ? "default" : "outline"}
                    disabled={pending}
                    onClick={() => setEveryDays(preset.days)}
                  >
                    {preset.label}
                  </Button>
                ))}
                <div className="ms-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>
                    <T>Every</T>
                  </span>
                  <Input
                    type="number"
                    size="compact"
                    min={1}
                    max={31}
                    className="w-16 text-center"
                    disabled={pending}
                    aria-label={gt`Days between runs`}
                    value={everyDays}
                    onChange={(event) => setEveryDays(Number(event.target.value))}
                  />
                  <span>
                    <T>days</T>
                  </span>
                </div>
              </div>
              <FieldDescription>
                <T>
                  Runs automatically while Scient is open; missed days catch up on the next run.
                </T>
              </FieldDescription>
            </Field>

            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-medium">
                    <T>Database queries</T>
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    <T>Fill at least one database. Leave any database blank to skip it.</T>
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!hasQuery || probing || pending}
                  onClick={() => void runProbe()}
                >
                  {probing ? <LoaderCircle className="animate-spin" /> : <FlaskConical />}
                  <T>Test queries (30 days)</T>
                </Button>
              </div>

              {LITERATURE_WATCH_SERVICES.map((service) => {
                const meta = serviceMeta(service, gt);
                const probe = probes?.find((entry) => entry.service === service);
                return (
                  <div key={service} className="space-y-1.5">
                    <Field>
                      <FieldLabel>{meta.name}</FieldLabel>
                      <Textarea
                        rows={2}
                        maxLength={4_000}
                        disabled={pending}
                        placeholder={meta.placeholder}
                        value={queries[service] ?? ""}
                        onChange={(event) => {
                          queryRevision.current += 1;
                          setProbeError(null);
                          setQueries({ ...queries, [service]: event.target.value });
                          setProbes(null);
                        }}
                      />
                      <FieldDescription>{meta.hint}</FieldDescription>
                    </Field>
                    {probe ? (
                      <div
                        className={
                          probe.status === "error"
                            ? "rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                            : "rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
                        }
                      >
                        <div className="flex items-center gap-1.5 font-medium">
                          {probe.status === "error" ? (
                            <AlertCircle className="size-3.5 shrink-0" />
                          ) : (
                            <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          )}
                          {probe.status === "error" ? (
                            <span>{probe.error ?? gt`Query failed`}</span>
                          ) : (
                            <span className="tabular-nums">
                              {gt`${{ count: probe.count ?? 0 }} papers in the last 30 days (${{ from: probe.from }} – ${{ to: probe.to }})`}
                            </span>
                          )}
                        </div>
                        {probe.sampleTitles.length > 0 ? (
                          <ul className="mt-1.5 list-disc space-y-0.5 ps-4 text-muted-foreground">
                            {probe.sampleTitles.map((sample) => (
                              <li key={sample} className="line-clamp-1">
                                {sample}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {probeError ? (
                <p role="alert" className="text-xs text-destructive">
                  {probeError}
                </p>
              ) : null}
            </div>

            {props.mode.kind === "create" ? (
              <label className="flex items-center gap-2 pt-1 text-sm">
                <Checkbox
                  checked={runNow}
                  disabled={pending}
                  onCheckedChange={(checked) => setRunNow(checked === true)}
                />
                <span>
                  <T>Run the first 30-day briefing right away</T>
                </span>
              </label>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <div className="flex w-full flex-col gap-2.5">
            {conflict ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                <T>
                  This watch changed elsewhere. Copy your edits, then reopen settings to see the
                  latest version.
                </T>
              </p>
            ) : !hasQuery && (title.trim() || request.trim()) ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Add at least one database query, or click “Set up in chat” to have the agent write
                  them.
                </T>
              </p>
            ) : searchChanged ? (
              <p className="text-xs text-muted-foreground">
                <T>The next run rechecks about 30 days using the saved database queries.</T>
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" size="sm" disabled={pending} onClick={props.onClose}>
                <T>Cancel</T>
              </Button>
              <Button size="sm" disabled={!canSubmit} onClick={() => void submit()}>
                {pending
                  ? gt`Saving…`
                  : props.mode.kind === "create"
                    ? runNow
                      ? gt`Create & run`
                      : gt`Create watch`
                    : gt`Save settings`}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function LiteratureWatchInstructionsUsed({
  instructions,
  queries,
}: {
  readonly instructions: LiteratureWatchInstructions;
  readonly queries?: LiteratureWatchQueries;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        className="group"
        render={<Button size="sm" variant="ghost" focus="edge" />}
      >
        <ChevronDown className="group-aria-expanded:rotate-180" />
        <T>Scope & queries used</T>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <dl className="max-w-prose space-y-3 pt-2 text-sm">
          <div>
            <dt className="font-medium">
              <T>What to look for</T>
            </dt>
            <dd className="text-muted-foreground whitespace-pre-wrap wrap-break-word">
              {instructions.request}
            </dd>
          </div>
          {instructions.details ? (
            <div>
              <dt className="font-medium">
                <T>What to include in the briefing</T>
              </dt>
              <dd className="text-muted-foreground whitespace-pre-wrap wrap-break-word">
                {instructions.details}
              </dd>
            </div>
          ) : null}
          {queries && LITERATURE_WATCH_SERVICES.some((s) => Boolean(queries[s])) ? (
            <div>
              <dt className="font-medium">
                <T>Database queries</T>
              </dt>
              <dd className="mt-1 space-y-1.5 text-xs text-muted-foreground">
                {LITERATURE_WATCH_SERVICES.map((service) =>
                  queries[service] ? (
                    <div key={service} className="rounded bg-muted/50 px-2.5 py-1.5 font-mono">
                      <span className="font-sans font-medium text-foreground">
                        {SERVICE_NAMES[service]}:{" "}
                      </span>
                      {queries[service]}
                    </div>
                  ) : null,
                )}
              </dd>
            </div>
          ) : null}
        </dl>
      </CollapsiblePanel>
    </Collapsible>
  );
}

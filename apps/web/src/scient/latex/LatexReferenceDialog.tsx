import { T, useGT, useMessages, plural, part } from "gt-react";
import { Button } from "~/components/ui/button";
import { LatexSelect } from "./LatexSelect";
import { processVisualDocument, processVisualDocumentAsync } from "./visualProcessing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
} from "~/components/ui/dialog";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { projectEnvironment } from "~/state/projects";
import {
  withoutComments,
  bibliographyChoices,
  bibliographyPaths,
  documentReferenceChoices,
  EQUATION_REFERENCE_TITLE,
  inlineBibliographyChoices,
  type LatexReferenceChoice,
} from "./latexAuthoringModel";
import {
  LIBRARY_BIBLIOGRAPHY_HINT,
  libraryLatexCitationChoices,
} from "../sources/libraryCitations";
import { useLibraryCitations } from "../sources/useLibraryCitations";
import { useFocusOnOpen } from "../writing/menuCommand";

export const LatexReferenceDialog = memo(
  function LatexReferenceDialog(props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    source: string;
    mode?: "reference" | "citation";
    setupSource?: string;
    onCancel?: (outside: boolean) => void;
    environmentId?: EnvironmentId | undefined;
    cwd?: string | undefined;
    relativePath?: string | undefined;
    onInsert: (command: string, key: string) => void;
  }) {
    const gt = useGT();
    const messages = useMessages();
    const [query, setQuery] = useState("");
    const mode = props.mode ?? "reference";
    const [selected, setSelected] = useState<string[]>([]);
    const [form, setForm] = useState("automatic");
    const previouslyOpen = useRef(props.open);
    const finished = useRef(false);
    // In the task that closes the dialog, so the next keys reach the editor; a press
    // elsewhere leaves focus with what was pressed.
    const finishNow = (outside: boolean, insertion?: { command: string; key: string }) => {
      if (finished.current) return;
      finished.current = true;
      if (insertion) props.onInsert(insertion.command, insertion.key);
      else props.onCancel?.(outside);
    };
    const finish = useEffectEvent(() => finishNow(false));
    // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes a close the editor made itself, and rearms when the dialog opens
    useEffect(() => {
      const closing = previouslyOpen.current && !props.open;
      if (!previouslyOpen.current && props.open) finished.current = false;
      previouslyOpen.current = props.open;
      if (closing) finish();
    }, [props.open]);
    const setup = withoutComments(props.setupSource ?? props.source);
    const biblatex = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bbiblatex\b/u.test(
      setup,
    );
    const natbib = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bnatbib\b/u.test(
      setup,
    );
    const citationCommand =
      form === "text"
        ? biblatex
          ? "textcite"
          : "citet"
        : form === "parenthetical"
          ? biblatex
            ? "parencite"
            : "citep"
          : "cite";
    const [references, setReferences] = useState<LatexReferenceChoice[]>([]);
    const [pending, setPending] = useState(false);
    const [unavailable, setUnavailable] = useState<string[]>([]);
    const [key, setKey] = useState("");
    // In the opening command's task, so the next keys type into the search.
    const [, inputRef] = useFocusOnOpen<HTMLInputElement>(props.open);
    const readFile = useAtomQueryRunner(projectEnvironment.readFile, {
      reportFailure: false,
      refresh: true,
    });
    const paths = bibliographyPaths(props.setupSource ?? props.source, props.relativePath ?? "");
    const readsBibliographies =
      mode === "citation" && !!props.environmentId && !!props.cwd && paths.length > 0;
    // Opening, or a different bibliography, starts the dialog over.
    const loadInputs = [props.open, props.environmentId, props.cwd, paths, readFile, mode] as const;
    const [previousLoadInputs, setPreviousLoadInputs] = useState<readonly unknown[] | null>(null);
    if (
      previousLoadInputs === null ||
      loadInputs.some((value, index) => value !== previousLoadInputs[index])
    ) {
      setPreviousLoadInputs(loadInputs);
      if (props.open) {
        setQuery("");
        setSelected([]);
        setForm("automatic");
        setKey("");
        setReferences([]);
        setUnavailable([]);
        setPending(readsBibliographies);
      }
    }
    // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads bibliography files over the environment connection while the dialog is open, aborted on close or unmount
    useEffect(() => {
      if (!props.open) return;
      let cancelled = false;
      const controller = new AbortController();
      if (mode !== "citation" || !props.environmentId || !props.cwd || !paths.length) return;
      const environmentId = props.environmentId,
        cwd = props.cwd;
      void (async () => {
        const choices: LatexReferenceChoice[] = [],
          failures: string[] = [];
        // Sequential reads keep a project with many bibliography files bounded.
        for (const path of paths) {
          if (cancelled) return;
          try {
            const result = await readFile({ environmentId, input: { cwd, relativePath: path } });
            if (result._tag === "Success" && !result.value.truncated) {
              if (result.value.contents.length < 12_000 || typeof Worker === "undefined")
                choices.push(...bibliographyChoices(result.value.contents, path));
              else {
                const processed = await processVisualDocumentAsync(
                  { kind: "bibliography", source: result.value.contents, path },
                  controller.signal,
                );
                if (processed?.kind === "bibliography") choices.push(...processed.choices);
                else if (!cancelled) failures.push(path);
              }
            } else failures.push(path);
          } catch {
            failures.push(path);
          }
        }
        if (!cancelled) {
          setReferences(choices);
          setUnavailable(failures);
          setPending(false);
        }
      })();
      return () => {
        cancelled = true;
        controller.abort();
      };
    }, [props.open, props.environmentId, props.cwd, paths, readFile, mode]);
    const [documentObjects, setDocumentObjects] = useState<LatexReferenceChoice[]>([]);
    const [objectsPending, setObjectsPending] = useState(false);
    const objectsInWorker = props.source.length >= 12_000 && typeof Worker !== "undefined";
    // A short document is read here; a long one waits for the worker below.
    const objectInputs = [props.open, props.source, mode] as const;
    const [previousObjectInputs, setPreviousObjectInputs] = useState<readonly unknown[] | null>(
      null,
    );
    if (
      previousObjectInputs === null ||
      objectInputs.some((value, index) => value !== previousObjectInputs[index])
    ) {
      setPreviousObjectInputs(objectInputs);
      if (props.open && mode === "reference") {
        setDocumentObjects(objectsInWorker ? [] : documentReferenceChoices(props.source, messages));
        setObjectsPending(objectsInWorker);
      }
    }
    // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- processes the document through the references worker, reporting choices back until cancelled
    useEffect(() => {
      if (!props.open || mode !== "reference" || !objectsInWorker) return;
      return processVisualDocument({ kind: "references", source: props.source }, (result) => {
        setDocumentObjects(result?.kind === "references" ? result.choices : []);
        setObjectsPending(false);
      });
    }, [props.open, props.source, mode, objectsInWorker]);
    const inlineSources = props.open
      ? mergedInlineBibliographyChoices(props.source, props.setupSource)
      : [];
    const library = useLibraryCitations({
      environmentId: mode === "citation" && props.cwd ? (props.environmentId ?? null) : null,
      root: props.cwd ?? "",
      refresh: String(props.open),
    });
    const fileChoices = [...inlineSources, ...references];
    const libraryChoices = libraryLatexCitationChoices(
      library ?? [],
      new Set(fileChoices.map((entry) => entry.key)),
      messages,
    );
    const candidates =
      mode === "reference"
        ? documentObjects.map((choice) =>
            choice.command === "eqref"
              ? { ...choice, title: messages(EQUATION_REFERENCE_TITLE) }
              : choice,
          )
        : [...fileChoices, ...libraryChoices];
    // The managed references.bib sits at the project root.
    const librarySelectedWithoutBibliography =
      mode === "citation" &&
      !paths.includes("references.bib") &&
      selected.some((key) => libraryChoices.some((entry) => entry.key === key));
    const occurrences = new Map<string, number>();
    const choices = candidates
      .map((entry) => {
        const identity = JSON.stringify([entry.command, entry.key, entry.detail, entry.title]);
        const occurrence = occurrences.get(identity) ?? 0;
        occurrences.set(identity, occurrence + 1);
        return { entry, identity: JSON.stringify([identity, occurrence]) };
      })
      .filter(({ entry }) =>
        `${entry.title} ${entry.key} ${entry.detail}`.toLowerCase().includes(query.toLowerCase()),
      );
    const insert = (command: string, key: string) => {
      finishNow(false, { command, key });
      props.onOpenChange(false);
    };
    const validKeys = (value: string) =>
      value.split(",").every((item) => Boolean(item.trim()) && !/[{}\\%\s]/u.test(item.trim()));
    const selectedChoice = candidates.find((entry) => entry.key === selected[0]);
    const command =
      mode === "citation"
        ? citationCommand
        : form === "page"
          ? "pageref"
          : form === "number"
            ? "ref"
            : (selectedChoice?.command ?? "ref");
    const keys = selected.join(",");
    return (
      <Dialog
        modal={false}
        open={props.open}
        onOpenChange={(open, details) => {
          if (!open)
            finishNow(details.reason === "outside-press" || details.reason === "focus-out");
          props.onOpenChange(open);
        }}
      >
        <DialogPopup
          showBackdrop={false}
          className="w-[min(560px,calc(100vw-32px))]"
          padding="none"
          gap="none"
          initialFocus={false}
          finalFocus={false}
          data-dock-command-scope="latex"
        >
          <DialogHeader>
            <DialogTitle>
              {mode === "citation" ? gt`Insert citation` : gt`Insert cross-reference`}
            </DialogTitle>
            <DialogDescription>
              {mode === "citation"
                ? gt`Choose one or more sources from your bibliography.`
                : gt`Choose a labelled heading, equation, figure, table, or statement.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="scient-writing-dialog">
              <input
                ref={inputRef}
                className="scient-writing-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={
                  mode === "citation"
                    ? gt`Search title, author, year, or key…`
                    : gt`Find a section, equation, figure, or table…`
                }
                aria-label={gt`Search references`}
              />
              <div className="scient-writing-choices">
                {choices.map(({ entry, identity }) => (
                  <button
                    type="button"
                    key={identity}
                    aria-pressed={selected.includes(entry.key)}
                    onClick={() =>
                      setSelected((current) =>
                        mode === "reference"
                          ? [entry.key]
                          : current.includes(entry.key)
                            ? current.filter((key) => key !== entry.key)
                            : [...current, entry.key],
                      )
                    }
                  >
                    <span>
                      <strong>
                        {/* The worker reads long documents in English; its equations are named here. */}
                        {entry.command === "eqref" ? gt`Equation` : entry.title}
                      </strong>
                      <small>{entry.detail}</small>
                    </span>
                  </button>
                ))}
                {choices.length === 0 ? (
                  <p>
                    {objectsPending && mode === "reference"
                      ? gt`Reading document references…`
                      : pending && mode === "citation"
                        ? gt`Reading project bibliography…`
                        : mode === "citation"
                          ? gt`No matching bibliography entries. Link a .bib file in LaTeX, or enter a citation key below.`
                          : gt`No matching labelled objects in this file. Add a reference label to an object, or enter a key below.`}
                  </p>
                ) : null}
              </div>
              {unavailable.length && mode === "citation" ? (
                <p role="status">
                  {gt`Could not read: ${{ paths: unavailable.join(", ") }}. You can still insert a key.`}
                </p>
              ) : null}
              <label className="scient-writing-field">
                {mode === "citation"
                  ? gt`Citation form`
                  : gt({ context: "reference display" })`Display`}
                <LatexSelect
                  value={form}
                  onValueChange={(value) => setForm(value)}
                  aria-label={mode === "citation" ? gt`Citation form` : gt`Reference display`}
                  options={[
                    { value: "automatic", label: gt`Document default` },
                    ...(mode === "citation"
                      ? biblatex || natbib
                        ? [
                            { value: "parenthetical", label: gt`Parenthetical` },
                            { value: "text", label: gt`In the sentence` },
                          ]
                        : []
                      : [
                          {
                            value: "number",
                            label: gt({ context: "reference display" })`Number`,
                          },
                          { value: "page", label: gt`Page number` },
                        ]),
                  ]}
                />
              </label>
              {selected.length > 0 && (
                <div className="grid gap-2">
                  <p>
                    {mode === "citation"
                      ? gt`${plural({ count: selected.length }, { one: part`${{ count: selected.length }} source selected`, other: part`${{ count: selected.length }} sources selected` })}`
                      : selectedChoice?.command === "eqref"
                        ? gt`Equation`
                        : selectedChoice?.title}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {mode === "citation"
                      ? gt`Citation keys: ${{ keys }}. Appearance follows the document; final numbers appear after compilation.`
                      : gt`Reference label: ${{ keys }}. Appearance follows the document; final numbers appear after compilation.`}
                  </p>
                  {librarySelectedWithoutBibliography ? (
                    <p className="text-sm text-muted-foreground">
                      {messages(LIBRARY_BIBLIOGRAPHY_HINT)}
                    </p>
                  ) : null}
                  <Button disabled={!validKeys(keys)} onClick={() => insert(command, keys)}>
                    {mode === "citation" ? gt`Insert citation` : gt`Insert reference`}
                  </Button>
                </div>
              )}
              <form
                className="scient-writing-reference-key"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (validKeys(key) && (mode === "citation" || !key.includes(",")))
                    insert(
                      mode === "reference" && form === "automatic"
                        ? (candidates.find((entry) => entry.key === key.trim())?.command ?? "ref")
                        : command,
                      key
                        .split(",")
                        .map((item) => item.trim())
                        .join(","),
                    );
                }}
              >
                <label>
                  {mode === "citation" ? gt`Known keys (comma-separated)` : gt`Known label`}
                  <input
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    placeholder={mode === "citation" ? "author2026" : "fig:result"}
                  />
                </label>
                <Button
                  type="submit"
                  disabled={!validKeys(key) || (mode === "reference" && key.includes(","))}
                >
                  <T context="insert action">Insert</T>
                </Button>
              </form>
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    );
  },
  (before, after) => !before.open && !after.open,
);

function mergedInlineBibliographyChoices(source: string, setupSource: string | undefined) {
  const choices = inlineBibliographyChoices(source);
  if (setupSource && setupSource !== source) {
    for (const entry of inlineBibliographyChoices(setupSource))
      if (!choices.some((choice) => choice.key === entry.key)) choices.push(entry);
  }
  return choices;
}

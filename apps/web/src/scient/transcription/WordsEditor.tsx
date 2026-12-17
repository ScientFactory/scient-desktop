import type { TranscriptionWord } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

export function WordsScopes({
  yours,
  project,
  recording,
  initialScope = "yours",
}: {
  readonly yours: ReactNode;
  readonly project?: ReactNode;
  readonly recording?: ReactNode;
  readonly initialScope?: "yours" | "project" | "recording";
}) {
  const gt = useGT();
  const [selection, setSelection] = useState<string>(initialScope);
  const scopes = [
    { id: "yours", label: gt`Yours`, content: yours },
    { id: "project", label: gt`Project`, content: project },
    { id: "recording", label: gt`Recording`, content: recording },
  ].filter(({ content }) => content != null);
  const active = scopes.find(({ id }) => id === selection) ?? scopes[0];
  return (
    <>
      {scopes.length > 1 && (
        <ToggleGroup
          aria-label={gt`Words scope`}
          variant="segmented"
          value={active ? [active.id] : []}
          onValueChange={([next]) => {
            if (next) setSelection(next);
          }}
        >
          {scopes.map(({ id, label }) => (
            <Toggle key={id} value={id}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
      )}
      {active && <Fragment key={active.id}>{active.content}</Fragment>}
    </>
  );
}

const normalizeTerm = (value: string) => value.replace(/\s+/g, " ").trim().normalize("NFC");
const keyOf = (term: string, language: string) =>
  JSON.stringify([language.toLowerCase(), normalizeTerm(term).toLowerCase()]);

export function WordsEditor(props: {
  /** Shown before the add field, on the same line. */
  readonly leading?: ReactNode;
  readonly label: string;
  readonly words: readonly TranscriptionWord[];
  readonly disabled?: boolean;
  readonly onSave: (word: TranscriptionWord) => void;
  readonly onRemove: (word: TranscriptionWord) => void;
}) {
  const gt = useGT();
  const { words, label, disabled = false, onSave, onRemove } = props;
  const [termDraft, setTermDraft] = useState("");
  const termInputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // Adding keeps typing in the word field. The list is disabled while a save runs, which drops
  // focus, so focus returns at the first commit where the field is enabled again, unless the
  // person has moved on to another control meanwhile.
  const refocusTerm = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns DOM focus to the word field once a save re-enables it
  useEffect(() => {
    if (!refocusTerm.current || disabled) return;
    refocusTerm.current = false;
    const focused = termInputRef.current?.ownerDocument.activeElement;
    if (
      focused == null ||
      focused === focused.ownerDocument.body ||
      focused === termInputRef.current ||
      focused === addButtonRef.current
    )
      termInputRef.current?.focus();
  });
  const [aliasDraft, setAliasDraft] = useState<{ key: string; value: string } | null>(null);
  const term = normalizeTerm(termDraft);
  const canAddTerm =
    !disabled &&
    term.length > 0 &&
    [...term].length <= 80 &&
    !words.some((word) => keyOf(word.term, word.language) === keyOf(term, "und"));
  const addTerm = () => {
    if (!canAddTerm) return;
    onSave({ term, language: "und", source: "user" });
    setTermDraft("");
    refocusTerm.current = true;
  };
  const addAlias = (word: TranscriptionWord) => {
    if (!aliasDraft || disabled) return;
    const alias = normalizeTerm(aliasDraft.value);
    if (
      !alias ||
      [...alias].length > 80 ||
      [word.term, word.preferred, ...(word.variants ?? [])].some(
        (value) => value && keyOf(value, word.language) === keyOf(alias, word.language),
      )
    )
      return;
    onSave({ ...word, variants: [...(word.variants ?? []), alias] });
    setAliasDraft(null);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {props.leading}
        <Input
          ref={termInputRef}
          size="sm"
          className="min-w-48 flex-1"
          dir="auto"
          value={termDraft}
          maxLength={160}
          disabled={disabled}
          placeholder={gt`Add a word or phrase`}
          aria-label={gt`Add a word or phrase to the ${{ label }}`}
          onChange={(event) => setTermDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key !== "Enter") return;
            event.preventDefault();
            addTerm();
          }}
        />
        <Button
          ref={addButtonRef}
          type="button"
          size="sm"
          variant="outline"
          disabled={!canAddTerm}
          onClick={addTerm}
        >
          <PlusIcon />
          <T>Add</T>
        </Button>
      </div>
      {words.length > 0 ? (
        <ul
          aria-label={`${label} entries`}
          // Each word is as wide as it needs; a long list wraps and scrolls inside its card.
          className="mt-2.5 flex max-h-60 flex-wrap content-start gap-1.5 overflow-y-auto"
        >
          {words.map((word) => {
            const { term, preferred, language, variants = [] } = word;
            const key = keyOf(term, language);
            return (
              <li
                key={key}
                dir="auto"
                className="flex items-center gap-1 rounded-md border border-border/60 bg-muted/30 py-0.5 ps-2 pe-0.5 text-xs"
              >
                <span className="font-medium">{preferred ?? term}</span>
                {language !== "und" && (
                  <span className="text-muted-foreground" lang={language}>
                    {language}
                  </span>
                )}
                {variants.length > 0 ? (
                  <span className="text-muted-foreground">
                    <span data-layout-arrow="">←</span>{" "}
                    {variants.map((alias, index) => (
                      <Fragment key={alias}>
                        {index > 0 ? ", " : null}
                        <bdi>{alias}</bdi>
                      </Fragment>
                    ))}
                  </span>
                ) : null}
                {aliasDraft?.key === key ? (
                  <Input
                    autoFocus
                    dir="auto"
                    value={aliasDraft.value}
                    maxLength={160}
                    aria-label={gt`Alias for ${{ term }}`}
                    placeholder={gt`Misspelling`}
                    className="ms-auto w-32"
                    onChange={(event) => setAliasDraft({ key, value: event.target.value })}
                    onBlur={() => setAliasDraft(null)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        event.currentTarget.closest<HTMLElement>("[data-app-modal]")?.focus();
                        setAliasDraft(null);
                      }
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      addAlias(word);
                    }}
                  />
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    className="ms-auto"
                    disabled={disabled}
                    aria-label={gt`Add an alias for ${{ term }}`}
                    onClick={() => setAliasDraft({ key, value: "" })}
                  >
                    <T>Alias</T>
                  </Button>
                )}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={disabled}
                  aria-label={
                    language === "und"
                      ? gt`Remove ${{ term }}`
                      : gt`Remove ${{ term }} (${{ language }})`
                  }
                  onClick={() => onRemove(word)}
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

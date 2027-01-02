import { T, useGT, plural, part } from "gt-react";
import { Button } from "~/components/ui/button";
import { LatexSelect } from "./LatexSelect";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
} from "~/components/ui/dialog";
import { useFocusOnOpen } from "../writing/menuCommand";

export function ReferencePicker(props: {
  open: boolean;
  mode: "citation" | "reference";
  unresolved: readonly string[] | undefined;
  onOpenChange: (open: boolean, outside: boolean) => void;
  query: string;
  setQuery: (text: string) => void;
  form: string;
  setForm: (form: string) => void;
  typed: string;
  setKey: (key: string) => void;
  keys: string;
  count: number;
  selectedTitle: string | undefined;
  hint: string | undefined;
  invalid: boolean;
  pending: boolean;
  objectsPending: boolean;
  unavailable: readonly string[];
  supportsForms: boolean;
  choices: readonly {
    id: string;
    title: string;
    detail: string;
    duplicate: boolean;
    selected: boolean;
    pick: () => void;
  }[];
  copy: (() => void) | undefined;
  visit: (() => void) | undefined;
  insert: () => void;
  disabled: boolean;
  invalidKey: boolean;
  submit: () => void;
}) {
  const gt = useGT();
  const {
    count,
    mode,
    query,
    setQuery,
    form,
    setForm,
    typed: key,
    setKey,
    keys,
    invalid,
    pending,
    objectsPending,
    unavailable,
    choices,
  } = props;
  const [, inputRef] = useFocusOnOpen<HTMLInputElement>(props.open);

  return (
    <Dialog
      modal={false}
      open={props.open}
      onOpenChange={(open, details) => {
        props.onOpenChange(
          open,
          details.reason === "outside-press" || details.reason === "focus-out",
        );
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
            {mode === "reference" && !!props.unresolved?.length && (
              <p role="status">
                <T>Missing or ambiguous targets</T> {props.unresolved.join(", ")}
              </p>
            )}
            <div className="scient-writing-choices">
              {choices.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  disabled={entry.duplicate}
                  aria-pressed={entry.selected}
                  onClick={entry.pick}
                >
                  <span>
                    <strong>{entry.title}</strong>
                    <small>
                      {entry.detail} {entry.duplicate && <T>Duplicate key</T>}
                    </small>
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
                    ? props.supportsForms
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
            {count > 0 && (
              <div className="grid gap-2">
                <p>
                  {mode === "citation"
                    ? gt`${plural({ count: count }, { one: part`${{ count: count }} source selected`, other: part`${{ count: count }} sources selected` })}`
                    : props.selectedTitle}
                </p>
                <p className="text-sm text-muted-foreground">
                  {mode === "citation"
                    ? gt`Citation keys: ${{ keys }}. Appearance follows the document; final numbers appear after compilation.`
                    : gt`Reference label: ${{ keys }}. Appearance follows the document; final numbers appear after compilation.`}
                </p>
                {props.hint ? <p className="text-sm text-muted-foreground">{props.hint}</p> : null}
                {invalid && (
                  <p role="alert">
                    <T>References changed. Select the entries again.</T>
                  </p>
                )}
                {props.copy && (
                  <Button disabled={props.disabled} onClick={props.copy}>
                    <T>Copy author, year and title to manual bibliography</T>
                  </Button>
                )}

                {props.visit && (
                  <Button disabled={props.disabled} onClick={props.visit}>
                    <T>Go to target</T>
                  </Button>
                )}

                <Button disabled={props.disabled} onClick={props.insert}>
                  {mode === "citation" ? gt`Insert citation` : gt`Insert reference`}
                </Button>
              </div>
            )}
            <form
              className="scient-writing-reference-key"
              onSubmit={(event) => {
                event.preventDefault();
                props.submit();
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
              {key && props.invalidKey && !pending && !objectsPending && (
                <span role="status">
                  <T>Check for missing or duplicate keys.</T>
                </span>
              )}
              <Button
                type="submit"
                disabled={props.invalidKey || (mode === "reference" && key.includes(","))}
              >
                <T context="insert action">Insert</T>
              </Button>
            </form>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

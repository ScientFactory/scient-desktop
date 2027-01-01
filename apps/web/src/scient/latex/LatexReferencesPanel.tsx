import { T, useGT } from "gt-react";
import type { Ref } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { LatexSelect } from "./LatexSelect";

export function ReferenceSearch(props: {
  onClose: () => void;
  input: Ref<HTMLInputElement>;
  query: string;
  setQuery: (text: string) => void;
  destinations: { value: string; label: string }[];
  destination: string;
  dirty: boolean;
  saving: boolean;
  chooseDestination: (value: string) => void;
  containerCount: number;
  containerIndex: number;
  chooseContainer: (value: number) => void;
  add: () => void;
  canAdd: boolean;
  linked: number;
  connected: boolean;
  disabled: boolean;
  onSetup: () => void;
}) {
  const gt = useGT();
  const { input, query, setQuery, dirty, saving, containerCount, containerIndex, add, linked } =
    props;
  return (
    <>
      <Input
        ref={input}
        aria-label={gt`Search bibliography entries`}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          props.onClose();
        }}
        placeholder={gt`Search title, author, year or key…`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />

      {props.destinations.length > 0 ? (
        <label>
          <T>Add to</T>
          <LatexSelect
            aria-label={gt`Bibliography destination`}

            value={props.destination}
            disabled={dirty || saving}
            onValueChange={props.chooseDestination}
            options={props.destinations}
          />
        </label>
      ) : null}

      {containerCount > 1 ? (
        <label>
          <T>Bibliography block</T>
          <LatexSelect
            aria-label={gt`Manual bibliography block`}
            value={Math.min(containerIndex, containerCount - 1)}
            disabled={dirty || saving}

            onValueChange={(value) => props.chooseContainer(Number(value))}
            options={Array.from({ length: containerCount }, (_, index) => ({
              value: String(index),
              label: gt`Bibliography ${{ number: index + 1 }}`,
            }))}
          />
        </label>
      ) : null}
      <div className="scient-latex-references-actions">
        <Button size="sm" disabled={!props.canAdd || dirty || saving} onClick={add}>
          <T>Add reference</T>
        </Button>
        {props.destinations.length === 0 && !linked ? (
          <Button size="sm" variant="outline" disabled={props.disabled} onClick={props.onSetup}>
            <T>Set up bibliography…</T>
          </Button>
        ) : null}
      </div>
      {linked > 24 ? (
        <p role="status">
          <T>The first 24 linked bibliography files are shown.</T>
        </p>
      ) : null}
      {linked && !props.connected ? (
        <p role="status">
          <T>Connect to the project to read its .bib files.</T>
        </p>
      ) : null}
    </>
  );
}
export function ReferenceList({
  entries,
  saving,
  loading,
  hasEntries,
  more,
}: {
  entries: { id: string; title: string; detail: string; selected: boolean; choose: () => void }[];
  saving: boolean;
  loading: boolean;
  hasEntries: boolean;
  more: boolean;
}) {
  const gt = useGT();
  return (
    <div
      className="scient-latex-references-list"
      role="group"
      aria-label={gt`Bibliography entries`}
    >
      {entries.map((entry) => (
        <button
          type="button"
          key={entry.id}
          aria-pressed={entry.selected}
          disabled={saving}
          onClick={entry.choose}
        >
          <strong>{entry.title}</strong>
          <small>{entry.detail}</small>
        </button>
      ))}
      {!entries.length ? (
        <p>
          {loading
            ? gt`Reading linked bibliography…`
            : hasEntries
              ? gt`No matching bibliography entries.`
              : gt`No bibliography entries yet.`}
        </p>
      ) : null}
      {more ? (
        <p>
          <T>Showing the first 200 matches. Refine your search to find an entry.</T>
        </p>
      ) : null}
    </div>
  );
}

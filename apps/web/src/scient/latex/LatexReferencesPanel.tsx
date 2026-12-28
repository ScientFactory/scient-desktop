import { moveFocus } from "../writing/menuCommand";
import { T, useGT, useMessages, Var } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";
import { useStableCallback } from "~/hooks/useStableCallback";
import { documentFailureReason } from "~/scient/markdownEditor/persistence/documentFailureReason";
import { onDocumentSaved } from "~/scient/markdownEditor/persistence/documentPublication";
import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { ScientMarkdownPersistenceNotice } from "~/scient/markdownEditor/ui/ScientMarkdownPersistenceNotice";
import { useMarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/useMarkdownPersistenceLease";
import { projectEnvironment } from "~/state/projects";
import { settleAfter } from "../sources/settleAfter";
import { bibliographyPaths } from "./latexAuthoringModel";
import { LatexSelect } from "./LatexSelect";
import {
  addBibliographyEntry,
  bibliographyEntrySource,
  bibliographyEntryTitle,
  bibliographyChangePublished,
  bibtexEntries,
  manualBibliography,
  mergeBibliographySourceEdit,
  normalizedBibliographyEntryText,
  replaceBibliographyEntry,
  validBibliographyKey,
  type BibliographyEntry,
} from "./latexBibliographyModel";

export interface BibliographyDocument {
  id: string;
  path: string;
  source: string;
  kind: "bibitem" | "bibtex";
  readOnly: boolean;
  /** Its text is still being read or saved. */
  pending?: boolean;
  /** It has changes that are not in the file yet. */
  unsaved?: boolean;
  error?: string | null;
  persistence?: MarkdownPersistenceLease | null;
  apply: (expected: string, next: string) => boolean | Promise<boolean>;
}
// Selection changes rerender the panel. A linked file publishes a new object on edits.
const parsedFiles = new WeakMap<BibliographyDocument, ReturnType<typeof bibtexEntries>>();
function linkedEntries(file: BibliographyDocument) {
  const cached = parsedFiles.get(file);
  if (cached) return cached;
  const parsed = bibtexEntries(file.source);
  parsedFiles.set(file, parsed);
  return parsed;
}

export interface BibliographyDetails {
  bibtex?: BibliographyEntry | undefined;
  key: string;
  title: string;
  path: string;
}
export interface ReferenceFileCallbacks {
  onSaved: () => void;
}

/** A linked bibliography shares the same revision-checked session as its other views. */
function BibliographyFile(props: {
  environmentId: EnvironmentId;
  cwd: string;
  path: string;
  update: (file: BibliographyDocument) => void;
  callbacks?: ReferenceFileCallbacks | undefined;
}) {
  const gt = useGT();
  const { environmentId, cwd, path } = props;
  const query = useProjectFileQuery(environmentId, cwd, path);
  const target = { environmentId, cwd, relativePath: path };
  const { lease, snapshot, admissionError, retryAdmission } = useMarkdownPersistenceLease({
    target,
    authoritativeSnapshot: query.authoritativeData,
  });
  const refresh = query.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the bibliography file over the environment connection when the refresh identity changes
  useEffect(() => refresh(), [refresh]);
  const changes = useAtomValue(
    projectEnvironment.fileChanges({ environmentId, input: { cwd, relativePath: path } }),
  );
  const change = Option.getOrNull(AsyncResult.value(changes));
  const seenChange = useRef(change);
  const sessionOpen = lease !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the file over the environment connection when the change watcher fires while no session owns it
  useEffect(() => {
    if (change === seenChange.current) return;
    seenChange.current = change;
    if (sessionOpen) return;
    refresh();
    retryAdmission();
  }, [change, sessionOpen, refresh, retryAdmission]);
  const pending = snapshot?.pending ?? false;
  const needsAttention =
    snapshot !== null && (snapshot.conflict !== null || snapshot.error !== null);
  const saveError = needsAttention
    ? gt`Could not save ${{ path }}. Resolve the save in References.`
    : null;
  const saved = useEffectEvent(() => {
    props.callbacks?.onSaved();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the lease document-saved notifications until the lease changes
  useEffect(() => (lease === null ? undefined : onDocumentSaved(lease, () => saved())), [lease]);
  const apply = useStableCallback(async (expected: string, next: string) => {
    if (lease === null) return false;
    const current = lease.getSnapshot();
    if (current.editingBlocked || current.conflict !== null) return false;
    const merged = mergeBibliographySourceEdit(expected, next, current.draftSource, "bibtex");
    if (merged === null) return false;
    if (
      current.draftSource !== merged.source &&
      !lease.applyEdit({ basedOnVersion: current.editVersion, patches: merged.edit.patches })
        .accepted
    )
      return false;
    return (
      (await lease.flushNow()) &&
      bibliographyChangePublished(expected, next, lease.getSnapshot().baselineSource, "bibtex")
    );
  });
  const disk = query.authoritativeData;
  const error =
    saveError ??
    (admissionError !== null
      ? (documentFailureReason(admissionError) ??
        (admissionError instanceof Error
          ? admissionError.message
          : gt`Could not open ${{ path }}.`))
      : query.error) ??
    (disk?.truncated ? gt`This file is too large to edit here.` : null);
  const source = snapshot?.draftSource ?? disk?.contents ?? "";
  const readOnly = lease === null || snapshot?.editingBlocked === true;
  const update = props.update;
  const loading = query.isPending || pending || (lease === null && disk === null && error === null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this bibliography file state into the panel file registry when it changes
  useEffect(() => {
    update({
      id: `bib:${path}`,
      path,
      source,
      kind: "bibtex",
      readOnly,
      pending: loading,
      unsaved: pending,
      error,
      persistence: lease,
      apply,
    });
  }, [update, path, source, readOnly, loading, pending, error, lease, apply]);
  return null;
}

const mainFields = ["title", "author", "year"];
const extraFields = [
  "journal",
  "booktitle",
  "publisher",
  "volume",
  "number",
  "pages",
  "doi",
  "url",
];
const types = [
  "article",
  "book",
  "inproceedings",
  "incollection",
  "techreport",
  "phdthesis",
  "mastersthesis",
  "misc",
];
type EntryDraft = {
  documentId: string;
  documentPath: string;
  original: string;
  entry: BibliographyEntry;
  isNew: boolean;
  key: string;
  type: string;
  fields: Record<string, string>;
  body: string;
  label: string;
  sourceMode: boolean;
  raw: string;
  containerIndex: number;
};
const referenceDrafts = new Map<string, EntryDraft>();

function entryDraft(
  document: BibliographyDocument,
  entry: BibliographyEntry,
  isNew = false,
): EntryDraft {
  return {
    documentId: document.id,
    documentPath: document.path,
    original: document.source,
    entry,
    isNew,
    key: entry.key,
    type: entry.type,
    fields: Object.fromEntries(
      [...new Set([...mainFields, ...extraFields, ...entry.fields.map((field) => field.name)])].map(
        (name) => {
          const field = entry.fields.find((field) => field.name === name);
          return [
            name,
            field?.text ?? (field ? document.source.slice(field.valueFrom, field.valueTo) : ""),
          ];
        },
      ),
    ),
    body: entry.body,
    label: entry.label,
    sourceMode: false,
    raw: entry.raw,
    containerIndex: Math.max(
      0,
      manualBibliography(document.source).containers.findIndex(
        (container) => entry.from > container.from && entry.to <= container.insertAt,
      ),
    ),
  };
}

function draftSource(draft: EntryDraft) {
  if (draft.sourceMode) return draft.raw;
  const raw = bibliographyEntrySource(draft.entry, draft);
  return raw;
}

/** Document-scoped reference management; insertion remains in the writing menu. */
export function LatexReferencesPanel(props: {
  open: boolean;
  request: { key?: string; sequence: number };
  onClose: () => void;
  documents: readonly BibliographyDocument[];
  documentPersistence?: readonly MarkdownPersistenceLease[] | undefined;
  setupSource: string;
  rootRelativePath: string;
  environmentId?: EnvironmentId | undefined;
  cwd?: string | undefined;
  disabled: boolean;
  onSetup: () => void;
  onDraftChange: (pending: boolean) => void;
  onSaved: () => void;
  loadDetails: boolean;
  onCatalogChange: (entries: BibliographyDetails[]) => void;
  draftKey: string;
  onOpenSource: (id: string, path: string, offset?: number) => void;
  fileCallbacks?: ReferenceFileCallbacks | undefined;
  canOpenFiles: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [files, setFiles] = useState<Record<string, BibliographyDocument>>({});
  const [query, setQuery] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [draft, setDraft] = useState<EntryDraft | null>(
    () => referenceDrafts.get(props.draftKey) ?? null,
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [containerIndex, setContainerIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const paths = bibliographyPaths(props.setupSource, props.rootRelativePath);
  // Selection and formula focus refresh the parent with new callbacks. Cache
  // only the parse of the main text, never its writer or a checked revision.
  const mainSource = props.documents[0]?.source;
  const mainIndex = mainSource === undefined ? null : manualBibliography(mainSource);
  const updateFile = useStableCallback((file: BibliographyDocument) =>
    setFiles((current) => ({ ...current, [file.id]: file })),
  );
  // A supplied document is parsed once: the manual parse that admits it also indexes it.
  const indexed = [
    ...props.documents.flatMap((document) => {
      const manual =
        mainIndex && document.source === mainSource
          ? mainIndex
          : manualBibliography(document.source);
      if (manual.containers.length === 0) return [];
      return [
        { document, parsed: document.kind === "bibtex" ? bibtexEntries(document.source) : manual },
      ];
    }),
    // BibliographyFile publishes every file as kind "bibtex".
    ...paths.slice(0, 24).flatMap((path) => {
      const document = files[`bib:${path}`];
      return document ? [{ document, parsed: linkedEntries(document) }] : [];
    }),
  ];
  const documents = indexed.map(({ document }) => document);
  const candidates = indexed.flatMap(({ document, parsed }) =>
    parsed.entries.map((entry) => ({ document, entry })),
  );
  const catalogChanged = props.onCatalogChange;
  const publishedCatalog = useRef<{
    listener: typeof catalogChanged;
    entries: BibliographyDetails[];
  } | null>(null);
  // The catalog is published only when its listener or entries changed.
  const publishCatalog = useEffectEvent((..._changes: readonly unknown[]) => {
    const entries = candidates.map(({ document, entry }) => ({
      key: entry.key,
      title: bibliographyEntryTitle(entry),
      path: document.path,
      bibtex: entry.kind === "bibtex" && !document.error ? entry : undefined,
    }));
    const previous = publishedCatalog.current;
    if (
      previous?.listener === catalogChanged &&
      previous.entries.length === entries.length &&
      entries.every(
        (entry, index) =>
          entry.key === previous.entries[index]!.key &&
          entry.title === previous.entries[index]!.title &&
          entry.path === previous.entries[index]!.path &&
          entry.bibtex?.raw === previous.entries[index]!.bibtex?.raw,
      )
    )
      return;
    publishedCatalog.current = { listener: catalogChanged, entries };
    catalogChanged(entries);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the entry catalog to the parent through its imperative callback
  useEffect(() => publishCatalog(candidates, catalogChanged), [candidates, catalogChanged]);
  const target = draft
    ? documents.find(
        (document) => document.id === draft.documentId && document.path === draft.documentPath,
      )
    : (documents.find((document) => document.id === documentId) ?? documents[0]);
  const missingDestination =
    draft && !target
      ? gt`${{ path: draft.documentPath }} is no longer part of this document. Your entry draft is retained; restore that destination or cancel the draft.`
      : null;
  const raw = draft ? draftSource(draft) : null;
  const dirty = !!draft && (draft.isNew || raw !== draft.entry.raw);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the reference-draft registry entry in step with the current draft
  useEffect(() => {
    if (dirty && draft) referenceDrafts.set(props.draftKey, draft);
    else referenceDrafts.delete(props.draftKey);
  }, [props.draftKey, draft, dirty]);
  const draftReporter = props.onDraftChange;
  // Reading a file is not an unsaved reference: nothing has to wait for it.
  const filePending = Object.values(files).some((file) => file.unsaved);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports pending state to the parent through its imperative callback until unmount
  useEffect(() => {
    draftReporter(dirty || saving || filePending);
    return () => draftReporter(false);
  }, [dirty, saving, filePending, draftReporter]);
  // Each open request is handled once: it selects its entry, or waits for the
  // bibliography files that could hold it, or leaves an unsaved draft alone.
  const [handledRequest, setHandledRequest] = useState(-1);
  const [focusRequest, setFocusRequest] = useState(0);
  if (props.open && handledRequest !== props.request.sequence) {
    if (dirty) {
      setHandledRequest(props.request.sequence);
      if (props.request.key && props.request.key !== draft?.key)
        setNotice(gt`Save or cancel the current entry before opening another reference.`);
    } else {
      const selected = props.request.key
        ? candidates.find(({ entry }) => entry.key === props.request.key)
        : null;
      const waitingForFiles =
        props.request.key &&
        !selected &&
        props.environmentId &&
        props.cwd &&
        paths.slice(0, 24).some((path) => !files[`bib:${path}`] || files[`bib:${path}`]?.pending);
      if (!waitingForFiles) {
        setHandledRequest(props.request.sequence);
        setQuery("");
        setNotice(null);
        setRemoveConfirm(false);
        if (selected) {
          setDocumentId(selected.document.id);
          const selectedDraft = entryDraft(selected.document, selected.entry);
          setDraft(selectedDraft);
          setContainerIndex(selectedDraft.containerIndex);
        } else {
          setDraft(null);
          if (props.request.key) {
            setQuery(props.request.key);
            setNotice(gt`No bibliography entry was found for ${{ key: props.request.key }}.`);
          }
        }
        setFocusRequest((request) => request + 1);
      }
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the search input DOM node in the commit that carries a focus request
  useLayoutEffect(() => {
    // In the opening command's task, so the next keys type into the search.
    if (focusRequest > 0) moveFocus(() => input.current, { preventScroll: true });
  }, [focusRequest]);
  // Once read, keep the leases through closing the panel so pending/error
  // reports continue to describe the same bibliography sessions.
  const resourcePaths = [
    ...new Set([
      ...(props.open || props.loadDetails ? paths.slice(0, 24) : []),
      ...Object.values(files).map((file) => file.path),
    ]),
  ];
  const resources =
    props.environmentId && props.cwd
      ? resourcePaths.map((path) => (
          <BibliographyFile
            key={path}
            environmentId={props.environmentId!}
            cwd={props.cwd!}
            path={path}
            update={updateFile}
            callbacks={props.fileCallbacks}
          />
        ))
      : null;
  const choose = (document: BibliographyDocument, entry: BibliographyEntry) => {
    if (dirty) {
      setNotice(gt`Save or cancel this entry before selecting another.`);
      return;
    }
    setDocumentId(document.id);
    const nextDraft = entryDraft(document, entry);
    setDraft(nextDraft);
    setContainerIndex(nextDraft.containerIndex);
    setRemoveConfirm(false);
    setNotice(null);
  };
  const add = () => {
    if (!target || target.readOnly || props.disabled) return;
    if (dirty) {
      setNotice(gt`Save or cancel this entry before adding another.`);
      return;
    }
    const keys = new Set(candidates.map(({ entry }) => entry.key));
    let number = 1;
    while (keys.has(`reference${number}`)) number++;
    const key = `reference${number}`;
    const source =
      target.kind === "bibtex"
        ? `@misc{${key},\n}\n`
        : `\\begin{thebibliography}{99}\n\\bibitem{${key}} \n\\end{thebibliography}`;
    const entry = (target.kind === "bibtex" ? bibtexEntries(source) : manualBibliography(source))
      .entries[0];
    if (entry) {
      setDraft({ ...entryDraft(target, entry, true), containerIndex });
      setRemoveConfirm(false);
      setNotice(null);
    }
  };
  const apply = async (remove = false) => {
    if (missingDestination) {
      setNotice(missingDestination);
      return;
    }
    if (!draft || !target || saving || props.disabled || target.readOnly) return;
    const source = raw;
    const parsed =
      target.kind === "bibtex" ? bibtexEntries(draft.original) : manualBibliography(draft.original);
    const key = draft.isNew ? draft.key : draft.entry.key;
    const current =
      target.kind === "bibtex" ? bibtexEntries(target.source) : manualBibliography(target.source);
    if (
      [parsed, current].some(
        (value) => value.entries.filter((entry) => entry.key === key).length > 1,
      )
    ) {
      setNotice(
        gt`Citation key ${{ key }} appears more than once in ${{ path: target.path }}. Repair it in Source before saving. Your entry draft is retained.`,
      );
      return;
    }
    if (
      parsed.error ||
      !validBibliographyKey(key) ||
      (draft.isNew &&
        candidates.some(
          ({ document, entry }) =>
            entry.key === key &&
            (document.id !== target.id ||
              source === null ||
              normalizedBibliographyEntryText(entry.raw) !==
                normalizedBibliographyEntryText(source)),
        ))
    ) {
      setNotice(
        parsed.error
          ? messages(parsed.error)
          : gt`Use a unique citation key without spaces or LaTeX commands.`,
      );
      return;
    }
    const next = remove
      ? draft.original.slice(0, draft.entry.from) + draft.original.slice(draft.entry.to)
      : source === null
        ? null
        : draft.isNew
          ? addBibliographyEntry(
              draft.original,
              target.kind,
              key,
              source,
              target.kind === "bibitem"
                ? manualBibliography(draft.original).containers[draft.containerIndex]?.insertAt
                : undefined,
            )
          : replaceBibliographyEntry(draft.original, draft.entry, source);
    if (next === null) {
      setNotice(
        gt`Check the entry’s LaTeX/BibTeX syntax and keep the existing citation key unchanged.`,
      );
      return;
    }
    setSaving(true);
    setNotice(null);
    await settleAfter(
      async () => {
        try {
          if (await target.apply(draft.original, next)) {
            setDraft(null);
            setRemoveConfirm(false);
            props.onSaved();
            setNotice(
              remove
                ? gt`Reference removed. Existing citations keep their keys.`
                : gt`Reference saved.`,
            );
          } else
            setNotice(
              gt`The file changed before the reference was saved, or the save failed. Your entry draft is retained.`,
            );
        } catch {
          setNotice(gt`Could not save this reference. Your draft is retained.`);
        }
      },
      () => setSaving(false),
    );
  };
  const change = (patch: Partial<EntryDraft>) => {
    setDraft((current) => current && { ...current, ...patch });
    setRemoveConfirm(false);
  };
  const writable = !!target && !target.readOnly && !props.disabled;
  const parserError = indexed.find(({ document }) => document.id === target?.id)?.parsed.error;
  const containers =
    target?.kind !== "bibitem"
      ? []
      : mainIndex && target.source === mainSource
        ? mainIndex.containers
        : manualBibliography(target.source).containers;
  const filtered = candidates.filter(({ document, entry }) =>
    `${entry.key} ${entry.body} ${document.path}`.toLowerCase().includes(query.toLowerCase()),
  );
  const entryExtraFields = draft
    ? [...new Set([...extraFields, ...draft.entry.fields.map((field) => field.name)])].filter(
        (name) => !mainFields.includes(name),
      )
    : [];
  const panel = props.open ? (
    <aside
      className="scient-latex-references-panel"
      aria-label={gt`References`}
      data-dock-command-scope="latex"
    >
      <div className="scient-latex-references-header">
        <strong>
          <T>References</T>
        </strong>
        <Button variant="ghost" size="sm" onClick={props.onClose}>
          <T>Close</T>
        </Button>
      </div>
      <div className="scient-latex-references-content">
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
        {documents.length > 0 ? (
          <label>
            <T>Add to</T>
            <LatexSelect
              aria-label={gt`Bibliography destination`}
              value={target?.id ?? ""}
              disabled={dirty || saving}
              onValueChange={(value) => {
                setDocumentId(value);
                setDraft(null);
                setContainerIndex(0);
              }}
              options={documents.map((document) => ({
                value: document.id,
                label:
                  document.kind === "bibtex"
                    ? // oxlint-disable-next-line t3code/no-untranslated-copy -- a file path and its extension
                      `${document.path} · .bib`
                    : gt`${{ path: document.path }} · manual entries`,
              }))}
            />
          </label>
        ) : null}
        {containers.length > 1 ? (
          <label>
            <T>Bibliography block</T>
            <LatexSelect
              aria-label={gt`Manual bibliography block`}
              value={Math.min(containerIndex, containers.length - 1)}
              disabled={dirty || saving}
              onValueChange={(value) => {
                setContainerIndex(Number(value));
                setDraft(null);
              }}
              options={containers.map((_container, index) => ({
                value: String(index),
                label: gt`Bibliography ${{ number: index + 1 }}`,
              }))}
            />
          </label>
        ) : null}
        <div className="scient-latex-references-actions">
          <Button size="sm" disabled={!writable || !!parserError || dirty || saving} onClick={add}>
            <T>Add reference</T>
          </Button>
          {documents.length === 0 && !paths.length ? (
            <Button size="sm" variant="outline" disabled={props.disabled} onClick={props.onSetup}>
              <T>Set up bibliography…</T>
            </Button>
          ) : null}
        </div>
        {paths.length > 24 ? (
          <p role="status">
            <T>The first 24 linked bibliography files are shown.</T>
          </p>
        ) : null}
        {paths.length && (!props.environmentId || !props.cwd) ? (
          <p role="status">
            <T>Connect to the project to read its .bib files.</T>
          </p>
        ) : null}
        {props.documentPersistence?.map((persistence) => (
          <ScientMarkdownPersistenceNotice
            key={persistence.target.relativePath}
            persistence={persistence}
          />
        ))}
        {indexed.map(({ document, parsed }) =>
          document.error || parsed.error ? (
            <div role="alert" key={document.id}>
              {gt`${{ path: document.path }}: ${{ error: document.error ?? messages(parsed.error!) }}`}
              {document.persistence ? (
                <ScientMarkdownPersistenceNotice persistence={document.persistence} />
              ) : null}
              <Button
                variant="outline"
                size="sm"
                disabled={document.kind === "bibtex" && !props.canOpenFiles}
                onClick={() => props.onOpenSource(document.id, document.path)}
              >
                <T>Open file in Source</T>
              </Button>
            </div>
          ) : null,
        )}
        <div
          className="scient-latex-references-list"
          role="group"
          aria-label={gt`Bibliography entries`}
        >
          {filtered.slice(0, 200).map(({ document, entry }) => (
            <button
              type="button"
              key={`${document.id}:${entry.from}:${entry.key}`}
              aria-pressed={
                draft?.documentId === document.id && draft.entry.from === entry.from && !draft.isNew
              }
              disabled={saving}
              onClick={() => choose(document, entry)}
            >
              <strong>{bibliographyEntryTitle(entry)}</strong>
              <small>
                {entry.key} · {document.path}
              </small>
            </button>
          ))}
          {!filtered.length ? (
            <p>
              {paths.length && !documents.some((document) => document.kind === "bibtex")
                ? gt`Reading linked bibliography…`
                : candidates.length
                  ? gt`No matching bibliography entries.`
                  : gt`No bibliography entries yet.`}
            </p>
          ) : null}
          {filtered.length > 200 ? (
            <p>
              <T>Showing the first 200 matches. Refine your search to find an entry.</T>
            </p>
          ) : null}
        </div>
        {draft ? (
          <form
            className="scient-latex-reference-entry"
            onSubmit={(event) => {
              event.preventDefault();
              void apply();
            }}
          >
            <h3>{draft.isNew ? gt`New reference` : gt`Edit reference`}</h3>
            <label>
              <T>Citation key</T>
              <Input
                value={draft.key}
                readOnly={!draft.isNew}
                disabled={!writable || saving}
                onChange={(event) => change({ key: event.target.value })}
                aria-label={gt`Reference citation key`}
              />
            </label>
            {!draft.isNew ? (
              <p className="scient-latex-references-help">
                <T>The key stays fixed so existing citations keep working.</T>
              </p>
            ) : null}
            {draft.sourceMode ? (
              <label>
                <T>Entry source</T>
                <textarea
                  aria-label={gt`Bibliography entry source`}
                  value={draft.raw}
                  disabled={!writable || saving}
                  rows={10}
                  onChange={(event) => change({ raw: event.target.value })}
                />
              </label>
            ) : draft.entry.kind === "bibitem" ? (
              <>
                <label>
                  <T>Custom label (optional)</T>
                  <Input
                    value={draft.label}
                    disabled={!writable || saving}
                    onChange={(event) => change({ label: event.target.value })}
                  />
                </label>
                <label>
                  <T>Entry text (LaTeX)</T>
                  <textarea
                    aria-label={gt`Reference entry text`}
                    value={draft.body}
                    rows={6}
                    disabled={!writable || saving}
                    onChange={(event) => change({ body: event.target.value })}
                  />
                </label>
                <p className="scient-latex-references-help">
                  <T>
                    Formatting such as <Var>{"\\emph{title}"}</Var> is preserved.
                  </T>
                </p>
              </>
            ) : (
              <>
                <label>
                  <T>Entry type</T>
                  <LatexSelect
                    aria-label={gt`Bibliography entry type`}
                    value={draft.type}
                    disabled={!writable || saving}
                    onValueChange={(type) => change({ type })}
                    options={[...new Set([...types, draft.type])].map((value) => ({
                      value,
                      label: value,
                    }))}
                  />
                </label>
                {mainFields.map((name) => (
                  <label key={name}>
                    {name[0]!.toUpperCase() + name.slice(1)}
                    <Input
                      aria-label={gt`Reference ${{ field: name }}`}
                      value={draft.fields[name] ?? ""}
                      disabled={
                        !writable ||
                        saving ||
                        draft.entry.fields.find((field) => field.name === name)?.text === null
                      }
                      onChange={(event) =>
                        change({ fields: { ...draft.fields, [name]: event.target.value } })
                      }
                    />
                  </label>
                ))}
                <details>
                  <summary>
                    <T>More fields</T>
                  </summary>
                  {entryExtraFields.map((name) => (
                    <label key={name}>
                      {name}
                      <Input
                        value={draft.fields[name] ?? ""}
                        disabled={
                          !writable ||
                          saving ||
                          draft.entry.fields.find((field) => field.name === name)?.text === null
                        }
                        onChange={(event) =>
                          change({ fields: { ...draft.fields, [name]: event.target.value } })
                        }
                      />
                    </label>
                  ))}
                </details>
                <p className="scient-latex-references-help">
                  <T>
                    TeX formatting and other fields are preserved. Fields defined by BibTeX
                    expressions can be edited in Entry source.
                  </T>
                </p>
              </>
            )}
            {!draft.sourceMode ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={raw === null || saving}
                onClick={() => change({ sourceMode: true, raw: raw ?? "" })}
              >
                <T>Edit entry source</T>
              </Button>
            ) : null}
            {missingDestination || notice ? (
              <p role="status">{missingDestination ?? notice}</p>
            ) : null}
            <div className="scient-latex-references-actions">
              <Button size="sm" type="submit" disabled={!writable || saving || !dirty}>
                {saving ? gt`Saving…` : gt`Save reference`}
              </Button>
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setDraft(null);
                  setRemoveConfirm(false);
                  setNotice(null);
                }}
              >
                <T>Cancel</T>
              </Button>
              {!draft.isNew ? (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={!writable || saving || dirty}
                  onClick={() => setRemoveConfirm(true)}
                >
                  <T>Remove…</T>
                </Button>
              ) : null}
            </div>
            {removeConfirm ? (
              <div role="alert" className="scient-latex-references-removal">
                <p>
                  <T>
                    Remove <Var>{draft.entry.key}</Var>? Citations using this key will become
                    unresolved.
                  </T>
                </p>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={saving}
                  onClick={() => void apply(true)}
                >
                  <T>Remove reference</T>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => setRemoveConfirm(false)}
                >
                  <T>Keep reference</T>
                </Button>
              </div>
            ) : null}
          </form>
        ) : notice ? (
          <p role="status">{notice}</p>
        ) : null}
      </div>
    </aside>
  ) : null;
  return (
    <>
      {resources}
      {panel}
    </>
  );
}

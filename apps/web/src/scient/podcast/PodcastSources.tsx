import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react";
import { FileTextIcon, FolderIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Textarea } from "~/components/ui/textarea";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { joinHostPath } from "~/components/files/filePath";
import { resolveAssetUrl } from "~/assets/assetUrls";
import { assetEnvironment } from "~/state/assets";
import { projectEnvironment } from "~/state/projects";
import { readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useRecordingRead } from "../recordings/useRecordingRead";
import {
  readScientSource,
  readScientSources,
  readScientSourceAttachmentPreview,
} from "../sources/client";
import type { PodcastLibrarySource } from "./podcastVersions";
import type { PodcastSourceResult } from "./podcastSourceReport";

export type EpisodeSources = {
  paths: readonly string[];
  files: readonly File[];
  library: readonly PodcastLibrarySource[];
  excluded?: readonly string[];
};
const uploadKey = (file: File) => JSON.stringify([file.name, file.size, file.lastModified]);

export function includedPodcastSources(sources: EpisodeSources): EpisodeSources {
  const excluded = new Set(sources.excluded);
  return {
    paths: sources.paths.filter((path) => !excluded.has("project:" + path)),
    files: sources.files.filter((file) => !excluded.has("upload:" + uploadKey(file))),
    library: sources.library.filter((paper) => !excluded.has("library:" + paper.id)),
  };
}
const extensions = ".pdf,.md,.txt,.csv,.tex";
const supported = (path: string) =>
  extensions.split(",").some((ext) => path.toLowerCase().endsWith(ext));

export function PodcastSources({
  environmentId,
  cwd,
  initialFolder,
  value,
  change,
  text = "",
  changeText,
  heading,
  onUpload,
  renderItemAction,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  initialFolder?: string;
  value: EpisodeSources;
  change: (next: EpisodeSources) => void;
  // A session's material has no pasted text, keeps uploads in the project, and links
  // an item to a moment of the recording.
  text?: string;
  changeText?: (text: string) => void;
  heading?: string;
  /** Takes chosen and dropped files instead of holding them in `value.files`. */
  onUpload?: (files: File[]) => void;
  renderItemAction?: (id: string) => ReactNode;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(initialFolder !== undefined);
  const [folder, setFolder] = useState(initialFolder ?? "");
  const [tab, setTab] = useState<"project" | "library" | "text">("project");
  const library = tab === "library";
  const list = useAtomCommand(projectEnvironment.listDirectory, { reportFailure: false });
  const directory = useRecordingRead(
    open && tab === "project" ? JSON.stringify([environmentId, cwd, folder]) : "",
    async () => {
      const result = await list({
        environmentId,
        input: { cwd, relativeDirectory: folder, view: "ordinary" },
      });
      if (result._tag !== "Success") throw squashAtomCommandFailure(result);
      return result.value;
    },
  );
  const papers = useRecordingRead(open && library ? JSON.stringify([environmentId, cwd]) : "", () =>
    readScientSources(environmentId, cwd, "library"),
  );
  const added = [
    ...value.paths.map((path) => ({
      id: "project:" + path,
      name: path.split(/[\\/]/u).at(-1) ?? path,
    })),
    ...value.library.map((paper) => ({ id: "library:" + paper.id, name: paper.title })),
    ...value.files.map((file) => ({ id: "upload:" + uploadKey(file), name: file.name })),
  ];
  const excluded = value.excluded ?? [];
  const textIncluded = !excluded.includes("pasted");
  const count =
    added.filter(({ id }) => !excluded.includes(id)).length +
    Number(textIncluded && Boolean(text.trim()));
  const toggle = (id: string, checked: boolean) =>
    change({
      ...value,
      excluded: checked ? excluded.filter((item) => item !== id) : [...excluded, id],
    });
  return (
    <section
      aria-label={heading ?? gt`Sources`}
      className="min-w-0 space-y-3 rounded-lg border bg-card p-3"
      onDragOver={(event) => {
        if (onUpload && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onUpload || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        onUpload([...event.dataTransfer.files].filter((file) => supported(file.name)));
      }}
    >
      <input
        type="file"
        multiple
        hidden
        accept={extensions}
        ref={input}
        onChange={(event) => {
          if (onUpload) {
            onUpload([...(event.target.files ?? [])]);
            event.target.value = "";
            return;
          }
          const next = [...value.files];
          for (const file of Array.from(event.target.files ?? [])) {
            if (
              !next.some(
                (item) =>
                  item.name === file.name &&
                  item.size === file.size &&
                  item.lastModified === file.lastModified,
              )
            )
              next.push(file);
          }
          change({ ...value, files: next });
          event.target.value = "";
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* A page that names the list already keeps the heading for screen readers only. */}
        <h3 className={heading ? "sr-only" : "text-sm font-medium"}>{heading ?? gt`Sources`}</h3>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button size="xs" variant="outline" />}>
            <PlusIcon />
            {heading ? gt`Add` : gt`Add sources`}
          </PopoverTrigger>
          <PopoverPopup align="start" className="w-88 max-w-[calc(100vw-2rem)]">
            <div className="space-y-2">
              {value.files.map((file, i) => (
                <label
                  key={JSON.stringify([file.name, file.size, file.lastModified])}
                  className="flex gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked
                    onChange={() =>
                      change({ ...value, files: value.files.filter((_, j) => j !== i) })
                    }
                  />
                  {file.name}
                </label>
              ))}
              <div className="flex gap-1">
                <Button
                  size="xs"
                  aria-pressed={tab === "project"}
                  variant={tab === "project" ? "secondary" : "ghost"}
                  onClick={() => setTab("project")}
                >
                  {gt`Project files`}
                </Button>
                <Button
                  size="xs"
                  aria-pressed={library}
                  variant={library ? "secondary" : "ghost"}
                  onClick={() => setTab("library")}
                >
                  {gt`Library`}
                </Button>
                {changeText && (
                  <Button
                    size="xs"
                    aria-pressed={tab === "text"}
                    variant={tab === "text" ? "secondary" : "ghost"}
                    onClick={() => setTab("text")}
                  >
                    {gt`Paste text`}
                  </Button>
                )}
                <Button size="xs" variant="ghost" onClick={() => input.current?.click()}>
                  {gt`Upload files`}
                </Button>
              </div>
              {tab === "text" && changeText ? (
                <Textarea
                  aria-label={gt`Pasted source text`}
                  dir="auto"
                  rows={4}
                  placeholder={gt`Paste text to use as a source`}
                  value={text}
                  onChange={(event) => changeText(event.currentTarget.value)}
                />
              ) : (
                <div className="grid max-h-64 gap-1 overflow-auto text-sm">
                  {!library && (
                    <>
                      {folder && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setFolder(folder.split("/").slice(0, -1).join("/"))}
                        >
                          {gt`Up one folder`}
                        </Button>
                      )}
                      {directory.data?.entries
                        .filter(
                          (entry) => entry.kind === "directory" || supported(entry.relativePath),
                        )
                        .map((entry) =>
                          entry.kind === "directory" ? (
                            <button
                              type="button"
                              key={entry.relativePath}
                              className="flex items-center gap-2 rounded px-1 py-1 text-start hover:bg-accent"
                              onClick={() => setFolder(entry.relativePath)}
                            >
                              <FolderIcon className="size-4" />
                              {entry.name}
                            </button>
                          ) : (
                            <label key={entry.relativePath} className="flex gap-2 px-1 py-1">
                              <input
                                type="checkbox"
                                checked={value.paths.includes(entry.relativePath)}
                                onChange={(e) =>
                                  change({
                                    ...value,
                                    paths: e.target.checked
                                      ? [...value.paths, entry.relativePath]
                                      : value.paths.filter((p) => p !== entry.relativePath),
                                  })
                                }
                              />
                              {entry.name}
                            </label>
                          ),
                        )}
                      {directory.data && !directory.data.complete && (
                        <p>{gt`Only part of this folder could be listed.`}</p>
                      )}
                    </>
                  )}
                  {library &&
                    papers.data?.records.map((record) => (
                      <label key={record.sourceId} className="flex gap-2 px-1 py-1">
                        <input
                          type="checkbox"
                          checked={value.library.some((p) => p.id === record.sourceId)}
                          onChange={(e) =>
                            change({
                              ...value,
                              library: e.target.checked
                                ? [
                                    ...value.library,
                                    { id: record.sourceId, title: record.title || record.sourceId },
                                  ]
                                : value.library.filter((p) => p.id !== record.sourceId),
                            })
                          }
                        />
                        {record.title || record.sourceId}
                      </label>
                    ))}
                  {(library ? papers : directory).isError ? (
                    <p role="alert">{gt`Could not load sources.`}</p>
                  ) : (
                    !(library ? papers : directory).data && <p role="status">{gt`Loading…`}</p>
                  )}
                </div>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      </div>
      {!added.length && !text.trim() ? (
        <p className="text-xs text-muted-foreground">
          {changeText
            ? gt`Add project files, Library papers, or pasted text.`
            : gt`Add project files or Library papers.`}
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{gt`${{ count }} selected`}</p>
          <div className="grid max-h-56 gap-1 overflow-auto">
            {added.map(({ id, name }) => {
              const item = (
                <Tooltip key={id}>
                  <TooltipTrigger
                    render={
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
                        <Checkbox
                          checked={!excluded.includes(id)}
                          onCheckedChange={(checked) => toggle(id, checked)}
                        />
                        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{name}</span>
                      </label>
                    }
                  />
                  <TooltipPopup>{name}</TooltipPopup>
                </Tooltip>
              );
              return renderItemAction ? (
                <div key={id} className="group/item flex min-w-0 items-center gap-1">
                  {item}
                  {renderItemAction(id)}
                </div>
              ) : (
                item
              );
            })}
            {text.trim() && (
              <div className="flex min-w-0 items-center justify-between gap-2 px-1 text-sm">
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={textIncluded}
                    onCheckedChange={(checked) => toggle("pasted", checked)}
                  />
                  <FileTextIcon className="size-3.5 text-muted-foreground" />
                  {gt`Pasted text`}
                </label>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => {
                    setTab("text");
                    setOpen(true);
                  }}
                >
                  {gt`Edit`}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const sourceReadError = (message: string) =>
  Object.assign(new Error(message), { name: "PodcastSourceReadError" });

const loadPodcastPdfReader = () => import("./readPodcastPdfExcerpt");

type SourceDetails = Pick<PodcastSourceResult, "path" | "sourceId">;
type SourceUse =
  | (Pick<PodcastSourceResult, "pdfPages" | "pdfFileName"> & { status?: "abstract" })
  | void;
/** A read source; using it spends the shared writing budget, so uses run in source order. */
type LoadedSource = { name: string; details: SourceDetails; use: () => Promise<SourceUse> };
/** Sources are read a few at a time. */
const SOURCE_READ_CONCURRENCY = 4;
const WRITING_BUDGET = 195_000;

export function useReadEpisodeSources(environmentId: EnvironmentId, cwd: string) {
  const gt = useGT();
  const read = useAtomCommand(projectEnvironment.readFileOrdered, { reportFailure: false });
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  return async (sources: EpisodeSources, signal: AbortSignal) => {
    const evidence: { name: string; text: string }[] = [];
    const report: PodcastSourceResult[] = [];
    let remaining = WRITING_BUDGET;
    const add = (name: string, text: string) => {
      if (!text.trim()) throw sourceReadError(gt`No readable text in ${{ name }}.`);
      const part = name + "\n" + text;
      if (part.length + 2 > remaining)
        throw sourceReadError(
          gt`These sources exceed the writing limit. Select fewer files or paste a shorter passage.`,
        );
      remaining -= part.length + 2;
      evidence.push({ name, text });
    };
    const addPdf = async (name: string, url: string) => {
      // Reserve the source heading and separators in the same aggregate writing budget.
      const budget = remaining - name.length - 3;
      if (budget <= 0)
        throw sourceReadError(
          gt`These sources exceed the writing limit. Select fewer files or paste a shorter passage.`,
        );
      const { readPodcastPdfExcerpt } = await loadPodcastPdfReader();
      let extracted;
      try {
        extracted = await readPodcastPdfExcerpt(url, budget, signal);
      } catch {
        signal.throwIfAborted();
        throw sourceReadError(
          gt`Could not extract text from the PDF. Try a readable, unlocked copy.`,
        );
      }
      add(name, extracted.text);
      return { pdfPages: extracted.pages };
    };
    const projectFile = async (path: string): Promise<() => Promise<SourceUse>> => {
      if (!supported(path)) throw sourceReadError(gt`Unsupported source file: ${{ name: path }}`);
      if (path.toLowerCase().endsWith(".pdf")) {
        const result = await createUrl({
          environmentId,
          input: {
            resource: { _tag: "draft-workspace-file", cwd, path: joinHostPath(cwd, path) },
          },
        });
        const base = readPreparedConnection(environmentId)?.httpBaseUrl;
        const url =
          result._tag === "Success" && base && resolveAssetUrl(base, result.value.relativeUrl);
        if (!url) throw sourceReadError(gt`Could not open ${{ name: path }}.`);
        return () => addPdf(path, url);
      }
      const result = await read({ environmentId, input: { cwd, relativePath: path } }, { signal });
      if (result._tag !== "Success") throw sourceReadError(gt`Could not open ${{ name: path }}.`);
      if (result.value.truncated)
        throw sourceReadError(gt`Select a shorter passage from ${{ name: path }}.`);
      const { contents } = result.value;
      return async () => add(path, contents);
    };
    const upload = async (file: File): Promise<() => Promise<SourceUse>> => {
      if (!supported(file.name))
        throw sourceReadError(gt`Unsupported source file: ${{ name: file.name }}`);
      if (file.name.toLowerCase().endsWith(".pdf"))
        return () => {
          const url = URL.createObjectURL(file);
          return addPdf(file.name, url).finally(() => URL.revokeObjectURL(url));
        };
      const tooLong = () =>
        sourceReadError(gt`Select a shorter passage from ${{ name: file.name }}.`);
      if (file.size > WRITING_BUDGET * 4) throw tooLong();
      const text = await file.text();
      return async () => {
        if (file.size > remaining * 4) throw tooLong();
        add(file.name, text);
      };
    };
    const librarySource = async (
      source: PodcastLibrarySource,
    ): Promise<() => Promise<SourceUse>> => {
      const record = await readScientSource(environmentId, { root: cwd, sourceId: source.id });
      const attachment = record.attachments.find((item) => item.kind === "pdf");
      // A failed preview still falls back to the abstract when the entry is used.
      const readPdf = attachment
        ? await readScientSourceAttachmentPreview(environmentId, {
            root: cwd,
            sourceId: source.id,
            attachmentId: attachment.attachmentId,
          }).then(
            ({ url }) =>
              async () => ({
                ...(await addPdf(source.title, url)),
                pdfFileName: attachment.fileName,
              }),
            (error: unknown) => async (): Promise<never> => {
              throw error;
            },
          )
        : undefined;
      return async () => {
        if (readPdf) {
          try {
            return await readPdf();
          } catch (error) {
            signal.throwIfAborted();
            if (!record.abstract?.trim()) throw error;
          }
        }
        if (!record.abstract?.trim())
          throw sourceReadError(gt`This Library entry has no readable PDF or abstract.`);
        add(source.title + " (Abstract only)", record.abstract);
        return { status: "abstract" };
      };
    };
    const pending = [
      ...sources.paths.map((path) => ({
        name: path,
        details: { path },
        load: () => projectFile(path),
      })),
      ...sources.files.map((file) => ({ name: file.name, details: {}, load: () => upload(file) })),
      ...sources.library.map((source) => ({
        name: source.title,
        details: { sourceId: source.id },
        load: () => librarySource(source),
      })),
    ];
    const loaded = await Effect.runPromise(
      Effect.forEach(
        pending,
        ({ name, details, load }) =>
          Effect.promise(async (): Promise<LoadedSource> =>
            load().then(
              (use) => ({ name, details, use }),
              (error: unknown) => ({
                name,
                details,
                use: async () => {
                  throw error;
                },
              }),
            ),
          ),
        { concurrency: SOURCE_READ_CONCURRENCY },
      ),
      { signal },
    ).catch((error: unknown) => {
      signal.throwIfAborted();
      throw error;
    });
    for (const { name, details, use } of loaded) {
      signal.throwIfAborted();
      try {
        const result = await use();
        signal.throwIfAborted();
        report.push({ name, status: "ready", ...result, ...details });
      } catch (error) {
        signal.throwIfAborted();
        report.push({
          name,
          status: "unreadable",
          ...details,
          reason:
            error instanceof Error && error.name === "PodcastSourceReadError"
              ? error.message.slice(0, 300)
              : gt`Could not read this source.`,
        });
      }
    }
    return { evidence, report };
  };
}

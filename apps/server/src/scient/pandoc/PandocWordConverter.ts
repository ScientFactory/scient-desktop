/**
 * Secure the parsed tree between sandboxed passes; Pandoc flags are Scient-owned. Copy permitted
 * inputs to fixed scratch names and share one conversion deadline. Publish only by successful
 * partial-file rename; interruption kills the process and removes partial/scratch state.
 */
import { SCIENT_WORD_CONVERSION_TIMEOUT_MS } from "@t3tools/contracts/scientPandoc";
import type {
  DocumentBundle,
  DocumentCitation,
  DocumentWarning,
} from "@t3tools/contracts/scientConversationExport";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { decodePandocDocument, toPandocDocument } from "./pandocAst.ts";
import { applyCitations, bibliographyFromCitations } from "./pandocCitations.ts";
import { citationsFromCslJson } from "./markdownWordReferences.ts";
import { applyDirection } from "./pandocDirection.ts";
import { PandocManagedTool } from "./PandocManagedTool.ts";
import {
  applyScientStructure,
  conversionNotesBlocks,
  landscapeWideTables,
  unlistedWarnings,
} from "./pandocPreparation.ts";
import {
  makePandocScratch,
  runPandoc,
  type PandocLimits,
  type PandocRunError,
} from "./pandocProcess.ts";
import {
  applyFontSpans,
  applyLatexFontSpans,
  latexBaseFontOf,
  rewriteLatexSizeGroups,
  wordBaseFontOf,
} from "./pandocFont.ts";
import { applyStyleTags } from "./pandocStyleTags.ts";
import { securePandocDocument } from "./pandocResources.ts";
import { spaceTextAroundTables } from "./pandocTableSpacing.ts";
import { scientReferenceDocumentFor, type WordLocalFont } from "./scientReferenceDocument.ts";
import type { PreparedLatexProject } from "./latexProjectPreparation.ts";
import type { CapturedWorkspaceImage } from "./wordImageSnapshot.ts";

/**
 * Enable only Scient's grammar, retaining raw HTML until preparation. Disable Pandoc-only syntax so
 * text Scient displays literally is not reinterpreted during export.
 */
export const SCIENT_PANDOC_READER = [
  "commonmark_x",
  "-attributes",
  "-fenced_divs",
  "-bracketed_spans",
  "-raw_attribute",
  "-definition_lists",
  "-fancy_lists",
  "-subscript",
  "-superscript",
  "-smart",
  "-emoji",
  "-implicit_header_references",
  "+autolink_bare_uris",
  "+wikilinks_title_after_pipe",
].join("");

export const DOCX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const WORD_READ_LIMITS: PandocLimits = {
  timeout: "2 minutes",
  maxHeapMb: 1024,
  // The JSON tree runs 5–20× the size of the finished Word file.
  maxStdoutBytes: 256 * 1024 * 1024,
};
const WORD_WRITE_LIMITS: PandocLimits = {
  timeout: "2 minutes",
  maxHeapMb: 1024,
  maxStdoutBytes: 512 * 1024 * 1024,
};
const MAX_PANDOC_WARNINGS = 20;
/** Keep the first Pandoc read bounded before allocating a UTF-8 input buffer. */
export const MAX_WORD_SOURCE_BYTES = 8 * 1024 * 1024;

export const WordConversionFailureReason = Schema.Literals([
  "unavailable",
  "too-large",
  "timeout",
  "failed",
]);
export type WordConversionFailureReason = typeof WordConversionFailureReason.Type;

export class WordConversionError extends Schema.TaggedError<WordConversionError>()(
  "WordConversionError",
  {
    reason: WordConversionFailureReason,
    cause: Schema.optional(Schema.Defect()),
    /** One line a user can act on. */
    message: Schema.String,
  },
) {}

export interface WordConversionInput {
  readonly bundle: DocumentBundle;
  /** Prepared, bounded project source. Never pass a workspace path to Pandoc. */
  readonly latex?: PreparedLatexProject;
  /** Where the Word file lands; written as `<outputPath>.partial` and renamed. */
  readonly outputPath: string;
  /** For callers without an image snapshot that resolve relative files during conversion. */
  readonly files?: {
    readonly baseDirectory: string;
    readonly allowRoots: ReadonlyArray<string>;
  } | null;
  /** Exact workspace image bytes captured with the source before conversion. */
  readonly imageSnapshot?: ReadonlyMap<string, CapturedWorkspaceImage>;
  /** A CSL style for the bibliography; Pandoc's built-in Chicago author-date otherwise. */
  readonly cslStyle?: string | null;
  /** References for keys nothing else resolves, such as the project's Library. */
  readonly fallbackCitations?: ReadonlyArray<DocumentCitation>;
  /** Saved, project-allowlisted BibTeX bytes; Pandoc reads them from stdin. */
  readonly bibliographySources?: ReadonlyArray<{
    readonly format: "bibtex";
    readonly contents: string;
  }>;
  /** Overrides for tests of the limits. */
  readonly limits?: {
    readonly read?: PandocLimits;
    readonly write?: PandocLimits;
    /** The whole conversion's budget; {@link SCIENT_WORD_CONVERSION_TIMEOUT_MS} otherwise. */
    readonly totalMs?: number;
  };
}

export interface WordConversionResult {
  readonly byteLength: number;
  /** What this conversion could not carry, plus what Pandoc reported. */
  readonly warnings: ReadonlyArray<DocumentWarning>;
  readonly summary: {
    readonly embeddedImages: number;
    readonly placeholders: number;
    readonly workLogBlocks: number;
    readonly reasoningBlocks: number;
    readonly citedReferences: number;
    readonly rtlDocument: boolean;
    readonly landscapeTables: number;
  };
}

export interface WordAvailability {
  readonly available: boolean;
  /** Why Word export cannot run now; null when it can. */
  readonly reason: string | null;
  /** Installing Pandoc would make Word export available. */
  readonly installable: boolean;
}

export class PandocWordConverter extends Context.Service<
  PandocWordConverter,
  {
    readonly availability: Effect.Effect<WordAvailability>;
    readonly convert: (
      input: WordConversionInput,
    ) => Effect.Effect<WordConversionResult, WordConversionError>;
  }
>()("t3/scient/pandoc/PandocWordConverter") {}

type WordSourceKind = "conversation" | "latex" | "file";

function sourceKind(input: WordConversionInput): WordSourceKind {
  if (input.latex) return "latex";
  return input.bundle.metadata.source._tag === "conversation" ? "conversation" : "file";
}

const SOURCE_NAME: Record<WordSourceKind, string> = {
  conversation: "This conversation",
  latex: "This document",
  file: "This file",
};

/** What the user can do instead, in terms of what the export dialogs offer. */
const TOO_LARGE_ADVICE: Record<WordSourceKind, string> = {
  conversation: "Try leaving out the work log and reasoning, or export it as PDF or Markdown.",
  latex: "Try a shorter document.",
  file: "Try a shorter file, or export it as PDF.",
};

const conversionTimeout = (kind: WordSourceKind) =>
  new WordConversionError({
    reason: "timeout",
    message: `Converting to Word took too long and was stopped. ${TOO_LARGE_ADVICE[kind]}`,
  });

function sourceTooLarge(kind: WordSourceKind): WordConversionError {
  const subject = {
    conversation: "This conversation is too large for Word.",
    latex: "This LaTeX document, with the files it includes, is over the 8 MB Word export limit.",
    file: "This file is over the 8 MB Word export limit.",
  }[kind];
  return new WordConversionError({
    reason: "too-large",
    message: `${subject} ${TOO_LARGE_ADVICE[kind]}`,
  });
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function runFailure(error: PandocRunError, kind: WordSourceKind): WordConversionError {
  switch (error.reason) {
    case "heap-limit":
      return new WordConversionError({
        reason: "too-large",
        message: `${SOURCE_NAME[kind]} needs more memory than Word export allows. ${TOO_LARGE_ADVICE[kind]}`,
      });
    case "output-limit":
      return new WordConversionError({
        reason: "too-large",
        message: `The Word file would be larger than Word export allows. ${TOO_LARGE_ADVICE[kind]}`,
      });
    case "timeout":
      return conversionTimeout(kind);
    case "parse-error":
      return new WordConversionError({
        reason: "failed",
        message: "Pandoc could not read the prepared document, so no Word file was written.",
      });
    case "fetch-refused":
      return new WordConversionError({
        reason: "failed",
        message:
          "Pandoc tried to fetch a resource, which Scient does not allow, so no Word file was written.",
      });
    case "spawn-failed":
      return new WordConversionError({
        reason: "unavailable",
        message: "Pandoc could not be started. Reinstall Pandoc, then export again.",
      });
    case "failed":
      return new WordConversionError({
        reason: "failed",
        message: "Pandoc could not write the Word file.",
      });
  }
}

const make = Effect.gen(function* () {
  const tool = yield* PandocManagedTool;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();

  const availability: PandocWordConverter["Service"]["availability"] = tool.status.pipe(
    Effect.map((status): WordAvailability => {
      if (status.installed) return { available: true, reason: null, installable: false };
      if (!status.canInstall) {
        return {
          available: false,
          reason: status.unavailableReason ?? "Word export is not available on this computer.",
          installable: false,
        };
      }
      return {
        available: false,
        reason:
          status.reinstallRequired === true
            ? "Pandoc could not be started. Reinstall it to export to Word."
            : `Word export needs Pandoc (${formatMegabytes(status.downloadBytes ?? 0)} download).`,
        installable: true,
      };
    }),
  );

  const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

  const convert: PandocWordConverter["Service"]["convert"] = Effect.fn(
    "scient.pandoc.convertToWord",
  )(function* (input) {
    const source = input.latex?.source ?? input.bundle.markdown;
    const kind = sourceKind(input);
    if (Buffer.byteLength(source, "utf8") > MAX_WORD_SOURCE_BYTES) {
      return yield* sourceTooLarge(kind);
    }
    const pandoc = yield* tool.command;
    if (pandoc === null) {
      const current = yield* availability;
      return yield* new WordConversionError({
        reason: "unavailable",
        message: current.reason ?? "Word export needs Pandoc.",
      });
    }
    const readLimits = input.limits?.read ?? WORD_READ_LIMITS;
    const writeLimits = input.limits?.write ?? WORD_WRITE_LIMITS;
    const partialPath = `${input.outputPath}.partial`;

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* makePandocScratch(tool.scratchRoot);
        const scrub = (text: string) => text.split(scratch.root).join("").slice(0, 400);
        const runRaw = (
          args: ReadonlyArray<string>,
          stdin: Uint8Array,
          limits: PandocLimits,
          stdoutPath?: string,
        ) =>
          runPandoc({
            pandoc,
            args,
            stdin,
            scratch,
            limits,
            platform,
            hostEnvironment,
            ...(stdoutPath === undefined ? {} : { stdoutPath }),
          }).pipe(
            Effect.tapError((error) =>
              error.reason === "spawn-failed" ? tool.discardUnstartable(pandoc) : Effect.void,
            ),
          );
        const run = (...args: Parameters<typeof runRaw>) =>
          runRaw(...args).pipe(Effect.mapError((error) => runFailure(error, kind)));

        // 1. Read. Tabs stay as written, as Scient's Markdown parser reads them
        // (and so Mermaid fences keep the identity their captured image has).
        const readSource = (text: string) =>
          runRaw(
            input.latex
              ? ["--sandbox", "-f", "latex", "-t", "json"]
              : ["--sandbox", "--preserve-tabs", "-f", SCIENT_PANDOC_READER, "-t", "json"],
            new TextEncoder().encode(text),
            readLimits,
          );
        const prepared = input.latex ? rewriteLatexSizeGroups(source) : source;
        const read = yield* readSource(prepared).pipe(
          Effect.catchIf(
            (error) => prepared !== source && error.reason === "parse-error",
            () => readSource(source),
          ),
          Effect.mapError((error) => runFailure(error, kind)),
        );
        const decoded = yield* decodePandocDocument(new TextDecoder().decode(read.stdout)).pipe(
          Effect.mapError(
            (cause) =>
              new WordConversionError({
                cause,
                reason: "failed",
                message: "Pandoc returned a document Scient could not read.",
              }),
          ),
        );
        const document = toPandocDocument(decoded);
        // The bundle's own notes the Markdown does not already show go into the Word notes.
        const unlistedBundleWarnings = unlistedWarnings(document.blocks, input.bundle.warnings);

        // 2. Prepare and secure.
        const structure = applyScientStructure(document.blocks, {
          profile: input.bundle.profile,
          assets: input.bundle.assets,
        });
        const bibliography = new Map(bibliographyFromCitations(input.bundle.citations));
        const bibliographyWarnings: Array<DocumentWarning> = [];
        for (const [index, source] of (input.bibliographySources ?? []).entries()) {
          const parsed = yield* run(
            ["--sandbox", "-f", source.format, "-t", "csljson"],
            new TextEncoder().encode(source.contents),
            readLimits,
          ).pipe(Effect.option);
          const entries =
            parsed._tag === "Some"
              ? citationsFromCslJson(new TextDecoder().decode(parsed.value.stdout))
              : null;
          if (entries === null) {
            bibliographyWarnings.push({
              code: "resource-unresolved",
              message: `Bibliography ${index + 1} could not be parsed; its citation keys remain as written.`,
            });
            continue;
          }
          for (const [key, reference] of bibliographyFromCitations(entries)) {
            if (!bibliography.has(key)) bibliography.set(key, reference);
          }
        }
        for (const [key, reference] of bibliographyFromCitations(input.fallbackCitations ?? [])) {
          if (!bibliography.has(key)) bibliography.set(key, reference);
        }
        const citations = applyCitations(document.blocks, bibliography);
        // Read before the security pass, which clears the document's metadata.
        const baseFont = input.latex ? latexBaseFontOf(source) : wordBaseFontOf(document.meta);
        const fontPass = {
          readLatexCarriers: prepared !== source,
          base: baseFont,
          used: new Map<string, WordLocalFont>(),
        };
        if (input.latex) applyLatexFontSpans(document.blocks, fontPass);
        else {
          // Style tags first: their raw tags then no longer count among the spans the font pass pairs.
          applyStyleTags(document.blocks);
          applyFontSpans(document.blocks, fontPass);
        }
        const security = yield* securePandocDocument(document, {
          assets: input.bundle.assets,
          files: input.imageSnapshot === undefined ? (input.files ?? null) : null,
          ...(input.imageSnapshot === undefined ? {} : { imageSnapshot: input.imageSnapshot }),
        });
        const direction = applyDirection(document, input.bundle.metadata.direction);
        spaceTextAroundTables(document.blocks);
        if (input.bundle.metadata.language !== null) {
          document.meta.lang = { t: "MetaString", c: input.bundle.metadata.language };
        }
        const pandocWarnings = (warnings: ReadonlyArray<string>): Array<DocumentWarning> => {
          const listed = warnings.slice(0, MAX_PANDOC_WARNINGS).map((warning): DocumentWarning => ({
            code: "converter-reported",
            message: `Pandoc reported: ${scrub(warning) || "a problem without details"}`,
          }));
          return warnings.length > MAX_PANDOC_WARNINGS
            ? [
                ...listed,
                {
                  code: "converter-reported",
                  message: `Pandoc reported ${warnings.length - MAX_PANDOC_WARNINGS} more problems.`,
                },
              ]
            : listed;
        };
        const conversionWarnings = [
          ...(input.latex?.warnings ?? []),
          ...(input.latex
            ? [
                {
                  code: "unsupported-construct" as const,
                  message:
                    "Unsupported LaTeX commands can disappear along with their contents. Compare the Word copy with the original before sharing.",
                },
              ]
            : []),
          ...structure.warnings,
          ...bibliographyWarnings,
          ...citations.warnings,
          ...security.warnings,
          ...pandocWarnings(read.warnings),
        ];
        const preparedBlocks = [...document.blocks];

        // 3. Write: only the files named below are readable inside the sandbox.
        // On Windows Pandoc can classify a pipe as a terminal. Request binary stdout
        // explicitly so the bounded stream still owns the private partial file.
        const args = [
          "--sandbox",
          "-f",
          "json",
          "-t",
          "docx",
          "--output=-",
          "--reference-doc=reference.docx",
        ];
        yield* fileSystem.writeFile(
          path.join(scratch.work, "reference.docx"),
          yield* scientReferenceDocumentFor(baseFont, [...fontPass.used.values()]),
        );
        const cited = [...citations.citedKeys].flatMap((key) => {
          const item = bibliography.get(key);
          return item === undefined ? [] : [item];
        });
        if (cited.length > 0) {
          yield* fileSystem.writeFileString(
            path.join(scratch.work, "bibliography.json"),
            yield* encodeJson(cited).pipe(Effect.orDie),
          );
          args.push("--citeproc", "--bibliography=bibliography.json");
          if (input.cslStyle != null && input.cslStyle.trim().length > 0) {
            yield* fileSystem.writeFileString(path.join(scratch.work, "style.csl"), input.cslStyle);
            args.push("--csl=style.csl");
          }
        }
        if (input.latex && input.latex.bibliography.length > 0) {
          args.push("--citeproc");
          for (const [index, item] of input.latex.bibliography.entries()) {
            const name = `latex-bibliography-${index}.bib`;
            yield* fileSystem.writeFileString(path.join(scratch.work, name), item.contents);
            args.push(`--bibliography=${name}`);
          }
        }
        const notes = [...unlistedBundleWarnings, ...conversionWarnings];
        const writerWarnings: Array<DocumentWarning> = [];
        // The writer reports warnings only after producing bytes. Rebuild once with those notes.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          document.blocks = [...preparedBlocks, ...conversionNotesBlocks(notes)];
          // Scient's own page layout runs after the security pass removed source raw nodes.
          const landscapeTables = landscapeWideTables(document.blocks, direction.rtlDocument);
          const written = yield* run(
            args,
            new TextEncoder().encode(yield* encodeJson(document).pipe(Effect.orDie)),
            writeLimits,
            partialPath,
          );
          const newlyReported = pandocWarnings(written.warnings).filter(
            (warning) => !notes.some((note) => note.message === warning.message),
          );
          if (newlyReported.length === 0) {
            yield* fileSystem.rename(partialPath, input.outputPath);
            return {
              byteLength: written.stdoutBytes,
              warnings: [...input.bundle.warnings, ...conversionWarnings, ...writerWarnings],
              summary: {
                embeddedImages: security.embeddedImages,
                placeholders: security.placeholders,
                workLogBlocks: structure.workLogBlocks,
                reasoningBlocks: structure.reasoningBlocks,
                citedReferences: cited.length,
                rtlDocument: direction.rtlDocument,
                landscapeTables,
              },
            } satisfies WordConversionResult;
          }
          if (attempt === 1) {
            return yield* new WordConversionError({
              reason: "failed",
              message:
                "Pandoc reported new warnings while writing the Word file. No file was saved.",
            });
          }
          writerWarnings.push(...newlyReported);
          notes.push(...newlyReported);
          yield* fileSystem.remove(partialPath, { force: true });
        }
        return yield* new WordConversionError({
          reason: "failed",
          message: "Pandoc could not finish the Word file.",
        });
      }),
    ).pipe(
      // Interrupting the conversion kills its Pandoc and removes its scratch.
      Effect.timeoutOrElse({
        duration: input.limits?.totalMs ?? SCIENT_WORD_CONVERSION_TIMEOUT_MS,
        orElse: () => Effect.fail(conversionTimeout(kind)),
      }),
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.logWarning("scient pandoc word conversion file error", { cause }).pipe(
            Effect.andThen(
              Effect.fail(
                new WordConversionError({
                  reason: "failed",
                  message: "Scient could not prepare the files for the Word conversion.",
                }),
              ),
            ),
          ),
      }),
      // A failed or interrupted conversion leaves no partial Word file.
      Effect.ensuring(fileSystem.remove(partialPath, { force: true }).pipe(Effect.ignoreCause())),
      Effect.provideContext(context),
    );
  });

  return PandocWordConverter.of({ availability, convert });
});

export const layer = Layer.effect(PandocWordConverter, make);

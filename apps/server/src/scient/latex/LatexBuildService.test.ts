// oxlint-disable effecttsgo/node-builtin-import -- latexmk's database identifies files by MD5.
import * as NodeCrypto from "node:crypto";

import { LogicalDocumentKey } from "@scientfactory/document-artifacts";
import { type ExecutionProcessRequest } from "@scientfactory/execution";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientLatexToolchainStatus } from "@t3tools/contracts/scientLatex";
import { describe, expect, it } from "@effect/vitest";

import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";

import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import {
  GeneratedDocumentStore,
  layer as storeLayer,
} from "../documentArtifacts/GeneratedDocumentStore.ts";
import * as LocalExecutionProcess from "../execution/LocalExecutionProcess.ts";
import { filePublicationTestHelper } from "../workspace/fileExchange.testkit.ts";
import {
  LatexBuildService,
  type LatexBuildInput,
  appendBoundedTranscript,
  emptyTranscript,
  escapesWorkspaceRoot,
  make as makeBuildService,
  renderTranscript,
} from "./LatexBuildService.ts";
import {
  LatexPackageInstaller,
  type LatexPackageInstallInput,
  type LatexPackageInstallResult,
} from "./LatexPackageInstaller.ts";
import { latexPrintedPagesFor } from "./latexPrintedPages.ts";
import { LatexToolchain } from "./LatexToolchain.ts";
import { LatexSyncTex } from "./LatexSyncTex.ts";
import { layerKnownWorkspacesAllowAll } from "../workspace/knownWorkspaces.testkit.ts";
import {
  awaitLatexBuildTerminal as awaitTerminal,
  observeLatexBuilds,
} from "./latexBuildCompletion.testkit.ts";
import {
  decodePublishedLatexBuildEvidence,
  encodePublishedLatexBuildEvidence,
} from "./latexBuildEvidence.ts";

const publicationHelper = await filePublicationTestHelper();

/** Byte-for-byte the fixture shape the document store's own tests accept. */
function minimalPdf(marker: string): Uint8Array {
  const stream = `% ${marker}\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  source += `startxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(source);
}

const authority = EnvironmentId.make("environment-scient-latex-test");
const serverEnvironment = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(authority),
    getDescriptor: Effect.die("unused environment descriptor"),
  }),
);
const syncTexLayer = Layer.succeed(
  LatexSyncTex,
  LatexSyncTex.of({
    publishIndex: () => Effect.void,
    forward: () => Effect.die("unused forward SyncTeX lookup"),
    inverse: () => Effect.die("unused inverse SyncTeX lookup"),
    pageAnchors: () => Effect.die("unused SyncTeX page anchors"),
  }),
);

const LATEXMK: ScientLatexToolchainStatus = {
  kind: "latexmk",
  executable: "latexmk",
  version: "4.79",
  probedAtEpochMs: 0,
};
/** What the probe reports once Scient has installed a distribution itself. */
const MANAGED_LATEXMK: ScientLatexToolchainStatus = {
  kind: "latexmk",
  executable: "/state/userdata/latex/managed/tinytex-2026.08/TinyTeX/bin/windows/latexmk.exe",
  version: "4.88",
  probedAtEpochMs: 0,
  source: "scient-managed",
};

const SOURCE = "\\documentclass{article}\n\\begin{document}\nhello\n\\end{document}\n";
const SOURCE_WITH_INCLUDE = [
  "\\documentclass{article}",
  "\\begin{document}",
  "\\input{sections/intro}",
  "\\end{document}",
  "",
].join("\n");
/**
 * What `latexmk -recorder` leaves at `<jobname>.fls`. A real one opens with an
 * absolute `PWD`; without one the parser reads relative paths against the
 * compile directory, which is what lets this fixture name no temporary path of
 * its own. The distribution's files are absolute and outside the workspace.
 */
const RECORDER_MANIFEST = [
  "INPUT /opt/texlive/2026/texmf.cnf",
  "INPUT /opt/texlive/2026/tex/latex/base/article.cls",
  "INPUT main.tex",
  "INPUT sections/intro.tex",
  "OUTPUT main.pdf",
  "",
].join("\n");
const ERROR_TRANSCRIPT = "./main.tex:12: Undefined control sequence.\nl.12 \\nosuchmacro\n";

/** What a base TinyTeX prints for the first document that uses `mathtools`. */
const missingPackageTranscript = (packageName: string) =>
  [
    "This is pdfTeX, Version 3.141592653-2.6-1.40.26",
    `./main.tex:3: LaTeX Error: File \`${packageName}.sty' not found.`,
    "",
    "! Emergency stop.",
    "",
  ].join("\n");

interface FakeCompile {
  readonly transcript: string;
  readonly exitCode: number;
  /** Written into the engine's `-outdir` just before the process exits. */
  readonly pdf: Uint8Array | null;
  /**
   * Recorder output, written beside the PDF as `<jobname>.fls` the way
   * `latexmk -recorder` writes it. Relative `INPUT` paths are read against the
   * compile directory, so a fixture never has to know the temporary workspace.
   */
  readonly fls?: string;
  /** What BibTeX read, written as `<jobname>.fdb_latexmk` the way `latexmk` writes it. */
  readonly fdb?: string;
  /** Other files the run leaves in its private output folder, given where that is. */
  readonly outputs?: (outputDirectory: string) => Readonly<Record<string, string>>;
  /** Holds the engine running, with nothing written yet. */
  readonly until?: Effect.Effect<void>;
  /** External edit after the pre-compile snapshot, before the recorder is collected. */
  readonly edit?: { readonly path: string; readonly contents: string };
  readonly outputNeverEnds?: boolean;
}

function outputDirectory(request: ExecutionProcessRequest): string {
  const flag = request.args.find((argument) => argument.startsWith("-outdir="));
  const tectonicFlag = request.args.indexOf("--outdir");
  if (flag !== undefined) return flag.slice("-outdir=".length);
  return tectonicFlag < 0 ? "" : (request.args[tectonicFlag + 1] ?? "");
}

/** Mirrors `buildLatexInvocation`'s own output paths so the fake writes where the service looks. */
function producedPath(request: ExecutionProcessRequest, extension: string): string {
  const root = (request.args.at(-1) ?? "").replaceAll("\\", "/");
  const baseName = (root.split("/").at(-1) ?? root).replace(/\.\w+$/u, "");
  return `${outputDirectory(request)}/${baseName}.${extension}`;
}

const makeHarness = (input: {
  readonly compiles: ReadonlyArray<FakeCompile>;
  readonly toolchain?: ScientLatexToolchainStatus;
  /** Restart with the same sources and persisted bindings but a fresh service. */
  readonly reuse?: { readonly workspaceRoot: string; readonly baseDir: string };
  /** Extra sources, keyed by workspace-relative posix path. */
  readonly files?: Readonly<Record<string, string>>;
  /** The document `buildInput` points at; defaults to the root-level `main.tex`. */
  readonly relativePath?: string;
  /** Everything asked for is placed unless a test says otherwise. */
  readonly install?: (
    request: LatexPackageInstallInput,
  ) => Effect.Effect<LatexPackageInstallResult>;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fileSystem.realPath(
      input.reuse?.workspaceRoot ??
        (yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-workspace-" })),
    );
    const baseDir = yield* fileSystem.realPath(
      input.reuse?.baseDir ??
        (yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-state-" })),
    );
    if (input.reuse === undefined) {
      yield* fileSystem.writeFileString(path.join(workspaceRoot, "main.tex"), SOURCE);
    }
    for (const [relativePath, contents] of Object.entries(input.files ?? {})) {
      const absolutePath = path.join(workspaceRoot, relativePath);
      yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
      yield* fileSystem.writeFileString(absolutePath, contents);
    }

    const started = yield* Queue.unbounded<ExecutionProcessRequest>();
    const completionLayer = yield* observeLatexBuilds();
    const startCount = yield* Ref.make(0);
    const cancelCount = yield* Ref.make(0);
    const pending = yield* Ref.make<ReadonlyArray<FakeCompile>>(input.compiles);

    const port: LocalExecutionProcess.ExecutionProcess["Service"] = {
      start: (request) =>
        Effect.gen(function* () {
          const compile = yield* Ref.modify(pending, (compiles) => {
            const next = compiles[0];
            return next === undefined
              ? ([null, compiles] as const)
              : ([next, compiles.slice(1)] as const);
          });
          if (compile === null) return yield* Effect.die("the fake engine ran out of compiles");
          yield* Ref.update(startCount, (count) => count + 1);
          yield* Queue.offer(started, request);
          const exitSignal = yield* Deferred.make<number>();
          const finish = Effect.gen(function* () {
            yield* compile.until ?? Effect.void;
            if (compile.edit) {
              yield* fileSystem.writeFileString(
                path.join(workspaceRoot, compile.edit.path),
                compile.edit.contents,
              );
            }
            if (compile.pdf !== null || compile.fls !== undefined) {
              yield* fileSystem.makeDirectory(outputDirectory(request), { recursive: true });
            }
            if (compile.pdf !== null) {
              yield* fileSystem.writeFile(producedPath(request, "pdf"), compile.pdf);
            }
            if (compile.fls !== undefined) {
              yield* fileSystem.writeFileString(producedPath(request, "fls"), compile.fls);
            }
            if (compile.fdb !== undefined) {
              yield* fileSystem.writeFileString(producedPath(request, "fdb_latexmk"), compile.fdb);
            }
            for (const [name, contents] of Object.entries(
              compile.outputs?.(outputDirectory(request)) ?? {},
            )) {
              const target = path.join(outputDirectory(request), name);
              yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
              yield* fileSystem.writeFileString(target, contents);
            }
            yield* Deferred.succeed(exitSignal, compile.exitCode);
          }).pipe(Effect.orDie);
          yield* finish;
          const cancellationStarted = yield* Ref.make(false);
          // Allocate completion before exit can synchronously re-enter cancellation.
          const retirement = yield* Deferred.make<void>();
          return {
            output: Stream.make({ stream: "stdout" as const, text: compile.transcript }).pipe(
              Stream.concat(
                compile.outputNeverEnds ? Stream.fromEffect(Effect.never) : Stream.empty,
              ),
            ),
            exitCode: Deferred.await(exitSignal),
            cancel: Effect.uninterruptible(
              Effect.gen(function* () {
                const ownsCancellation = yield* Ref.modify(
                  cancellationStarted,
                  (started) => [!started, true] as const,
                );
                if (ownsCancellation) {
                  const retired = yield* Effect.exit(
                    Ref.update(cancelCount, (count) => count + 1).pipe(
                      Effect.andThen(Deferred.succeed(exitSignal, 130)),
                      Effect.asVoid,
                    ),
                  );
                  yield* Deferred.done(retirement, retired);
                }
                yield* Deferred.await(retirement);
              }),
            ),
          };
        }),
    };

    const installRequests = yield* Queue.unbounded<LatexPackageInstallInput>();
    const installCount = yield* Ref.make(0);
    const installer = LatexPackageInstaller.of({
      install: (request) =>
        Effect.gen(function* () {
          yield* Ref.update(installCount, (count) => count + 1);
          yield* Queue.offer(installRequests, request);
          return yield* (
            input.install ?? ((asked) => Effect.succeed({ installed: asked.packages, failed: [] }))
          )(request);
        }),
      // The fixture distribution resolves every file a preamble names.
      unresolvedFiles: () => Effect.succeed([]),
    });

    const realStoreLayer = storeLayer.pipe(Layer.provide(serverEnvironment));

    const serviceLayer = Layer.effect(LatexBuildService, makeBuildService).pipe(
      Layer.provideMerge(
        WorkspaceFileSystem.layer.pipe(
          Layer.provide(layerKnownWorkspacesAllowAll),
          Layer.provide(WorkspaceEntries.layer),
          Layer.provide(WorkspacePaths.layer),
        ),
      ),
      Layer.provide(syncTexLayer),
      Layer.provide(Layer.succeed(LatexPackageInstaller, installer)),
      Layer.provide(Layer.succeed(LocalExecutionProcess.ExecutionProcess, port)),
      Layer.provide(
        Layer.succeed(
          LatexToolchain,
          LatexToolchain.of({
            probe: () => Effect.succeed({ ...(input.toolchain ?? LATEXMK), compilers: [] }),
          }),
        ),
      ),
      Layer.provideMerge(realStoreLayer),
      Layer.provideMerge(
        ServerConfig.layerTest(
          workspaceRoot,
          baseDir,
          publicationHelper === undefined ? {} : { filePublicationHelperPath: publicationHelper },
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(completionLayer),
    );

    const buildInput = {
      workspaceRoot,
      relativePath: input.relativePath ?? "main.tex",
    } satisfies LatexBuildInput;
    // Provide the layer around the whole scenario so consecutive requests see the same store and cache.
    const build = LatexBuildService.use((service) =>
      service.requestBuild(buildInput).pipe(Effect.andThen(awaitTerminal(service, buildInput))),
    );
    return {
      build,
      buildInput,
      serviceLayer,
      started,
      startCount,
      cancelCount,
      installRequests,
      installCount,
      workspaceRoot,
      baseDir,
      /** Where `ServerConfig.layerTest` derives this environment's LaTeX state. */
      latexDir: path.join(baseDir, "userdata", "latex"),
    };
  });

/** A successful terminal state follows the evidence write. */
const persistedEvidencePath = (latexDir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(latexDir, "evidence");
    const files = (yield* fileSystem.readDirectory(directory)).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files).toHaveLength(1);
    return path.join(directory, files[0]!);
  });

describe("LatexBuildService printed pages", () => {
  const md5 = (contents: string) => NodeCrypto.createHash("md5").update(contents).digest("hex");
  const FILES = {
    "main.tex": "\\documentclass{book}\n\\include{one}\n\\bibliography{refs}\n",
    "one.tex": "One.\n",
    "refs.bib": "@book{a, title={A}}\n",
  };
  const ROOT_AUX = [
    "\\relax ",
    "\\@input{one.aux}",
    "\\newlabel{fig:a}{{2.1}{iv}{A \\{ title}{figure.2.1}{}}",
    "\\newlabel{fig:a@cref}{{[figure][1][2]2.1}{[1][4][]4}}",
    "\\newlabel{twice}{{1}{3}}",
    "\\newlabel{blank}{{1}{}}",
    "",
  ].join("\n");
  const CHILD_AUX = "\\relax \n\\newlabel{sec:one}{{1}{12}}\n\\newlabel{twice}{{2}{9}}\n";

  interface Run {
    readonly rootAux: string;
    readonly childAux: string | null;
    /** What the last pass read, when it is not what it wrote. */
    readonly readAux: string;
    readonly log: string;
    readonly readBib: string;
    readonly rewritten: string;
    readonly result: string;
  }
  /** Names and shapes as latexmk 4.88 writes them with an output folder outside the project. */
  const settledRun = (changes: Partial<Run> = {}): FakeCompile => {
    const run: Run = {
      rootAux: ROOT_AUX,
      childAux: CHILD_AUX,
      readAux: changes.rootAux ?? ROOT_AUX,
      log: "This is pdfTeX\nOutput written on main.pdf (12 pages).\n",
      readBib: FILES["refs.bib"],
      rewritten: "",
      result: "0",
      ...changes,
    };
    const source = (name: string, contents: string, maker = "") =>
      `  "${name}" 1 ${Buffer.byteLength(contents)} ${md5(contents)} "${maker}"`;
    return {
      transcript: "",
      exitCode: 0,
      pdf: minimalPdf("pages"),
      outputs: (out) => ({
        "main.aux": run.rootAux,
        ...(run.childAux === null ? {} : { "one.aux": run.childAux }),
        "main.log": run.log,
        "main.fls": [
          "INPUT /opt/texlive/2026/tex/latex/base/book.cls",
          "INPUT main.tex",
          `OUTPUT ${out}/main.log`,
          `INPUT ${out}/main.aux`,
          ...(run.childAux === null ? [] : [`INPUT ${out}/one.aux`]),
          `OUTPUT ${out}/main.aux`,
          "INPUT one.tex",
          ...(run.childAux === null ? [] : [`OUTPUT ${out}/one.aux`]),
          `OUTPUT ${out}/main.pdf`,
          `INPUT ${out}/main.aux`,
          "",
        ].join("\n"),
        "main.fdb_latexmk": [
          "# Fdb version 4",
          `["bibtex ${out}/main"] 1 "${out}/main.aux" "${out}/main.bbl" "main" 2 0`,
          source("refs.bib", run.readBib),
          "  (generated)",
          `  "${out}/main.bbl"`,
          "  (rewritten before read)",
          `["pdflatex"] 1 "main.tex" "${out}/main.pdf" "main" 2 ${run.result}`,
          source(`${out}/main.aux`, run.readAux, "pdflatex"),
          ...(run.childAux === null ? [] : [source(`${out}/one.aux`, run.childAux, "pdflatex")]),
          source("main.tex", FILES["main.tex"]),
          source("one.tex", FILES["one.tex"]),
          "  (generated)",
          `  "${out}/main.aux"`,
          "  (rewritten before read)",
          ...(run.rewritten === "" ? [] : [`  "${out}/${run.rewritten}"`]),
          "",
        ].join("\n"),
      }),
    };
  };
  const readReceipt = (latexDir: string) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const file = yield* persistedEvidencePath(latexDir);
      const receipt = decodePublishedLatexBuildEvidence(yield* fileSystem.readFileString(file));
      if (receipt === null) return yield* Effect.die("missing build evidence");
      return { file, receipt };
    });
  const buildPages = (compile: FakeCompile) =>
    Effect.gen(function* () {
      // One compile: reading the pages must never ask the engine for another.
      const harness = yield* makeHarness({ files: FILES, compiles: [compile] });
      const finished = yield* harness.build.pipe(Effect.provide(harness.serviceLayer));
      expect(finished).toMatchObject({ state: "succeeded", failureSummary: null });
      // Shadow evidence stays on the server.
      expect(JSON.stringify(finished)).not.toContain("fig:a");
      expect(finished).not.toHaveProperty("printedPages");
      return { harness, finished, ...(yield* readReceipt(harness.latexDir)) };
    });

  it.live("keeps the pages a settled run printed with the PDF they came from", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { harness, finished, file, receipt } = yield* buildPages(settledRun());
      expect(finished.descriptor).toMatchObject({ revisionId: receipt.revisionId });
      const pages = latexPrintedPagesFor(finished.logicalDocumentKey, receipt.printedPages);
      expect(pages).toMatchObject({
        status: "candidate",
        // A key defined twice, an empty page and cleveref's private record are withheld.
        pages: [
          ["fig:a", "iv"],
          ["sec:one", "12"],
        ],
        withheldKeys: 3,
        recipe: { engine: "pdflatex", toolchain: "latexmk", version: "4.79" },
        toolInputs: [{ path: "refs.bib", byteLength: FILES["refs.bib"].length }],
        unidentifiedInputs: 1,
      });
      expect(latexPrintedPagesFor("latex:other:main.tex", receipt.printedPages)).toBeUndefined();

      const statusAfterRestart = Effect.gen(function* () {
        const restarted = yield* makeHarness({ reuse: harness, compiles: [] });
        return yield* LatexBuildService.use((service) => service.status(harness.buildInput)).pipe(
          Effect.provide(restarted.serviceLayer),
        );
      });
      // A record this version cannot read must not cost the PDF its freshness.
      yield* fileSystem.writeFileString(
        file,
        encodePublishedLatexBuildEvidence({ ...receipt, printedPages: { schemaVersion: 9 } }),
      );
      expect((yield* statusAfterRestart).state).toBe("succeeded");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("carries the pages when saving the PDF into the project moves the epoch", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        files: FILES,
        compiles: [settledRun()],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        const finished = yield* harness.build;
        const { receipt } = yield* readReceipt(harness.latexDir);
        expect(receipt.printedPages).toMatchObject({ status: "candidate" });
        const acknowledged = yield* service.acknowledgeOutputPublication({
          logicalDocumentKey: finished.logicalDocumentKey,
          artifactId: receipt.artifactId,
          revisionId: receipt.revisionId,
          expectedMutationEpoch: receipt.mutationEpoch!,
          publicationEpoch: "next-epoch",
        });
        expect(acknowledged).toBe(true);
        const { receipt: rebound } = yield* readReceipt(harness.latexDir);
        expect(rebound.mutationEpoch).toBe("next-epoch");
        expect(rebound.printedPages).toEqual(receipt.printedPages);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live.each([
    {
      because: "long distinct keys would bloat every SyncTeX lookup",
      run: {
        rootAux:
          ROOT_AUX +
          Array.from(
            { length: 1800 },
            (_, i) => `\\newlabel{${"x".repeat(90)}${i}}{{1}{2}}\n`,
          ).join(""),
      },
      reason: "too-large",
    },
    {
      because: "the last pass read older page numbers",
      run: { readAux: ROOT_AUX.replace("{iv}", "{iii}") },
      reason: "not-settled",
    },
    {
      because: "latexmk recorded the file only after it was rewritten",
      run: { rewritten: "one.aux" },
      reason: "not-settled",
    },
    {
      because: "LaTeX asked for another run, in a message its log wrapped",
      run: {
        log: "LaTeX Warning: Label(s) may have\n changed. Rerun to get cross-references right.\n",
      },
      reason: "references-unresolved",
    },
    {
      because: "a reference is undefined",
      run: { log: "LaTeX Warning: There were undefined references.\n" },
      reason: "references-unresolved",
    },
    { because: "a chapter was left out", run: { childAux: null }, reason: "chapter-not-built" },
    {
      because: "an auxiliary file points outside the run",
      run: { rootAux: ROOT_AUX.replace("one.aux", "../../outside.aux") },
      reason: "chapter-not-built",
    },
    {
      because: "a label record cannot be read",
      run: { rootAux: `${ROOT_AUX}\\newlabel{open}{{1}{2}\n` },
      reason: "auxiliary-unsupported",
    },
    {
      because: "the bibliography changed after BibTeX read it",
      run: { readBib: "@book{a, title={B}}\n" },
      reason: "inputs-unidentified",
    },
    {
      because: "latexmk recorded a failed step",
      run: { result: "2" },
      reason: "record-incomplete",
    },
  ] as const)("publishes the PDF but no pages when $because", ({ run, reason }) =>
    Effect.gen(function* () {
      const { receipt } = yield* buildPages(settledRun(run));
      expect(receipt.printedPages).toMatchObject({ status: "rejected", reason });
      expect(receipt.printedPages).not.toHaveProperty("pages");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("LatexBuildService", () => {
  const recordedCompile = (marker: string) => ({
    transcript: "",
    exitCode: 0,
    pdf: minimalPdf(marker),
    fls: RECORDER_MANIFEST,
  });

  const includedFiles = (introduction: string) => ({
    "main.tex": SOURCE_WITH_INCLUDE,
    "sections/intro.tex": introduction,
  });

  it.live("installs a package the managed distribution was missing and compiles again", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const hold = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        toolchain: MANAGED_LATEXMK,
        compiles: [
          { transcript: missingPackageTranscript("mathtools"), exitCode: 1, pdf: null },
          { transcript: "", exitCode: 0, pdf: minimalPdf("resolved") },
        ],
        install: (request) =>
          Deferred.await(hold).pipe(Effect.as({ installed: request.packages, failed: [] })),
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        yield* service.requestBuild(harness.buildInput);
        const asked = yield* Queue.take(harness.installRequests);

        expect(asked.packages).toEqual(["mathtools"]);
        // tlmgr lives beside the engine inside the distribution Scient placed.
        expect(asked.binDirectory).toBe(path.dirname(MANAGED_LATEXMK.executable ?? ""));

        // The fetch is not a state of its own: the build is still running, and
        // the snapshot says what it is waiting for so the strip can too.
        const waiting = yield* service.status(harness.buildInput);
        expect(waiting.state).toBe("running");
        expect(waiting.installingPackages).toEqual(["mathtools"]);

        yield* Deferred.succeed(hold, undefined);
        const finished = yield* awaitTerminal(service, harness.buildInput);
        expect(finished.state).toBe("succeeded");
        expect(finished.installingPackages).toBeUndefined();
        expect(finished.descriptor).toMatchObject({ bindingStatus: "current" });
        expect(yield* Ref.get(harness.startCount)).toBe(2);
        expect(yield* Ref.get(harness.installCount)).toBe(1);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("finishes a completed compiler even when its output pipe stays open", () =>
    Effect.gen(function* () {
      const draining = yield* Deferred.make<void>();
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      const h = yield* makeHarness({
        compiles: [
          { transcript: "", exitCode: 0, pdf: minimalPdf("completed"), outputNeverEnds: true },
        ],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        yield* service.requestBuild(h.buildInput);
        yield* Deferred.await(draining);
        expect(yield* Ref.get(h.cancelCount)).toBe(0);
        yield* clock.adjust(Duration.seconds(2));
        expect((yield* awaitTerminal(service, h.buildInput)).state).toBe("succeeded");
        expect(yield* Ref.get(h.cancelCount)).toBe(1);
      }).pipe(
        Effect.provide(h.serviceLayer),
        Effect.provideService(Clock.Clock, {
          ...clock,
          sleep: (duration) =>
            Duration.toMillis(duration) === 2000
              ? Deferred.succeed(draining, undefined).pipe(Effect.andThen(clock.sleep(duration)))
              : clock.sleep(duration),
        }),
      );
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, TestClock.layer())), Effect.scoped),
  );

  it.live("compiles a subdirectory root from its own directory and rebases its diagnostics", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const harness = yield* makeHarness({
        relativePath: "paper/main.tex",
        files: {
          "paper/main.tex": SOURCE,
          "paper/sections/intro.tex": "intro\n",
        },
        compiles: [
          {
            // Printed the way the engine prints it: relative to its own cwd.
            transcript: [
              "./sections/intro.tex:7: Undefined control sequence.",
              "l.7 \\nosuchmacro",
              "",
              "/opt/texlive/tex/latex/base/article.cls:11: Package error.",
              "",
              "warning: algorithm.sty:11:",
              "",
            ].join("\n"),
            exitCode: 0,
            pdf: minimalPdf("build-sub"),
          },
        ],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        yield* service.requestBuild(harness.buildInput);
        const request = yield* Queue.take(harness.started);
        // `\input{sections/intro}` only resolves when TeX runs from `paper/`.
        expect(request.cwd).toBe(path.join(harness.workspaceRoot, "paper"));
        // Without these TeX hard-wraps its own messages at 79 columns.
        expect(request.environment).toMatchObject({
          max_print_line: "1000",
          error_line: "254",
          half_error_line: "238",
        });

        const finished = yield* awaitTerminal(service, harness.buildInput);
        expect(finished.state).toBe("succeeded");
        expect(finished.rootRelativePath).toBe("paper/main.tex");
        // Clients only understand workspace-relative paths.
        expect(finished.diagnostics[0]).toMatchObject({
          severity: "error",
          file: "paper/sections/intro.tex",
          line: 7,
        });
        // A path outside the workspace keeps its message and loses its file.
        expect(finished.diagnostics[1]).toMatchObject({ severity: "error", file: null, line: 11 });
        // A bundled package basename is a location label, not a project file.
        expect(finished.diagnostics[2]).toMatchObject({
          severity: "warning",
          file: null,
          line: 11,
          message: "algorithm.sty:11: TeX warning",
        });
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("keeps the last clean PDF as the stale binding when a later run errors out", () =>
    Effect.gen(function* () {
      // The truthful slice: the attempt fails, and the PDF that did compile
      // stays where the reader can see it, flagged as behind the source.
      const harness = yield* makeHarness({
        compiles: [
          { transcript: "", exitCode: 0, pdf: minimalPdf("clean") },
          { transcript: ERROR_TRANSCRIPT, exitCode: 1, pdf: minimalPdf("half-typeset") },
        ],
      });
      yield* Effect.gen(function* () {
        const store = yield* GeneratedDocumentStore;
        const succeeded = yield* harness.build;
        expect(succeeded.state).toBe("succeeded");
        const publishedRevision =
          succeeded.descriptor?._tag === "generated-pdf" ? succeeded.descriptor.revisionId : null;
        expect(publishedRevision).not.toBeNull();

        const failed = yield* harness.build;

        expect(failed.state).toBe("failed");
        expect(failed.failureSummary).toContain("main.tex:12:");
        expect(failed.diagnostics[0]).toMatchObject({
          severity: "error",
          file: "main.tex",
          line: 12,
        });
        // `failProduction` is what leaves this behind: the same revision, still
        // rendered, now carrying the reason it is out of date.
        expect(failed.descriptor).toMatchObject({
          revisionId: publishedRevision,
          bindingStatus: "stale",
          staleReason: failed.failureSummary,
        });
        // The half-typeset PDF never became a revision of anything.
        const bound = yield* store.getDescriptor(
          LogicalDocumentKey.make(failed.logicalDocumentKey),
        );
        expect(bound).toMatchObject({ bindingStatus: "stale", revisionId: publishedRevision });
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("never rebuilds a document nobody touched, however often it is polled", () =>
    Effect.gen(function* () {
      // Polling an open document must never schedule another compile by itself.
      const harness = yield* makeHarness({
        files: includedFiles("The introduction.\n"),
        compiles: [recordedCompile("once")],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        expect((yield* harness.build).state).toBe("succeeded");

        // regression: ef84076d62 fix(latex): tie a published PDF's freshness to the sources it was built from
        for (let poll = 0; poll < 3; poll += 1) {
          const snapshot = yield* service.status(harness.buildInput);
          expect(snapshot.state).toBe("succeeded");
          expect(snapshot.descriptor).toMatchObject({ bindingStatus: "current" });
          expect(snapshot.pendingRerun).toBe(false);
        }
        // The fake engine only has one compile; a second would have died.
        expect(yield* Ref.get(harness.startCount)).toBe(1);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  const partialBook = {
    "main.tex": [
      "\\documentclass{book}",
      "\\includeonly{sections/intro}",
      "\\begin{document}",
      "\\include{sections/intro}",
      "\\include{two}",
      "\\end{document}",
    ].join("\n"),
    "sections/intro.tex": "Introduction.\n",
    "two.tex": "Excluded.\n",
  };
  const firstPass = recordedCompile("partial");
  const buildPartialBook = (retry: FakeCompile) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ files: partialBook, compiles: [firstPass, retry] });
      const finished = yield* harness.build.pipe(Effect.provide(harness.serviceLayer));
      expect(yield* Ref.get(harness.startCount)).toBe(2);
      return finished;
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

  it.live("qualifies only the chapters read by an unchanged includeonly build", () =>
    Effect.gen(function* () {
      const finished = yield* buildPartialBook(firstPass);
      expect(finished).toMatchObject({ state: "succeeded", failureSummary: null });
      expect(Object.keys(finished.visualSourceRevisions ?? {}).sort()).toEqual([
        "main.tex",
        "sections/intro.tex",
      ]);
    }),
  );

  it.live.each([
    {
      change: "edits a recorded chapter",
      retry: { edit: { path: "sections/intro.tex", contents: "Changed.\n" } },
    },
    { change: "drops a recorded chapter", retry: { fls: "INPUT main.tex\nOUTPUT main.pdf\n" } },
    { change: "adds the skipped chapter", retry: { fls: `INPUT two.tex\n${RECORDER_MANIFEST}` } },
  ] as const)("rejects a qualification run that $change", ({ retry }) =>
    Effect.gen(function* () {
      const finished = yield* buildPartialBook({ ...firstPass, ...retry });
      expect(finished).toMatchObject({ state: "failed", failureClass: "sources_changed" });
      expect(finished.visualSourceRevisions).toBeUndefined();
    }),
  );

  it.live("withholds source proof if the second recorder omits the root", () =>
    Effect.gen(function* () {
      const finished = yield* buildPartialBook({
        ...firstPass,
        fls: "INPUT sections/intro.tex\nOUTPUT main.pdf\n",
      });
      expect(finished.state).toBe("succeeded");
      expect(finished.visualSourceRevisions).toEqual({});
    }),
  );

  it.live("qualifies an indirect input but never infers missing proof after restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const compile = { ...firstPass, fls: `INPUT nested.tex\n${RECORDER_MANIFEST}` };
      const harness = yield* makeHarness({
        files: {
          "main.tex": SOURCE_WITH_INCLUDE,
          "sections/intro.tex": "\\input{nested}\n",
          "nested.tex": "Nested.\n",
        },
        compiles: [compile, compile],
      });
      const finished = yield* harness.build.pipe(Effect.provide(harness.serviceLayer));
      expect(finished.state).toBe("succeeded");
      expect(yield* Ref.get(harness.startCount)).toBe(2);
      expect(finished.visualSourceRevisions?.["nested.tex"]).toMatch(/^sha256:[a-f0-9]{64}$/u);

      const path = yield* persistedEvidencePath(harness.latexDir);
      const receipt = decodePublishedLatexBuildEvidence(yield* fs.readFileString(path));
      const rootRevision = receipt?.sourceRevisions?.["main.tex"];
      if (!receipt || !rootRevision) return yield* Effect.die("missing build proof");
      const readAfterRestart = Effect.gen(function* () {
        const restarted = yield* makeHarness({ reuse: harness, compiles: [] });
        const restored = yield* LatexBuildService.use((service) =>
          service.status(harness.buildInput),
        ).pipe(Effect.provide(restarted.serviceLayer));
        expect(restored.state).toBe("succeeded");
        return restored.visualSourceRevisions;
      });
      expect(yield* readAfterRestart).toEqual(receipt.sourceRevisions);

      // Legacy or partial proof cannot identify all compiled inputs.
      const { sourceRevisions: _proof, ...legacy } = receipt;
      yield* fs.writeFileString(path, encodePublishedLatexBuildEvidence(legacy));
      expect(yield* readAfterRestart).toEqual({});
      yield* fs.writeFileString(
        path,
        encodePublishedLatexBuildEvidence({
          ...legacy,
          sourceRevisions: { "main.tex": rootRevision },
        }),
      );
      expect(yield* readAfterRestart).toEqual({});
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("never lends an older revision's evidence to a newer PDF after restart", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const originalIntroduction = "The original introduction.\n";
      const replacementIntroduction = "The replacement introduction.\n";
      const first = yield* makeHarness({
        files: includedFiles(originalIntroduction),
        compiles: [recordedCompile("revision-a"), recordedCompile("revision-b")],
      });

      const { secondRevision, oldEvidence, evidencePath } = yield* Effect.gen(function* () {
        const firstFinished = yield* first.build;
        expect(firstFinished.state).toBe("succeeded");
        const firstRevision =
          firstFinished.descriptor?._tag === "generated-pdf"
            ? firstFinished.descriptor.revisionId
            : null;
        const evidencePath = yield* persistedEvidencePath(first.latexDir);
        const oldEvidence = yield* fileSystem.readFileString(evidencePath);

        yield* fileSystem.writeFileString(
          path.join(first.workspaceRoot, "sections/intro.tex"),
          replacementIntroduction,
        );
        const secondFinished = yield* first.build;
        expect(secondFinished.state).toBe("succeeded");
        const secondRevision =
          secondFinished.descriptor?._tag === "generated-pdf"
            ? secondFinished.descriptor.revisionId
            : null;
        expect(secondRevision).not.toBe(firstRevision);
        return { secondRevision, oldEvidence, evidencePath };
      }).pipe(Effect.provide(first.serviceLayer));

      // Model a crash after revision B became the binding but before its
      // evidence replaced revision A's file, followed by an undo while the
      // server was down. Source A now matches the surviving evidence bytes, but
      // those bytes must never vouch for PDF B.
      yield* fileSystem.writeFileString(evidencePath, oldEvidence);
      yield* fileSystem.writeFileString(
        path.join(first.workspaceRoot, "sections/intro.tex"),
        originalIntroduction,
      );

      const restarted = yield* makeHarness({
        reuse: first,
        compiles: [recordedCompile("revision-c")],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        const restored = yield* service.status(restarted.buildInput);
        expect(restored.state).toBe("idle");
        expect(restored.descriptor).toMatchObject({ bindingStatus: "stale" });
        expect(restored.visualSourceRevisions).toEqual({});
        expect(yield* Ref.get(restarted.startCount)).toBe(0);
        yield* service.requestBuild(restarted.buildInput);
        expect(restored.descriptor).toMatchObject({ revisionId: secondRevision });

        const rebuilt = yield* awaitTerminal(service, restarted.buildInput);
        expect(rebuilt.state).toBe("succeeded");
        expect(rebuilt.descriptor).not.toMatchObject({ revisionId: secondRevision });
        expect(yield* Ref.get(restarted.startCount)).toBe(1);
      }).pipe(Effect.provide(restarted.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("discovers the one nearby root that directly includes an opened fragment", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        relativePath: "sections/intro.tex",
        files: includedFiles("Editable introduction.\n"),
        compiles: [recordedCompile("fragment-root")],
      });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        const queued = yield* service.requestBuild(harness.buildInput);
        expect(queued.rootRelativePath).toBe("main.tex");

        const request = yield* Queue.take(harness.started);
        expect(request.args.at(-1)?.replaceAll("\\", "/")).toMatch(/(?:^|\/)main\.tex$/u);

        const finished = yield* awaitTerminal(service, harness.buildInput);
        expect(finished.state).toBe("succeeded");
        expect(finished.rootRelativePath).toBe("main.tex");
        expect(finished.visualSourceRevisions?.["sections/intro.tex"]).toMatch(
          /^sha256:[a-f0-9]{64}$/u,
        );
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  const engineRecord = [
    '["pdflatex"] 1 "main.tex" "main.pdf" "main" 2 0',
    '  "main.tex" 1 100 abc ""',
    "  (generated)",
    '  "main.pdf"',
    "  (rewritten before read)",
    "",
  ].join("\n");
  /** Builds `main.tex` while `during` saves in another workspace, then settles. */
  const buildBeside = (scenario: {
    readonly source?: string;
    readonly inputs?: (other: string) => ReadonlyArray<string>;
    readonly fdb?: ((other: string) => string) | null;
    readonly during: string;
    readonly after?: string;
    /** Files that are not there until the save; the others already exist. */
    readonly missing?: ReadonlyArray<string>;
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const other = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-other-" }),
      );
      // The two folders share a parent, as `../B/shared.tex` needs.
      const named = `../${path.basename(other)}`;
      const saved = yield* Deferred.make<void>();
      const compile = {
        transcript: "",
        exitCode: 0,
        pdf: minimalPdf("beside"),
        fls: [
          "INPUT main.tex",
          ...(scenario.inputs?.(named) ?? []).map((input) => `INPUT ${input}`),
          "OUTPUT main.pdf",
          "",
        ].join("\n"),
        ...(scenario.fdb === null
          ? {}
          : { fdb: scenario.fdb?.(named) ?? "# Fdb version 4\n" + engineRecord }),
      };
      const harness = yield* makeHarness({
        files: { "main.tex": scenario.source ?? SOURCE },
        compiles: [{ ...compile, until: Deferred.await(saved) }, compile, compile],
      });
      return yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const save = (relativePath: string, contents: string) =>
          files.writeFile({ cwd: other, relativePath, contents });
        for (const file of new Set([scenario.during, scenario.after ?? scenario.during]))
          if (!scenario.missing?.includes(file)) yield* save(file, "before");
        yield* service.requestBuild(harness.buildInput);
        yield* Queue.take(harness.started);
        yield* save(scenario.during, "during");
        yield* Deferred.succeed(saved, undefined);
        const first = yield* awaitTerminal(service, harness.buildInput);
        const second = first.state === "succeeded" ? first : yield* harness.build;
        expect(second.state).toBe("succeeded");
        yield* save(scenario.after ?? scenario.during, "after");
        const later = yield* service.status(harness.buildInput);
        return { first, later: later.state };
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
  const CHANGED = expect.stringContaining("changed while the document was compiling");

  it.live("finishes a build while another project is saved", () =>
    Effect.gen(function* () {
      const { first, later } = yield* buildBeside({ during: "notes.tex" });
      expect(first).toMatchObject({ state: "succeeded", failureSummary: null });
      expect(later).toBe("succeeded");
    }),
  );

  it.live.each([
    {
      reason: "a source another project shares",
      inputs: (other: string) => [`${other}/shared.tex`],
      during: "shared.tex",
    },
    // A missing input checked by \IfFileExists leaves no record. Create a
    // different file after the retry so both saves are creations.
    {
      reason: "a new file",
      during: "optional.tex",
      after: "another.tex",
      missing: ["optional.tex", "another.tex"],
    },
    {
      reason: "a bibliography only BibTeX reads",
      fdb: (other: string) =>
        [
          "# Fdb version 4",
          '["bibtex main"] 1 "main.aux" "main.bbl" "main" 2 0',
          `  "${other}/refs.bib" 1.5 3 ab ""`,
          "  (generated)",
          '  "main.bbl"',
          "  (rewritten before read)",
          engineRecord,
        ].join("\n"),
      during: "refs.bib",
    },
    // Without the full list of what a run read, any save may matter.
    { reason: "any file when latexmk left no record", fdb: null, during: "notes.tex" },
    {
      reason: "a bibliography when latexmk left an empty record",
      fdb: () => "",
      during: "refs.bib",
    },
    {
      reason: "a font that XeLaTeX can omit from its records",
      source: `% !TEX program = xelatex\n${SOURCE}`,
      fdb: () => "# Fdb version 4\n" + engineRecord.replace("pdflatex", "xelatex"),
      during: "font.otf",
    },
    {
      reason: "any file for LuaLaTeX, which records only some reads",
      fdb: () => "# Fdb version 4\n" + engineRecord.replace("pdflatex", "lualatex"),
      source: `% !TEX program = lualatex\n${SOURCE}`,
      during: "notes.tex",
    },
  ])("refuses a build during which another project saved $reason", (scenario) =>
    Effect.gen(function* () {
      const { first, later } = yield* buildBeside(scenario);
      expect(first).toMatchObject({ state: "failed", failureSummary: CHANGED });
      // The rebuilt PDF goes stale with the next such save.
      expect(later).toBe("idle");
    }),
  );

  it.live("makes a finished PDF stale when another project gains a file", () =>
    Effect.gen(function* () {
      const { first, later } = yield* buildBeside({
        during: "notes.tex",
        after: "optional.tex",
        missing: ["optional.tex"],
      });
      expect(first.state).toBe("succeeded");
      expect(later).toBe("idle");
    }),
  );

  it.live("keeps a shared input's neighbors in another project from making a PDF stale", () =>
    Effect.gen(function* () {
      const { later } = yield* buildBeside({
        inputs: (other) => [`${other}/shared.tex`],
        during: "shared.tex",
        after: "chapters/notes.tex",
      });
      expect(later).toBe("succeeded");
    }),
  );

  it.live("never compiles a Windows drive-relative path", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ compiles: [] });
      yield* Effect.gen(function* () {
        const service = yield* LatexBuildService;
        const outcome = yield* service
          .requestBuild({
            workspaceRoot: harness.buildInput.workspaceRoot,
            relativePath: "C:evil\\x.tex",
          })
          .pipe(Effect.result);

        // Windows drive-relative paths resolve differently on same/other drives. Missing same-drive
        // files and absolute cross-drive results must both stop before the engine and never name
        // outside-root inputs.
        if (outcome._tag === "Failure") {
          expect(outcome.failure.reason).toBe("invalid-path");
        } else {
          expect(outcome.success.state).toBe("failed");
          expect(escapesWorkspaceRoot(outcome.success.rootRelativePath)).toBe(false);
        }
        expect(yield* Ref.get(harness.startCount)).toBe(0);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("escapesWorkspaceRoot", () => {
  it("rejects parent walks and anything path.relative could not keep relative", () => {
    expect(escapesWorkspaceRoot("main.tex")).toBe(false);
    expect(escapesWorkspaceRoot("paper/sections/intro.tex")).toBe(false);
    expect(escapesWorkspaceRoot("")).toBe(true);
    expect(escapesWorkspaceRoot("..")).toBe(true);
    expect(escapesWorkspaceRoot("../outside.tex")).toBe(true);
    // `path.relative` returns these when the two sides share no root at all,
    // which is how a Windows drive-relative request escapes.
    expect(escapesWorkspaceRoot("/etc/passwd")).toBe(true);
    expect(escapesWorkspaceRoot("C:/other/evil/x.tex")).toBe(true);
  });
});

describe("appendBoundedTranscript", () => {
  it("drops the middle of an oversized transcript, never the ending", () => {
    const noise = "x".repeat(1024 * 1024);
    let state = appendBoundedTranscript(emptyTranscript, "This is pdfTeX\n");
    for (let chunk = 0; chunk < 5; chunk += 1) {
      state = appendBoundedTranscript(state, noise);
    }
    state = appendBoundedTranscript(state, "\n./main.tex:12: Undefined control sequence.\n");
    const text = renderTranscript(state);

    // The engine's verdict is the last thing it prints, so the tail is the part
    // worth keeping; the banner survives as a short head.
    expect(text.startsWith("This is pdfTeX\n")).toBe(true);
    expect(text.endsWith("\n./main.tex:12: Undefined control sequence.\n")).toBe(true);
    expect(text).toContain("[transcript truncated]");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4 * 1024 * 1024 + 64);
  });
});

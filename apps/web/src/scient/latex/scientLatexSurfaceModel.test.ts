import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactRevisionId,
  BindingGeneration,
  LogicalDocumentKey,
  PdfSourceDescriptor,
} from "@scientfactory/document-artifacts";
import type {
  ScientLatexBuildSnapshot,
  ScientLatexDiagnostic,
  ScientLatexToolchainStatus,
} from "@t3tools/contracts/scientLatex";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_LATEX_PREVIEW_MODE,
  DEFAULT_LATEX_SPLIT_FRACTION,
  LATEX_TOOLCHAIN_MISSING_TITLE,
  formatLatexDiagnosticLine,
  formatLatexDiagnosticLocation,
  latexCompiledFromPath,
  latexDiagnosticPath,
  latexHeaderMessages,
  latexSnapshotsEqual,
  latexStatusStripModel as statusStripModel,
  normalizeLatexPreviewMode,
  normalizeLatexSplitFraction,
  toolchainsEqual,
  type LatexBuildStatus,
} from "./scientLatexSurfaceModel";

const latexStatusStripModel = (status: LatexBuildStatus, workspaceRoot: string | null = null) =>
  statusStripModel(status, workspaceRoot, mSource);

function diagnostic(overrides: Partial<ScientLatexDiagnostic> = {}): ScientLatexDiagnostic {
  return {
    severity: "error",
    file: "/workspace/paper/main.tex",
    line: 12,
    message: "Undefined control sequence.",
    ...overrides,
  };
}

function snapshot(
  state: ScientLatexBuildSnapshot["state"],
  overrides: Partial<ScientLatexBuildSnapshot> = {},
): ScientLatexBuildSnapshot {
  return {
    logicalDocumentKey: "latex:/workspace/paper/main.tex",
    rootRelativePath: "main.tex",
    state,
    diagnostics: [],
    descriptor: null,
    failureSummary: null,
    startedAtEpochMs: null,
    finishedAtEpochMs: null,
    toolchain: null,
    pendingRerun: false,
    ...overrides,
  };
}

function generatedDescriptor(overrides?: {
  readonly bindingStatus?: "current" | "stale";
  readonly staleReason?: string | null;
}) {
  return PdfSourceDescriptor.make({
    _tag: "generated-pdf",
    authority: ArtifactAuthority.make("environment-latex"),
    logicalDocumentKey: LogicalDocumentKey.make("latex:/workspace/paper/main.tex"),
    artifactId: ArtifactId.make("artifact-1"),
    revisionId: ArtifactRevisionId.make("revision-1"),
    bindingGeneration: BindingGeneration.make(1),
    bindingStatus: overrides?.bindingStatus ?? "current",
    staleReason: overrides?.staleReason ?? null,
    title: "main",
    fileName: "main.pdf",
    capabilities: { canSaveCopy: true, canRevealSource: false },
  });
}

const toolchain = (kind: ScientLatexToolchainStatus["kind"]): ScientLatexToolchainStatus => ({
  kind,
  executable: kind === null ? null : kind,
  version: null,
  probedAtEpochMs: 1,
});

function status(overrides: Partial<LatexBuildStatus> = {}): LatexBuildStatus {
  return {
    snapshot: null,
    toolchain: null,
    canInstallManaged: false,
    managedInstall: null,
    installRequesting: false,
    error: null,
    requesting: false,
    ...overrides,
  };
}

describe("latex preview mode persistence", () => {
  it("falls back to the default for missing or unknown stored modes", () => {
    expect(normalizeLatexPreviewMode(null)).toBe(DEFAULT_LATEX_PREVIEW_MODE);
    expect(normalizeLatexPreviewMode(undefined)).toBe(DEFAULT_LATEX_PREVIEW_MODE);
    expect(normalizeLatexPreviewMode("preview")).toBe(DEFAULT_LATEX_PREVIEW_MODE);
    expect(normalizeLatexPreviewMode("Source")).toBe(DEFAULT_LATEX_PREVIEW_MODE);
  });
});

describe("latex split fraction", () => {
  it("rejects stored values that are not usable fractions", () => {
    expect(normalizeLatexSplitFraction(null)).toBe(DEFAULT_LATEX_SPLIT_FRACTION);
    expect(normalizeLatexSplitFraction(undefined)).toBe(DEFAULT_LATEX_SPLIT_FRACTION);
    expect(normalizeLatexSplitFraction(Number.NaN)).toBe(DEFAULT_LATEX_SPLIT_FRACTION);
    expect(normalizeLatexSplitFraction(Number.POSITIVE_INFINITY)).toBe(
      DEFAULT_LATEX_SPLIT_FRACTION,
    );
    expect(normalizeLatexSplitFraction(0.42)).toBe(0.42);
  });
});

describe("latexCompiledFromPath", () => {
  it("names the root only when it is not the file on screen", () => {
    expect(latexCompiledFromPath("main.tex", "main.tex")).toBeNull();
    expect(latexCompiledFromPath("main.tex", "./main.tex")).toBeNull();
    expect(latexCompiledFromPath("main.tex", "chapters\\intro.tex")).toBe("main.tex");
    expect(latexCompiledFromPath("paper/main.tex", "paper/chapters/intro.tex")).toBe(
      "paper/main.tex",
    );
    expect(latexCompiledFromPath(null, "main.tex")).toBeNull();
    expect(latexCompiledFromPath(undefined, "main.tex")).toBeNull();
    expect(latexCompiledFromPath("", "main.tex")).toBeNull();
  });
});

describe("latex diagnostics formatting", () => {
  it("shows the whole path a message came from, rebased on the workspace", () => {
    const root = "/workspace/paper";
    expect(formatLatexDiagnosticLocation(diagnostic(), root)).toBe("main.tex:12");
    expect(formatLatexDiagnosticLocation(diagnostic({ line: null }), root)).toBe("main.tex");
    expect(formatLatexDiagnosticLocation(diagnostic({ file: null }), root)).toBeNull();
    // Two chapters both end in intro.tex; only the path says which one failed.
    expect(
      formatLatexDiagnosticLocation(
        diagnostic({ file: "/workspace/paper/chapters/intro.tex" }),
        root,
      ),
    ).toBe("chapters/intro.tex:12");
    expect(formatLatexDiagnosticLocation(diagnostic({ file: "chapters\\intro.tex" }), root)).toBe(
      "chapters/intro.tex:12",
    );
    // A message from outside the workspace keeps the only path it has.
    expect(
      formatLatexDiagnosticLocation(diagnostic({ file: "/usr/share/texmf/tex/article.cls" }), root),
    ).toBe("/usr/share/texmf/tex/article.cls:12");
    expect(formatLatexDiagnosticLocation(diagnostic())).toBe("/workspace/paper/main.tex:12");
    expect(latexDiagnosticPath("C:\\work\\paper\\main.tex", "C:\\work\\paper")).toBe("main.tex");
    expect(latexDiagnosticPath("/workspace/paper/main.tex", "/workspace/paper/")).toBe("main.tex");
    // A sibling directory that merely starts the same way is not inside it.
    expect(latexDiagnosticPath("/workspace/paper-old/main.tex", "/workspace/paper")).toBe(
      "/workspace/paper-old/main.tex",
    );
    expect(formatLatexDiagnosticLine(diagnostic(), root)).toBe(
      "main.tex:12 Undefined control sequence.",
    );
    expect(formatLatexDiagnosticLine(diagnostic({ file: null }), root)).toBe(
      "Undefined control sequence.",
    );
  });
});

describe("latexSnapshotsEqual", () => {
  it("treats a repeated poll of the same build as no news", () => {
    expect(latexSnapshotsEqual(snapshot("running"), snapshot("running"))).toBe(true);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { descriptor: generatedDescriptor(), diagnostics: [diagnostic()] }),
        snapshot("succeeded", { descriptor: generatedDescriptor(), diagnostics: [diagnostic()] }),
      ),
    ).toBe(true);
  });

  it("sees every change the surface renders", () => {
    expect(latexSnapshotsEqual(snapshot("running"), snapshot("succeeded"))).toBe(false);
    expect(
      latexSnapshotsEqual(snapshot("running"), snapshot("running", { pendingRerun: true })),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { descriptor: generatedDescriptor() }),
        snapshot("succeeded", {
          descriptor: generatedDescriptor({ bindingStatus: "stale", staleReason: "source newer" }),
        }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { descriptor: null }),
        snapshot("succeeded", { descriptor: generatedDescriptor() }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("failed", { diagnostics: [diagnostic()] }),
        snapshot("failed", { diagnostics: [diagnostic({ line: 13 })] }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("failed", { diagnostics: [diagnostic()] }),
        snapshot("failed", { diagnostics: [diagnostic(), diagnostic()] }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("failed", { toolchain: toolchain(null) }),
        snapshot("failed", { toolchain: toolchain("latexmk") }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { finishedAtEpochMs: 1 }),
        snapshot("succeeded", { finishedAtEpochMs: 2 }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("failed", { failureSummary: "latexmk exited with code 12" }),
        snapshot("failed", { failureSummary: null }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { rootRelativePath: "main.tex" }),
        snapshot("succeeded", { rootRelativePath: "paper/main.tex" }),
      ),
    ).toBe(false);
    // A build that stops to fetch a package never leaves `running`, so this is
    // the only field that says the strip has something new to show.
    expect(
      latexSnapshotsEqual(
        snapshot("running"),
        snapshot("running", { installingPackages: ["mathtools"] }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("running", { installingPackages: ["mathtools"] }),
        snapshot("running", { installingPackages: ["siunitx"] }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("running", { installingPackages: ["mathtools"] }),
        snapshot("running", { installingPackages: ["mathtools"] }),
      ),
    ).toBe(true);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", {
          visualSourceRevisions: { "chapter.tex": "sha256:b", "main.tex": "sha256:a" },
        }),
        snapshot("succeeded", {
          visualSourceRevisions: { "main.tex": "sha256:a", "chapter.tex": "sha256:b" },
        }),
      ),
    ).toBe(true);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded"),
        snapshot("succeeded", { visualSourceRevisions: {} }),
      ),
    ).toBe(false);
    expect(
      latexSnapshotsEqual(
        snapshot("succeeded", { visualSourceRevisions: { "main.tex": "sha256:a" } }),
        snapshot("succeeded", { visualSourceRevisions: { "main.tex": "sha256:b" } }),
      ),
    ).toBe(false);
  });
});

describe("latexStatusStripModel", () => {
  it("spins and offers cancel while the server is working", () => {
    for (const state of ["queued", "running", "publishing"] as const) {
      const model = latexStatusStripModel(status({ snapshot: snapshot(state) }));
      expect(model.busy).toBe(true);
      expect(model.canCancel).toBe(true);
      expect(model.viewer).toBe("building");
    }
    expect(latexStatusStripModel(status({ snapshot: snapshot("queued") })).label).toBe("Queued…");
    expect(latexStatusStripModel(status({ snapshot: snapshot("running") })).label).toBe(
      "Building…",
    );
    expect(latexStatusStripModel(status({ snapshot: snapshot("publishing") })).label).toBe(
      "Publishing…",
    );
  });

  it("counts diagnostics and points the viewer at them when a build fails", () => {
    const model = latexStatusStripModel(
      status({
        snapshot: snapshot("failed", {
          diagnostics: [
            diagnostic({ severity: "warning", message: "Overfull \\hbox.", line: 4 }),
            diagnostic(),
            diagnostic({ severity: "warning", message: "Font shape undefined.", line: 9 }),
          ],
          failureSummary: "latexmk exited with code 12",
        }),
      }),
      "/workspace/paper",
    );
    expect(model.label).toBe("Build failed");
    expect(model.errorCount).toBe(1);
    expect(model.warningCount).toBe(2);
    expect(model.viewer).toBe("diagnostics");
    // The collapsed strip leads with the first error, not the first message.
    expect(model.firstDiagnosticLine).toBe("main.tex:12 Undefined control sequence.");
  });

  it("keeps showing the published PDF after a later build fails", () => {
    const model = latexStatusStripModel(
      status({
        snapshot: snapshot("failed", {
          descriptor: generatedDescriptor({ bindingStatus: "stale", staleReason: "build failed" }),
          diagnostics: [diagnostic()],
        }),
      }),
    );
    expect(model.viewer).toBe("pdf");
    expect(model.stale).toBe(true);
    expect(model.staleReason).toBe("build failed");
  });

  it("names the missing toolchain ahead of any build state", () => {
    const model = latexStatusStripModel(
      status({ snapshot: snapshot("failed"), toolchain: toolchain(null) }),
    );
    expect(model.toolchainMissing).toBe(true);
    expect(model.label).toBe(LATEX_TOOLCHAIN_MISSING_TITLE);
    expect(LATEX_TOOLCHAIN_MISSING_TITLE).toBe("No LaTeX toolchain found");
  });

  it("reports an unreachable environment without dropping the last snapshot", () => {
    const model = latexStatusStripModel(
      status({ snapshot: snapshot("succeeded"), error: "Failed to fetch" }),
    );
    expect(model.offline).toBe(true);
    expect(model.label).toBe("Build status unavailable");
    expect(model.state).toBe("succeeded");
  });
});

describe("toolchainsEqual", () => {
  const absent = { kind: null, executable: null, version: null, probedAtEpochMs: 1 } as const;

  it("tells a broken latexmk apart from none, and from a different reason", () => {
    const broken = { ...absent, unusable: [{ executable: "latexmk.exe", reason: "no perl" }] };
    expect(toolchainsEqual(absent, { ...absent })).toBe(true);
    expect(toolchainsEqual(broken, { ...broken, unusable: [...broken.unusable] })).toBe(true);
    expect(toolchainsEqual(absent, broken)).toBe(false);
    expect(
      toolchainsEqual(broken, {
        ...absent,
        unusable: [{ executable: "latexmk.exe", reason: "timed out" }],
      }),
    ).toBe(false);
  });
});

describe("latex header messages", () => {
  const messages = (
    buildStatus: LatexBuildStatus,
    overrides: Partial<Parameters<typeof latexHeaderMessages>[0]> = {},
  ) =>
    latexHeaderMessages({
      status: latexStatusStripModel(buildStatus),
      document: "found",
      toolchainCardShown: false,
      pdfOutdated: false,
      rebuildBlocked: false,
      checkingSource: false,
      overleafConflicts: 0,
      saveError: null,
      navigationNotice: null,
      ...overrides,
    });

  it("leaves an install the toolchain card shows out of the row", () => {
    const installing = status({ toolchain: toolchain(null), installRequesting: true });
    expect(messages(installing, { toolchainCardShown: true })).toEqual({
      progress: null,
      problems: [],
    });
  });

  it("writes the build cycle's state beside Rebuild", () => {
    expect(messages(status({ snapshot: snapshot("running") })).progress).toBe("building");
    expect(messages(status(), { pdfOutdated: true }).progress).toBe("rebuild-required");
    expect(messages(status(), { checkingSource: true }).progress).toBe("checking-source");
    expect(messages(status(), { document: "finding" }).progress).toBe("finding-document");
  });

  it("says a failure by its result rather than an outdated PDF", () => {
    expect(messages(status({ snapshot: snapshot("failed") }), { pdfOutdated: true }).progress).toBe(
      null,
    );
  });

  it("does not ask for a rebuild that cannot start", () => {
    expect(messages(status(), { pdfOutdated: true, rebuildBlocked: true }).progress).toBe(null);
  });

  // A first build may fetch packages for minutes; the row's progress gives way first, so the
  // band says why it waits. A later build's fetch takes seconds and stays progress.
  it("says a first build's package install in the band, a later one beside Rebuild", () => {
    const first = messages(
      status({ snapshot: snapshot("running", { installingPackages: ["amsmath"] }) }),
    );
    expect(first.progress).toBe("building");
    expect(first.problems).toEqual([
      {
        kind: "first-build-install",
        message: "First build: installing LaTeX packages (this can take a few minutes): amsmath",
      },
    ]);
    const later = status({
      snapshot: snapshot("running", {
        installingPackages: ["amsmath"],
        descriptor: generatedDescriptor(),
      }),
    });
    expect(messages(later).problems).toEqual([]);
    expect(latexStatusStripModel(later).label).toBe("Installing LaTeX packages: amsmath…");
    // Said once: the row's progress for a first build is the build's own state.
    expect(
      latexStatusStripModel(
        status({ snapshot: snapshot("running", { installingPackages: ["amsmath"] }) }),
      ).label,
    ).toBe("Building…");
  });

  it("puts every problem in the band, beside a running build", () => {
    const result = messages(status({ snapshot: snapshot("running"), error: "Failed to fetch" }), {
      document: { none: null },
      overleafConflicts: 2,
      saveError: "disk full",
      navigationNotice: { label: "Build required", message: "Not compiled yet." },
    });
    expect(result.progress).toBe("building");
    expect(result.problems.map((problem) => problem.kind)).toEqual([
      "no-document",
      "status-unavailable",
      "overleaf-conflicts",
      "save-failed",
      "navigation",
    ]);
  });
});

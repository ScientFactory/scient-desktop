import type {
  ScientLatexBuildSnapshot,
  ScientLatexBuildState,
  ScientLatexDiagnostic,
  ScientLatexManagedInstallState,
  ScientLatexToolchainReport,
  ScientLatexToolchainStatus,
} from "@t3tools/contracts/scientLatex";

import { clampScientSplitFraction } from "~/scient/layout/scientSplitFraction";

import { isActiveLatexInstall } from "./latexToolchainSetupModel";
import { msg, plural, part, type Msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

/**
 * Scient-owned browser storage keeps the `scient.` prefix and a camelCase
 * name, so nothing this fork remembers can collide with an inherited
 * `t3code.*` key or be mistaken for one when a profile is inspected.
 */
export const LATEX_PREVIEW_MODE_STORAGE_KEY = "scient.latexPreviewMode";
export const LATEX_SPLIT_PREVIEW_STORAGE_KEY = "scient.latexSplitPreview";
export const LATEX_SPLIT_RATIO_STORAGE_KEY = "scient.latexSplitRatio";

export const LATEX_PREVIEW_MODES = ["source", "split", "visual", "pdf"] as const;
export type ScientLatexPreviewMode = (typeof LATEX_PREVIEW_MODES)[number];

/** `msg()` strings: resolve them with `useMessages()` where they are shown. */
export const LATEX_PREVIEW_MODE_LABELS: Readonly<Record<ScientLatexPreviewMode, string | Msg>> = {
  source: msg({ context: "LaTeX view mode" })`Source`,
  split: msg({ context: "LaTeX view mode" })`Split`,
  visual: msg({ context: "LaTeX view mode" })`Visual`,
  pdf: "PDF",
};

export const LATEX_SPLIT_PREVIEWS = ["visual", "pdf"] as const;
export type ScientLatexSplitPreview = (typeof LATEX_SPLIT_PREVIEWS)[number];
export function normalizeLatexSplitPreview(
  value: string | null | undefined,
): ScientLatexSplitPreview {
  return value === "visual" ? "visual" : "pdf";
}

export const DEFAULT_LATEX_PREVIEW_MODE: ScientLatexPreviewMode = "visual";
export const DEFAULT_LATEX_SPLIT_FRACTION = 0.5;
/** Neither half may be squeezed into a strip too narrow to work in. */
export const MIN_LATEX_SPLIT_FRACTION = 0.2;

const LATEX_SPLIT_BOUNDS = {
  minimum: MIN_LATEX_SPLIT_FRACTION,
  fallback: DEFAULT_LATEX_SPLIT_FRACTION,
} as const;

/** `msg()` strings: resolve them with `useMessages()` where they are shown. */
export const LATEX_TOOLCHAIN_MISSING_TITLE = msg("No LaTeX toolchain found");
const LATEX_INSTALLING_LABEL = msg("Installing TinyTeX…");

/** Past this many names the count says more than the list the strip can show. */
const MAX_NAMED_INSTALLING_PACKAGES = 2;
/**
 * A first build names more of them, because there the list is the explanation:
 * a document that has never built fetches its whole preamble at once, and
 * "and 6 more" after two names reads as a stall rather than as progress.
 */
const MAX_NAMED_FIRST_BUILD_PACKAGES = 6;

/**
 * Name missing packages so the compiler-independent pause does not look stalled. Lead long lists
 * with the count because ellipsis removes the tail of the single-line strip.
 */
function latexInstallingPackagesLabel(
  packages: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (packages.length <= MAX_NAMED_INSTALLING_PACKAGES) {
    return resolve(msg`Installing LaTeX packages: ${{ packages: packages.join(", ") }}…`);
  }
  const named = packages.slice(0, MAX_NAMED_INSTALLING_PACKAGES).join(", ");
  return resolve(
    msg`${plural({ count: packages.length }, { one: part`Installing ${{ count: packages.length }} LaTeX package: ${{ named }}…`, other: part`Installing ${{ count: packages.length }} LaTeX packages: ${{ named }}…` })}`,
  );
}

/**
 * The first managed-distribution build may spend minutes fetching preamble packages; say so to
 * distinguish that wait from a hung app. Later builds use ordinary progress copy.
 */
function latexFirstBuildInstallingLabel(
  packages: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (packages.length <= MAX_NAMED_FIRST_BUILD_PACKAGES) {
    return resolve(
      msg`First build: installing LaTeX packages (this can take a few minutes): ${{ packages: packages.join(", ") }}`,
    );
  }
  return resolve(
    msg`${plural({ count: packages.length - MAX_NAMED_FIRST_BUILD_PACKAGES }, { one: part`First build: installing LaTeX packages (this can take a few minutes): ${{ packages: packages.slice(0, MAX_NAMED_FIRST_BUILD_PACKAGES).join(", ") }} and ${{ count: packages.length - MAX_NAMED_FIRST_BUILD_PACKAGES }} more`, other: part`First build: installing LaTeX packages (this can take a few minutes): ${{ packages: packages.slice(0, MAX_NAMED_FIRST_BUILD_PACKAGES).join(", ") }} and ${{ count: packages.length - MAX_NAMED_FIRST_BUILD_PACKAGES }} more` })}`,
  );
}

export function normalizeLatexPreviewMode(
  value: string | null | undefined,
): ScientLatexPreviewMode {
  return LATEX_PREVIEW_MODES.find((mode) => mode === value) ?? DEFAULT_LATEX_PREVIEW_MODE;
}

function clampLatexSplitFraction(value: number): number {
  return clampScientSplitFraction(value, LATEX_SPLIT_BOUNDS);
}

export function normalizeLatexSplitFraction(value: number | null | undefined): number {
  return value === null || value === undefined
    ? DEFAULT_LATEX_SPLIT_FRACTION
    : clampLatexSplitFraction(value);
}

/** One arrow press worth of divider travel. */
export const LATEX_SPLIT_KEYBOARD_STEP = 0.02;

/** Windows and POSIX paths compare and read the same way here. */
function normalizeLatexPath(value: string): string {
  return value.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

/**
 * The root document this build actually compiles, when it is not the file on
 * screen: an included chapter builds through the root that pulls it in, and
 * saying so is the only way that reads as deliberate rather than as the
 * viewer showing the wrong document.
 */
export function latexCompiledFromPath(
  rootRelativePath: string | null | undefined,
  relativePath: string,
): string | null {
  if (rootRelativePath === null || rootRelativePath === undefined) return null;
  const root = normalizeLatexPath(rootRelativePath);
  if (root.length === 0 || root === normalizeLatexPath(relativePath)) return null;
  return root;
}

/** The build state the surface reads, whatever produced it. */
export interface LatexBuildStatus {
  readonly snapshot: ScientLatexBuildSnapshot | null;
  readonly toolchain: ScientLatexToolchainStatus | null;
  readonly toolchainReport?: ScientLatexToolchainReport | null;
  /** This environment has a LaTeX distribution Scient can install for it. */
  readonly canInstallManaged: boolean;
  /** The managed install this environment is running, or last ran. */
  readonly managedInstall: ScientLatexManagedInstallState | null;
  /** An install this client asked for has not been answered yet. */
  readonly installRequesting: boolean;
  /** Last transport failure. The previous snapshot stays readable beside it. */
  readonly error: string | null;
  /** A build or cancel this client asked for has not been answered yet. */
  readonly requesting: boolean;
}

export type LatexViewerState = "pdf" | "diagnostics" | "building" | "idle";

export interface LatexStatusStripModel {
  readonly state: ScientLatexBuildState;
  readonly busy: boolean;
  readonly label: string;
  /** A first build fetching packages, which may take minutes: the sentence that says so. */
  readonly firstBuildInstall: string | null;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly stale: boolean;
  readonly staleReason: string | null;
  readonly toolchainMissing: boolean;
  readonly offline: boolean;
  readonly canCancel: boolean;
  readonly canRebuild: boolean;
  /** One-line summary for the collapsed diagnostics strip. */
  readonly firstDiagnosticLine: string | null;
  readonly viewer: LatexViewerState;
}

const ACTIVE_LATEX_BUILD_STATES: ReadonlySet<ScientLatexBuildState> = new Set([
  "queued",
  "running",
  "publishing",
]);

export function isActiveLatexBuildState(state: ScientLatexBuildState): boolean {
  return ACTIVE_LATEX_BUILD_STATES.has(state);
}

function latexDiagnosticCounts(diagnostics: ReadonlyArray<ScientLatexDiagnostic>): {
  readonly errors: number;
  readonly warnings: number;
} {
  let errors = 0;
  let warnings = 0;
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

/**
 * The file a diagnostic names, as the reader knows it: rebased on the
 * workspace root so a message from `chapters/intro.tex` is not indexed under
 * the same `intro.tex` as every other chapter's, and left whole when the log
 * pointed outside the workspace (a class file from the distribution, say).
 */
export function latexDiagnosticPath(file: string, workspaceRoot: string | null): string {
  const path = normalizeLatexPath(file);
  if (workspaceRoot === null) return path;
  const root = normalizeLatexPath(workspaceRoot).replace(/\/+$/u, "");
  return root.length > 0 && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/** `chapters/intro.tex:12`, `chapters/intro.tex`, or nothing when no file was named. */
export function formatLatexDiagnosticLocation(
  diagnostic: ScientLatexDiagnostic,
  workspaceRoot: string | null = null,
): string | null {
  if (diagnostic.file === null) return null;
  const path = latexDiagnosticPath(diagnostic.file, workspaceRoot);
  return diagnostic.line === null ? path : `${path}:${diagnostic.line}`;
}

export function formatLatexDiagnosticLine(
  diagnostic: ScientLatexDiagnostic,
  workspaceRoot: string | null = null,
): string {
  const location = formatLatexDiagnosticLocation(diagnostic, workspaceRoot);
  return location === null ? diagnostic.message : `${location} ${diagnostic.message}`;
}

export interface LatexDiagnosticRow {
  readonly key: string;
  readonly diagnostic: ScientLatexDiagnostic;
}

/**
 * Rows for the diagnostics list. A log repeats the same message often enough
 * that identity has to include which occurrence this is.
 */
export function latexDiagnosticRows(
  diagnostics: ReadonlyArray<ScientLatexDiagnostic>,
): ReadonlyArray<LatexDiagnosticRow> {
  const occurrences = new Map<string, number>();
  return diagnostics.map((diagnostic) => {
    const identity = `${diagnostic.severity}:${diagnostic.file ?? ""}:${diagnostic.line ?? ""}:${diagnostic.message}`;
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return { key: `${identity}#${occurrence}`, diagnostic };
  });
}

type LatexPdfDescriptor = ScientLatexBuildSnapshot["descriptor"];

function descriptorsEqual(left: LatexPdfDescriptor, right: LatexPdfDescriptor): boolean {
  if (left === null || right === null) return left === right;
  if (
    left._tag !== right._tag ||
    left.logicalDocumentKey !== right.logicalDocumentKey ||
    left.title !== right.title ||
    left.fileName !== right.fileName
  ) {
    return false;
  }
  switch (left._tag) {
    case "generated-pdf":
      return (
        right._tag === "generated-pdf" &&
        left.artifactId === right.artifactId &&
        left.revisionId === right.revisionId &&
        left.bindingGeneration === right.bindingGeneration &&
        left.bindingStatus === right.bindingStatus &&
        left.staleReason === right.staleReason
      );
    case "workspace-pdf":
      return (
        right._tag === "workspace-pdf" &&
        left.workspaceRoot === right.workspaceRoot &&
        left.relativePath === right.relativePath
      );
    case "environment-pdf":
      return right._tag === "environment-pdf" && left.path === right.path;
    case "attachment-pdf":
      return (
        right._tag === "attachment-pdf" &&
        JSON.stringify(left.locator) === JSON.stringify(right.locator)
      );
  }
}

/**
 * Whether two toolchain reports say the same thing. Identity says nothing
 * here: a snapshot decoded off the wire carries a freshly built object every
 * poll, so anything comparing toolchains by reference compares two different
 * objects describing one unchanged engine.
 */
export function toolchainsEqual(
  left: ScientLatexToolchainStatus | null,
  right: ScientLatexToolchainStatus | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.kind === right.kind &&
    left.executable === right.executable &&
    left.version === right.version &&
    left.source === right.source &&
    left.probedAtEpochMs === right.probedAtEpochMs &&
    (left.unusable ?? []).length === (right.unusable ?? []).length &&
    (left.unusable ?? []).every(
      (entry, index) =>
        entry.executable === right.unusable?.[index]?.executable &&
        entry.reason === right.unusable?.[index]?.reason,
    )
  );
}

function stringListsEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function diagnosticsEqual(
  left: ReadonlyArray<ScientLatexDiagnostic>,
  right: ReadonlyArray<ScientLatexDiagnostic>,
): boolean {
  if (left.length !== right.length) return false;
  return left.every((diagnostic, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      diagnostic.severity === other.severity &&
      diagnostic.file === other.file &&
      diagnostic.line === other.line &&
      diagnostic.message === other.message
    );
  });
}

function sourceRevisionsEqual(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  const leftPaths = Object.keys(left);
  const rightPaths = Object.keys(right);
  return (
    leftPaths.length === rightPaths.length &&
    leftPaths.every(
      (path) => Object.prototype.hasOwnProperty.call(right, path) && left[path] === right[path],
    )
  );
}

/**
 * Whether two polls of the same document say the same thing. A build that
 * takes ten seconds answers the same snapshot six times over; holding onto
 * the first one keeps the surface — and the PDF reader inside it — from
 * re-rendering for news that never arrived.
 */
export function latexSnapshotsEqual(
  left: ScientLatexBuildSnapshot,
  right: ScientLatexBuildSnapshot,
): boolean {
  return (
    left.state === right.state &&
    left.pendingRerun === right.pendingRerun &&
    left.logicalDocumentKey === right.logicalDocumentKey &&
    left.rootRelativePath === right.rootRelativePath &&
    left.failureSummary === right.failureSummary &&
    left.startedAtEpochMs === right.startedAtEpochMs &&
    left.finishedAtEpochMs === right.finishedAtEpochMs &&
    // A build that stops to fetch a package stays `running` throughout, so
    // this is the only field that says the strip has something new to show.
    stringListsEqual(left.installingPackages, right.installingPackages) &&
    descriptorsEqual(left.descriptor, right.descriptor) &&
    toolchainsEqual(left.toolchain, right.toolchain) &&
    sourceRevisionsEqual(left.visualSourceRevisions, right.visualSourceRevisions) &&
    left.compiledBibliography === right.compiledBibliography &&
    diagnosticsEqual(left.diagnostics, right.diagnostics)
  );
}

function buildLabel(state: ScientLatexBuildState, resolve: MessageResolver): string {
  switch (state) {
    case "queued":
      return resolve(msg("Queued…"));
    case "running":
      return resolve(msg("Building…"));
    case "publishing":
      return resolve(msg("Publishing…"));
    case "succeeded":
      return resolve(msg({ context: "LaTeX build status" })`Built`);
    case "failed":
      return resolve(msg("Build failed"));
    case "cancelled":
      return resolve(msg("Build cancelled"));
    case "idle":
      return resolve(msg("Not built yet"));
  }
}

export function latexStatusStripModel(
  status: LatexBuildStatus,
  workspaceRoot: string | null,
  resolve: MessageResolver,
): LatexStatusStripModel {
  const snapshot = status.snapshot;
  const state = snapshot?.state ?? "idle";
  const active = isActiveLatexBuildState(state);
  const installing = status.installRequesting || isActiveLatexInstall(status.managedInstall);
  const installingPackages = snapshot?.installingPackages ?? [];
  const busy = active || status.requesting || installing;
  const counts = latexDiagnosticCounts(snapshot?.diagnostics ?? []);
  const descriptor = snapshot?.descriptor ?? null;
  const generated = descriptor !== null && descriptor._tag === "generated-pdf" ? descriptor : null;
  const toolchainMissing = status.toolchain !== null && status.toolchain.kind === null;
  const offline = status.error !== null;
  const firstDiagnostic =
    snapshot?.diagnostics.find((diagnostic) => diagnostic.severity === "error") ??
    snapshot?.diagnostics[0] ??
    null;
  // No descriptor means this document has never produced a PDF here, so this fetch is the one
  // standing between the reader and their first one — and the only one worth setting
  // expectations for: it may take minutes.
  const firstBuildInstall =
    !installing && installingPackages.length > 0 && descriptor === null
      ? latexFirstBuildInstallingLabel(installingPackages, resolve)
      : null;

  return {
    state,
    busy,
    // A first build's fetch is said by `firstBuildInstall`; the label keeps the build's state.
    label: installing
      ? resolve(LATEX_INSTALLING_LABEL)
      : installingPackages.length > 0 && firstBuildInstall === null
        ? latexInstallingPackagesLabel(installingPackages, resolve)
        : toolchainMissing
          ? resolve(LATEX_TOOLCHAIN_MISSING_TITLE)
          : busy
            ? buildLabel(status.requesting && !active ? "running" : state, resolve)
            : offline
              ? resolve(msg("Build status unavailable"))
              : generated?.bindingStatus === "stale" && state === "idle"
                ? resolve(msg("Rebuild required"))
                : buildLabel(state, resolve),
    firstBuildInstall,
    errorCount: counts.errors,
    warningCount: counts.warnings,
    stale: generated?.bindingStatus === "stale",
    staleReason: generated?.staleReason ?? null,
    toolchainMissing,
    offline,
    canCancel: active,
    canRebuild: !status.requesting && !installing,
    firstDiagnosticLine:
      firstDiagnostic === null ? null : formatLatexDiagnosticLine(firstDiagnostic, workspaceRoot),
    viewer:
      descriptor !== null ? "pdf" : state === "failed" ? "diagnostics" : busy ? "building" : "idle",
  };
}

/**
 * The header's messages beyond the result counts, each said once. The build cycle's state comes
 * with every save: beside Rebuild, giving way first. A problem that blocks the build or asks for
 * an action, or a first build's wait of minutes, is rare and needs a sentence: in the band under
 * the row, beside the toolchain card.
 */
export interface LatexHeaderMessages {
  readonly progress: LatexHeaderProgress | null;
  readonly problems: ReadonlyArray<LatexHeaderProblem>;
}

export type LatexHeaderProgress =
  | "finding-document"
  | "building"
  | "rebuild-required"
  | "checking-source";

export type LatexHeaderProblem =
  | { readonly kind: "choose-document" }
  | { readonly kind: "no-document"; readonly message: string | null }
  | { readonly kind: "status-unavailable" }
  | { readonly kind: "overleaf-conflicts"; readonly count: number }
  | { readonly kind: "save-failed"; readonly message: string }
  | { readonly kind: "navigation"; readonly label: string; readonly message: string }
  | { readonly kind: "first-build-install"; readonly message: string };

export function latexHeaderMessages(input: {
  readonly status: LatexStatusStripModel;
  /** The document to compile: found, still looked for, to choose, or none. */
  readonly document: "found" | "finding" | "choose" | { readonly none: string | null };
  /** The toolchain card is on screen and says the missing toolchain and its install. */
  readonly toolchainCardShown: boolean;
  readonly pdfOutdated: boolean;
  /** Rebuild cannot start, so the row does not ask for it. */
  readonly rebuildBlocked: boolean;
  readonly checkingSource: boolean;
  readonly overleafConflicts: number;
  readonly saveError: string | null;
  readonly navigationNotice: { readonly label: string; readonly message: string } | null;
}): LatexHeaderMessages {
  const { status } = input;
  const problems: LatexHeaderProblem[] = [];
  if (input.document === "choose") problems.push({ kind: "choose-document" });
  else if (typeof input.document === "object") {
    problems.push({ kind: "no-document", message: input.document.none });
  }
  if (status.offline) problems.push({ kind: "status-unavailable" });
  if (input.overleafConflicts > 0) {
    problems.push({ kind: "overleaf-conflicts", count: input.overleafConflicts });
  }
  if (input.saveError !== null) problems.push({ kind: "save-failed", message: input.saveError });
  if (input.navigationNotice !== null)
    problems.push({ kind: "navigation", ...input.navigationNotice });
  if (status.firstBuildInstall !== null) {
    problems.push({ kind: "first-build-install", message: status.firstBuildInstall });
  }

  const progress: LatexHeaderProgress | null =
    input.document === "finding"
      ? "finding-document"
      : status.busy && !input.toolchainCardShown
        ? "building"
        : // A failure is said by its result, and the status by the band, before an outdated PDF.
          status.busy || status.offline || status.state === "failed"
          ? null
          : input.pdfOutdated && !input.rebuildBlocked
            ? "rebuild-required"
            : input.checkingSource
              ? "checking-source"
              : null;
  return { progress, problems };
}

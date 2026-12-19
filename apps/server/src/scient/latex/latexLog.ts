/**
 * Ignore unfamiliar transcript lines safely and strip Tectonic prefixes before matching. Engine
 * paths stay compile-cwd-relative here; LatexBuildService must rebase them before clients see them.
 */

export interface LatexDiagnostic {
  readonly severity: "error" | "warning";
  /** Path as the engine printed it, normalized to forward slashes, no leading ./ */
  readonly file: string | null;
  readonly line: number | null;
  readonly message: string;
}

const FILE_LINE_ERROR_PATTERN = /^(.+?\.\w{1,8}):(\d+):\s?(.*)$/u;
const BARE_ERROR_PATTERN = /^!\s?(.+)$/u;
const WARNING_PATTERN = /^(?:LaTeX|Package|Class)(?:\s+\S+)?\s+Warning:\s?(.*)$/u;
const WARNING_LINE_SUFFIX_PATTERN = /on input line (\d+)\.?\s*$/u;
const MISSING_FILE_PATTERN = /^No file\s+(.+?)\.\s*$/u;
/** tectonic labels every line it forwards; the label is severity, not path. */
const SEVERITY_PREFIX_PATTERN = /^(error|warning):\s+/iu;
/** The engine explicitly ignores this longtable warning. */
const IGNORED_GLUE_PATTERN =
  /^ignored error:\s*Infinite glue shrinkage found in box being split\b/iu;
const LONGTABLE_WIDTH_WARNING_PATTERN =
  /^(?:Column widths have changed \(longtable\)|Table widths have changed\. Rerun LaTeX\.)/u;
const ENGINE_PASS_PATTERN = /^Run number \d+ of rule '(?:pdf|xe|lua)?latex'/u;

/**
 * TeX Live's runscript.tlu exit wrapper resembles file:line but is not a document diagnostic. Do
 * not let its distribution path outrank the actual engine error or become an unusable navigation
 * target.
 */
const WRAPPER_SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([".tlu", ".lua"]);
const WRAPPER_MESSAGE_PATTERN = /^command failed with exit code/iu;
/**
 * `latexmk`'s closing verdict. It is an error, and it is the summary of one:
 * the reason sits further up, so it is only the headline when nothing else is.
 */
const FATAL_SUMMARY_PATTERN = /^==>\s*Fatal error occurred/iu;

/**
 * Extensions the engine writes itself. A cold build prints `No file main.aux.`
 * on its first pass and then creates it, so reporting these as missing files
 * would put a warning on every first compile of every document.
 */
const GENERATED_EXTENSIONS: ReadonlySet<string> = new Set([
  ".aux",
  ".bbl",
  ".blg",
  ".idx",
  ".lof",
  ".lot",
  ".nav",
  ".out",
  ".snm",
  ".synctex",
  ".toc",
]);

const MAX_DIAGNOSTICS = 200;
const MAX_MESSAGE_LENGTH = 500;

function normalizeEnginePath(rawPath: string): string {
  return rawPath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

/** True for the TeX Live script wrappers whose own failures are not the document's. */
function isWrapperScriptPath(rawPath: string): boolean {
  const baseName = (normalizeEnginePath(rawPath).split("/").at(-1) ?? "").toLowerCase();
  const dot = baseName.lastIndexOf(".");
  return dot > 0 && WRAPPER_SCRIPT_EXTENSIONS.has(baseName.slice(dot));
}

/** True for `main.aux` and for compound names like `main.synctex.gz`. */
function isGeneratedArtifactPath(rawPath: string): boolean {
  const baseName = (normalizeEnginePath(rawPath).split("/").at(-1) ?? "").toLowerCase();
  return [...GENERATED_EXTENSIONS].some(
    (extension) => baseName.endsWith(extension) || baseName.includes(`${extension}.`),
  );
}

function clampMessage(message: string): string {
  const collapsed = message.trim().replace(/\s+/gu, " ");
  return collapsed.length > MAX_MESSAGE_LENGTH
    ? `${collapsed.slice(0, MAX_MESSAGE_LENGTH - 1)}…`
    : collapsed;
}

function isMessageContinuation(rawLine: string): boolean {
  const line = rawLine.trimStart();
  // Indentation alone is not sufficient: an engine can indent another
  // diagnostic or its own progress note, neither of which belongs to this one.
  if (
    /^(?:error|warning|note|info):\s/iu.test(line) ||
    FILE_LINE_ERROR_PATTERN.test(line) ||
    BARE_ERROR_PATTERN.test(line) ||
    WARNING_PATTERN.test(line) ||
    MISSING_FILE_PATTERN.test(line)
  )
    return false;
  return /^\s{2,}\S/u.test(rawLine) || /^l\.\d+\s/u.test(line) || /^\([\w-]+\)\s+\S/u.test(line);
}

function readMessage(lines: readonly string[], index: number, message: string) {
  while (index + 1 < lines.length && isMessageContinuation(lines[index + 1] ?? "")) {
    index += 1;
    message += ` ${(lines[index] ?? "").trim()}`;
  }
  return { message, index };
}

/** Parses one combined engine transcript, retaining distinct diagnostics in order. */
export function parseLatexLog(transcript: string): LatexDiagnostic[] {
  const diagnostics: LatexDiagnostic[] = [];
  const lines = transcript.split(/\r?\n/u);
  const finalEnginePass = lines.findLastIndex((line) => ENGINE_PASS_PATTERN.test(line.trim()));
  const settled =
    finalEnginePass >= 0 &&
    lines.slice(finalEnginePass).some((line) => /^Output written on /u.test(line.trim())) &&
    lines
      .slice(finalEnginePass)
      .some((line) => /^Latexmk: All targets .* are up-to-date\s*$/u.test(line.trim()));
  const seen = new Set<string>();
  const addDiagnostic = (diagnostic: LatexDiagnostic) => {
    const message = diagnostic.message.trim().replace(/\s+/gu, " ");
    // Compare the complete message before display truncation. Two different
    // warnings can share the same first 500 characters.
    const key = JSON.stringify([diagnostic.severity, diagnostic.file, diagnostic.line, message]);
    if (seen.has(key)) return;
    if (diagnostics.length === MAX_DIAGNOSTICS) {
      if (diagnostic.severity === "warning") return;
      const warningIndex = diagnostics.findLastIndex((entry) => entry.severity === "warning");
      if (warningIndex === -1) return;
      diagnostics.splice(warningIndex, 1);
    }
    seen.add(key);
    diagnostics.push({ ...diagnostic, message: clampMessage(message) });
  };

  // Continue through the bounded engine transcript: repeats must not consume
  // the budget, and late errors must not be hidden by earlier warnings.
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = (lines[index] ?? "").trimStart();
    // Strip tectonic's label before anything else, so the file capture starts
    // at the path instead of swallowing `error: ` into it.
    const severityPrefix = SEVERITY_PREFIX_PATTERN.exec(rawLine);
    const line = severityPrefix === null ? rawLine : rawLine.slice(severityPrefix[0].length);
    const labelledSeverity =
      severityPrefix?.[1]?.toLowerCase() === "warning" ? ("warning" as const) : ("error" as const);

    const fileLineError = FILE_LINE_ERROR_PATTERN.exec(line);
    if (fileLineError?.[1] !== undefined && fileLineError[2] !== undefined) {
      // The wrapper that ran the engine reports its exit code in this shape.
      // It is not a diagnostic about the document, and taking it as one hides
      // the error that is.
      if (
        isWrapperScriptPath(fileLineError[1]) ||
        WRAPPER_MESSAGE_PATTERN.test((fileLineError[3] ?? "").trim())
      ) {
        continue;
      }
      const ignored = IGNORED_GLUE_PATTERN.exec(fileLineError[3] ?? "");
      if (ignored) {
        addDiagnostic({
          severity: "warning",
          file: normalizeEnginePath(fileLineError[1]),
          line: Number.parseInt(fileLineError[2], 10),
          message: ignored[0],
        });
        continue;
      }
      const continued = readMessage(lines, index, fileLineError[3] ?? "");
      index = continued.index;
      addDiagnostic({
        severity: labelledSeverity,
        file: normalizeEnginePath(fileLineError[1]),
        line: Number.parseInt(fileLineError[2], 10),
        message:
          continued.message || (labelledSeverity === "warning" ? "TeX warning" : "TeX error"),
      });
      continue;
    }

    const bareError = BARE_ERROR_PATTERN.exec(line);
    if (bareError?.[1] !== undefined) {
      const ignored = IGNORED_GLUE_PATTERN.exec(bareError[1]);
      addDiagnostic({
        severity: ignored ? "warning" : "error",
        file: null,
        line: null,
        message: ignored?.[0] ?? bareError[1],
      });
      continue;
    }

    const warning = WARNING_PATTERN.exec(line);
    if (warning?.[1] !== undefined) {
      const started = index;
      const continued = readMessage(lines, index, warning[1]);
      index = continued.index;
      // latexmk reruns TeX until widths converge. Earlier width warnings are
      // obsolete only after a completed later engine pass and a settled target.
      if (
        settled &&
        started < finalEnginePass &&
        LONGTABLE_WIDTH_WARNING_PATTERN.test(continued.message)
      )
        continue;
      const lineMatch = WARNING_LINE_SUFFIX_PATTERN.exec(continued.message);
      addDiagnostic({
        severity: "warning",
        file: null,
        line: lineMatch?.[1] !== undefined ? Number.parseInt(lineMatch[1], 10) : null,
        message: continued.message,
      });
      continue;
    }

    const missingFile = MISSING_FILE_PATTERN.exec(line);
    if (missingFile?.[1] !== undefined && !isGeneratedArtifactPath(missingFile[1])) {
      addDiagnostic({
        severity: "warning",
        file: normalizeEnginePath(missingFile[1]),
        line: null,
        message: `Missing file: ${missingFile[1]}`,
      });
    }
  }

  return diagnostics;
}

/**
 * latexmk may print only its indented collected-error summary when refusing to rerun. Parse that
 * explanation because no engine transcript exists in this case.
 */
const ERROR_SUMMARY_HEADING_PATTERN = /^Collected error summary/iu;
const INDENTED_ENTRY_PATTERN = /^\s+(\S.*?)\s*$/u;

/**
 * Lines that are the tooling talking about itself. They are the last thing a
 * failed run prints often enough that a naive "show the tail" would show only
 * these, which is how a build ends up reporting a console code page instead of
 * an error.
 */
const TRANSCRIPT_NOISE_PATTERNS: ReadonlyArray<RegExp> = [
  /^Initial Win CP for/iu,
  /^I changed them all to/iu,
  /^Reverting Windows console CPs/iu,
  /^Rc files read/iu,
  /^NONE$/iu,
  /^Latexmk: This is Latexmk/iu,
  /^Use$/u,
  /^latexmk -help$/u,
  /^to get usage information$/u,
  /command failed with exit code/iu,
  /^perl(?:\.exe)?\s/iu,
  /^\[transcript truncated\]$/u,
];

/** How many trailing lines are worth quoting when nothing else identified itself. */
const MAX_TAIL_LINES = 3;

function isTranscriptNoise(line: string): boolean {
  return TRANSCRIPT_NOISE_PATTERNS.some((pattern) => pattern.test(line));
}

/** `latexmk`'s own collected error summary, joined, or `null` when it printed none. */
export function latexmkErrorSummary(transcript: string): string | null {
  const lines = transcript.split(/\r?\n/u);
  const entries: string[] = [];
  let collecting = false;
  for (const line of lines) {
    if (ERROR_SUMMARY_HEADING_PATTERN.test(line.trim())) {
      collecting = true;
      continue;
    }
    if (!collecting) continue;
    const entry = INDENTED_ENTRY_PATTERN.exec(line);
    if (entry?.[1] === undefined) {
      if (line.trim().length === 0) continue;
      break;
    }
    if (!isTranscriptNoise(entry[1])) entries.push(entry[1]);
  }
  return entries.length === 0 ? null : clampMessage(entries.join(" "));
}

/**
 * No parsed diagnostic does not mean no explanation. Prefer latexmk's collected summary, then
 * transcript tail, then exit status so failed pre-engine runs never report only a generic failure.
 */
export function transcriptFailureDiagnostic(input: {
  readonly transcript: string;
  readonly exitCode: number | null;
}): LatexDiagnostic {
  const message =
    latexmkErrorSummary(input.transcript) ??
    (() => {
      const meaningful = input.transcript
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !isTranscriptNoise(line));
      return meaningful.length === 0
        ? null
        : clampMessage(meaningful.slice(-MAX_TAIL_LINES).join(" "));
    })() ??
    (input.exitCode === null
      ? "The LaTeX engine was stopped before it reported anything."
      : `The LaTeX engine exited with status ${String(input.exitCode)} and reported nothing.`);
  return { severity: "error", file: null, line: null, message };
}

/** The one-line failure summary recorded on a stale binding. */
export function summarizeLatexFailure(diagnostics: readonly LatexDiagnostic[]): string {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  // "Fatal error occurred, no output PDF file produced" is the run's verdict,
  // not its cause; the cause is an error further up. Say the cause, and fall
  // back to the verdict only when the run left nothing else to say.
  const firstError =
    errors.find((diagnostic) => !FATAL_SUMMARY_PATTERN.test(diagnostic.message)) ?? errors[0];
  if (firstError === undefined) return "LaTeX build failed.";
  const location =
    firstError.file !== null && firstError.line !== null
      ? `${firstError.file}:${firstError.line}: `
      : "";
  return `${location}${firstError.message}`;
}

/**
 * TeX's own error kinds, first match wins. Each pattern reads TeX's fixed wording only; the
 * class is all that leaves the computer, never the message, a command, file or package name.
 */
const TEX_ERROR_CLASSES: ReadonlyArray<readonly [className: string, pattern: RegExp]> = [
  ["undefined_control_sequence", /^Undefined control sequence/iu],
  ["missing_package", /^LaTeX Error: File [`'"].*\.(?:sty|cls)['"]? not found/iu],
  [
    "missing_file",
    /^(?:LaTeX Error: File [`'"].*not found|I can't find file|File [`'"].*not found)/iu,
  ],
  ["undefined_environment", /^LaTeX Error: Environment .* undefined/iu],
  ["mismatched_environment", /^LaTeX Error: \\begin\{.*\} on input line \d+ ended by \\end/iu],
  ["missing_begin_document", /^LaTeX Error: Missing \\begin\{document\}/iu],
  ["already_defined", /^LaTeX Error: Command .* already defined/iu],
  ["option_clash", /^LaTeX Error: Option clash/iu],
  ["preamble_only", /^LaTeX Error: Can be used only in preamble/iu],
  ["no_line_to_end", /^LaTeX Error: There's no line here to end/iu],
  [
    "float_error",
    /^(?:LaTeX Error: (?:Not in outer par mode|Float\(s\) lost|Too many unprocessed floats))/iu,
  ],
  ["unicode_character", /(?:Unicode character|Invalid UTF-8|Package inputenc Error)/iu],
  ["missing_dollar", /^(?:Missing \$ inserted|Display math should end with \$\$)/iu],
  [
    "unbalanced_braces",
    /^(?:Missing [{}] inserted|Extra \}|Too many \}'s|Argument of .* has an extra \})/iu,
  ],
  [
    "misplaced_alignment",
    /^(?:Misplaced (?:alignment tab character|\\(?:cr|noalign|omit))|Extra alignment tab)/iu,
  ],
  ["runaway_argument", /^(?:Runaway argument|File ended while scanning|Paragraph ended before)/iu],
  ["missing_number", /^(?:Missing number|Illegal unit of measure)/iu],
  ["double_script", /^Double (?:superscript|subscript)/iu],
  [
    "missing_control_sequence",
    /^Missing (?:control sequence|\\endcsname|\\right\.|\\cr) inserted/iu,
  ],
  ["capacity_exceeded", /^TeX capacity exceeded/iu],
  [
    "font_error",
    /(?:Font .* not (?:found|loadable)|Metric \(TFM\) file|fontspec error|font .* not found)/iu,
  ],
  ["write_failed", /^I can't write on file/iu],
  [
    "bibliography",
    /(?:biber|bibtex|\.bbl|Illegal, another \\bibstyle|I found no \\(?:citation|bibdata))/iu,
  ],
  [
    "graphics",
    /(?:Package graphics Error|Unknown graphics extension|Cannot determine size of graphic)/iu,
  ],
  ["package_error", /^Package [A-Za-z0-9_-]+ Error/iu],
  ["class_error", /^Class [A-Za-z0-9_-]+ Error/iu],
  ["latex_error", /^LaTeX Error/iu],
  [
    "emergency_stop",
    /^(?:Emergency stop|\*\*\* \(job aborted|Fatal error occurred|==>\s*Fatal error)/iu,
  ],
];

/**
 * The bounded class of a failed build's first TeX error, for analytics: `other` for an error TeX
 * worded otherwise, `none` when the build reported no error. Emergency stops and latexmk's
 * verdict are what follows the cause, so they count only when nothing else was reported.
 */
export function latexErrorClass(diagnostics: readonly LatexDiagnostic[]): string {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (errors.length === 0) return "none";
  const classes = errors.map(
    (diagnostic) =>
      TEX_ERROR_CLASSES.find(([, pattern]) => pattern.test(diagnostic.message.trim()))?.[0] ??
      "other",
  );
  return classes.find((name) => name !== "emergency_stop" && name !== "other") ?? classes[0]!;
}

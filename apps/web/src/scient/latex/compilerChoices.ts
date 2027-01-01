import type {
  ScientLatexCompiler,
  ScientLatexToolchainReport,
} from "@t3tools/contracts/scientLatex";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

export type LatexCompiler = ScientLatexCompiler;
export type LatexDocumentCompiler = LatexCompiler | "tectonic";
export type LatexCompilerChoice = "automatic" | LatexDocumentCompiler;

/** `name` is a `msg()` string: resolve it with `useMessages()` where it is shown. */
export const LATEX_COMPILER_CHOICES: readonly { id: LatexCompilerChoice; name: string }[] = [
  { id: "automatic", name: msg("Automatic") },
  { id: "tectonic", name: "Tectonic" },
  { id: "pdflatex", name: "pdfLaTeX" },
  { id: "xelatex", name: msg("XeLaTeX (recommended for Hebrew)") },
  { id: "lualatex", name: "LuaLaTeX" },
];

export function normalizeLatexCompilerChoice(
  value: string | null | undefined,
): LatexCompilerChoice {
  return LATEX_COMPILER_CHOICES.find((choice) => choice.id === value)?.id ?? "automatic";
}

export function latexCompilerAvailabilityLabel(
  report: ScientLatexToolchainReport | null,
  compiler: LatexDocumentCompiler,
  offline: boolean,
  resolve: MessageResolver,
): string | null {
  if (offline) return resolve(msg("Offline"));
  if (report === null) return resolve(msg("Not checked"));
  // A latexmk report describes the default, not whether another driver exists.
  if (compiler === "tectonic")
    return report.kind === "tectonic"
      ? null
      : report.kind === null
        ? resolve(msg("Not installed"))
        : resolve(msg("Not checked"));
  const availability = report.compilers.find((item) => item.compiler === compiler);
  if (availability === undefined) return resolve(msg("Not checked"));
  if (availability.available) return null;
  if (report.kind === "tectonic")
    return compiler === "xelatex"
      ? resolve(msg("Not installed; Tectonic is XeTeX-compatible"))
      : resolve(msg("Not available through Tectonic"));
  return resolve(msg("Not installed"));
}

/** Tectonic satisfies XeTeX declarations without claiming a standalone XeLaTeX install. */
export function isLatexCompilerUnavailable(
  report: ScientLatexToolchainReport | null,
  compiler: LatexDocumentCompiler,
): boolean {
  if (compiler === "tectonic") return report?.kind === null;
  const availability = report?.compilers.find((item) => item.compiler === compiler);
  if (availability?.available) return false;
  if (report?.kind === "tectonic") return compiler !== "xelatex";
  return availability?.available === false;
}

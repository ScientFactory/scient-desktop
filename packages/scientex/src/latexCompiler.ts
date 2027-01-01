type LatexDocumentCompiler = "pdflatex" | "lualatex" | "xelatex" | "tectonic";
type LatexCompilerChoice = "automatic" | LatexDocumentCompiler;

const COMPILER_DIRECTIVE =
  /^(?:\uFEFF)?[\t ]*%+[\t ]*![\t ]*TEX[\t ]+(?:program|TS-program)[\t ]*=[\t ]*([^\r\n]*)/imu;
const ALL_COMPILER_DIRECTIVES =
  /^[\t ]*%+[\t ]*![\t ]*TEX[\t ]+(?:program|TS-program)[\t ]*=[^\r\n]*(?:\r?\n|$)/gimu;

/** Preserve declarations from other editors, including engines Scient does not drive. */
export function latexCompilerDeclaration(source: string): string | null {
  return COMPILER_DIRECTIVE.exec(source)?.[1]?.trim() ?? null;
}

export function declaredLatexCompiler(source: string): LatexDocumentCompiler | null {
  return compilerFromDeclaration(latexCompilerDeclaration(source));
}

function compilerFromDeclaration(declaration: string | null): LatexDocumentCompiler | null {
  const token = /^[A-Za-z]+(?=\s|$)/u.exec(declaration ?? "")?.[0]?.toLowerCase();
  if (token === "pdflatex" || token === "pdftex") return "pdflatex";
  if (token === "xelatex" || token === "xetex") return "xelatex";
  if (token === "lualatex" || token === "luatex") return "lualatex";
  if (token === "tectonic") return "tectonic";
  return null;
}

/** A deliberate document edit replaces every conflicting engine directive, never the body. */
export function updateLatexCompilerSource(source: string, compiler: LatexCompilerChoice): string {
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  const withoutDirective = source.slice(bom.length).replace(ALL_COMPILER_DIRECTIVES, "");
  if (compiler === "automatic") return `${bom}${withoutDirective}`;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return `${bom}% !TEX program = ${compiler}${eol}${withoutDirective}`;
}

export function compilerSelection(source: string | null) {
  const declaration = source === null ? null : latexCompilerDeclaration(source);
  const compiler = compilerFromDeclaration(declaration);
  const selected: LatexCompilerChoice | "unread" | "source-declaration" =
    source === null
      ? "unread"
      : (compiler ?? (declaration === null ? "automatic" : "source-declaration"));
  return {
    compiler,
    selected,
    declaration: selected === "source-declaration" ? declaration : null,
  };
}

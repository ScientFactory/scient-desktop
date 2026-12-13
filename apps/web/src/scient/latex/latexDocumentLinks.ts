import { latexColorCss, latexDocumentColors } from "./latexColorBoxes";
import {
  latexPreambleEnd,
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
} from "./latexSourceSyntax";

/** An RGB triple as hyperref's border colours take it, such as `0 1 1`. */
function borderColor(value: string): string | undefined {
  const parts = value.trim().split(/\s+/u).map(Number);
  return parts.length === 3 && parts.every((part) => part >= 0 && part <= 1)
    ? `rgb(${parts.map((part) => Math.round(part * 255)).join(", ")})`
    : undefined;
}

/**
 * Read literal hyperref ink settings without executing preamble commands. Without coloured
 * links, hyperref frames them in the PDF viewer: `linkFrame` and `urlFrame` are those frames.
 */
export function latexDocumentLinkColors(source: string) {
  const preamble = latexWithoutComments(source.slice(0, latexPreambleEnd(source)));
  const settings = {
    hyperref: false,
    colorlinks: false,
    framed: true,
    linkcolor: "red",
    citecolor: "green",
    urlcolor: "magenta",
    linkbordercolor: "1 0 0",
    urlbordercolor: "0 1 1",
  };
  const apply = (options: string) => {
    for (const token of options.split(",")) {
      const [name, ...rest] = token.trim().split("=");
      const value = rest
        .join("=")
        .trim()
        .replace(/^\{(.*)\}$/u, "$1");
      if (name === "hidelinks" && (!value || value === "true")) {
        settings.colorlinks = false;
        settings.framed = false;
      } else if (name === "pdfborder") settings.framed = !/^\s*0\s+0\s+0\s*$/u.test(value);
      else if (name === "linkbordercolor" || name === "urlbordercolor") settings[name] = value;
      else if (name === "colorlinks" && (!value || value === "true" || value === "false"))
        settings.colorlinks = value !== "false";
      else if (name === "linkcolor" || name === "citecolor" || name === "urlcolor")
        settings[name] = value;
    }
  };
  for (const command of latexSourceCommands(preamble)) {
    if (command.depth !== 0) continue;
    if (command.name === "usepackage" || command.name === "RequirePackage") {
      const options = latexSourceArgument(preamble, command.to, "[", "]");
      const names = latexSourceArgument(preamble, options?.end ?? command.to);
      if (names?.value.split(",").some((name) => name.trim() === "hyperref")) {
        settings.hyperref = true;
        apply(options?.value ?? "");
      }
    } else if (command.name === "hypersetup") {
      const options = latexSourceArgument(preamble, command.to);
      if (options) apply(options.value);
    }
  }
  const colors = latexDocumentColors(source);
  const ink = (name: "linkcolor" | "citecolor" | "urlcolor") =>
    settings.colorlinks ? (latexColorCss(settings[name], colors) ?? undefined) : undefined;
  const frame = (name: "linkbordercolor" | "urlbordercolor") =>
    settings.hyperref && settings.framed && !settings.colorlinks
      ? borderColor(settings[name])
      : undefined;
  return {
    link: ink("linkcolor"),
    citation: ink("citecolor"),
    url: ink("urlcolor"),
    linkFrame: frame("linkbordercolor"),
    urlFrame: frame("urlbordercolor"),
  };
}

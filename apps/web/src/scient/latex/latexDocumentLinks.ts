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

// Options that change what a link points to or the PDF's metadata, not how a link looks.
const PLAIN_OPTIONS = new Set(
  [
    "pdftitle pdfauthor pdfsubject pdfkeywords pdfcreator pdfproducer pdfinfo pdflang",
    "pdfusetitle pdfdisplaydoctitle pdfstartview pdfstartpage pdfpagemode pdfpagelayout",
    "pdfpagelabels pdfview pdfremotestartview pdfnewwindow pdfhighlight pdftoolbar pdfmenubar",
    "pdfwindowui pdffitwindow pdfcenterwindow pdfdirection pdfencoding pdfa pdfversion unicode",
    "bookmarks bookmarksopen bookmarksopenlevel bookmarksnumbered bookmarkstype breaklinks",
    "backref pagebackref hyperindex hyperfootnotes hyperfigures pageanchor plainpages",
    "naturalnames hypertexnames linktocpage linktoc implicit destlabel psdextra baseurl",
    "pdftex xetex luatex dvipdfm dvipdfmx dvips hypertex verbose debug raiselinks setpagesize",
  ].flatMap((line) => line.split(" ")),
);

/** Comma-separated options, with commas inside braces kept in their value. */
function optionList(options: string): string[] {
  const list: string[] = [];
  let depth = 0,
    start = 0;
  for (let at = 0; at <= options.length; at++) {
    const ch = options[at];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (at === options.length || (ch === "," && depth === 0)) {
      if (options.slice(start, at).trim()) list.push(options.slice(start, at));
      start = at + 1;
    }
  }
  return list;
}

/**
 * Read literal hyperref ink settings, in order, without executing preamble commands. Without
 * coloured links, hyperref frames them in the PDF viewer: the `…Frame` values are those
 * frames. `draft`, or an option Visual does not know that may change links, draws neither.
 */
export function latexDocumentLinkColors(source: string) {
  const preamble = latexWithoutComments(source.slice(0, latexPreambleEnd(source)));
  const settings = {
    hyperref: false,
    draft: false,
    unknown: false,
    colorlinks: false,
    framed: true,
    linkcolor: "red",
    citecolor: "green",
    urlcolor: "magenta",
    linkbordercolor: "1 0 0",
    citebordercolor: "0 1 0",
    urlbordercolor: "0 1 1",
  };
  const truth = (value: string) =>
    !value || value === "true" ? true : value === "false" ? false : null;
  const apply = (options: string, global = false) => {
    for (const token of optionList(options)) {
      const split = token.indexOf("=");
      const name = (split < 0 ? token : token.slice(0, split)).trim();
      const value = (split < 0 ? "" : token.slice(split + 1))
        .trim()
        .replace(/^\{(.*)\}$/su, "$1")
        .trim();
      const flag = truth(value);
      if ((name === "draft" || name === "final") && flag !== null)
        settings.draft = (name === "draft") === flag;
      else if (global) continue;
      else if (name === "hidelinks" && flag === true) {
        settings.colorlinks = false;
        settings.framed = false;
      } else if (name === "colorlinks" && flag !== null) settings.colorlinks = flag;
      else if (name === "pdfborder" && /^\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+$/u.test(value))
        settings.framed = Number(value.split(/\s+/u)[2]) > 0;
      else if (name === "linkcolor" || name === "citecolor" || name === "urlcolor")
        settings[name] = value;
      else if (name === "allcolors")
        settings.linkcolor = settings.citecolor = settings.urlcolor = value;
      else if (
        name === "linkbordercolor" ||
        name === "citebordercolor" ||
        name === "urlbordercolor"
      )
        settings[name] = value;
      else if (name === "allbordercolors")
        settings.linkbordercolor = settings.citebordercolor = settings.urlbordercolor = value;
      else if (/^(?:file|menu|run|anchor)(?:border)?color$/u.test(name)) continue;
      else if (!PLAIN_OPTIONS.has(name)) settings.unknown = true;
    }
  };
  for (const command of latexSourceCommands(preamble)) {
    if (command.depth !== 0) continue;
    if (command.name === "documentclass") {
      // hyperref also reads the class's draft and final.
      const options = latexSourceArgument(preamble, command.to, "[", "]");
      if (options) apply(options.value, true);
    } else if (command.name === "usepackage" || command.name === "RequirePackage") {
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
  const shown = settings.hyperref && !settings.draft && !settings.unknown;
  const colors = latexDocumentColors(source);
  const ink = (name: "linkcolor" | "citecolor" | "urlcolor") =>
    shown && settings.colorlinks ? (latexColorCss(settings[name], colors) ?? undefined) : undefined;
  const frame = (name: "linkbordercolor" | "citebordercolor" | "urlbordercolor") =>
    shown && settings.framed && !settings.colorlinks ? borderColor(settings[name]) : undefined;
  return {
    link: ink("linkcolor"),
    citation: ink("citecolor"),
    url: ink("urlcolor"),
    linkFrame: frame("linkbordercolor"),
    citationFrame: frame("citebordercolor"),
    urlFrame: frame("urlbordercolor"),
  };
}

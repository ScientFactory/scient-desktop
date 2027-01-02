import { findDelimiter, hasLatexComment } from "./syntax";
import { latexDocumentNames } from "../latexDocumentRedefinitions";
import { latexDocumentOwnNames, latexClassCommand } from "../latexDocumentOwnCommands";
import { documentBody, documentOwnNames } from "./setup";
import { type LatexFrontMatterFields, latexFrontMatterFields } from "../latexFrontMatterFields";
import {
  latexTitleDeclarationList,
  latexDocumentCommand,
  isLatexMaketitle,
  isLatexFrontMatterDeclaration,
  latexLetterCommand,
} from "../latexDocumentStructure";
import {
  type LatexFieldPiece,
  type LatexFieldReading,
  latexFieldPieces,
  latexFieldPiecesText,
} from "../latexFieldPieces";
import { metadataText } from "./inline";
import { escapeText } from "./tokens";
import { type JSONContent } from "../nodes";
import { latexContentDeclarations } from "../latexContentLayouts";
import { editableTableCell, fieldRange } from "./fields";
import { exactMetadataSource } from "./tables";
import { latexFrontMatterText } from "../latexFrontMatter";
import { type LatexVisualSetup } from "./model";

// Read metadata from earlier candidates without writing new private comments.
export const HIDDEN_AUTHOR_COMMENT = /^% scient-hidden-author: (.*)(?:\r?\n|$)/mu;

function hiddenAuthor(source: string): string {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const match = HIDDEN_AUTHOR_COMMENT.exec(begin < 0 ? source : source.slice(0, begin));
  if (!match) return "";
  try {
    const value: unknown = JSON.parse(match[1]!);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** The names a document defines itself, read the same way by a fragment's view and writer. */
export function frontMatterOwnNames(source: string, setup = ""): ReadonlySet<string> {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  // A name the text may define anywhere is the document's own in a field too (Rule T).
  const names = latexDocumentNames(
    setup || (begin < 0 ? source : source.slice(0, begin)),
    documentBody(source),
  ).names.keys();
  return new Set([...latexDocumentOwnNames(setup), ...latexDocumentOwnNames(source), ...names]);
}

/**
 * The title block's declarations before `\maketitle`, in source order: the document's own
 * (`index` among them), or ones its document's preamble makes for a part of it (-1). A keyword
 * list or concept in the body joins them only when it stands among them.
 */
export function frontMatterDeclarations(
  source: string,
  setupPreamble: string,
  fields: LatexFrontMatterFields,
) {
  const names = frontMatterOwnNames(source, setupPreamble);
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const inherited =
    begin < 0 && setupPreamble
      ? latexTitleDeclarationList(setupPreamble, names).all.map((command) => ({
          command,
          index: -1,
        }))
      : [];
  const own = latexTitleDeclarationList(source, names).all.map((command, index) => ({
    command,
    index,
  }));
  const last = own.findLast(({ command }) => fields.titleBlock.has(command.name));
  return [...inherited, ...own].filter(
    ({ command, index }) =>
      fields.titleBlock.has(command.name) ||
      (fields.ownPlace.has(command.name) &&
        (index < 0 || (begin >= 0 && command.from < begin) || index < (last?.index ?? -1))),
  );
}

/** One declared front-matter field, drawn under the title in source order. */
export interface LatexFrontMatterEntry {
  readonly name: string;
  /** Its text fields and, between them, its locked pieces. */
  readonly pieces: readonly LatexFieldPiece[];
  /** The declaration's place among the document's own, or -1 for one another file makes. */
  readonly index: number;
  /** authblk's label, printed as written beside the text and never part of it. */
  readonly mark?: string;
  /** The mark follows the text (an author's), instead of leading it (an affiliation's). */
  readonly markAfter?: boolean;
}

export function fieldReading(
  own: ReadonlySet<string>,
  fields: LatexFrontMatterFields,
  field: string,
): LatexFieldReading {
  return {
    own,
    plain: metadataText,
    escape: escapeText,
    documentClass: fields.documentClass,
    field,
  };
}

/**
 * The title block's attributes: every declaration as an entry, in source order, and, for a
 * title, author or date the document does not declare, the text of the field that adds it
 * (null when it is declared, or declared in a way Visual cannot read).
 */
export function titleMetadata(source: string, setupPreamble = "") {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const preamble = begin < 0 ? source : source.slice(0, begin);
  const { unread } = latexTitleDeclarationList(
    setupPreamble ? `${setupPreamble}\n${source}` : source,
  );
  const fields = latexFrontMatterFields(setupPreamble || preamble);
  const own = frontMatterOwnNames(source, setupPreamble);
  const declared = frontMatterDeclarations(source, setupPreamble, fields);
  const frontMatter = declared.map(({ command, index }): LatexFrontMatterEntry => {
    // A switch (`\noaffiliation`) has no text, and a locked declaration none Visual may edit:
    // each is shown as written.
    const read =
      "switch" in command
        ? [{ text: `\\${command.name}`, editable: false }]
        : "locked" in command
          ? [{ text: command.raw, editable: false }]
          : latexFieldPieces(command.value, fieldReading(own, fields, command.name));
    const label =
      fields.literalLabels && ["author", "affil"].includes(command.name) ? command.option : null;
    return {
      name: command.name,
      // Another file's declaration is drawn but locked: only its own file can be patched.
      pieces: index < 0 ? read.map((piece) => ({ ...piece, editable: false })) : read,
      index,
      ...(label ? { mark: label, markAfter: command.name === "author" } : {}),
    };
  });
  const missing = (name: string, text = "") =>
    unread.has(name) || frontMatter.some((entry) => entry.name === name) ? null : text;
  return {
    title: missing("title"),
    author: missing("author", hiddenAuthor(preamble)),
    date: missing("date"),
    frontMatter,
  };
}

/** A keyword environment's text, without the space around it: the range an edit may change. */
export function latexKeywordEnvironment(source: string) {
  const opening = /^\\begin\{(keyword|keywords|IEEEkeywords)\}/u.exec(source);
  const closing = opening && `\\end{${opening[1]}}`;
  if (!opening || !closing || !source.endsWith(closing)) return null;
  const inner = source.slice(opening[0].length, source.length - closing.length);
  if (inner.includes(closing) || inner.includes(`\\begin{${opening[1]}}`)) return null;
  // An empty list has an empty field after its opening line; a comment keeps its line end.
  let lead = /^\s*/u.exec(inner)![0].length;
  // After clearing the first keyword, the space before the separator still follows it.
  if (inner[lead - 1] === " " && /^\\sep(?![A-Za-z@])/u.test(inner.slice(lead))) lead--;
  let end = inner.trimEnd().length;
  if (end === 0) end = /^[\t ]*(?:\r?\n)?/u.exec(inner)![0].length;
  else if (hasLatexComment(inner.slice(inner.lastIndexOf("\n", end - 1) + 1, end)))
    end += /^[\t ]*\r?\n/u.exec(inner.slice(end))?.[0].length ?? 0;
  // The spaces that end a last bare command (`\sep `) are the command's.
  else if (/(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/u.test(inner.slice(0, end)))
    end += /^[\t ]*/u.exec(inner.slice(end))![0].length;
  const from = opening[0].length + Math.min(lead, end);
  const to = opening[0].length + end;
  return { from, to, value: source.slice(from, to), environment: opening[1]! };
}

export function parseDocumentFrontMatter(
  source: string,
  documentSource: string,
  setupPreamble = "",
): JSONContent | null {
  const preview = (attrs: Record<string, unknown>) => ({
    type: "latexRichPreview",
    attrs: { ...attrs, editable: true },
  });
  const documentCommand = (environment: string, body = "", pieces?: readonly LatexFieldPiece[]) =>
    preview({
      kind: "documentCommand",
      raw: source,
      environment,
      body,
      ...(pieces ? { pieces } : {}),
    });
  const declaration = latexContentDeclarations(source);
  if (declaration.from === source.trimEnd().length && Object.keys(declaration.style).length > 0)
    return preview({ kind: "documentCommand", environment: "declaration", raw: source, body: "" });
  // Ordinary body text needs no preamble lookup. Only a declaration,
  // keyword environment or title command can depend on the class here.
  const candidate = latexDocumentCommand(source.trim());
  const keywordList = latexKeywordEnvironment(source.trim());
  if (candidate || keywordList || isLatexMaketitle(source)) {
    const own =
      candidate || keywordList
        ? frontMatterOwnNames(documentSource, setupPreamble)
        : new Set<string>();
    const command = latexClassCommand(candidate, own);
    // A front-matter declaration is drawn only where the class declares that field.
    const begin = setupPreamble ? -1 : findDelimiter(documentSource, "\\begin{document}", 0);
    const fields = latexFrontMatterFields(
      setupPreamble || (begin < 0 ? documentSource : documentSource.slice(0, begin)),
    );
    const field = (name: string) =>
      !isLatexFrontMatterDeclaration(name) ||
      fields.titleBlock.has(name) ||
      fields.ownPlace.has(name);
    // A keyword list or CCS concept is drawn as its pieces, each text field patched in place.
    const list = (environment: string, value: string) => {
      const pieces = latexFieldPieces(value, fieldReading(own, fields, environment));
      return documentCommand(environment, latexFieldPiecesText(pieces), pieces);
    };
    if (command && command.end === source.trim().length && field(command.name)) {
      if (command.name === "keywords" || command.name === "ccsdesc")
        return list(command.name, command.value);
      return documentCommand(
        command.name,
        ["pagenumbering", "thispagestyle"].includes(command.name) ? command.value : "",
      );
    }
    // Keyword environments (Elsevier's, IEEE's) print a keyword line, like `\keywords`.
    if (keywordList && fields.keywordEnvironments.has(keywordList.environment))
      return list("keywords", keywordList.value);
    if (isLatexMaketitle(source, fields.documentClass))
      return preview({
        kind: "title",
        raw: source,
        ...titleMetadata(documentSource, setupPreamble),
      });
  }
  // acmart's CCS XML prints nothing; it stays a small locked piece.
  if (/^\\begin\{CCSXML\}[\s\S]*\\end\{CCSXML\}$/u.test(source.trim()))
    return documentCommand("CCSXML");
  const toc = /^\\(tableofcontents|listoffigures|listoftables)\*?$/u.exec(source.trim());
  if (toc) return preview({ kind: "toc", environment: toc[1], raw: source });
  if (/^\\(?:newpage|clearpage|cleardoublepage)(?:\{\})?$/u.test(source.trim()))
    return preview({ kind: "pagebreak", raw: source });
  const opening = /^\\begin\{abstract\}/u.exec(source);
  const ending = source.lastIndexOf("\\end{abstract}");
  if (!opening || ending < opening[0].length) return null;
  const body = editableTableCell(source.slice(opening[0].length, ending), opening[0].length);
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "abstract",
      raw: source,
      body: body?.display ?? exactMetadataSource(source.slice(opening[0].length, ending)),
      editable: body !== null,
      sourceMeta: body ? { bodyRange: fieldRange(body) } : null,
    },
  };
}

/**
 * A letter's opening, closing and notes, drawn as the letter class prints them; plain text
 * edits in place, and the closing shows the letter's signer (see `environmentContainerLayout`).
 */
export function parseLetterLine(source: string, setup: LatexVisualSetup): JSONContent | null {
  const line = setup.letter
    ? latexClassCommand(latexLetterCommand(source.trim()), documentOwnNames(source, setup))
    : null;
  if (!line || line.end !== source.trim().length) return null;
  const plain = metadataText(line.value);
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "documentCommand",
      raw: source,
      environment: line.name,
      body: plain ?? latexFrontMatterText(line.value),
      sourceMeta: plain === null ? {} : { bodyEditable: true },
      editable: true,
    },
  };
}

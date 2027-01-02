import { type JSONContent } from "../nodes";
import { latexHeadingSource } from "../latexHeadingSource";
import { parseInline, commentEnd, sourcePieceNode } from "./inline";
import {
  LATEX_HEADING_STYLES,
  contentsEntry,
  latexRomanNumber,
  anchorTitleBlock,
  resolveLetterValues,
} from "./contents";
import {
  type LatexDocumentNames,
  latexWithoutNamedDefinitions,
  latexUnreadEffects,
} from "../latexDocumentRedefinitions";
import {
  maskLatexSource,
  latexCommands,
  latexSourceArgument,
  latexPreambleEnd,
  latexDocumentBoundary,
} from "../latexSourceSyntax";
import { latexPreambleDefinedNames } from "../latexCommandSignatures";
import { latexBodyStatementRun, latexChangesNumbering } from "../latexDocumentMacros";
import {
  activeLatexSource,
  withLatexLiteralSettings,
  withLatexLiteralPlace,
} from "../latexLiteral";
import {
  editableFragmentLimit,
  type LatexVisualSetup,
  type LatexVisualDocument,
  type LatexVisualSourceBlock,
  sourceId,
  withSourceId,
  documentFromBlocks,
} from "./model";
import {
  READER_PRIMITIVES,
  changesFollowingSyntax,
  KERNEL_PRIMITIVES,
  READER_INTERNALS,
  visualInterpretsCommand,
  readsUnprovedName,
  unprovedListSyntax,
  nextBlockEnd,
  opaqueUsesInPieces,
  isLatexBodyDefinition,
} from "./boundaries";
import {
  BODY_STATEMENT_LINE,
  groupDepth,
  PRESENTATION_NAMES,
  copiedDefinition,
  boundedReplacement,
  quietOriginal,
  isolatedConditionalEnd,
  usesLeakyName,
} from "./declarations";
import {
  inertReplacement,
  preambleLiteralDefinitions,
  containsMathDrawing,
  usesOpaqueName,
} from "./macros";
import { latexLayoutLength, latexLayoutSpacing } from "../latexPageLayouts";
import {
  latexBlockSwitchEnd,
  latexBlockSwitchNode,
  latexDocumentNamesInForce,
  latexDeclarationSwitchEnd,
  latexRedeclaredSwitchEnd,
} from "../latexBlockSwitches";
import { parseLatexBeamerBlock, withLatexBeamerSetup } from "../latexBeamer";
import {
  visualSetup,
  documentOwn,
  literalSettingsBody,
  withDocumentDefinitions,
  type DocumentBoundary,
  documentOwnNames,
  ownTextAt,
  ownText,
  withOwnSource,
} from "./setup";
import { withoutVisualComments } from "./syntax";
import { centeredTablePreview } from "./tables";
import { parseDisplayMath } from "./math";
import { expandLatexDocumentLoop, documentLoopSourceRange } from "../latexDocumentLoops";
import { latexContentDeclarations } from "../latexContentLayouts";
import { unsupportedMathOption } from "../mathOptionalMacros";
import { latexColorCss } from "../latexColorBoxes";
import { latexCounterLabel, isLatexMaketitle } from "../latexDocumentStructure";
import { latexClassColumns } from "../latexFrontMatterFields";
import { latexExamBodySettings } from "../latexExamBody";
import { parseRichPreview } from "./rich";
import { frontmatterBodyDepth, createLayoutReader } from "./layout";
import { createListReader } from "./lists";

/** Nested environments use the same compiler. The writer supplies the canonical spelling for detecting authored heading bytes. */
export function createScientexCompiler(
  serializeLatexVisualBlock: (node: JSONContent) => string | null,
) {
  const { parseList, projectLatexItemBody } = createListReader(compileScientex);
  const { parsePageLayoutStructure, parseEnvironmentContainer, parseScientificStructure } =
    createLayoutReader(compileScientex);
  function parseHeading(source: string): JSONContent | null {
    const heading = latexHeadingSource(source);
    if (!heading || source.slice(heading.end).trim()) return null;
    // `\section*[Short]{Long}` does not print as a heading in standard classes.
    if (heading.starred && heading.shortTitle) return null;
    const content = parseInline(source.slice(heading.title.from, heading.title.to));
    if (content === null) return null;
    const level = LATEX_HEADING_STYLES.find((style) => style.command === heading.command)!.level;
    const node: JSONContent = {
      type: "heading",
      attrs: {
        level,
        latexCommand: heading.command,
        unnumbered: heading.starred,
        referenceLabel: heading.label?.value ?? null,
      },
      content,
    };
    // Bytes the heading model cannot hold (a short title, separators) travel
    // with the heading through copy, cut and paste.
    const authored = source.slice(0, heading.end);
    if (serializeLatexVisualBlock(node) !== authored) node.attrs!.latexSource = authored;
    return node;
  }

  /**
   * The first run of definitions and counter changes on lines of its own in a block, and the
   * setup with its names opaque; `leaky` names, whose effect Visual cannot bound, end the drawing
   * at their first use. A name the table gives its built-in meaning after the run is restored.
   */
  function bodyDefinitionSpan(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
    place: { readonly names: LatexDocumentNames; readonly at: number } | null = null,
  ): { readonly from: number; readonly to: number; readonly setup: LatexVisualSetup } | null {
    const masked = maskLatexSource(source);
    // With a definer or a primitive redefined, no declaration reads literally.
    for (const name of latexPreambleDefinedNames(setup.math.packages.preamble))
      if (READER_PRIMITIVES.has(name)) return null;
    for (const line of masked.matchAll(BODY_STATEMENT_LINE)) {
      const from = line.index + line[0].length;
      // A definition inside a group or an environment of the block is local to it.
      if (groupDepth(masked, from) !== 0) continue;
      const before = source.slice(0, from).replace(/\s+$/u, "");
      // Earlier syntax changes, or a paragraph the definition sits inside, keep today's rule.
      if (
        before &&
        (changesFollowingSyntax(before) ||
          classifyBlock(before, depth, setup)?.type === "paragraph")
      )
        return null;
      const run = latexBodyStatementRun(masked, from);
      if (!run || !/^[\t ]*(?:\r?\n|$)/u.test(masked.slice(run.end))) return null;
      const span = { from: from - (line[1]?.length ?? 0), to: run.end };
      if (run.statements.every((statement) => statement.name === null)) return { ...span, setup };
      const commands = new Map(setup.opaque?.commands);
      const leaky = new Set(setup.opaque?.leaky);
      const styled = new Map(setup.opaque?.styled);
      for (const {
        name,
        definition,
        copies,
        replacement,
        created,
        counterSnapshot,
        environment,
        dimension,
      } of run.statements) {
        if (name === null) continue;
        styled.delete(name);
        if (
          counterSnapshot &&
          (!place ||
            ["arabic", "@arabic", "number", "c@" + counterSnapshot].some(
              (key) => commands.has(key) || place.names.names.has(key),
            ))
        )
          return null;
        if (!environment && place?.names.meaning(name, place.at + span.to).kind === "builtin") {
          commands.delete(name);
          leaky.delete(name);
          continue;
        }
        // Creating a name a reader knows is an error in TeX, and a changed primitive or internal
        // of the drawn commands changes every later reading: what follows is not read.
        if (
          READER_PRIMITIVES.has(name) ||
          KERNEL_PRIMITIVES.has(name) ||
          READER_INTERNALS.has(name) ||
          name === "par" ||
          (created && visualInterpretsCommand(name, dimension))
        )
          return null;
        if (environment) {
          if (
            commands.has(name) ||
            setup.declarations.environments.has(name) ||
            setup.beamer?.frames.has(name)
          )
            return null;
          commands.set(name, null);
          leaky.add(name);
          continue;
        }
        const presentation = PRESENTATION_NAMES.test(name);
        if (counterSnapshot) {
          commands.set(name, null);
          leaky.delete(name);
          continue;
        }
        if (copies !== undefined && commands.get(copies) === null) {
          commands.set(name, null);
          if (leaky.has(copies)) leaky.add(name);
          else leaky.delete(name);
          continue;
        }
        const meaning =
          definition ?? (copies === undefined ? null : copiedDefinition(name, copies, commands));
        if (meaning && inertReplacement(meaning.body, setup, commands)) {
          commands.set(name, meaning);
          leaky.delete(name);
          continue;
        }
        commands.set(name, null);
        // Definitions inside the replacement only make names the document's own; a replacement
        // that otherwise changes nothing, or is held whole in pictures or boxes, ends at its call.
        const runs = latexWithoutNamedDefinitions(
          definition?.body ?? replacement ?? `\\${copies ?? "relax"}`,
        );
        if (
          (!presentation &&
            definition?.args === 0 &&
            (inertReplacement(runs, setup, commands) ||
              boundedReplacement(runs, setup, commands))) ||
          (copies !== undefined && !!place && quietOriginal(copies, place.names))
        )
          leaky.delete(name);
        else {
          leaky.add(name);
          if (definition?.args === 0 && !presentation) styled.set(name, definition.body);
        }
      }
      // A macro reads what its names mean when it is called: one that refers to a changed
      // name, its arguments or delimiters included, is read again.
      for (let changed = true; changed;) {
        changed = false;
        for (const [name, meaning] of commands)
          if (meaning && !inertReplacement(meaning.body, setup, commands)) {
            commands.set(name, null);
            leaky.add(name);
            changed = true;
          }
      }
      // A preamble macro that expands to an opaque name no longer has a known expansion, and
      // one that expands to a leaky name may change what follows its call.
      const literal = preambleLiteralDefinitions(setup);
      const macros = [
        ...Object.entries(setup.math.macros).map(([name, macro]) => [name, macro.def] as const),
        ...[...literal].flatMap(([name, macro]) => (macro ? [[name, macro.body] as const] : [])),
      ];
      for (let changed = true; changed;) {
        changed = false;
        for (const [name, body] of macros) {
          const uses = latexCommands(body).map((use) => use[1]!);
          if (!commands.has(name) && uses.some((use) => commands.has(use))) {
            commands.set(name, null);
            changed = true;
          }
          if (!leaky.has(name) && uses.some((use) => leaky.has(use))) {
            leaky.add(name);
            changed = true;
          }
        }
      }
      // A preamble definition Visual cannot read may call a leaky name anywhere.
      for (const use of latexCommands(activeLatexSource(setup.math.packages.preamble)))
        if (leaky.has(use[1]!) && !PRESENTATION_NAMES.test(use[1]!) && !literal.has(use[1]!))
          return null;
      return { ...span, setup: { ...setup, opaque: { commands, leaky, styled } } };
    }
    return null;
  }

  function classifyBlock(
    source: string,
    depth: number,
    setup = visualSetup(source),
    onPartialList?: (list: JSONContent) => void,
  ): JSONContent | null {
    if (/^\\par(?:\{\})?$/u.test(source.trim())) return { type: "paragraph", content: [] };
    const length = /^\\(vspace\*?|rule)\s*/u.exec(source);
    if (length) {
      const first = latexSourceArgument(source, length[0].length);
      const second = first && length[1] === "rule" ? latexSourceArgument(source, first.end) : null;
      const end = second?.end ?? first?.end;
      const width = first && latexLayoutLength(first.value),
        height = second && latexLayoutLength(second.value);
      if (end && !source.slice(end).trim() && width && (length[1] !== "rule" || height))
        return {
          type: "latexRichPreview",
          attrs: {
            kind: length[1] === "rule" ? "rule" : "spacing",
            environment: "vspace",
            raw: source,
            editable: true,
            sourceMeta: length[1] === "rule" ? { width, height } : { height: width },
          },
        };
    }
    if (/^\\(?:onecolumn|twocolumn)\s*$/u.test(source))
      return {
        type: "latexRichPreview",
        attrs: { kind: "columnMode", raw: source, editable: true },
      };
    const spacing = latexLayoutSpacing(source);
    if (spacing)
      return {
        type: "latexRichPreview",
        attrs: { kind: "spacing", environment: spacing, raw: source, editable: true },
      };
    const switchEnd = latexBlockSwitchEnd(source);
    if (switchEnd !== null && !withoutVisualComments(source.slice(switchEnd)).trim())
      return latexBlockSwitchNode(source);
    return (
      centeredTablePreview(source, setup) ??
      parseLatexBeamerBlock(source, depth, setup.beamer, {
        project: (body) => compileScientex(body, depth + 1, setup).content.content ?? [],
        parseInline: (body) => parseInline(body, setup),
      }) ??
      parsePageLayoutStructure(source, depth, setup) ??
      parseScientificStructure(source, depth, setup) ??
      parseHeading(source) ??
      parseList(source, depth, setup, undefined, onPartialList) ??
      (() => {
        if (depth > 32 || !source.startsWith("\\begin{quote}") || !source.endsWith("\\end{quote}"))
          return null;
        const inner = compileScientex(source.slice(13, -11), depth + 1, setup);
        return inner.rawBlocks === 0
          ? { type: "blockquote", content: inner.content.content ?? [] }
          : null;
      })() ??
      parseDisplayMath(source) ??
      (() => {
        const trimmed = source.trim();
        const prefix = /^\\noindent\b\s*/u.exec(trimmed);
        const content = parseInline(prefix ? trimmed.slice(prefix[0].length) : trimmed, setup);
        return content === null
          ? null
          : { type: "paragraph", ...(prefix ? { attrs: { latexNoIndent: true } } : {}), content };
      })()
    );
  }

  function compileScientex(
    source: string,
    depth = 0,
    root: string | LatexVisualSetup = source,
  ): LatexVisualDocument {
    const setup = typeof root === "string" ? visualSetup(root) : root;
    return withOwnSource(source, root, setup, () =>
      projectWithSettings(source, depth, root, setup),
    );
  }

  function projectWithSettings(
    source: string,
    depth: number,
    root: string | LatexVisualSetup,
    setup: LatexVisualSetup,
  ): LatexVisualDocument {
    return withLatexBeamerSetup(setup.beamer, () =>
      withDocumentDefinitions(source, setup, (boundary) =>
        withLatexLiteralSettings(
          setup.math.packages.preamble,
          literalSettingsBody(source, typeof root === "string" ? root : null),
          () => projectWithSetup(source, depth, setup, root === source, boundary),
          root === source ? { source, offset: latexPreambleEnd(source) } : undefined,
        ),
      ),
    );
  }

  function projectWithSetup(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
    ownSetup: boolean,
    boundary: DocumentBoundary,
  ): LatexVisualDocument {
    const expansion = depth === 0 ? expandLatexDocumentLoop(source, setup.math.macros) : null;
    if (expansion) {
      const expandedSource =
        source.slice(0, expansion.from) + expansion.expanded + source.slice(expansion.to);
      const virtual = compileScientex(expandedSource, 0, setup);
      const generatedBlocks = virtual.blocks.filter(
        (block) =>
          block.from < expansion.from + expansion.expanded.length && block.to > expansion.from,
      );
      // Do not expose a partly expanded program or writable virtual source fallbacks.
      if (
        !virtual.generated &&
        generatedBlocks.length > 0 &&
        generatedBlocks.every((block) => block.editable)
      )
        return {
          ...virtual,
          source,
          generated: { expansion, virtual },
          blocks: virtual.blocks.map((block) => {
            const range = documentLoopSourceRange(expansion, block.from, block.to);
            return { ...block, ...range, source: source.slice(range.from, range.to) };
          }),
        };
    }
    const bodyFrom = boundary?.bodyFrom ?? 0;
    let body = source.slice(bodyFrom, boundary?.bodyTo);
    const blocks: LatexVisualSourceBlock[] = [];
    const manualContents: { from: number; level: number; number: string; title: string }[] = [];
    // The meanings of the document's own names by place, when they were read from this body.
    const names = latexDocumentNamesInForce();
    // Effects the text cannot name stop drawing where they are set up or first used (Rule U).
    // For a standalone chapter, visualSetup scans the entire fragment for declarations.
    // Its body still runs only once. A later input cannot affect prose before it.
    if (ownSetup && !boundary) setup = { ...setup, standaloneFragment: true };
    const preamble = setup.standaloneFragment ? "" : setup.math.packages.preamble;
    const unread = depth === 0 ? latexUnreadEffects(preamble, body) : null;
    const otherPreamble =
      bodyFrom > 0 &&
      /\\catcode\b/u.test(withoutVisualComments(source.slice(0, bodyFrom))) &&
      maskLatexSource(source.slice(0, boundary?.from)) !== maskLatexSource(preamble);
    const unreadSyntax = !!unread?.preamble || otherPreamble;
    let dynamicSyntax = unreadSyntax;
    // Body definitions extend this copy; the returned setup stays the preamble's.
    let blockSetup: LatexVisualSetup = unread?.firstUse.size
      ? {
          ...setup,
          opaque: {
            commands: setup.opaque?.commands ?? new Map(),
            leaky: new Set([...(setup.opaque?.leaky ?? []), ...unread.firstUse]),
          },
        }
      : setup;
    // The names are the same for every block. Nested fragments can evict
    // this large body from the small shared name cache during a single read.
    const blockNames = documentOwnNames(body, setup);
    let cursor = 0;
    while (cursor < body.length) {
      const whitespace = /^\s+/u.exec(body.slice(cursor));
      if (whitespace) cursor += whitespace[0].length;
      if (cursor >= body.length) break;
      if (body[cursor] === "%") {
        cursor = commentEnd(body, cursor);
        continue;
      }
      // The block read now is where the document's own text is cut for what TeX read before it.
      if (depth === 0 && documentOwn?.source === source) documentOwn.place = bodyFrom + cursor;
      // Nested structures must retain commands in their own serialization path.
      const entry = dynamicSyntax || depth > 0 ? null : contentsEntry(body, cursor);
      // An entry whose command the document may define is the block check's, not the contents'.
      if (
        entry &&
        !readsUnprovedName(
          body.slice(cursor, entry.end),
          null,
          names?.body === body ? cursor : null,
        )
      ) {
        manualContents.push({
          from: bodyFrom + cursor,
          level: entry.level,
          number: "",
          title: entry.display,
        });
        cursor = entry.end;
        continue;
      }
      let conditional =
        depth === 0 &&
        !dynamicSyntax &&
        boundary?.bodyTo === source.length &&
        body.startsWith("\\if", cursor)
          ? isolatedConditionalEnd(body.slice(cursor), blockNames)
          : null;
      if (conditional !== null) {
        // The skipped branch left the original scanner at the wrong brace
        // depth. Resume at depth zero and bound even a paragraph that runs
        // directly into the terminator. Comments and literals cannot end it.
        const start = cursor + conditional;
        const opener = "\\begin{document}";
        const suffix = opener + body.slice(start);
        const end = latexDocumentBoundary(suffix)?.bodyTo;
        if (end === undefined || end === suffix.length) conditional = null;
        else body = body.slice(0, start + end - opener.length);
      }
      let relativeEnd =
        conditional === null ? nextBlockEnd(body, cursor, setup, blockNames) : cursor + conditional;
      // A run of definitions holds together even where one of its lines, such as `\clearpage`,
      // would end a block.
      if (
        !dynamicSyntax &&
        depth === 0 &&
        body.slice(cursor, cursor + 256).search(BODY_STATEMENT_LINE) === 0
      ) {
        const run = latexBodyStatementRun(maskLatexSource(body.slice(cursor, cursor + 65_536)));
        if (run) relativeEnd = Math.max(relativeEnd, cursor + run.end);
      }
      let rawEnd = Math.max(cursor + 1, relativeEnd);
      let raw = body.slice(cursor, rawEnd).replace(/[\r\n]+$/u, "");
      const unbounded = unreadSyntax || (unread?.runsFrom ?? Infinity) < rawEnd;
      if (unbounded) dynamicSyntax = true;
      const from = bodyFrom + cursor;
      let to = from + raw.length;
      // A paragraph terminator after content does not itself produce an empty
      // paragraph in TeX. Keep it in the source gap, while retaining isolated
      // empty paragraphs (including those inserted by Enter) as editable nodes.
      const previous = blocks.at(-1);
      if (
        /^\\par(?:\{\})?$/u.test(raw.trim()) &&
        previous &&
        !/^\\par(?:\{\})?$/u.test(previous.source.trim()) &&
        /^[\t ]*(?:\r?\n[\t ]*)?$/u.test(source.slice(previous.to, from))
      ) {
        cursor = rawEnd;
        continue;
      }
      const id = sourceId(blocks.length);
      // A switch heading a block that would make the rest of the document source-only, such as a
      // declaration running to the end, stays a protected piece; what follows opens on its own.
      const keepSwitch = (end: number) => {
        const piece = raw.slice(0, end);
        blocks.push({
          id,
          from,
          to: from + piece.length,
          node: withSourceId(latexBlockSwitchNode(piece), id),
          source: piece,
          editable: true,
        });
        cursor += end;
      };
      // A use of a body definition whose effect Visual cannot bound changes what follows it;
      // a definition that copies or mentions the name does not run it.
      const statements =
        raw.search(BODY_STATEMENT_LINE) === 0
          ? (latexBodyStatementRun(maskLatexSource(raw))?.end ?? 0)
          : 0;
      if (!dynamicSyntax && usesLeakyName(raw.slice(statements), blockSetup)) dynamicSyntax = true;
      // A leading declaration would hold the rest of the paper or a container, title and headings
      // too, as one group whose edits cannot be read back; it stays a piece before ordinary blocks.
      // A shape stays a group: drawn upright, the text around \emph would invert its emphasis.
      const leadingStyle =
        !dynamicSyntax && rawEnd >= body.length ? latexContentDeclarations(raw).style : {};
      const layoutEnd =
        Object.keys(leadingStyle).length > 0 && !("fontStyle" in leadingStyle)
          ? latexBlockSwitchEnd(raw)
          : null;
      if (
        layoutEnd !== null &&
        /\\(?:maketitle|part|chapter|section|subsection|subsubsection)(?![A-Za-z@])/u.test(
          withoutVisualComments(raw.slice(layoutEnd)),
        )
      ) {
        keepSwitch(layoutEnd);
        continue;
      }
      if (!dynamicSyntax && changesFollowingSyntax(raw)) {
        const leadingSwitch = latexDeclarationSwitchEnd(raw);
        if (leadingSwitch !== null && !changesFollowingSyntax(raw.slice(0, leadingSwitch))) {
          keepSwitch(leadingSwitch);
          continue;
        }
      }
      const redeclared = dynamicSyntax ? null : latexRedeclaredSwitchEnd(raw);
      if (redeclared !== null) {
        keepSwitch(redeclared);
        continue;
      }
      const followingSyntax = !dynamicSyntax && changesFollowingSyntax(raw);
      if (
        followingSyntax ||
        (!dynamicSyntax && depth === 0 && raw.search(BODY_STATEMENT_LINE) >= 0)
      ) {
        // Nested bodies keep today's rule: their container falls back whole.
        const definition =
          depth === 0
            ? bodyDefinitionSpan(
                raw,
                depth,
                blockSetup,
                names?.body === body ? { names, at: cursor } : null,
              )
            : null;
        if (definition?.from === 0) {
          const span = raw.slice(0, definition.to);
          blockSetup = definition.setup;
          blocks.push({
            id,
            from,
            to: from + span.length,
            source: span,
            editable: true,
            node: withSourceId(
              {
                type: "latexRichPreview",
                attrs: {
                  kind: "documentCommand",
                  environment: "definition",
                  raw: span,
                  body: "",
                  editable: true,
                },
              },
              id,
            ),
          });
          cursor += definition.to;
          continue;
        }
        if (definition) {
          // Lines before the definition form their own block; the definition comes next.
          raw = raw.slice(0, definition.from).replace(/\s+$/u, "");
          to = from + raw.length;
          rawEnd = cursor + raw.length;
        } else if (followingSyntax) dynamicSyntax = true;
      }
      // Code settings in the body count for this block's code up to its end.
      const atPlace = <T>(read: () => T) => withLatexLiteralPlace(source, to, read);
      let partialList: JSONContent | undefined;
      const keepList = (list: JSONContent) => {
        partialList = list;
      };
      let classified =
        dynamicSyntax || conditional !== null
          ? null
          : atPlace(() => classifyBlock(raw, depth, blockSetup, keepList));
      if (
        classified?.type === "latexDisplayMath" &&
        unsupportedMathOption(raw, blockSetup.math.macros)
      )
        classified = {
          ...classified,
          attrs: { ...classified.attrs, locked: true, lockedSource: raw },
        };
      if (classified?.type === "latexDisplayMath" && containsMathDrawing(raw, blockSetup))
        classified = { type: "paragraph", content: [sourcePieceNode(raw, "", "", [])] };
      // A use of a body definition stays only inside an exact source piece; a name the
      // document overrides only there or drawn by its own definition, never by a built-in reader.
      let opaqueUse =
        !dynamicSyntax &&
        usesOpaqueName(raw, blockSetup) &&
        !(classified?.type === "paragraph" && opaqueUsesInPieces(raw, classified, blockSetup));
      // No reader draws a name the document may define from its built-in meaning (Rule T).
      const place = names?.body === body ? cursor : null;
      if (!opaqueUse && classified && readsUnprovedName(raw, classified, place)) opaqueUse = true;
      if (opaqueUse) classified = null;
      const supportedColors = (node: JSONContent): boolean =>
        (node.marks ?? []).every(
          (mark) =>
            !["latexColor", "latexBackground"].includes(mark.type) ||
            (latexColorCss(String(mark.attrs?.color ?? ""), setup.colors) !== null &&
              (mark.attrs?.command !== "fcolorbox" ||
                latexColorCss(String(mark.attrs?.background ?? ""), setup.colors) !== null)),
        ) && (node.content ?? []).every(supportedColors);
      if (classified && !supportedColors(classified)) classified = null;
      const environment = /^\\begin\{([A-Za-z*]+)\}/u.exec(raw)?.[1];
      const canPreview =
        classified === null &&
        !dynamicSyntax &&
        !opaqueUse &&
        !(environment && setup.declarations.unsupported.has(environment));
      const candidate = canPreview
        ? atPlace(() => parseRichPreview(raw, source, blockSetup))
        : null;
      let preview = candidate?.attrs?.editable === true ? candidate : null;
      let container =
        classified === null &&
        candidate === null &&
        !dynamicSyntax &&
        !(environment && blockSetup.opaque?.commands?.has(environment))
          ? atPlace(() => parseEnvironmentContainer(raw, depth, blockSetup))
          : null;
      if ((preview ?? container) && readsUnprovedName(raw, preview ?? container, place)) {
        preview = container = null;
        opaqueUse = true;
      }
      // The visual reader can open a raw panel layout or parse a locked
      // caption as prose. Check its commands in the actual document scope,
      // including definitions in the body that the caption model skipped.
      const figure = environment === "figure" || environment === "figure*";
      const rawFigure = figure && canPreview && !opaqueUse && !preview && !container;
      // An unread file can change the numbering. Keep literal item spans
      // separate from the proof of their markers. A syntax change that reaches
      // it or a redefinition of the list itself still closes the whole list.
      const listEnvironment = environment === "itemize" || environment === "enumerate";
      const containsList = listEnvironment || /\\begin\{(?:itemize|enumerate)\}/u.test(raw);
      const protectList =
        containsList &&
        (otherPreamble ||
          unread?.syntax.some(([start, end]) => start < rawEnd && cursor < end) ||
          unprovedListSyntax(raw, place));
      if (
        dynamicSyntax &&
        !protectList &&
        conditional === null &&
        listEnvironment &&
        !usesOpaqueName(raw, blockSetup) &&
        !usesLeakyName(raw, blockSetup)
      ) {
        const list = atPlace(() => parseList(raw, depth, blockSetup, undefined, keepList));
        if (list) partialList = list;
      }
      if (
        partialList &&
        (protectList ||
          opaqueUse ||
          (environment && setup.declarations.unsupported.has(environment)) ||
          !supportedColors(partialList) ||
          readsUnprovedName(raw, partialList, place))
      )
        partialList = undefined;
      if (
        (rawFigure || (figure && preview?.attrs?.sourceMeta?.captionLocked)) &&
        readsUnprovedName(raw, { type: "latexRichPreview" }, place)
      ) {
        preview = null;
        opaqueUse = true;
      }
      // The grid's cell previews have their own math reader. A drawing macro
      // there can expand to an arbitrarily wide formula. Keep the grid, wrappers
      // and layout commands together in a single, explicitly editable source atom.
      if (
        (classified ?? preview)?.attrs?.kind === "table" &&
        containsMathDrawing(raw, blockSetup)
      ) {
        classified = {
          type: "paragraph",
          content: [sourcePieceNode(raw, "", "drawing-table", [])],
        };
      }
      // A bare switch in front of content that would otherwise open as source stays a small
      // protected piece; what follows it is projected on its own.
      const switchEnd =
        classified === null && preview === null && container === null && !dynamicSyntax
          ? latexBlockSwitchEnd(raw)
          : null;
      if (switchEnd !== null) {
        keepSwitch(switchEnd);
        continue;
      }
      const node = withSourceId(
        classified ??
          preview ??
          container ?? {
            type: "latexRawBlock",
            attrs: {
              raw,
              label: "Raw LaTeX",
              ...(rawFigure && !opaqueUse ? { sourceFigure: true } : {}),
              ...(partialList ? { sourceMeta: { partialList } } : {}),
              reason:
                dynamicSyntax || opaqueUse
                  ? "Visual cannot evaluate commands that change TeX syntax or definitions."
                  : environment && setup.declarations.unsupported.has(environment)
                    ? `The definition of ${environment} needs TeX evaluation.`
                    : environment
                      ? `Visual does not yet support this ${environment} structure or its nested commands.`
                      : "This block contains commands or options that Visual cannot safely render. Open Source or PDF to view it.",
            },
          },
        id,
      );
      blocks.push({
        id,
        from,
        to,
        node,
        source: raw,
        ...(protectList
          ? { listAccess: "source" }
          : containsList && unbounded
            ? { listAccess: "items" }
            : {}),
        editable: classified !== null || preview?.attrs?.editable === true || container !== null,
      });
      cursor = rawEnd;
    }
    let section = 0;
    let subsection = 0;
    let subsubsection = 0;
    let chapter = 0;
    let part = 0;
    let appendix = false;
    const chapters =
      /\\documentclass(?:\[[^\]]*\])?\{(?:book|report|memoir|scrbook|scrreprt)\}/u.test(source);
    // A counter changed in source Visual does not read makes every later number unknown. A
    // list's own counters only number its items.
    let countersKnown = true;
    const numberedContents = blocks.flatMap((block) => {
      if (
        (!isLatexBodyDefinition(block.node) &&
          /\\(?:setcounter|addtocounter|stepcounter|refstepcounter)(?![A-Za-z@])(?!\s*\{\s*(?:enumi{1,3}|enumiv|question|partno|subpart|subsubpart|choice|page)\s*\})/u.test(
            withoutVisualComments(block.source),
          )) ||
        (isLatexBodyDefinition(block.node) && latexChangesNumbering(block.source))
      )
        countersKnown = false;
      if (
        block.node.type === "latexRichPreview" &&
        block.node.attrs?.kind === "documentCommand" &&
        block.node.attrs.environment === "appendix"
      ) {
        appendix = true;
        chapter = section = subsection = subsubsection = 0;
        return [];
      }
      if (block.node.type === "latexRichPreview" && block.node.attrs?.kind === "part") {
        if (block.node.attrs.unnumbered === true) return [];
        part += 1;
        return [
          {
            from: block.from,
            level: 0,
            number: countersKnown ? latexRomanNumber(part) : "",
            title: String(block.node.attrs.title ?? ""),
          },
        ];
      }
      if (block.node.type !== "heading" || block.node.attrs?.unnumbered === true) return [];
      const level = Number(block.node.attrs?.level ?? 1);
      // The standard classes omit run-in headings from the contents by default.
      if (level === 4 || level === 5) return [];
      if (level === 6) {
        chapter += 1;
        section = 0;
        subsection = 0;
        subsubsection = 0;
      } else if (level === 1) {
        section += 1;
        subsection = 0;
        subsubsection = 0;
      } else if (level === 2) {
        subsection += 1;
        subsubsection = 0;
      } else subsubsection += 1;
      const sectionNumber = latexCounterLabel(section, appendix && !chapters ? "Alph" : "arabic");
      const localNumber =
        level === 1
          ? sectionNumber
          : level === 2
            ? `${sectionNumber}.${subsection}`
            : `${sectionNumber}.${subsection}.${subsubsection}`;
      const chapterNumber = latexCounterLabel(chapter, appendix ? "Alph" : "arabic");
      const number =
        level === 6 ? chapterNumber : (chapters ? `${chapterNumber}.` : "") + localNumber;
      const title = (block.node.content ?? [])
        .map((child) =>
          child.type === "text"
            ? (child.text ?? "")
            : child.type === "latexInlineMath"
              ? String(child.attrs?.tex ?? "")
              : String(child.attrs?.argument ?? ""),
        )
        .join("");
      return [
        {
          from: block.from,
          level: level === 6 ? 0 : level,
          number: countersKnown ? number : "",
          title,
        },
      ];
    });
    const tocEntries = [...numberedContents, ...manualContents]
      .sort((left, right) => left.from - right.from)
      .map(({ from, level, number, title }) => ({
        level,
        number,
        title,
        targetSourceId: [...blocks].reverse().find((block) => block.from <= from)?.id ?? null,
      }));
    for (const [index, block] of blocks.entries()) {
      if (
        block.node.type !== "latexRichPreview" ||
        block.node.attrs?.kind !== "toc" ||
        block.node.attrs.environment !== "tableofcontents"
      )
        continue;
      blocks[index] = {
        ...block,
        node: { ...block.node, attrs: { ...block.node.attrs, tocEntries } },
      };
    }
    anchorTitleBlock(blocks, source, setup.math.packages.preamble, depth === frontmatterBodyDepth);
    if (depth === 0) resolveLetterValues(blocks, setup, source);
    if (blocks.length === 0) {
      const id = sourceId(0);
      blocks.push({
        id,
        from: bodyFrom + cursor,
        to: bodyFrom + cursor,
        source: "",
        editable: true,
        node: { type: "paragraph", attrs: { sourceId: id }, content: [] },
      });
    }
    const classColumns = latexClassColumns(source.slice(0, bodyFrom));
    if (
      depth === 0 &&
      boundary !== null &&
      (classColumns === 2 ||
        blocks.some((block) => /^\\(?:onecolumn|twocolumn)\b/u.test(block.source)))
    ) {
      let columns: number = classColumns;
      // The title block, and an environment that holds it (`frontmatter`), spans the columns.
      const header = (node: JSONContent): boolean =>
        node.attrs?.kind === "title" || (node.content ?? []).some(header);
      const composed: LatexVisualSourceBlock[] = [];
      let group: LatexVisualSourceBlock[] = [];
      const flush = () => {
        if (!group.length) return;
        // An oversized column wrapper would turn an entire paper into one
        // non-editable block. Keep its independently owned children in reading
        // order so they can paginate and unsupported material stays local.
        if (columns === 1 || group.at(-1)!.to - group[0]!.from > editableFragmentLimit)
          composed.push(...group);
        else {
          const from = group[0]!.from,
            to = group.at(-1)!.to;
          const raw = source.slice(from, to);
          const id = `latex-columns-${composed.length}`;
          composed.push({
            id,
            from,
            to,
            source: raw,
            editable: true,
            node: {
              type: "latexScientific",
              attrs: {
                sourceId: id,
                environment: "sourceColumns",
                raw,
                title: "",
                layout: { kind: "sourceColumns", columns },
              },
              content: group.map((block) => block.node),
            },
          });
        }
        group = [];
      };
      // A title block drawn at its first declaration spans both columns up to `\maketitle`.
      let titleArea = false;
      for (const block of blocks) {
        if (/^\\(?:onecolumn|twocolumn)\b/u.test(block.source)) {
          flush();
          composed.push(block);
          columns = block.source.startsWith("\\onecolumn") ? 1 : 2;
        } else if (
          block.node.attrs?.kind === "pagebreak" ||
          // \maketitle sets the title across both columns in twocolumn mode.
          (columns === 2 && header(block.node))
        ) {
          flush();
          composed.push(block);
          titleArea = block.node.attrs?.kind === "title" && !isLatexMaketitle(block.source);
        } else if (titleArea) {
          composed.push(block);
          titleArea = block.node.attrs?.environment !== "maketitle";
        } else group.push(block);
      }
      flush();
      blocks.splice(0, blocks.length, ...composed);
    }
    if (depth === 0 && setup.exam)
      blocks.splice(
        0,
        blocks.length,
        ...latexExamBodySettings(blocks, setup.exam, (from) =>
          documentOwn?.source === source ? ownTextAt(from) : ownText(setup, source),
        ),
      );
    return documentFromBlocks(source, setup, blocks);
  }
  return {
    projectLatexVisualDocument: compileScientex,
    parseList,
    projectLatexItemBody,
    parseHeading,
    bodyDefinitionSpan,
    classifyBlock,
  };
}

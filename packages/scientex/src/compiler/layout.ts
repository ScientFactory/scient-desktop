import { latexPageLayoutOpening } from "../latexPageLayouts";
import {
  type LatexVisualSetup,
  type LatexVisualDocument,
  protectedLatexSources,
  type CompileSource,
} from "./model";
import { matchingEnvironmentEnd } from "./syntax";
import { type JSONContent } from "../nodes";
import { latexClassPanel, latexMacroLayout } from "../latexMacroLayouts";
import { LATEX_CONTROL_WORD, readInline, metadataText, plainInlineText } from "./inline";
import { signaturePackages, layoutContext } from "./macros";
import {
  latexContentHeading,
  latexContentWrapper,
  latexContentFloat,
} from "../latexContentLayouts";
import {
  latexColorCss,
  latexColorBoxOpening,
  expandColorBoxLoop,
  latexColorBoxSplit,
} from "../latexColorBoxes";
import { latexFramedFigureOpening } from "../latexFramedFigure";
import { latexBasicBoxOpening } from "../latexBasicBoxes";
import { latexAlgorithmWordsDefined, parseLatexAlgorithm } from "../latexAlgorithm";
import { latexSourceCommands, latexSourceArgument } from "../latexSourceSyntax";
import { parseTablePreview, safeLatexLabel } from "./tables";
import { parseFigureLayout, parseFigurePreview } from "./figures";
import { documentOwnNames } from "./setup";
import {
  algorithmContent,
  environmentContainerLayout,
  scientificSourceRanges,
  lockUnsupportedMath,
} from "./structure";
import { minipageRowRanges } from "./boundaries";
import { latexEnvironmentContainer } from "../latexEnvironmentContainers";
import { SCIENTIFIC_ENVIRONMENTS } from "./rich";

/** The optional top-alignment spacer belongs to the minipage, outside its editable body. */
export function pageLayoutBody(source: string, setup: LatexVisualSetup) {
  const opening = latexPageLayoutOpening(source, setup.language);
  if (!opening) return null;
  const end = matchingEnvironmentEnd(source, 0);
  if (end !== source.length) return null;
  const to = end - `\\end{${opening.environment}}`.length;
  const zeroSpace =
    opening.layout.kind === "minipage"
      ? /^\s*\\vspace\{0pt\}\s*/u.exec(source.slice(opening.from, to))
      : null;
  const bodyFrom = opening.from + (zeroSpace?.[0].length ?? 0);
  return { ...opening, from: bodyFrom, to };
}

/** A layout keeps its own wrapper source and the projection of its inner blocks. */
function layoutBlock(
  raw: string,
  environment: string,
  layout: object,
  body: LatexVisualDocument,
): JSONContent {
  return {
    type: "latexScientific",
    attrs: { environment, title: "", raw, layout: { ...layout } },
    content: body.content.content ?? [{ type: "paragraph" }],
  };
}

export function readMacroLayout(source: string, setup: LatexVisualSetup) {
  const name = LATEX_CONTROL_WORD.exec(source)?.[1];
  if (!name) return null;
  if (name === "begin") {
    const env = /^\\begin\{([A-Za-z]+)\}/u.exec(source)?.[1];
    if (
      !env ||
      (!setup.declarations.unsupported.has(env) &&
        !(setup.contentCalls.size && (env === "tabular" || env === "tabularx")))
    )
      return null;
  } else if ((setup.contentCalls.get(name) ?? 0) < 2) {
    const panel = latexClassPanel(source, signaturePackages(setup));
    if (!panel || panel.end !== source.length) return null;
    const ctx = layoutContext(setup);
    return [name, panel.name].some((key) => ctx.uncertain(key) || ctx.definitions.has(key))
      ? null
      : panel.template;
  }
  return latexMacroLayout(source, layoutContext(setup));
}

/** The depth of the `frontmatter` environment's body being read or written, or -1. */
export let frontmatterBodyDepth = -1;

/** Runs `read` with the body at `depth` read as Elsevier's `frontmatter`, or as no such body. */
export function withFrontmatterBody<T>(frontmatter: boolean, depth: number, read: () => T): T {
  const outer = frontmatterBodyDepth;
  frontmatterBodyDepth = frontmatter ? depth : -1;
  try {
    return read();
  } finally {
    frontmatterBodyDepth = outer;
  }
}

export function createLayoutReader(compileScientex: CompileSource) {
  function parsePageLayoutStructure(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
  ): JSONContent | null {
    if (depth >= 32) return null;
    const projectBody = ({ from, to }: { from: number; to: number }) =>
      compileScientex(source.slice(from, to), depth + 1, setup);
    const plainSource = source.replace(/^\\noindent\b\s*/u, "");
    const heading = latexContentHeading(source, setup.contentHeadings);
    const wrapper = heading ? null : latexContentWrapper(source);
    const owned = heading ?? (wrapper && readInline(plainSource) === null ? wrapper : null);
    if (owned) {
      if ("color" in owned.layout && !latexColorCss(String(owned.layout.color), setup.colors))
        return null;
      return layoutBlock(source, owned.layout.kind, owned.layout, projectBody(owned));
    }
    const template = readMacroLayout(source, setup);
    if (template) {
      const content = template.fields.map(({ range, style }, index) =>
        layoutBlock(
          source.slice(range.open, range.end),
          "macroField",
          { kind: "macroField", index, ...style },
          projectBody(range),
        ),
      );
      return {
        type: "latexScientific",
        attrs: {
          environment: "macroLayout",
          title: "",
          raw: source,
          layout: { ...template.layout },
        },
        content,
      };
    }
    const figure = latexFramedFigureOpening(source);
    if (figure) {
      const body = projectBody(figure);
      const caption = figure.caption ? metadataText(figure.caption.value) : "";
      if (body.rawBlocks || caption === null) return null;
      return {
        type: "latexScientific",
        attrs: {
          environment: figure.environment,
          raw: source,
          title: "",
          caption,
          label: figure.label?.value ?? "",
          layout: { kind: "framedFigure", captioned: !!figure.caption },
        },
        content: body.content.content ?? [{ type: "paragraph" }],
      };
    }
    const float = latexContentFloat(source);
    if (
      float &&
      !(
        float.layout.floatType === "table"
          ? parseTablePreview(source, setup)
          : (parseFigureLayout(source, setup) ?? parseFigurePreview(source, setup))
      )?.attrs?.editable
    ) {
      const caption = float.caption ? metadataText(float.caption.value) : "";
      if (caption === null || (float.label && !safeLatexLabel(float.label.value))) return null;
      const body = projectBody(float);
      return {
        type: "latexScientific",
        attrs: {
          environment: float.environment,
          title: "",
          raw: source,
          caption,
          label: float.label?.value ?? "",
          layout: float.layout,
        },
        content: body.content.content ?? [{ type: "paragraph" }],
      };
    }
    const basicBox = latexBasicBoxOpening(source);
    if (basicBox) {
      if (
        ![basicBox.layout.color, basicBox.layout.background]
          .filter(Boolean)
          .every((color) => latexColorCss(color, setup.colors))
      )
        return null;
      return layoutBlock(source, basicBox.layout.command, basicBox.layout, projectBody(basicBox));
    }
    const algorithm = latexAlgorithmWordsDefined(documentOwnNames(source, setup), setup.algorithm2e)
      ? null
      : parseLatexAlgorithm(source, setup.algorithm2e);
    // TikZ marks and overlays depend on the complete algorithm's TeX layout.
    if (
      !algorithm &&
      /^\\begin\{algorithm\}(?:\[[htbpH!]+\])?/u.test(source) &&
      source.endsWith("\\end{algorithm}") &&
      source.includes("\\begin{tikzpicture}") &&
      matchingEnvironmentEnd(source, 0) === source.length
    ) {
      const commands = latexSourceCommands(source);
      const caption = commands.find((command) => command.name === "caption");
      const label = commands.find((command) => command.name === "label");
      return {
        type: "latexRichPreview",
        attrs: {
          kind: "compiledAlgorithm",
          environment: "algorithm",
          raw: source,
          editable: false,
          items: [],
          sourceMeta: {
            captioned: caption !== undefined,
            label: label ? (latexSourceArgument(source, label.to)?.value ?? "") : "",
          },
        },
      };
    }
    if (algorithm) {
      const content = algorithmContent(algorithm, source);
      const title = algorithm.caption ? metadataText(algorithm.caption.value) : "";
      if (!content || title === null) return null;
      return {
        type: "latexScientific",
        attrs: {
          environment: algorithm.layout.floating === false ? "algorithmic" : "algorithm",
          title,
          raw: source,
          layout: algorithm.layout,
        },
        content,
      };
    }
    const box = latexColorBoxOpening(source);
    if (box) {
      const title = plainInlineText(box.title, true);
      if (title === null) return null;
      if (
        ![
          box.layout.colback,
          box.layout.colframe,
          box.layout.coltitle,
          box.layout.colbacklower,
          box.layout.borderColor,
        ]
          .filter(Boolean)
          .every((color) => latexColorCss(color, setup.colors))
      )
        return null;
      const expanded = expandColorBoxLoop(source.slice(box.from, box.to));
      if (!expanded) return null;
      const split = latexColorBoxSplit(expanded.source);
      const parts = split
        ? [expanded.source.slice(0, split.from), expanded.source.slice(split.to)]
        : [expanded.source];
      const bodies = parts.map((part) => compileScientex(part, depth + 1, setup));
      if (bodies.some((body) => body.rawBlocks > 0)) return null;
      const content = split
        ? bodies.map((body, index) =>
            layoutBlock(
              parts[index]!,
              index ? "tcblower" : "tcbupper",
              {
                kind: "boxRegion",
                background: index
                  ? box.layout.colbacklower || box.layout.colback
                  : box.layout.colback,
              },
              body,
            ),
          )
        : (bodies[0]!.content.content ?? [{ type: "paragraph" }]);
      return {
        type: "latexScientific",
        attrs: {
          environment: "tcolorbox",
          title,
          titleSource: box.title,
          raw: source,
          layout: box.layout,
        },
        content,
      };
    }
    const row = minipageRowRanges(source);
    if (row && row.at(-1)!.to === source.length) {
      const content = row.map((range) => {
        const node = parsePageLayoutStructure(source.slice(range.from, range.to), depth + 1, setup);
        return node ? { ...node, attrs: { ...node.attrs, layoutGap: range.gap } } : null;
      });
      if (content.some((node) => node === null)) return null;
      return {
        type: "latexScientific",
        attrs: { environment: "minipagerow", title: "", raw: source, layout: { kind: "row" } },
        content: content as JSONContent[],
      };
    }
    const opening = pageLayoutBody(source, setup);
    if (!opening) return null;
    const body = projectBody(opening);
    // Minipage footnotes have independent numbering and placement, not page footnotes.
    const containsFootnote = (node: JSONContent): boolean =>
      (node.type === "latexInlineCommand" && node.attrs?.name === "footnote") ||
      (node.content?.some(containsFootnote) ?? false);
    if (opening.layout.kind === "minipage" && containsFootnote(body.content)) return null;
    return layoutBlock(source, opening.environment, opening.layout, body);
  }

  /** An environment with no rule of its own: protected wrapper lines around ordinary blocks. */
  function parseEnvironmentContainer(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
  ): JSONContent | null {
    if (depth >= 32) return null;
    const range = latexEnvironmentContainer(
      source,
      setup.environmentDefinitions,
      setup.exam,
      signaturePackages(setup),
    );
    if (
      !range ||
      SCIENTIFIC_ENVIRONMENTS.has(range.environment) ||
      setup.declarations.environments.has(range.environment)
    )
      return null;
    const body = withFrontmatterBody(range.environment === "frontmatter", depth + 1, () =>
      compileScientex(source.slice(range.from, range.to), depth + 1, setup),
    );
    // A body that opens only as source gains nothing from a container around it.
    if (!body.blocks.some((block) => block.editable)) return null;
    return layoutBlock(
      source,
      range.environment,
      environmentContainerLayout(source, range, setup),
      body,
    );
  }

  function parseScientificStructure(
    source: string,
    depth: number,
    setup: LatexVisualSetup,
  ): JSONContent | null {
    if (depth >= 32) return null;
    const ranges = scientificSourceRanges(source, setup);
    if (!ranges) return null;
    const body = compileScientex(source.slice(ranges.from, ranges.to), depth + 1, setup);
    // A self-contained, protected subenvironment need not lock its siblings.
    // Unbound fragments still make the statement ambiguous. The nested edit
    // checks the sequence of protected sources before accepting a patch.
    if (
      body.rawBlocks > 0 &&
      (!body.blocks.some((block) => block.editable) ||
        protectedLatexSources(body.content.content ?? []).some(
          (raw) =>
            !/^\\begin\{(tikzpicture|verbatim\*?|lstlisting|minted)\}[\s\S]*\\end\{\1\}$/u.test(
              raw,
            ),
        ))
    )
      return null;
    return {
      type: "latexScientific",
      attrs: {
        environment: ranges.environment,
        title: ranges.title?.display ?? "",
        titleSource: ranges.titleRange?.source ?? null,
        raw: source,
      },
      content: lockUnsupportedMath(body.content.content ?? [{ type: "paragraph" }], setup, body),
    };
  }
  return { parsePageLayoutStructure, parseEnvironmentContainer, parseScientificStructure };
}

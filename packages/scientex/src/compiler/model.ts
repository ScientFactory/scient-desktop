import { type JSONContent } from "../nodes";
import { type DocumentLoopExpansion } from "../latexDocumentLoops";
import { latexContentCallCounts, latexContentHeadingMacros } from "../latexContentLayouts";
import { latexDocumentLanguage } from "../latexLanguage";
import { latexDocumentMathSetup, type LatexBodyDefinition } from "../latexDocumentMacros";
import { latexEnvironmentDeclarations } from "../latexEnvironmentDeclarations";
import { latexTableColumnTypes } from "../latexTableAuthoring";
import { latexAlgorithm2eOptions } from "../latexAlgorithm";
import { latexEnvironmentContainerDefinitions } from "../latexEnvironmentContainers";
import { latexBeamerSetup } from "../latexBeamer";
import { latexExamSetup } from "../latexExamLists";
import { type LatexLetterValues } from "../latexLetterValues";

/** Maximum source size for a projected prose block, including existing markup. */
export const projectionLimit = 24_000;

/** Tables, figures and lists project independent cells or entries within a block. */
export const structuredBlockLimit = 100_000;

/** Limit for fresh fragments and the growth of an existing block in one edit. */
export const editableFragmentLimit = 16_000;

/** A source-owned block. The node payload is also the wire format used by Visual. */
export interface ScientexBlock {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly node: JSONContent;
  readonly source: string;
  readonly editable: boolean;
  /** Applies also to lists inside a quote, statement, slide or other container.
   * "items" proves literal item bodies only. "source" cannot prove their boundaries. */
  readonly listAccess?: "items" | "source";
  /**
   * The node parsed from `source`, when `node` is the live editor's node
   * kept after an edit. The live node keeps its identity and selection; its
   * source ranges still describe the source before that edit.
   */
  readonly sourceNode?: JSONContent;
}

/** Private compiler output, structured-cloneable across the Visual worker boundary. */
export interface ScientexDocument {
  readonly source: string;
  readonly content: JSONContent;
  readonly blocks: readonly ScientexBlock[];
  readonly supportedBlocks: number;
  readonly rawBlocks: number;
  readonly setup?: LatexVisualSetup;
  readonly generated?: {
    readonly expansion: DocumentLoopExpansion;
    readonly virtual: ScientexDocument;
  };
}

// Existing consumers use these names for the same immutable reading.
export type LatexVisualSourceBlock = ScientexBlock;
export type LatexVisualDocument = ScientexDocument;

export function protectedLatexSources(nodes: readonly JSONContent[]): string[] {
  return nodes.flatMap((node) =>
    node.type === "latexRawBlock"
      ? [String(node.attrs?.raw ?? "")]
      : protectedLatexSources(node.content ?? []),
  );
}

export interface LatexVisualSetup {
  /** Standalone chapter. Its declaration scan covers the body, including later blocks. */
  readonly standaloneFragment?: boolean;
  readonly contentCalls: ReturnType<typeof latexContentCallCounts>;
  readonly contentHeadings: ReturnType<typeof latexContentHeadingMacros>;
  readonly language: ReturnType<typeof latexDocumentLanguage>;
  readonly colors: Record<string, string>;
  readonly math: ReturnType<typeof latexDocumentMathSetup>;
  readonly declarations: ReturnType<typeof latexEnvironmentDeclarations>;
  readonly tableColumnTypes: ReturnType<typeof latexTableColumnTypes>;
  readonly algorithm2e: ReturnType<typeof latexAlgorithm2eOptions>;
  readonly environmentDefinitions: ReturnType<typeof latexEnvironmentContainerDefinitions>;
  readonly beamer: ReturnType<typeof latexBeamerSetup>;
  readonly letter: LatexLetterSetup | null;
  readonly exam: ReturnType<typeof latexExamSetup>;
  /** Names defined in the body that Visual never expands; set only while projecting. */
  readonly opaque?: LatexOpaqueNames;
}

interface LatexOpaqueNames {
  /** A body definition, or null for one with no known grammar or a preamble macro whose expansion mentions one. */
  readonly commands: ReadonlyMap<string, LatexBodyDefinition | null>;
  /** Names whose calls may change what follows them. */
  readonly leaky?: ReadonlySet<string>;
  /** Opaque zero-argument bodies to check for scoped font changes at a metadata call. */
  readonly styled?: ReadonlyMap<string, string>;
}

/** What the letter class prints around each letter, from the preamble. Display only. */
export type LatexLetterSetup = LatexLetterValues;

export function sourceId(index: number): string {
  return `latex-block-${index}`;
}

export function withSourceId(node: JSONContent, id: string): JSONContent {
  return { ...node, attrs: { ...node.attrs, sourceId: id } };
}

export function documentFromBlocks(
  source: string,
  setup: LatexVisualSetup,
  blocks: ScientexBlock[],
): ScientexDocument {
  let supportedBlocks = 0;
  const content = blocks.map((block) => {
    if (block.editable) supportedBlocks++;
    return block.node;
  });
  return {
    source,
    setup,
    content: { type: "doc", content },
    blocks,
    supportedBlocks,
    rawBlocks: protectedLatexSources(content).length,
  };
}

export type CompileSource = (
  source: string,
  depth?: number,
  root?: string | LatexVisualSetup,
) => LatexVisualDocument;

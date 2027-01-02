import type { FieldRange } from "./compiler/fields";
import type { LatexFigurePanel } from "./compiler/figures";
import type { LatexListItemSource } from "./compiler/lists";
import type { BibliographyEntry } from "./compiler/rich";
import type { LatexTableCellLayout } from "./compiler/tables";
import type { ListingPresentation } from "./objects";
import type { parseLatexAlgorithm } from "./latexAlgorithm";

type TableAttributes = { rowIds?: readonly string[]; [key: string]: unknown };
type SourceMetadata = {
  partialList?: JSONContent;
  imageAlias?: import("./compiler/figures").ImageAlias;
  captionLocked?: boolean;
  insertAt?: number;
  bodyFrom?: number;
  outerInsertAt?: number | null;
  [key: string]: unknown;
  raw?: string;
  from?: number;
  source?: string;
  items?: readonly LatexListItemSource[];
  panels?: readonly LatexFigurePanel[];
  listingPresentation?: ListingPresentation | null;
  header?: string;
  entries?: readonly BibliographyEntry[];
  captionRange?: FieldRange | null;
  pathRange?: FieldRange | null;
  labelRange?: FieldRange | null;
  bodyRange?: FieldRange | null;
  titleRange?: FieldRange | null;
  labelCommandRange?: {
    from: number;
    to: number;
    argumentFrom: number;
    argumentTo: number;
    original: string;
  } | null;
  openingTo?: number;
  endingFrom?: number;
  tableLayout?: readonly (readonly (LatexTableCellLayout | null)[])[] | null;
  columnKinds?: readonly string[] | null;
  lockedCells?: readonly (readonly unknown[])[] | null;
  originalCells?: readonly (readonly ({
    raw: string;
    /** Body position of a cell that cannot be serialized as one inline field. */
    bodyOffset?: number;
    display: string;
    from: number;
    to: number;
  } | null)[])[];
  originalAttributes?: TableAttributes;
  longtable?: {
    virtualRaw: string;
    expansions: Parameters<typeof import("./latexLongTable").physicalLongTablePatches>[2];
    [key: string]: unknown;
    originalAttributes?: TableAttributes;
  };
};
type NodeAttributes = {
  [key: string]: unknown;
  environment?: string | null;
  rows?: string[][] | null;
  items?: { body: string; path?: string; caption?: string; label: string }[] | null;
  tex?: string;
  rowIds?: readonly string[];
  columnIds?: readonly string[];
  latexCommand?: string | undefined;
  latexListOptions?: string | null;
  latexExamList?: { kind?: string };
  latexExamItem?: { opening?: string };
  columnAlignments?: readonly ("left" | "center" | "right")[];
  layout?: {
    [key: string]: unknown;
    kind?: string;
    interval?: number;
    packageOptions?: Parameters<typeof parseLatexAlgorithm>[1];
  };
  sourceMeta?: SourceMetadata | null | undefined;
};

// Serializable projection shared by compiler passes, independent of editor instances.
export type JSONContent = {
  type?: string;
  attrs?: NodeAttributes | undefined;
  content?: JSONContent[];
  marks?: { type: string; attrs?: Record<string, unknown>; [key: string]: unknown }[];
  text?: string;
  [key: string]: unknown;
};

// Ink addresses are local display positions. Adjacent fields have a one-unit gap.
/** Visible fragments only. The compiler retains the Library targets. */
export interface InkCitation {
  readonly local?: readonly ({ block: number; key: string } | undefined)[];
  readonly prefix: string;
  readonly labels: readonly string[];
  readonly suffix: string;
}

export interface InkReferenceEntry {
  readonly authorYear?: { author: string; year: string };
  readonly key: string;
  readonly label: string;
  readonly body: string;
  readonly emphasis?: string;
  readonly tail?: string;
}

export interface InkCodeStyle {
  color: string;
  bold: boolean | null;
  italic: boolean | null;
}
export interface InkCodeTheme {
  language: string;
  basic: InkCodeStyle;
  keyword: InkCodeStyle;
  string: InkCodeStyle;
  comment: InkCodeStyle;
  number: InkCodeStyle;
}

export type InkStyle = "bold" | "italic" | "underline" | "code" | "strike";

/** A math alphabet that restyles only the letters, Greek and digits it has. */
export type MathAlphabet =
  | "bb"
  | "bbit"
  | "up"
  | "it"
  | "bf"
  | "bfup"
  | "bfit"
  | "sf"
  | "sfit"
  | "bfsf"
  | "bfsfit"
  | "tt"
  | "bfscr"
  | "bfcal"
  | "bffrak";

export type InkRowPresentation =
  | "math"
  | "display"
  | "bold"
  | "italic"
  | "underline"
  | "code"
  | "strike"
  | "superscript"
  | "subscript"
  | "sans"
  | "serif"
  | "note"
  | "proofTitle"
  | "procedureName"
  | "vector"
  | "alphabet"
  | "blackboard"
  | "calligraphic"
  | "fraktur"
  | "script"
  | "boxed"
  | "cancel"
  | "accent"
  | "overset"
  | "underset"
  | "overline"
  | "underbrace"
  | "overbrace"
  | "link"
  | "footnote"
  | "heading"
  | "paragraph"
  | "list"
  | "orderedList";

/** A distance in the formula. Points are TeX points. */
export interface InkLength {
  readonly width: number;
  readonly unit: "em" | "ex" | "pt";
  /** `em` and `ex` of the text font, which scripts do not shrink. */
  readonly text?: true;
}

export type InkEmbeddedBlock = Omit<InkBlock, "fields" | "display" | "pageBreak">;

export type InkNode =
  | {
      kind: "run";
      /** Only a direct URL can accept TeX punctuation verbatim. */
      address?: "literal" | "argument";
      upright?: boolean;
      /** A caret stop just past a closing brace, with no printable width. */
      exit?: boolean;
      /** An insertion point in the cell row, outside a nested structure. */
      cellBoundary?: true;
      delimiterSize?: number;
      style?: InkStyle;
      text: string;
      from: number;
      to: number;
      math: boolean;
    }
  | {
      kind: "symbol";
      /** A generated operator immediately preceding an editable argument. */
      operatorPrefix?: true;
      uprightOperator?: true;
      prose?: boolean;
      reference?: boolean;
      destination?: number;
      equationTarget?: string;
      citation?: InkCitation;
      chip?: boolean;
      footnote?: boolean;
      /** Fixed delimiter height in em. Automatic pairs are sized by their row. */
      delimiterSize?: number;
      space?: InkLength;
      text: string;
      from: number;
      to: number;
    }
  | {
      kind: "row";
      presentation?: InkRowPresentation;
      /** The alphabet of an `alphabet` presentation. */
      alphabet?: MathAlphabet;
      /** Delimiters paired by the author for automatic sizing. */
      stretchFences?: true;
      mathStyle?: "display" | "text" | "script" | "scriptscript";
      /** Length of a shortened underline, relative to its contents. */
      ruleWidth?: "short" | "wide";
      equationNumber?: string;
      /** The tag of each row, when the display prints them one by one. */
      equationRows?: readonly string[];
      mathGroup?: "roman" | "sans" | "mono" | "italic" | "bold" | "argument";
      /** A box moved up from the baseline, or down when negative. */
      raise?: InkLength;
      /** A box without a width of its own, which prints over what is on this side of it. */
      lap?: "left" | "right" | "center";
      /** The class of the one atom that TeX makes of these contents. It decides their spacing. */
      mathClass?:
        | "ordinary"
        | "operator"
        | "binary"
        | "relation"
        | "opening"
        | "closing"
        | "punctuation"
        | "inner";
      /** A whole formula inside text. Its first and last operators have no outer space. */
      formula?: true;
      color?: string;
      scale?: number;
      level?: number;
      accent?: string;
      /** The accent goes below the contents. */
      under?: true;
      annotation?: InkNode;
      items: InkNode[];
    }
  | {
      kind: "grid";
      env:
        | "round"
        | "square"
        | "brace"
        | "bar"
        | "doubleBar"
        | "aligned"
        | "array"
        | "plain"
        | "table"
        | "cases";
      gaps?: number[];
      rows: InkNode[][];
    }
  | {
      kind: "frac";
      top: InkNode;
      bottom: InkNode;
      binom?: boolean;
      compact?: boolean;
      displayStyle?: boolean;
    }
  | { kind: "root"; body: InkNode; index?: InkNode }
  | {
      kind: "script";
      base: InkNode;
      sup?: InkNode;
      sub?: InkNode;
      /** "before" puts the pair to the left of the base. A stretchable relation
       * keeps its labels above and below even inline. */
      placement?: "stacked" | "stretch" | "side" | "before" | "auto";
    }
  | { kind: "block"; block: InkEmbeddedBlock };

export type InkAction =
  | "split"
  | "joinPrevious"
  | "joinNext"
  | "fraction"
  | "root"
  | "addRow"
  | "insertRowAbove"
  | "addColumn"
  | "insertColumnLeft"
  | "deleteRow"
  | "deleteColumn"
  | "deleteTable"
  | "bold"
  | "italic"
  | "underline"
  | "code"
  | "strike"
  | "clearFormatting"
  | "paragraph"
  | `heading${0 | 1 | 2 | 3 | 4 | 5}${"" | "Unnumbered"}`
  | "toggleHeadingNumbered"
  | "quote"
  | "quotation"
  | "verse"
  | "flushleft"
  | "flushright"
  | "center"
  | "bulletList"
  | "orderedList"
  | "inlineMath"
  | "displayMath"
  | "aligned"
  | "cases"
  | "pageBreak"
  | "part"
  | "contents"
  | "alignLeft"
  | "alignCenter"
  | "alignRight"
  | "power"
  | "subscript"
  | "mergeRight"
  | "unmerge";

export type InkCommand =
  | { readonly kind: "insertTable"; readonly rows: number; readonly columns: number }
  | {
      readonly kind: "insertMatrix";
      readonly environment: "pmatrix" | "bmatrix" | "Bmatrix" | "vmatrix" | "Vmatrix" | "matrix";
      readonly rows: number;
      readonly columns: number;
      readonly display: boolean;
    }
  | {
      readonly kind: "insertBrackets";
      readonly left: string;
      readonly right: string;
      readonly size: string;
    }
  | {
      readonly kind: "insertStatement";
      readonly environment: string;
    }
  | {
      readonly kind: "insertBlock";
      readonly block:
        | "code"
        | "verbatim"
        | "abstract"
        | "theorem"
        | "lemma"
        | "proposition"
        | "corollary"
        | "claim"
        | "definition"
        | "example"
        | "remark"
        | "proof"
        | "quote"
        | "quotation"
        | "verse"
        | "flushleft"
        | "flushright"
        | "pageBreak"
        | "part"
        | "contents";
    }
  | { readonly kind: "insertMath"; readonly notation: string; readonly display: boolean }
  | { readonly kind: "insertLink"; readonly url: string; readonly label: string }
  | { readonly kind: "insertFootnote"; readonly text: string }
  | {
      readonly kind: "insertReference";
      readonly command: "ref" | "eqref" | "pageref";
      readonly key: string;
    }
  | { readonly kind: "insertCitation"; readonly key: string }
  | {
      readonly kind: "insertFigure";
      readonly path: string;
      readonly caption: string;
      readonly width?: string;
    }
  | { readonly kind: "setFigureWidth"; readonly widthPercent: number }
  | {
      readonly kind: "setListingStyle";
      readonly framed?: boolean;
      readonly numbered?: boolean;
    }
  | { readonly kind: "deleteBlock" }
  | {
      readonly kind: "setFontSize";
      readonly scale:
        | "tiny"
        | "scriptsize"
        | "footnotesize"
        | "small"
        | "normalsize"
        | "large"
        | "Large"
        | "LARGE"
        | "huge"
        | "Huge";
    }
  | { readonly kind: "setFontFamily"; readonly family: "serif" | "sans" | "mono" }
  | {
      readonly kind: "insertBibliography";
      readonly mode: "bib" | "manual" | "biblatex";
      readonly style?: string;
      readonly fileKey?: string;
      readonly styled?: boolean;
    };

export interface InkCell {
  /** Read-only text of a quarter-turned label in a protected cell. */
  readonly verticalLabel?: { text: string; upward: boolean; dotColor?: string };
  readonly omitted?: boolean;
  readonly edges?: Readonly<Record<"top" | "bottom" | "left" | "right", boolean>>;
  readonly column: number;
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly alignment: "left" | "center" | "right";
  readonly locked: boolean;
}
export interface InkFigurePanel {
  readonly framedRules?: { width: number; height: number; ink: number };
  readonly id: string;
  readonly width?: string;
  readonly caption?: InkNode;
  readonly label?: string;
}
export interface InkDescriptionItem {
  readonly term: InkNode;
  readonly body: InkNode;
}
export interface InkExamItem {
  readonly marker?: string;
  readonly title?: InkNode;
  readonly points?: string;
  readonly correct?: boolean;
  readonly content: readonly InkNode[];
}
export interface InkAlgorithmLine {
  readonly indent: number;
  readonly number?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly body: InkNode;
  readonly comment?: InkNode;
  readonly blockComment?: boolean;
}
export interface InkColorBox {
  readonly title?: InkNode;
  readonly background: string;
  readonly lowerBackground?: string;
  readonly frameColor: string;
  readonly titleColor: string;
  readonly borderColor?: string;
  readonly borderWidth: string;
  readonly borderSide: "all" | "west";
  readonly borderStyle: "solid" | "dashed";
  readonly padding: string;
  readonly radius: string;
  readonly boldTitle?: boolean;
  readonly shadow?: boolean;
  readonly frameHidden?: boolean;
  readonly alignment?: "left" | "center" | "right";
  readonly upper: readonly InkNode[];
  readonly lower?: readonly InkNode[];
}
export interface InkSlideBlock {
  readonly variant: string;
  readonly title?: InkNode;
  readonly items: readonly InkNode[];
}
export interface InkSlide {
  readonly design?: {
    readonly style?: "split" | "minimal" | "faded";
    readonly serif?: boolean;
    readonly background?: string;
    readonly foreground?: string;
    readonly sections?: readonly string[];
    readonly footer?: readonly [string, string];
  };
  readonly number?: number;
  readonly aspect?: string;
  readonly align?: "t" | "c" | "b";
  readonly plain?: boolean;
  readonly poster?: boolean;
  readonly title?: InkNode;
  readonly subtitle?: InkNode;
  readonly items: readonly InkNode[];
}
export type InkTitlePart =
  | { kind: "text" | "literal"; text: string }
  | { kind: "math"; text: string; expression: string };

export interface InkBlock {
  /** Inspect this group through its originating invocation. */
  readonly generatedInvocation?: boolean;
  readonly listing?: {
    first?: number;
    step: number;
    tabSize: number;
    theme?: InkCodeTheme;
    scale?: number;
    framed: boolean;
    background?: string;
    border?: string;
  };
  readonly spacing?: number;
  readonly statement?: { label: string; italic: boolean; end: boolean; environment?: string };
  readonly title?: readonly string[];
  readonly slideTitleRoles?: readonly ("title" | "subtitle" | "author" | "institute" | "date")[];
  readonly slideTitleArtwork?: string;
  readonly slideScale?: number;
  /** Unresolved title tokens stay visible alongside text and inline math. */
  readonly titleParts?: readonly (readonly InkTitlePart[])[];
  /** Corresponding body declaration, when the line came from one. */
  readonly titleTargets?: readonly (number | undefined)[];
  readonly titleNoteCount?: number;
  readonly titleArtworks?: readonly {
    readonly id: string;
    readonly line: number;
    readonly offset: number;
    readonly gapInches: number;
  }[];
  readonly titleBand?: { readonly label: string; readonly authors: boolean };
  readonly noteStart?: number;
  readonly noIndent?: boolean;
  readonly heading?: {
    /** 0 for a chapter, 1 for a section, and so on. */
    level: number;
    number: string;
    numbered?: boolean;
    startsPage?: boolean;
    nextLevel?: number;
  };
  readonly list?: "ordered" | "bullet";
  readonly listMarkers?: {
    readonly labels: readonly string[];
    readonly style: "bold" | "italic" | "small-caps" | "normal";
  };
  readonly description?: {
    readonly items: readonly InkDescriptionItem[];
    readonly style?: "standard" | "nextline";
    readonly leftMargin?: string;
  };
  readonly examList?: {
    readonly style: string | null;
    readonly prefix: string;
    readonly suffix: string;
    readonly inline?: boolean;
    readonly symbol?: string;
    readonly answers?: boolean;
    readonly items: readonly InkExamItem[];
  };
  readonly algorithm?: {
    readonly heading?: string;
    readonly caption?: InkNode;
    readonly floating: boolean;
    /** Local type switch applies to the listing, independently of its caption. */
    readonly fontSize?: string;
    readonly fontScale?: number;
    readonly lines: readonly InkAlgorithmLine[];
  };
  readonly colorBox?: InkColorBox;
  readonly slide?: InkSlide;
  readonly slideBlock?: InkSlideBlock;
  readonly framedBox?: {
    readonly borderColor?: string;
    readonly background?: string;
    readonly caption?: InkNode;
    readonly items: readonly InkNode[];
  };
  readonly rich?: boolean;
  readonly placeholder?: string;
  readonly figure?: boolean;
  readonly figureWidth?: number;
  readonly figurePrefix?: string;
  readonly figureLayout?: {
    readonly panels: readonly InkFigurePanel[];
    readonly prefix?: string;
    readonly caption?: InkNode;
  };
  readonly equationNumber?: string;
  readonly equationRows?: readonly string[];
  readonly alignment?: "left" | "center" | "right";
  readonly callout?: {
    readonly kind: "quote" | "quotation" | "verse" | "callout" | "note";
    readonly color?: string;
    readonly sans?: boolean;
    readonly scale?: number;
  };
  readonly columns?: {
    readonly count: number;
    readonly widths?: readonly (string | undefined)[];
    readonly parts: readonly InkNode[];
  };
  readonly protectedBlock?: { readonly label: string; readonly formula?: string };
  readonly contents?: {
    readonly heading: string;
    readonly items: readonly {
      readonly level: number;
      readonly number: string;
      readonly label: string;
    }[];
  };
  readonly referenceList?: {
    readonly heading: string;
    readonly detail: string;
    readonly entries?: readonly InkReferenceEntry[];
  };
  readonly table?: {
    readonly cells: InkCell[][];
    /** Material before a row or after the final row, outside rectangular selections. */
    readonly annotations?: ReadonlyMap<number, readonly InkNode[]>;
    readonly unnumbered?: boolean;
    readonly presentation?: {
      readonly columnWidths: readonly (number | null)[];
      readonly naturalColumns?: readonly boolean[];
      readonly tabColSep: string;
      readonly arrayStretch: number;
      readonly extraRowHeight: string;
      readonly captionAfter: boolean;
      readonly trimLeft: boolean;
      readonly trimRight: boolean;
      readonly width?: string | undefined;
      readonly fontScale: number;
    };
    readonly caption?: InkNode;
    readonly prefix?: string;
    readonly header: boolean;
    readonly spacing?: readonly {
      readonly gap?: boolean;
      readonly partial?: readonly { first: number; last: number; left: boolean; right: boolean }[];
    }[];
    readonly rules?: readonly ("none" | "thin" | "thick")[];
    readonly borderless?: boolean;
  };
  readonly paragraph?: boolean;
  /** A prose paragraph with inline structure that requires semantic layout. */
  readonly richParagraph?: true;
  /** Blank line separating this prose from the next paragraph. */
  readonly paragraphBreak?: true;

  readonly tree: InkNode | null;
  readonly display: boolean;
  readonly pageBreak: boolean;
  readonly fields: readonly {
    from: number;
    text: string;
    math: boolean;
    address?: "literal" | "argument";
    cellBoundary?: true;
    part?: "numerator" | "denominator";
    cell?: { row: number; column: number };
    styles?: readonly InkStyle[];
  }[];
}
export interface InkPoint {
  readonly block: number;
  readonly field: number;
  readonly caret: number;
}
export interface InkSelection {
  /** Identical endpoints may select a literal, a nested expression or its whole block. */
  unit?: "field" | "block" | "grid" | number;
  matrix?: "cell" | "grid";
  from: InkPoint;
  to: InkPoint;
  /** Display offsets of fixed symbols selected beyond the editable endpoints. */
  printedFrom?: number;
  printedTo?: number;
  cells?: { top: number; bottom: number; left: number; right: number };
}
export interface InkClipboardPayload {
  /** Keep this exact payload for in-process paste. Its structure cannot be serialized. */
  readonly localOnly?: true;
  /** A complete structural selection, including a leading style command. */
  readonly block?: true;
  readonly tableMarkup?: string;
  readonly plain: string;
  readonly markup?: string;
  readonly html?: string;
}
export interface InkChoice {
  readonly label: string;
  readonly insert: string;
  readonly from: number;
  readonly to: number;
}

export interface InkPageLabel {
  text: string;
  sans: boolean;
  bold?: boolean;
  color?: string;
  scale: number;
}
export interface InkRunningPage {
  head: InkPageLabel[];
  foot: InkPageLabel[];
  headRule: number;
  footRule: number;
  headGap: number;
  footGap: number;
}
export interface InkDocument {
  runningPage?(page: number, firstBlock?: number): InkRunningPage;
  /** Paragraph dimensions in body em, resolved against the live block boundaries. */
  paragraphLayout?(index: number): { indent: number; gap: number; justify?: boolean } | undefined;
  readonly page?: { width: number; height: number; size: number };
  readonly length: number;
  readonly revision: number;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  /** Opaque equality key across fresh projections. May have duplicates. */
  blockIdentity?(index: number): string;
  block(index: number): InkBlock;
  /** A pending input is displayed at the caret until the compiler can commit it. */
  typeText?(
    revision: number,
    point: InkPoint,
    text: string,
    selectionEnd?: number,
  ): "inserted" | "converted" | "advance" | false;
  eraseSymbol?(revision: number, point: InkPoint, backward: boolean): boolean;
  typeMath?(
    revision: number,
    point: InkPoint,
    text: string,
  ): { preview: string; choices?: readonly InkChoice[] } | boolean;
  replace(revision: number, point: InkPoint, text: string, typingGroup?: object): boolean;
  /** One atomic change, with one update per field in document order. */
  replaceFields?(revision: number, updates: readonly { point: InkPoint; text: string }[]): boolean;
  selectionSteps?(point: InkPoint): readonly InkSelection[];
  selectionBounds?(from: InkPoint, to: InkPoint): InkSelection;
  selection?(
    version: number,
    from: InkPoint,
    to: InkPoint,
    unit?: InkSelection["unit"],
  ): string | null;
  replaceCells?(
    version: number,
    from: InkPoint,
    to: InkPoint,
    text: string,
    markup?: string,
  ): boolean;
  replaceSelection?(
    version: number,
    from: InkPoint,
    to: InkPoint,
    value: string,
    unit?: InkSelection["unit"],
    typingGroup?: object,
  ): boolean;
  /** Resolve an original private copy only for a direct same-origin transfer. */
  localClipboardSource?(payload: InkClipboardPayload): string | undefined;
  clipboard?(
    version: number,
    from: InkPoint,
    to: InkPoint,
    unit?: InkSelection["unit"],
  ): InkClipboardPayload | null;
  paste?(
    version: number,
    from: InkPoint,
    to: InkPoint,
    payload: InkClipboardPayload,
    unit?: InkSelection["unit"],
  ): boolean;
  actions?(point: InkPoint): readonly InkAction[];
  transform?(revision: number, point: InkPoint, end: number, action: InkAction): boolean;
  command?(revision: number, point: InkPoint, end: number, command: InkCommand): boolean;
  history(redo: boolean): boolean;
  subscribe(
    // With a length change the range is the splice and dirty contains
    // additional dependent rows in post-splice coordinates. With no length
    // change dirty contains all affected rows and overrides the range.
    listener: (
      point: InkPoint,
      changedAt?: number,
      changedCount?: number,
      dirty?: readonly number[],
    ) => void,
  ): () => void;
  reveal(block: number): void;
}

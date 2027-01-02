export type LatexWritingLanguage = "english" | "hebrew";
export const LATEX_PAPER_SIZES = {
  letter: { label: "Letter", width: 8.5, height: 11 },
  a4: { label: "A4", width: 210 / 25.4, height: 297 / 25.4 },
  a5: { label: "A5", width: 148 / 25.4, height: 210 / 25.4 },
  b5: { label: "B5", width: 176 / 25.4, height: 250 / 25.4 },
  legal: { label: "Legal", width: 8.5, height: 14 },
  executive: { label: "Executive", width: 7.25, height: 10.5 },
} as const;

export interface LatexVisualLayoutUpdate {
  readonly documentClass?: string;
  readonly paper: keyof typeof LATEX_PAPER_SIZES;
  readonly baseFontPt: 10 | 11 | 12;
  readonly margin: string;
  readonly orientation?: "portrait" | "landscape";
  readonly margins?: Partial<Record<"top" | "right" | "bottom" | "left", string>>;
  readonly paragraphStyle: "indented" | "spaced";
}

export interface DocumentLayoutSettings {
  columns?: 1 | 2;
  columnGap?: string;
  columnRule?: string;
  lineSpacing?: number;
  paragraphIndent?: string;
  paragraphGap?: string;
  alignment?: "justify" | "left";
  paperWidth?: string;
  paperHeight?: string;
  gutter?: string;
  mirroredMargins?: boolean;
  engine?: "pdflatex" | "xelatex" | "lualatex";
  /** "default", a generic family, or the name of a catalogue font (written for the document's engine). */
  fontFamily?: string;
  mainFont?: string;
  sansFont?: string;
  monoFont?: string;
  headerLeft?: string;
  headerCenter?: string;
  headerRight?: string;
  footerLeft?: string;
  footerCenter?: string;
  footerRight?: string;
  pageNumbering?: "arabic" | "roman" | "Roman" | "alph" | "Alph";
  headingSize?: number;
  headingBefore?: string;
  headingAfter?: string;
  numberingDepth?: number;
  titleSize?: number;
  firstPageStyle?: "default" | "same" | "plain" | "empty";
  evenHeaderLeft?: string;
  evenHeaderRight?: string;
  evenFooterLeft?: string;
  evenFooterRight?: string;
}

export type LatexDocumentSettingsUpdate = Partial<LatexVisualLayoutUpdate> &
  DocumentLayoutSettings & {
    readonly language?: LatexWritingLanguage;
  };

export const CM_PER_INCH = 2.54;
/** Margin presets: the same length on all four sides. */
export const MARGIN_PRESETS = { narrow: 1.5, normal: 2.5, wide: 3.5 } as const;
export type MarginPreset = keyof typeof MARGIN_PRESETS;
export type MarginChoice = MarginPreset | "default" | "custom";
export const SIDES = ["top", "bottom", "left", "right"] as const;
export interface SettingsView {
  profile: {
    documentClass: string;
    paper: keyof typeof LATEX_PAPER_SIZES;
    baseFontPt: 10 | 11 | 12;
  };
  language: { main: string; canConfigure: boolean };
  orientation: "portrait" | "landscape";
  paragraphs: "indented" | "spaced";
  margin: MarginChoice;
  margins: Record<(typeof SIDES)[number], string>;
  extended: Required<Omit<DocumentLayoutSettings, "engine" | "pageNumbering">> & {
    engine: string;
    pageNumbering: string;
    fontEngine: string;
  };
  protectedFields: ReadonlySet<string>;
  managedMainFont: boolean;
  fonts: readonly { name: string; requiresUnicode: boolean }[];
}

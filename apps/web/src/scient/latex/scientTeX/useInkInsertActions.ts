import { useGT, useMessages } from "gt-react";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { LatexInsertAction } from "../LatexInsertMenu";
import type { LatexVisualDocument } from "../latexVisualDocument";
import type { InkToolActions } from "./useInkFormatting";

interface InsertDialogs {
  setup: LatexVisualDocument["setup"];
  canInsertFigure: boolean;
  /** Results live in a project's Compute record; a document outside one has none to insert. */
  hasResults: boolean;
  readSelectedText: () => string;
  openFigure: () => void;
  openResult: () => void;
  openReference: (mode: "reference" | "citation") => void;
  openLink: (text: string) => void;
  openBibliography: () => void;
}

export function useInkInsertActions(
  { inkState, runAction, runInkCommand, hasAction }: InkToolActions,
  dialogs: InsertDialogs,
): LatexInsertAction[] {
  const gt = useGT();
  const messages = useMessages();
  const mathActive = inkState.math;
  const statements = [
    "theorem",
    "definition",
    "proof",
    "lemma",
    "claim",
    "proposition",
    "corollary",
    "example",
    "remark",
  ] as const;
  return [
    {
      id: "figure",
      label: gt`Figure`,
      description: gt`Choose an image from your project`,
      group: "Objects",
      disabled: !dialogs.canInsertFigure,
      disabledReason: dialogs.canInsertFigure
        ? undefined
        : gt`Choose a root document before inserting a figure.`,
      run: dialogs.openFigure,
    },
    ...(dialogs.hasResults
      ? [
          {
            id: "result",
            label: gt`Result`,
            description: gt`A value, table or figure from a script run`,
            group: "Objects",
            disabled: !dialogs.canInsertFigure,
            disabledReason: dialogs.canInsertFigure
              ? undefined
              : gt`Choose a root document before inserting a result.`,
            run: dialogs.openResult,
          },
        ]
      : []),
    ...statements.map((environment) => ({
      id: environment,
      label: environment[0]!.toUpperCase() + environment.slice(1),
      description: gt`Add an academic statement`,
      group: "Academic",
      run: () => {
        runInkCommand(
          { kind: "insertBlock", block: environment },
          gt`This block requires a declaration in the document preamble.`,
        );
      },
    })),
    ...Array.from(dialogs.setup?.declarations.environments.values() ?? [])
      .filter(
        ({ name, kind, within }) =>
          kind === "theorem" &&
          within !== "chapter" &&
          /^[A-Za-z][A-Za-z0-9*:-]*$/u.test(name) &&
          !statements.some((standard) => standard === name),
      )
      .map(({ name, title }) => ({
        id: "statement:" + name,
        label: title,
        description: gt`Add an academic statement`,
        group: "Academic",
        run: () => {
          runInkCommand({ kind: "insertStatement", environment: name });
        },
      })),
    {
      id: "reference",
      disabled: mathActive,
      label: gt`Cross-reference`,
      description: gt`Refer to a labelled heading, equation, figure, table, or theorem`,
      group: "References",
      run: () => {
        dialogs.openReference("reference");
      },
    },
    {
      id: "citation",
      disabled: mathActive,
      label: gt`Citation`,
      description: gt`Cite one or more bibliography sources`,
      group: "References",
      run: () => {
        dialogs.openReference("citation");
      },
    },
    {
      id: "link",
      disabled: mathActive,
      label: messages(WRITING_COMMAND_LABELS.link),
      description: gt`Link text to a web or email address`,
      group: "References",
      run: () => {
        dialogs.openLink(dialogs.readSelectedText());
      },
    },
    {
      id: "footnote",
      disabled: mathActive,
      label: gt`Footnote`,
      description: gt`Add a note to this text`,
      group: "References",
      run: () => {
        runInkCommand({
          kind: "insertFootnote",
          text: dialogs.readSelectedText(),
        });
      },
    },
    {
      id: "code",
      label: gt`Code block`,
      description: gt`Insert a text block`,
      group: "Text blocks",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "code" });
      },
    },
    {
      id: "verbatim",
      label: gt`Literal text`,
      description: gt`Insert a text block`,
      group: "Text blocks",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "verbatim" });
      },
    },
    {
      id: "bibliography",
      label: gt`Bibliography`,
      description: gt`Insert a reference list`,
      group: "References",
      run: dialogs.openBibliography,
    },
    {
      id: "abstract",
      label: gt`Abstract`,
      description: gt`Add a summary`,
      group: "Academic",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "abstract" });
      },
    },
    {
      id: "contents",
      label: gt`Table of contents`,
      description: gt`Use the document headings`,
      group: "References",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "contents" });
      },
    },
    {
      id: "verse",
      label: gt({ context: "A LaTeX block for poetry" })`Verse`,
      description: gt`Insert a text block`,
      group: "Text blocks",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "verse" });
      },
    },
    {
      id: "part",
      label: gt`Part`,
      description: gt`Insert a document part`,
      group: "Document",
      run: () => {
        runInkCommand({ kind: "insertBlock", block: "part" });
      },
    },
    {
      id: "pagebreak",
      label: gt`Page break`,
      description: gt`Start the next content on a new page`,
      group: "Layout",
      disabled: !hasAction("pageBreak"),
      run: () => void runAction("pageBreak"),
    },
  ];
}

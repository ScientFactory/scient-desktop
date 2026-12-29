import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  HighlightStyle,
  LanguageDescription,
  syntaxHighlighting,
  type LanguageSupport,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Transaction,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { highlightCode, tags } from "@lezer/highlight";
import pierreDark from "@pierre/theme/pierre-dark";
import pierreLight from "@pierre/theme/pierre-light";
import { sourceStringChange } from "@scientfactory/scient-document";

import { fieldText, mapFieldSelection } from "../prosemirror/nestedFieldSource";

const externalCodeAnnotation = Annotation.define<boolean>();

type PierreSemanticToken =
  | "class"
  | "comment"
  | "decorator"
  | "enumMember"
  | "function"
  | "keyword"
  | "namespace"
  | "number"
  | "parameter"
  | "property"
  | "regexp"
  | "string"
  | "type"
  | "variable"
  | "variable.constant"
  | "variable.defaultLibrary";

function semanticColor(
  theme: typeof pierreLight | typeof pierreDark,
  token: PierreSemanticToken,
): string {
  const color = theme.semanticTokenColors[token];
  return typeof color === "string" ? color : theme.colors["editor.foreground"]!;
}

// These syntactic categories have no semantic-token equivalent. Use the same
// TextMate palette that Shiki reads for the shared Markdown preview.
function syntaxColor(theme: typeof pierreLight | typeof pierreDark, scope: string): string {
  const token = theme.tokenColors.findLast((entry) =>
    typeof entry.scope === "string" ? entry.scope === scope : entry.scope?.includes(scope) === true,
  );
  return token?.settings.foreground ?? theme.colors["editor.foreground"]!;
}

function pierreHighlightStyle(
  theme: typeof pierreLight | typeof pierreDark,
  themeType: "light" | "dark",
): HighlightStyle {
  return HighlightStyle.define(
    [
      { tag: tags.comment, color: semanticColor(theme, "comment"), fontStyle: "italic" },
      { tag: [tags.string, tags.docString, tags.character], color: semanticColor(theme, "string") },
      { tag: tags.regexp, color: semanticColor(theme, "regexp") },
      { tag: [tags.number, tags.bool], color: semanticColor(theme, "number") },
      {
        tag: [tags.keyword, tags.atom, tags.self, tags.null, tags.modifier],
        color: semanticColor(theme, "keyword"),
      },
      { tag: tags.definition(tags.variableName), color: semanticColor(theme, "variable") },
      { tag: tags.local(tags.variableName), color: semanticColor(theme, "parameter") },
      { tag: tags.variableName, color: semanticColor(theme, "variable") },
      { tag: tags.propertyName, color: semanticColor(theme, "property") },
      {
        tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
        color: semanticColor(theme, "function"),
      },
      { tag: tags.operator, color: syntaxColor(theme, "keyword.operator") },
      { tag: tags.punctuation, color: syntaxColor(theme, "punctuation") },
      { tag: tags.tagName, color: syntaxColor(theme, "entity.name.tag") },
      { tag: tags.attributeName, color: syntaxColor(theme, "entity.other.attribute-name") },
      { tag: tags.attributeValue, color: semanticColor(theme, "string") },
      { tag: tags.typeName, color: semanticColor(theme, "type") },
      { tag: tags.className, color: semanticColor(theme, "class") },
      { tag: tags.namespace, color: semanticColor(theme, "namespace") },
      { tag: tags.labelName, color: semanticColor(theme, "enumMember") },
      {
        tag: [tags.constant(tags.variableName), tags.special(tags.variableName)],
        color: semanticColor(theme, "variable.constant"),
      },
      { tag: tags.annotation, color: semanticColor(theme, "decorator") },
      {
        tag: [tags.link, tags.url],
        color: semanticColor(theme, "decorator"),
        textDecoration: "underline",
      },
      { tag: tags.heading, color: semanticColor(theme, "function"), fontWeight: "bold" },
      { tag: tags.strong, fontWeight: "bold" },
      { tag: tags.emphasis, fontStyle: "italic" },
      { tag: tags.strikethrough, textDecoration: "line-through" },
      {
        tag: tags.invalid,
        color: semanticColor(theme, "keyword"),
        textDecoration: "underline wavy",
      },
    ],
    { themeType },
  );
}

const lightHighlightStyle = pierreHighlightStyle(pierreLight, "light");
const darkHighlightStyle = pierreHighlightStyle(pierreDark, "dark");
// A nested editor sits in a box that shows focus; CodeMirror's own outline would be a second cue.
const nestedEditorTheme = { "&.cm-focused": { outline: "none" } };
const lightEditorTheme = EditorView.theme(nestedEditorTheme);
const darkEditorTheme = EditorView.theme(nestedEditorTheme, { dark: true });
const nestedLineNumbersTheme = EditorView.theme({
  ".cm-content": {
    padding: "0",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-gutters": {
    backgroundColor:
      "var(--markdown-code-block-background, var(--code-background, var(--secondary)))",
    borderRight: "none",
    borderLeft: "none",
    color: "color-mix(in srgb, var(--muted-foreground) 65%, transparent)",
    minWidth: "2rem",
    marginInlineEnd: "0.625rem",
    userSelect: "none",
  },
  ".cm-gutters.cm-gutters-before": {
    borderRightWidth: "0",
  },
  ".cm-lineNumbers": {
    width: "2rem",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "2rem",
    padding: "0",
    textAlign: "right",
    fontSize: "11px",
    fontVariantNumeric: "tabular-nums",
    lineHeight: "20px",
  },
});

function editorThemeFor(root: HTMLElement) {
  return root.classList.contains("dark") ? darkEditorTheme : lightEditorTheme;
}

export interface HighlightedCodeSpan {
  readonly text: string;
  readonly className: string;
}

const staticLanguages = new Map<string, Promise<LanguageSupport | null>>();
function staticLanguage(language: string): Promise<LanguageSupport | null> {
  let loading = staticLanguages.get(language);
  if (loading === undefined) {
    const description = LanguageDescription.matchLanguageName(languages, language, true);
    loading = description === null ? Promise.resolve(null) : description.load().catch(() => null);
    staticLanguages.set(language, loading);
  }
  return loading;
}

let staticStyles: EditorView | null = null;
/** The highlight classes exist once a view mounts them; static code may come first. */
function mountStaticStyles() {
  staticStyles ??= new EditorView({
    parent: document.createElement("div"),
    extensions: [syntaxHighlighting(lightHighlightStyle), syntaxHighlighting(darkHighlightStyle)],
  });
}

/**
 * Code as spans in the editor's own colors. Live editors each measure the page on every
 * scroll, so a long notebook shows this and mounts one editor where the user is working.
 */
export async function highlightedCodeSpans(
  code: string,
  language: string,
  appearance?: "light" | "dark",
): Promise<ReadonlyArray<HighlightedCodeSpan>> {
  const support = await staticLanguage(language);
  if (support === null) return [{ text: code, className: "" }];
  mountStaticStyles();
  const isDark =
    appearance === undefined
      ? document.documentElement.classList.contains("dark")
      : appearance === "dark";
  const style = isDark ? darkHighlightStyle : lightHighlightStyle;
  const spans: HighlightedCodeSpan[] = [];
  highlightCode(
    code,
    support.language.parser.parse(code),
    style,
    (text, className) => spans.push({ text, className }),
    () => spans.push({ text: "\n", className: "" }),
  );
  return spans;
}

export interface ScientCodeChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface ScientNestedCodeEditor {
  readonly focus: () => void;
  /** Focuses with the caret at an offset, or at one end of the code. */
  readonly focusAt: (position: number | "start" | "end") => void;
  /** Whether the caret sits on the first or last visual line. */
  readonly caretAtEdge: (edge: "start" | "end") => boolean;
  /** The code shown and its main selection; `anchor` after `head` is a backward selection. */
  readonly selection: () => {
    readonly code: string;
    readonly anchor: number;
    readonly head: number;
  };
  /** Sets the main selection without focusing, clamped to the code. */
  readonly select: (anchor: number, head: number) => void;
  readonly refreshAppearance: (appearance?: "light" | "dark") => void;
  readonly replaceExternalCode: (code: string, language?: string) => void;
  readonly setEditable: (editable: boolean) => void;
  readonly setWordWrap: (wrapped: boolean) => void;
  readonly destroy: () => void;
}

export type ScientNestedCodeEditorRegistrar = (editor: ScientNestedCodeEditor) => () => void;

export function createScientNestedCodeEditor(input: {
  readonly ariaLabel?: string;
  readonly parent: HTMLElement;
  readonly code: string;
  readonly editable: boolean;
  readonly language: string;
  readonly wordWrap?: boolean;
  readonly lineNumbers?: boolean;
  readonly historyCommands?: { readonly undo: () => boolean; readonly redo: () => boolean };
  readonly onUserCodeChange: (code: string, changes: readonly ScientCodeChange[]) => void;
  readonly onEscape: () => void;
}): ScientNestedCodeEditor {
  const languageCompartment = new Compartment();
  const appearanceCompartment = new Compartment();
  const editableCompartment = new Compartment();
  const accessibilityCompartment = new Compartment();
  const wrappingCompartment = new Compartment();
  const documentRoot = input.parent.ownerDocument.documentElement;
  let destroyed = false;
  let isDark = documentRoot.classList.contains("dark");
  let editable = input.editable;
  let wrapped = input.wordWrap ?? true;
  let language = "";
  let languageVersion = 0;
  const accessibilityLabel = (nextLanguage: string): string =>
    input.ariaLabel ?? `${nextLanguage || "Plain text"} code block`;
  const view = new EditorView({
    parent: input.parent,
    state: EditorState.create({
      doc: input.code,
      extensions: [
        highlightSpecialChars(),
        input.historyCommands ? [] : history(),
        drawSelection(),
        bracketMatching(),
        syntaxHighlighting(lightHighlightStyle),
        syntaxHighlighting(darkHighlightStyle),
        appearanceCompartment.of(editorThemeFor(documentRoot)),
        ...(input.lineNumbers === true ? [lineNumbers(), nestedLineNumbersTheme] : []),
        languageCompartment.of([]),
        editableCompartment.of([
          EditorState.readOnly.of(!editable),
          EditorView.editable.of(editable),
        ]),
        wrappingCompartment.of(wrapped ? EditorView.lineWrapping : []),
        accessibilityCompartment.of(
          EditorView.contentAttributes.of({
            "aria-label": accessibilityLabel(input.language),
            "aria-multiline": "true",
          }),
        ),
        keymap.of([
          {
            key: "Escape",
            run: () => {
              input.onEscape();
              return true;
            },
          },
          ...defaultKeymap,
          ...(input.historyCommands
            ? [
                { key: "Mod-z", run: input.historyCommands.undo },
                { key: "Mod-Shift-z", run: input.historyCommands.redo },
                { key: "Mod-y", run: input.historyCommands.redo },
              ]
            : historyKeymap),
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          if (
            update.transactions.some(
              (transaction) => transaction.annotation(externalCodeAnnotation) === true,
            )
          ) {
            return;
          }
          const changes: ScientCodeChange[] = [];
          update.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
            changes.push({ from, to, insert: inserted.toString() });
          });
          input.onUserCodeChange(update.state.doc.toString(), changes);
        }),
      ],
    }),
  });
  const configureLanguage = (nextLanguage: string): void => {
    if (destroyed || nextLanguage === language) return;
    language = nextLanguage;
    const version = ++languageVersion;
    view.dispatch({
      effects: accessibilityCompartment.reconfigure(
        EditorView.contentAttributes.of({
          "aria-label": accessibilityLabel(language),
          "aria-multiline": "true",
        }),
      ),
    });
    const syntaxLanguage = /^(?:plotly(?:\.js|-json|js)?|vega(?:-lite)?|vegalite|vl)$/i.test(
      language.trim(),
    )
      ? "json"
      : language;
    if (syntaxLanguage.toLowerCase() === "mermaid") {
      view.dispatch({ effects: languageCompartment.reconfigure([]) });
      void import("./mermaidCodeHighlighting")
        .then(({ mermaidCodeHighlighting }) => {
          if (!destroyed && version === languageVersion) {
            view.dispatch({ effects: languageCompartment.reconfigure(mermaidCodeHighlighting) });
          }
        })
        .catch(() => {
          /* Keep the source editable if highlighting cannot load. */
        });
      return;
    }
    const description = LanguageDescription.matchLanguageName(languages, syntaxLanguage, true);
    if (!description) {
      view.dispatch({ effects: languageCompartment.reconfigure([]) });
      return;
    }
    void description
      .load()
      .then((languageSupport) => {
        if (destroyed || version !== languageVersion) return;
        view.dispatch({ effects: languageCompartment.reconfigure(languageSupport) });
      })
      .catch(() => {
        if (!destroyed && version === languageVersion) {
          view.dispatch({ effects: languageCompartment.reconfigure([]) });
        }
      });
  };

  // The first language starts as an empty compartment so the editor can mount
  // synchronously; its parser loads without delaying or replacing the surface.
  configureLanguage(input.language);

  return {
    focus: () => view.focus(),
    focusAt: (position) => {
      const { length } = view.state.doc;
      const anchor =
        position === "start" ? 0 : position === "end" ? length : Math.min(position, length);
      view.dispatch({ selection: { anchor } });
      view.focus();
    },
    selection: () => {
      const { main } = view.state.selection;
      return { code: view.state.doc.toString(), anchor: main.anchor, head: main.head };
    },
    select: (anchor, head) => {
      const { length } = view.state.doc;
      const clamp = (position: number) => Math.max(0, Math.min(position, length));
      view.dispatch({ selection: { anchor: clamp(anchor), head: clamp(head) } });
    },
    caretAtEdge: (edge) => {
      const { main } = view.state.selection;
      if (!main.empty) return false;
      const caret = view.coordsAtPos(main.head);
      const end = view.coordsAtPos(edge === "start" ? 0 : view.state.doc.length);
      return caret !== null && end !== null && Math.abs(caret.top - end.top) < 2;
    },
    refreshAppearance: (appearance) => {
      const nextIsDark =
        appearance === undefined ? documentRoot.classList.contains("dark") : appearance === "dark";
      if (destroyed || nextIsDark === isDark) return;
      isDark = nextIsDark;
      view.dispatch({
        effects: appearanceCompartment.reconfigure(nextIsDark ? darkEditorTheme : lightEditorTheme),
      });
    },
    replaceExternalCode: (code, nextLanguage = language) => {
      configureLanguage(nextLanguage);
      const before = view.state.doc.toString();
      const after = fieldText(code);
      if (after === before) return;
      // Preserve the nested selection outside the changed range on outer undo,
      // redo and external updates instead of replacing its entire document.
      const { start, end, afterEnd } = sourceStringChange(before, after);
      const { ranges, mainIndex } = view.state.selection;
      view.dispatch({
        changes: { from: start, to: end, insert: after.slice(start, afterEnd) },
        selection: EditorSelection.create(
          ranges.map((range) => {
            const { anchor, head } = mapFieldSelection(before, after, range);
            return EditorSelection.range(anchor, head);
          }),
          mainIndex,
        ),
        annotations: [externalCodeAnnotation.of(true), Transaction.addToHistory.of(false)],
      });
    },
    setEditable: (nextEditable) => {
      if (destroyed || nextEditable === editable) return;
      editable = nextEditable;
      view.dispatch({
        effects: editableCompartment.reconfigure([
          EditorState.readOnly.of(!editable),
          EditorView.editable.of(editable),
        ]),
      });
    },
    setWordWrap: (nextWrapped) => {
      if (destroyed || nextWrapped === wrapped) return;
      wrapped = nextWrapped;
      view.dispatch({
        effects: wrappingCompartment.reconfigure(wrapped ? EditorView.lineWrapping : []),
      });
    },
    destroy: () => {
      destroyed = true;
      languageVersion += 1;
      view.destroy();
    },
  };
}

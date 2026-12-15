import type { NodeViewConstructor } from "prosemirror-view";

import type { MessageResolver } from "~/i18n/messages";
import type { ScientRichFenceContextMenuHandler } from "~/scient/presentation/RichFenceSourceActions";

import type { ScientMarkdownLinkOpenHandler } from "../linkOpen";
import { scientMarkdownSchema } from "../prosemirror/schema";
import { markdownTableView } from "../prosemirror/tables";
import { createPresentationNodeView, guardPresentationMutations } from "./presentationMutations";
import {
  createScientCodeBlockNodeView,
  type ScientMarkdownCodeEditorRegistrar,
} from "./codeBlockNodeView";
import type {
  ScientMarkdownExternalPresentationRegistrar,
  ScientMarkdownThemeResolver,
} from "./externalPresentation";
import {
  createScientImageNodeView,
  type ScientMarkdownImageSourceResolver,
  type ScientMarkdownImageNodeViewOptions,
} from "./imageNodeView";
import { createScientMathNodeView } from "./mathNodeView";
import {
  createScientRawBlockNodeView,
  type ScientMarkdownRawSourceEditorRegistrar,
} from "./rawBlockNodeView";
import {
  createScientReferenceNodeView,
  type ScientMarkdownCitationOpener,
  type ScientMarkdownFootnoteNodeViewRegistrar,
} from "./referenceNodeView";
import { createScientTaskListItemNodeView } from "./taskListItemNodeView";
import { createScientWikiLinkNodeView } from "./wikiLinkNodeView";

export type { ScientMarkdownImageSourceResolver } from "./imageNodeView";
export type { ScientMarkdownFootnoteNodeViewRegistration } from "./referenceNodeView";
export type {
  ScientMarkdownExternalPresentationChange,
  ScientMarkdownExternalPresentationRefresh,
  ScientMarkdownExternalPresentationRegistrar,
  ScientMarkdownTheme,
} from "./externalPresentation";

export interface ScientMarkdownNodeViewOptions {
  /** Returns the owner's current resolver for the editor's own labels; read at the point of use. */
  readonly messages: () => MessageResolver;
  readonly onOpenWikiLink?: ScientMarkdownLinkOpenHandler;
  readonly openCitation?: ScientMarkdownCitationOpener;
  readonly registerCodeEditor?: ScientMarkdownCodeEditorRegistrar;
  readonly registerExternalPresentation?: ScientMarkdownExternalPresentationRegistrar;
  readonly registerFootnote?: ScientMarkdownFootnoteNodeViewRegistrar;
  readonly registerRawSourceEditor?: ScientMarkdownRawSourceEditorRegistrar;
  readonly registerTaskCheckbox?: (checkbox: HTMLInputElement) => () => void;
  readonly registerWikiLink?: (link: HTMLElement, getPos: () => number | undefined) => () => void;
  readonly resolveImageSource?: ScientMarkdownImageSourceResolver;
  readonly imageOptions?: ScientMarkdownImageNodeViewOptions;
  readonly resolveTheme?: ScientMarkdownThemeResolver;
  readonly showRichFenceContextMenu?: ScientRichFenceContextMenuHandler;
  readonly wikiLinkTargetExists?: (target: string) => boolean | null;
}

export function buildScientMarkdownNodeViews(
  options: ScientMarkdownNodeViewOptions,
): Readonly<Record<string, NodeViewConstructor>> {
  const constructors: Record<string, NodeViewConstructor> = {
    ...Object.fromEntries(
      Object.entries(scientMarkdownSchema.nodes)
        // The table view below owns its wrapper, sizing and selection controls.
        .filter(([name, type]) => name !== "table" && !type.isText && type.spec.toDOM)
        .map(([name]) => [name, createPresentationNodeView]),
    ),
    code_block: (node, view, getPos) =>
      createScientCodeBlockNodeView(
        node,
        view,
        getPos,
        options.messages,
        options.resolveTheme,
        options.registerExternalPresentation,
        options.showRichFenceContextMenu,
        options.registerCodeEditor,
      ),
    citation: (node, view, getPos) =>
      createScientReferenceNodeView(
        node,
        view,
        getPos,
        options.messages,
        undefined,
        options.openCitation,
      ),
    display_math: (node, view, getPos) =>
      createScientMathNodeView(node, view, getPos, options.messages),
    image: (node, view, getPos) =>
      createScientImageNodeView(
        node,
        view,
        getPos,
        options.messages,
        options.resolveImageSource,
        options.registerExternalPresentation,
        options.imageOptions,
      ),
    inline_math: (node, view, getPos) =>
      createScientMathNodeView(node, view, getPos, options.messages),
    footnote_definition: (node, view, getPos) =>
      createScientReferenceNodeView(node, view, getPos, options.messages, options.registerFootnote),
    footnote_reference: (node, view, getPos) =>
      createScientReferenceNodeView(node, view, getPos, options.messages, options.registerFootnote),
    list_item: (node, view, getPos) =>
      createScientTaskListItemNodeView(node, view, getPos, options.registerTaskCheckbox),
    raw_block: (node, view, getPos) =>
      createScientRawBlockNodeView(
        node,
        view,
        getPos,
        options.messages,
        options.registerRawSourceEditor,
        options.registerCodeEditor,
      ),
    wiki_link: (node, view, getPos) =>
      createScientWikiLinkNodeView(
        node,
        view,
        getPos,
        options.messages,
        options.onOpenWikiLink,
        options.wikiLinkTargetExists,
        options.registerWikiLink,
        options.registerExternalPresentation,
      ),
  };
  return {
    ...Object.fromEntries(
      Object.entries(constructors).map(([name, create]) => [
        name,
        (...args: Parameters<NodeViewConstructor>) => guardPresentationMutations(create(...args)),
      ]),
    ),
    // Guards its own presentation mutations.
    table: (node, view) => markdownTableView(node, view, options.messages),
  };
}

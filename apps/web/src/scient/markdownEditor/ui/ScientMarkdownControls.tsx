import { type ReactNode, useRef, useId, useState, useSyncExternalStore } from "react";
import { MathInputTools } from "~/scient/math/input/MathInputTools";
import { ScientFindBar } from "../../writing/ScientFindBar";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import {
  EMPTY_WIKI_LINK_CANDIDATES,
  EMPTY_WIKI_LINK_RECENT_PATHS,
  type ScientMarkdownWikiLinkCandidate,
} from "../wikiLinkPicker";
import { MarkdownFormattingRow } from "./MarkdownFormattingRow";
import { createLinkEditorHandle, LinkEditorPopup } from "./MarkdownLinkEditor";
import { SelectionToolbar } from "./MarkdownSelectionToolbar";
import { LibraryCitationMenu, SlashMenu } from "./MarkdownSuggestionMenus";
import { useCaretPopupAnchor, useFollowPopupTarget, usePopupTargetLost } from "./caretPopup";
import { useEditorSnapshot } from "./useEditorSnapshot";

const ignoreWikiLinkSelection = () => undefined;

export function ScientMarkdownControls({
  controller,
  expanded,
  onExpandedChange,
  wikiLinkCandidates = EMPTY_WIKI_LINK_CANDIDATES,
  recentWikiLinkPaths = EMPTY_WIKI_LINK_RECENT_PATHS,
  onWikiLinkSelected = ignoreWikiLinkSelection,
  documentActions,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly wikiLinkCandidates?: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths?: ReadonlyArray<string>;
  readonly onWikiLinkSelected?: (path: string) => void;
  /** File-level actions, such as Export, listed after the editing actions in More actions. */
  readonly documentActions?: ReactNode;
}) {
  const snapshot = useEditorSnapshot(controller);
  const active = new Set(snapshot.activeMarks);
  const [linkEditorHandle] = useState(createLinkEditorHandle);
  const selectionLinkEditorTriggerId = `scient-markdown-link-selection-${useId()}`;
  // The math palette opens below the Math button while the row shows it. Otherwise it, like the
  // link editor, opens at the caret and stays inside the document area.
  const [mathButton, setMathButton] = useState<HTMLSpanElement | null>(null);
  const [documentArea, setDocumentArea] = useState<HTMLElement | null>(null);
  const mathPaletteOpen = useSyncExternalStore(
    controller.mathInput.subscribe,
    () => controller.mathInput.getSnapshot().open,
    () => controller.mathInput.getSnapshot().open,
  );
  // The palette follows its text from open to close, under the Math button or at the caret.
  useFollowPopupTarget(controller, mathPaletteOpen);
  const mathPopupRef = useRef<HTMLDivElement | null>(null);
  const mathCaretAnchor = useCaretPopupAnchor(
    controller,
    documentArea,
    mathPaletteOpen && !mathButton,
    mathPopupRef,
  );
  const mathTargetLost = usePopupTargetLost(controller, mathPaletteOpen);
  return (
    <>
      <MarkdownFormattingRow
        controller={controller}
        expanded={expanded}
        onExpandedChange={onExpandedChange}
        documentActions={documentActions}
        editable={snapshot.editable}
        canUndo={snapshot.canUndo}
        canRedo={snapshot.canRedo}
        inTable={snapshot.inTable}
        listKind={snapshot.listKind}
        linkEditorHandle={linkEditorHandle}
        linkEditRequest={snapshot.linkEditRequest}
        onMathButton={setMathButton}
        onDocumentArea={setDocumentArea}
      />

      {snapshot.findOpen ? <ScientFindBar controller={controller} snapshot={snapshot} /> : null}

      <SelectionToolbar
        controller={controller}
        linkEditorHandle={linkEditorHandle}
        linkEditorTriggerId={selectionLinkEditorTriggerId}
        snapshot={snapshot}
        wikiLinkCandidates={wikiLinkCandidates}
        recentWikiLinkPaths={recentWikiLinkPaths}
        onWikiLinkSelected={onWikiLinkSelected}
      />

      <LinkEditorPopup
        active={active.has("link")}
        controller={controller}
        handle={linkEditorHandle}
        documentArea={documentArea}
      />
      {snapshot.editable ? (
        <MathInputTools
          controller={controller.mathInput}
          anchor={mathButton ?? mathCaretAnchor}
          popupRef={mathPopupRef}
          atCaret={!mathButton}
          boundary={mathButton ? undefined : (documentArea ?? undefined)}
          targetLost={mathTargetLost}
        />
      ) : null}

      {snapshot.editable && snapshot.citationItems.length > 0 ? (
        <LibraryCitationMenu controller={controller} snapshot={snapshot} />
      ) : null}

      {snapshot.editable && snapshot.slashQuery !== null ? (
        <SlashMenu
          controller={controller}
          query={snapshot.slashQuery}
          activeIndex={snapshot.slashActiveIndex}
        />
      ) : null}
    </>
  );
}

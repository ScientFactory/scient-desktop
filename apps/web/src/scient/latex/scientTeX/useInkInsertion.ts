import type { InkCommand } from "@scientfactory/ink";
import type { SourceInsertion } from "@scientfactory/scientex";
import { useGT } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { projectSelectionRange, sameProjectFile } from "../latexProjectRanges";
import type { InkDocumentOptions, useInkDocument } from "./useInkDocument";

export interface PendingCommand {
  insert(command: InkCommand): boolean;
}

/** A dialog or upload must never resume at a new caret, even in identical prose. */
export function useInkInsertion(
  { settings, setNotice }: InkDocumentOptions,
  { session, readOnly, bindingRef }: ReturnType<typeof useInkDocument>,
) {
  const gt = useGT();
  const read = useStableCallback((opening: boolean) => {
    const view = bindingRef.current;
    if (readOnly || view?.state() !== "clean") return null;
    if (opening && !view.readSelection().active) view.focus({ preventScroll: true });
    const { active, selectionEnd, multiBlock } = view.readSelection();
    if (!active || multiBlock) return null;
    const project = settings.readLiveProject?.();
    const snapshot = session.current();
    if (project !== undefined && project?.editorSnapshot.id !== snapshot.id) return null;
    return {
      session,
      snapshot,
      project,
      view,
      canEditRoot: settings.canEditRoot,
      draft: settings.draftKey,
      root: settings.rootRelativePath,
      documentId: settings.sourceOwner?.documentId,
      place: { point: active, end: selectionEnd },
    };
  });

  function capture() {
    const start = read(true);
    if (!start) {
      setNotice(gt`This change is unavailable here.`);
      return null;
    }
    const {
      draft,
      root,
      documentId,
      place: { point, end },
    } = start;
    const current = () => {
      const next = read(false);
      if (!next || next.draft !== draft || next.root !== root || next.documentId !== documentId)
        return null;
      const { point: at } = next.place;
      return at.block === point.block &&
        at.field === point.field &&
        at.caret === point.caret &&
        next.place.end === end
        ? next
        : null;
    };
    return { start, current };
  }

  function prepareCommand(): PendingCommand | null {
    const pending = capture();
    if (!pending) return null;
    const { current } = pending;
    const id = pending.start.snapshot.id;
    return {
      insert(command) {
        const next = current();
        if (next?.snapshot.id === id && next.view.command(command)) return true;
        setNotice(gt`This change is unavailable here.`);
        return false;
      },
    };
  }

  // Compute can refresh files the paper already includes during placement. Allow
  // the new snapshot only for the same paragraph and physical destination. A
  // float chosen on the title goes in the body, a value replaces the selection.
  function prepareResult() {
    const pending = capture();
    if (!pending) return null;
    const { start, current } = pending;
    const destination = ({ project, session, snapshot, place }: typeof start, display: boolean) => {
      const range = session.sourceInsertionRange(place, display);
      if (!range) return null;
      return {
        source: session.paper.blockIdentity?.(range.block),
        file: project && projectSelectionRange(project, snapshot.id, range)?.physical,
      };
    };
    const inline = destination(start, false);
    const block = destination(start, true);
    const inProject = !!start.project;
    const paragraph = start.session.paper.blockIdentity?.(start.place.point.block);
    const atTarget = (display: boolean) => {
      const next = current();
      if (!next || next.session.paper.blockIdentity?.(next.place.point.block) !== paragraph)
        return null;
      const before = display ? block : inline;
      const after = destination(next, display);
      // An unsupported spot keeps its ordinary refusal from the planner.
      if (!before || !after) return before === after ? next : null;
      if (before.source !== after.source) return null;
      if ((inProject || next.project) && !sameProjectFile(before.file, after.file)) return null;
      return next;
    };
    return {
      caretKept: (display: boolean) => !!atTarget(display),
      insert(result: SourceInsertion) {
        const next = atTarget(result.display);
        if (!next || (next.canEditRoot === false && (result.preamble || result.packages.length)))
          return false;
        return next.session.insertSource(next.place, result, next.snapshot);
      },
    };
  }

  return { prepareCommand, prepareResult };
}

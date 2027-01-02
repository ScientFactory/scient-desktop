import { moveToLineBoundary } from "@scientfactory/ink/ink/lineBoundary";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FileCode2,
  Trash2,
  X,
  TriangleAlert,
} from "lucide-react";
import { DockButton } from "../../writing/dockChrome";
import { inkSourceScopes, type InkSourceScope } from "./inkSourceScopes";
import "./inkSourceDrawer.css";
import { InkLocalPreview } from "./InkLocalPreview";
import { useLayoutEffect, useRef, useState } from "react";
import { createInkDrawerDraft } from "./inkDrawerDraft";
import { useGT } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { mapVisualProjectRange } from "../latexProjectRanges";
import { latexOwnedSourcePatch } from "../latexSourceEditPlan";
import type { useInkDocument } from "./useInkDocument";

function focusSource(node: HTMLTextAreaElement | null) {
  node?.focus({ preventScroll: true });
  if (!node) return;
  const offset = (key: string) =>
    node.defaultValue.slice(0, Number(node.dataset[key])).replace(/\r\n/gu, "\n").length;
  node.setSelectionRange(offset("start"), offset("end"));
}

export function useInkSourceDrawer(
  {
    session,
    readOnly,
    commitHostEdit,
    bindingRef,
    reveal,
    read,
    identityRef,
  }: ReturnType<typeof useInkDocument>,
  setNotice: (message: string) => void,
  draftKey: string,
  onPending: (pending: boolean) => void,
) {
  const gt = useGT();
  const [checkpoint] = useState(() => createInkDrawerDraft(onPending));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow an in-place rename without closing the open drawer
  useLayoutEffect(() => checkpoint.rename(draftKey), [checkpoint, draftKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flush outstanding drawer input before the page or editor goes away
  useLayoutEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") checkpoint.flush();
    };
    window.addEventListener("pagehide", checkpoint.flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", checkpoint.flush);
      document.removeEventListener("visibilitychange", hide);
      checkpoint.leave();
    };
  }, [checkpoint]);
  function ownerAt(from: number, to: number) {
    const project = read();
    if (!project) {
      const owner = identityRef.current;
      return owner ? JSON.stringify([owner.path, owner.documentId, owner.editVersion]) : undefined;
    }
    const location = mapVisualProjectRange(project, {
      snapshotId: session.current().id,
      assembled: { from, to },
    })?.physical;
    if (!location?.owner || project.editorSnapshot !== session.current()) return null;
    return JSON.stringify([
      location.path,
      location.owner.documentId,
      location.owner.editVersion,
      location.revision,
      location.occurrence,
      location.from,
    ]);
  }
  const [inspectedBlock, setInspectedBlock] = useState<{
    snapshot: ReturnType<typeof session.current>;
    owner: ReturnType<typeof ownerAt>;
    block: number;
    original: NonNullable<ReturnType<typeof session.blockSource>>;
    scopes: readonly InkSourceScope[];
    level: number;
    selection: { from: number; to: number } | null;
    artwork?: HTMLElement | undefined;
    draft: string;
  } | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const [outlet, setOutlet] = useState<HTMLDivElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [preview, setPreview] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  function resetControls(target: InkSourceScope) {
    setConfirmDelete(false);
    setAvailable(null);
    setPreview(target.preview === "auto");
  }
  // An outside click must reach its destination. Keep a changed proposal
  // in recovery, never silently apply arbitrary source or steal focus back.
  const dismiss = useStableCallback((restoreFocus: boolean) => {
    const dirty = checkpoint.pending();
    if (!checkpoint.leave()) {
      setNotice(gt`Recovery storage is full. Copy your text before leaving.`);
      return;
    }
    setInspectedBlock(null);
    if (dirty) setNotice(gt`Unapplied LaTeX saved in recovery.`);
    if (restoreFocus) bindingRef.current?.focus({ preventScroll: true });
  });
  const open = !!inspectedBlock;
  const selectedArtwork = inspectedBlock?.artwork;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen across panes only while this drawer is mounted
  useLayoutEffect(() => {
    const drawer = drawerRef.current;
    if (!open || !drawer) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        drawer?.contains(target) ||
        toggleRef.current?.contains(target)
      )
        return;
      // A repeated press on the artwork is a toggle, not another inspect request.
      if (selectedArtwork?.contains(target)) event.stopPropagation();
      dismiss(false);
    }
    const doc = drawer.ownerDocument;
    doc.addEventListener("pointerdown", outside, true);
    return () => doc.removeEventListener("pointerdown", outside, true);
  }, [open, dismiss, selectedArtwork]);
  const handleInspectBlock = useStableCallback((block: number, artwork?: HTMLElement) => {
    if (inspectedBlock || bindingRef.current?.state() !== "clean") return;
    const original = session.blockSource(block);
    if (!original) return;
    const view = bindingRef.current.readSelection();
    const scopes = inkSourceScopes(session, block, view, artwork);
    const target = scopes[0];
    if (!target) {
      setNotice(gt`Select a single editable source range.`);
      return;
    }
    const snapshot = session.current();
    const point =
      !artwork && view.active?.block === block && !view.multiBlock
        ? session.offsetOfPoint({ ...view.active, caret: view.selectionStart }, view.selectionEnd)
        : null;
    resetControls(target);
    setInspectedBlock({
      selection: point && point.from >= target.from && point.to <= target.to ? point : null,
      snapshot,
      original,
      block,
      artwork,
      scopes,
      level: 0,
      owner: ownerAt(target.from, target.to),
      draft: snapshot.source.slice(target.from, target.to),
    });
  });

  const toggleSource = () => {
    if (inspectedBlock) {
      dismiss(true);
      return;
    }
    const view = bindingRef.current?.readSelection();
    if (view?.active) handleInspectBlock(view.active.block);
  };

  const scope = inspectedBlock?.scopes[inspectedBlock.level];
  const initial =
    inspectedBlock && scope ? inspectedBlock.snapshot.source.slice(scope.from, scope.to) : "";
  const unchanged = inspectedBlock?.draft === initial;
  const parent = inspectedBlock?.scopes[inspectedBlock.level + 1];
  const child = inspectedBlock?.scopes[inspectedBlock.level - 1];

  function changeScope(target: InkSourceScope, direction: 1 | -1) {
    if (!inspectedBlock || !scope) return;
    const { snapshot, draft, level } = inspectedBlock;
    if (session.current() !== snapshot || ownerAt(scope.from, scope.to) !== inspectedBlock.owner) {
      setNotice(gt`The source changed while this edit was being prepared.`);
      return;
    }
    const owner = ownerAt(target.from, target.to);
    if (owner === null) {
      setNotice(gt`This change is unavailable here.`);
      return;
    }
    const original = snapshot.source.slice(target.from, target.to);
    // Offsets outside a changed child are still relative to the original snapshot.
    // Only narrow again after applying or reverting the wider draft.
    const next =
      direction === 1
        ? snapshot.source.slice(target.from, scope.from) +
          draft +
          snapshot.source.slice(scope.to, target.to)
        : original;
    checkpoint.update(draftKey, original, next);
    resetControls(target);
    setInspectedBlock({
      ...inspectedBlock,
      owner,
      level: level + direction,
      draft: next,
      selection: direction === 1 ? { from: scope.from, to: scope.from + draft.length } : null,
    });
  }

  function close() {
    checkpoint.clear();
    setInspectedBlock(null);
    bindingRef.current?.focus({ preventScroll: true });
  }
  const applyInspectedBlock = useStableCallback((remove = false) => {
    if (!inspectedBlock || !scope || readOnly) return;
    if (!remove && unchanged) {
      close();
      return;
    }
    const current = session.current();
    const { original, owner, block, draft } = inspectedBlock;
    const { from, to } = scope;
    const live = session.blockSource(block);
    if (
      inspectedBlock.snapshot !== current ||
      owner === null ||
      live?.from !== original.from ||
      live.to !== original.to ||
      current.source.slice(from, to) !== initial ||
      ownerAt(from, to) !== owner
    ) {
      setNotice(gt`The source changed while this edit was being prepared.`);
      return;
    }
    const replacement = remove ? "" : draft;
    if (!remove && from >= original.from && to <= original.to) {
      // Keep Ink's in-place history and caret mapping for local edits. The
      // compiler accepts a block, never the isolated fragment from the drawer.
      const value =
        current.source.slice(original.from, from) +
        replacement +
        current.source.slice(to, original.to);
      const applied =
        session.editInvocation(block, value, current) ??
        session.editBlockSource(block, value, current);
      if (applied !== undefined) {
        if (applied) close();
        else setNotice(gt`This change is unavailable here.`);
        return;
      }
    }
    const patch = latexOwnedSourcePatch(current.source, from, to, replacement);
    if (!patch) return;
    if (commitHostEdit({ source: current.source, patches: [patch] })) close();
  });

  const whole =
    scope &&
    inspectedBlock &&
    scope.from === inspectedBlock.original.from &&
    scope.to === inspectedBlock.original.to;
  const sourceDrawer =
    inspectedBlock && scope ? (
      <section
        ref={drawerRef}
        data-scient-source-drawer="1"
        data-scope={scope.kind}
        aria-label={readOnly ? gt`View LaTeX` : gt`Edit LaTeX`}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.defaultPrevented) return;
          if (moveToLineBoundary(event.nativeEvent)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            applyInspectedBlock();
          }
        }}
      >
        <div className="scient-ink-drawer-actions">
          {scope.preview !== "none" && (
            <DockButton
              label={
                preview && available === false
                  ? gt`Preview unavailable for this source`
                  : preview
                    ? gt`Hide preview`
                    : gt`Show preview`
              }
              icon={preview ? <EyeOff /> : <Eye />}
              active={preview && available !== false}
              onClick={() => {
                setAvailable(null);
                setPreview(!preview);
              }}
            />
          )}
          {parent && (
            <DockButton
              label={gt`Expand source selection`}
              icon={<ChevronUp />}
              onClick={() => changeScope(parent, 1)}
            />
          )}
          {child && (
            <DockButton
              label={gt`Narrow source selection`}
              icon={<ChevronDown />}
              disabled={!unchanged}
              onClick={() => changeScope(child, -1)}
            />
          )}
          <DockButton
            label={gt`Open in Source`}
            icon={<FileCode2 />}
            onClick={() => {
              if (!checkpoint.leave()) {
                setNotice(gt`Recovery storage is full. Copy your text before leaving.`);
                return;
              }
              setInspectedBlock(null);
              const editor = drawerRef.current?.querySelector("textarea");
              const caret = editor?.selectionStart ?? 0;
              const offset =
                unchanged && editor
                  ? editor.value
                      .slice(0, caret)
                      .replace(/\n/gu, initial.includes("\r\n") ? "\r\n" : "\n").length
                  : (inspectedBlock.selection?.from ?? scope.from) - scope.from;
              reveal(Math.min(scope.to, scope.from + offset));
            }}
          />
          {inspectedBlock.artwork && unchanged && <div className="contents" ref={setOutlet} />}
          <span data-spacer="" />
          {!readOnly && whole && (
            <span data-confirm={confirmDelete || undefined}>
              <DockButton
                label={confirmDelete ? gt`Confirm deletion` : gt`Delete block`}
                icon={confirmDelete ? <TriangleAlert /> : <Trash2 />}
                active={confirmDelete}
                onClick={() => (confirmDelete ? applyInspectedBlock(true) : setConfirmDelete(true))}
              />
            </span>
          )}
          {!readOnly && (
            <DockButton
              label={gt`Apply`}
              icon={<Check />}
              disabled={unchanged || inspectedBlock.owner === null}
              onClick={() => applyInspectedBlock()}
            />
          )}
          <DockButton label={gt`Cancel`} icon={<X />} onClick={close} />
        </div>
        <div
          className="scient-ink-drawer-content"
          data-preview={(preview && available) || undefined}
        >
          <textarea
            key={inspectedBlock.level}
            ref={focusSource}
            data-start={inspectedBlock.selection ? inspectedBlock.selection.from - scope.from : 0}
            data-end={inspectedBlock.selection ? inspectedBlock.selection.to - scope.from : 0}
            aria-label={gt`LaTeX block source`}
            value={inspectedBlock.draft}
            readOnly={readOnly || inspectedBlock.owner === null}
            rows={Math.min(
              10,
              Math.max(3, initial.split("\n").length, Math.ceil(initial.length / 90)),
            )}
            onChange={(event) => {
              setConfirmDelete(false);
              const draft =
                initial.includes("\r\n") ||
                (!initial.includes("\n") && inspectedBlock.original.source.includes("\r\n"))
                  ? event.target.value.replace(/\n/gu, "\r\n")
                  : event.target.value;
              checkpoint.update(draftKey, initial, draft);
              setInspectedBlock((current) => (current ? { ...current, draft } : null));
            }}
            onBlur={checkpoint.flush}
          />
          {preview && (
            <InkLocalPreview
              key={"preview-" + inspectedBlock.level}
              draft={inspectedBlock.draft}
              wrap={scope.wrap}
              setup={inspectedBlock.snapshot.setupSource}
              artwork={unchanged && scope.kind === "image" ? inspectedBlock.artwork : undefined}
              onAvailable={setAvailable}
            />
          )}
        </div>
      </section>
    ) : null;
  const artworkContext =
    outlet && inspectedBlock?.artwork && unchanged
      ? { outlet, target: inspectedBlock.artwork }
      : null;
  return { toggleSource, toggleRef, handleInspectBlock, sourceDrawer, artworkContext, checkpoint };
}

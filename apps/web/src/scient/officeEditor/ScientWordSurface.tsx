import "@docx-editor.dev/core/styles/editor.css";

import { packagedFonts } from "@docx-editor.dev/fonts";
import {
  DocxEditor,
  type EditorMode,
  useDocxEditor,
  useEditorState,
  useFonts,
} from "@docx-editor.dev/react";
import { useAtomMount } from "@effect/atom-react";
import { WordClient, type WordView } from "@scientfactory/scient-office/session";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { Ruler } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useViewportSize } from "~/hooks/useViewportSize";
import { observeResize } from "~/lib/observeResize";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { randomUUID } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { documentCache } from "../documentCache/documentCache";
import { useShelfHidden, useShelfPlace } from "../documentShelf/ScientDocumentShelf";
import { FileNotice } from "../fileSurfaces/FileNotice";
import { registerShortcutClaim } from "../keyboard/ownership";
import { OfficeModeButton } from "../office/OfficeModeButton";
import { joinOffice, officeAgain, officeLine, officeSend } from "./officeAtoms";
import "./ownCopies";
import "./wordToolbar.css";
import { WordFind } from "./WordFind";
import { WordMenus } from "./WordMenus";
import { WordAnalytics } from "./wordAnalytics";
import { attachWordPinch } from "./wordPinch";
import { WordQuoteActions } from "./WordQuoteActions";
import { type WordEditor as Editor, WordReviewCards } from "./WordReviewCards";
import { wordShelf } from "./wordShelf";

const COLORS = ["#2563eb", "#c2410c", "#7c3aed", "#0f766e", "#be185d", "#4d7c0f"];

const MODES = { editing: "edit", suggesting: "suggesting", viewing: "view" } as const;

/** Fit runs on the frame after resize. The editor then reports the new scale
 * through selectionChange, with the viewport already centered. */
function keepPlace(editor: Editor, root: Element) {
  const scroller = root.querySelector<HTMLElement>(".docx-editor__scroll-container");
  const pages = scroller?.querySelector(".docx-pages");
  if (!scroller || !pages) return;

  const measure = (scale: number) => {
    if (scroller.scrollTop === 0) return null;
    const box = scroller.getBoundingClientRect();
    let y = box.top;
    // Caret geometry is also available for a range and while editing elsewhere.
    if (pages.matches(":focus")) {
      const { editable, selectionCollapsed } = editor.snapshot();
      const caret = editable && selectionCollapsed ? editor.getCaretRect() : null;
      if (
        caret &&
        caret.bottom > box.top &&
        caret.top < box.bottom &&
        caret.left >= box.left &&
        caret.left <= box.right
      ) {
        y = caret.top;
      }
    }
    return { point: (y - pages.getBoundingClientRect().top) / scale, y };
  };

  // Reuse the original point during a drag. Re-measuring each step accumulates
  // scroll rounding and can pick up a previously offscreen caret.
  let place: ReturnType<typeof measure> | undefined;
  let lastTop = 0;
  let pendingScale: number | undefined;
  const reset = () => {
    place = undefined;
  };
  pages.addEventListener("pointerdown", reset);
  pages.addEventListener("keydown", reset);
  pages.addEventListener("blur", reset);
  const detachPinch = attachWordPinch(editor, scroller, pages);
  const stop = observeResize(scroller, () => {
    if (editor.getZoomMode().type !== "fit" || !scroller.clientHeight) {
      reset();
      return;
    }
    pendingScale = editor.getRenderScale();
    if (place === undefined || scroller.scrollTop !== lastTop) place = measure(pendingScale);
  });
  const off = editor.on("selectionChange", () => {
    if (place === undefined) return;
    if (editor.getZoomMode().type !== "fit") return reset();
    if (pendingScale === undefined) return;
    const scale = editor.getRenderScale();
    if (pendingScale === scale) return;
    pendingScale = undefined;
    scroller.scrollTop =
      place === null
        ? 0
        : scroller.scrollTop + pages.getBoundingClientRect().top + place.point * scale - place.y;
    lastTop = scroller.scrollTop;
    if (lastTop === 0) place = null;
  });
  return () => {
    detachPinch();
    stop();
    off();
    pages.removeEventListener("pointerdown", reset);
    pages.removeEventListener("keydown", reset);
    pages.removeEventListener("blur", reset);
  };
}

/** The document's own keys, which Scient uses for something else: ⌘B also toggles the sidebar. */
const FORMATTING_KEYS: ReadonlySet<string | null> = new Set(["b", "i", "u"]);
const isFormatting = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.target instanceof Element &&
  event.target.closest(".docx-pages") !== null &&
  FORMATTING_KEYS.has(surfaceShortcutKey(event));

/** Connects the editor, which is known only inside it, to what waits for its turn. */
export function Hands(props: {
  readonly word: WordClient;
  /** How they were editing when this editor went. */
  readonly onLeave: (mode: EditorMode) => void;
  readonly analytics?: WordAnalytics;
}) {
  const { word, onLeave, analytics } = props;
  const editor = useDocxEditor();
  const [here, setHere] = useState<HTMLElement | null>(null);
  // On a deferred open the title bar mounts before the pages enter the scroller.
  const opening = useEditorState(({ isLoading, isOpening }) => isLoading || isOpening === true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe when the editor has mounted its pages.
  useEffect(() => {
    const root = here?.closest("[data-office-editor]");
    if (editor === null || !root || opening) return;
    return keepPlace(editor, root);
  }, [editor, here, opening]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pages take typing from here on, which usage reports measure.
  useEffect(() => {
    const root = here?.closest("[data-office-editor]");
    const file = word.view().opened?.file;
    if (editor === null || !root || opening || !file || !analytics) return;
    return analytics.ready(file, root);
  }, [editor, here, opening, word, analytics]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the editor's own page.
  useEffect(() => {
    const root = here?.closest("[data-office-editor]");
    if (editor === null || !root) return;
    const stop = word.watch(editor, root);
    const release = registerShortcutClaim(root, isFormatting);
    return () => {
      release();
      stop();
      onLeave(MODES[editor.getEditingMode()]);
    };
  }, [word, editor, here, onLeave]);
  return (
    <>
      <span ref={setHere} hidden />
      {editor && here && !opening ? (
        <WordQuoteActions editor={editor} here={here} word={word} />
      ) : null}
    </>
  );
}

/** Shown only while something is not in the file yet. */
function SaveSign({ isSaved }: { readonly isSaved: boolean }) {
  const gt = useGT();
  return (
    <span role="status" className="flex size-6 items-center justify-center">
      {isSaved ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <span role="img" aria-label={gt`Not saved yet`} className="p-2">
                <span className="block size-1.5 rounded-full bg-muted-foreground" />
              </span>
            }
          />
          <TooltipPopup>{gt`Not saved yet`}</TooltipPopup>
        </Tooltip>
      )}
    </span>
  );
}

interface Address {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  /** `isOurs`: this window has something that would be lost without it. */
  readonly onPendingChange: (path: string, pending: boolean, isOurs: boolean) => void;
  /** Goes to the reader, once what is pending is in the file. */
  readonly onRead: () => void;
}

/** A project's Word file, edited in place. The server holds the document and saves it. */
export default function ScientWordSurface({
  environmentId,
  cwd,
  relativePath: path,
  onPendingChange,
  onRead,
}: Address) {
  const send = useAtomCommand(officeSend, { reportFailure: false });
  const [line, setLine] = useState<{
    clientId: string;
    word: WordClient;
    analytics: WordAnalytics;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an editor's line opens and closes with its place on the screen.
  useEffect(() => {
    const clientId = randomUUID();
    const analytics = new WordAnalytics(environmentId, cwd, path);
    const word = new WordClient({
      color: COLORS[Number.parseInt(clientId.slice(0, 6), 16) % COLORS.length]!,
      shelf: wordShelf(`${environmentId}:${cwd}/${path}`),
      send: async (sending) => {
        const result = await send({ environmentId, input: { clientId, ...sending } });
        return result._tag === "Success";
      },
      again: () => officeAgain(clientId),
      onBlocked: (why) => {
        analytics.onBlocked(why);
        if (why.fault !== undefined) reportError(why.fault);
      },
      onAct: analytics.onAct,
      onEdit: analytics.onEdit,
    });
    const see = word.subscribe(() => analytics.see(word.view()));
    const leave = joinOffice(clientId, word);
    // oxlint-disable-next-line react/set-state-in-effect -- What opens here has to close again, also when nothing was rendered.
    setLine({ clientId, word, analytics });
    // The page closes without telling React.
    const close = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) word.close();
    };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      see();
      analytics.close();
      word.close();
      leave();
    };
  }, [cwd, environmentId, path, send]);
  return line === null ? (
    <Opening />
  ) : (
    <WordEditor
      key={line.clientId}
      address={{ environmentId, cwd, relativePath: path, onPendingChange, onRead }}
      clientId={line.clientId}
      word={line.word}
      analytics={line.analytics}
    />
  );
}

const Opening = () => (
  <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
    <Spinner className="size-5" />
  </div>
);

// The editor docks Navigation and refits the page whenever its reservation fits.
// Reserve the viewport for the overlay so it never docks. CSS sizes the visible
// drawer, and the editor keeps its own close-on-pick and shortcut behavior.
export function useWordNavigation() {
  const [open, onOpenChange] = useState(false);
  const [tab, onTabChange] = useState<"headings" | "find" | "goto">("headings");
  const { Navigation } = DocxEditor;
  return {
    paneWidth: useViewportSize().width,
    onOpenChange,
    onTabChange,
    children: (
      <>
        <Navigation.Header />
        <Navigation.Tabs />
        <Navigation.Headings />
        <WordFind active={open && tab === "find"} />
        <Navigation.GoTo />
      </>
    ),
  };
}

/**
 * What holds the file, and whether that is this window's own. A draft waits for this person to
 * decide, which an editor left for the reader cannot offer, so once it is in storage it holds only
 * the open editor. It is there again when the editor is.
 */
export function pendingWord({
  opened,
  isWaiting,
  drafts,
  isKept,
  status,
}: Pick<WordView, "opened" | "isWaiting" | "drafts" | "isKept" | "status">) {
  // A document that never opened here holds nothing of this window.
  if (opened === null) return { pending: false, isOurs: false };
  const hasDrafts = drafts.length > 0;
  return {
    pending: isWaiting || hasDrafts || status?.saved === false,
    isOurs: isWaiting || (hasDrafts && !isKept),
  };
}

/**
 * Registers pending Word edits with the panel's rename and departure guards until saved or
 * unmounted. It does so anew when the view hides or shows, or what is pending becomes this window's
 * own: the panel ignores what only others have pending in an editor that was left.
 */
export function usePendingWord(
  pending: boolean,
  isOurs: boolean,
  onChange: (pending: boolean) => void,
) {
  const hidden = useShelfHidden();
  const where = pending ? `${hidden ? "hidden" : "shown"} ${isOurs ? "ours" : "theirs"}` : null;
  const announce = useEffectEvent(onChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel's guards are told by the view that holds the edits.
  useEffect(() => {
    if (where === null) return;
    announce(true);
    return () => announce(false);
  }, [where]);
}

/**
 * The live connection belongs to this view alone. Keeps it under the reader cache's eviction
 * limits while hidden, and never reuses it for another view or thread. The returned function says
 * whether a comment is being written: it is only in this view, which then stays however many
 * documents are opened after it.
 */
export function useKeptWord(clientId: string, file: Uint8Array | undefined) {
  const place = useShelfPlace();
  const hasUnsentComment = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shelf owns a cache lease for the lifetime of this opened document.
  useEffect(() => {
    if (!place || !file) return;
    const lease = documentCache.acquire(`word-editor:${clientId}`, async () => file.byteLength, {
      size: (bytes) => bytes * 2 + 1024 * 1024,
      dispose: () => {},
    });
    const leave = place.keep({
      hide: (evict, viewBytes) => hasUnsentComment.current || lease.park(evict, viewBytes),
      show: lease.unpark,
    });
    return () => {
      leave();
      lease.release({ discard: true });
    };
  }, [clientId, file, place]);
  return useStableCallback((isUnsent: boolean) => {
    hasUnsentComment.current = isUnsent;
  });
}

function WordEditor(props: {
  readonly address: Address;
  readonly clientId: string;
  readonly word: WordClient;
  readonly analytics: WordAnalytics;
}) {
  const { address, word, clientId, analytics } = props;
  const hidden = useShelfHidden();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- usage reports count only the time a document is on screen.
  useEffect(() => analytics.show(!hidden), [analytics, hidden]);
  const { environmentId, cwd, relativePath: path } = address;
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const navigation = useWordNavigation();
  const fonts = useFonts(packagedFonts());
  const [ruler, setRuler] = useLocalStorage("scient:word-ruler", false, Schema.Boolean);
  const [dismissed, setDismissed] = useState(0);
  // Someone who was suggesting goes on suggesting in the document that takes its place.
  const [mode, setMode] = useState<EditorMode>("edit");
  const { opened, status, drafts, isWaiting, isKept, refused, hasUnread, problem } =
    useSyncExternalStore(word.subscribe, word.view);
  useAtomMount(officeLine({ environmentId, input: { cwd, path, clientId } }));
  const { pending, isOurs } = pendingWord({ opened, isWaiting, drafts, isKept, status });
  usePendingWord(pending, isOurs, (value) => address.onPendingChange(path, value, isOurs));
  const noteUnsentComment = useKeptWord(clientId, opened?.file);
  const [dismissedRecovery, setDismissedRecovery] = useState<string | null>(null);
  const recovery = status?.recoveryWarning && !problem;
  const notice =
    problem ??
    (recovery && dismissedRecovery === opened?.documentId ? undefined : status?.saveProblem);
  const read = (
    <OfficeModeButton
      to="read"
      onPress={() => {
        analytics.toReader();
        word.save();
        address.onRead();
      }}
    />
  );
  // A document that does not open here can still be read.
  if (opened === null)
    return (
      <>
        {read}
        {notice === undefined ? <Opening /> : <FileNotice label={notice} />}
      </>
    );
  const notAdded = status?.notAdded ?? 0;
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      data-scient-word-editor=""
      data-office-editor=""
    >
      {read}
      {notice === undefined ? null : (
        <FileNotice label={notice}>
          {recovery ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setDismissedRecovery(opened.documentId)}
            >{gt`Dismiss`}</Button>
          ) : null}
        </FileNotice>
      )}
      {isKept ? null : (
        <FileNotice
          label={gt`Storage is full. Text that is not in the document yet would be lost on closing.`}
        />
      )}
      {refused === null ? null : (
        <FileNotice
          label={
            refused === "stale"
              ? gt`Not done, because the document had changed.`
              : gt`That could not be done.`
          }
        >
          <Button size="xs" variant="ghost" onClick={word.dismiss}>
            {gt`Dismiss`}
          </Button>
        </FileNotice>
      )}
      {hasUnread ? (
        <FileNotice
          label={gt`An earlier edit could not be shown here. It is still kept in this browser.`}
        >
          <Button size="xs" variant="ghost" onClick={word.dismissUnread}>
            {gt`Dismiss`}
          </Button>
        </FileNotice>
      ) : null}
      {notAdded <= dismissed ? null : (
        <FileNotice
          label={gt`Some changes could not be added.`}
          detail={gt`What was changed outside Scient is in File versions.`}
        >
          <Button size="xs" variant="ghost" onClick={() => setDismissed(notAdded)}>
            {gt`Dismiss`}
          </Button>
        </FileNotice>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <DocxEditor
            key={opened.documentId}
            className="scient-word"
            document={opened.file}
            fonts={fonts}
            modules={opened.modules}
            author={opened.author}
            mode={mode}
            rulers={ruler}
            colorMode={appearance}
            navigation={navigation}
            menu={false}
            title={path.slice(path.lastIndexOf("/") + 1)}
            renderTitleBarRight={() => (
              <>
                <Hands word={word} onLeave={setMode} analytics={analytics} />
                <SaveSign isSaved={!isWaiting && status?.saved !== false} />
                <WordMenus
                  onSave={() => {
                    analytics.save();
                    word.save();
                  }}
                />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toggle
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Ruler`}
                        pressed={ruler}
                        onPressedChange={setRuler}
                      />
                    }
                  >
                    <Ruler />
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Ruler`}</TooltipPopup>
                </Tooltip>
              </>
            )}
          >
            <WordReviewCards
              session={opened.session}
              drafts={drafts}
              onUnsent={noteUnsentComment}
            />
          </DocxEditor>
        </div>
      </div>
    </div>
  );
}

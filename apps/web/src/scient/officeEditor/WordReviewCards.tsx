import {
  REVIEW_PANE_GUTTER,
  ReviewRailContext,
  useCommentDraftRequest,
  useDocxEditor,
  useEditorSnapshot,
  useEditorState,
  useReviewGutter,
} from "@docx-editor.dev/react";
import {
  type OrderedSession,
  reviewCards,
  type WordDraft,
} from "@scientfactory/scient-office/session";
import { useGT } from "gt-react";
import { Check, Copy, MessageSquare, MessageSquarePlus, PencilLine, Reply, X } from "lucide-react";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

export type WordEditor = NonNullable<ReturnType<typeof useDocxEditor>>;
type Item = Exclude<ReturnType<WordEditor["getReviewItems"]>[number], { kind: "custom" }>;

const DRAFT = "draft";
const WIDTH = 256;
const GAP = 8;
const MARKER_WIDTH = 24; // icon-xs

interface Draft {
  readonly pin: ReturnType<WordEditor["retainSelection"]>;
  /** The words it is about. */
  readonly quote: string;
  readonly y: number;
  /** The selection it was started from, to tell when other words are selected. */
  readonly from: string;
  readonly failed: boolean;
}
/** Where the pages stand in what scrolls, and how tall each card is. */
interface Place {
  readonly top: number;
  readonly right: number;
  readonly viewportEnd: number;
  readonly scale: number;
  readonly heights: Readonly<Record<string, number>>;
  /** Where on the pages each of the `beside` paragraphs that are drawn begins and ends. */
  readonly tops: Readonly<Record<string, number>>;
  readonly ends: Readonly<Record<string, number>>;
  /** How tall the cards of each are, if they go above it because there is no room under it. */
  readonly above: Readonly<Record<string, number>>;
}

/** Puts cards beside their words, moving only those that would cover another. */
function stack(cards: ReadonlyArray<{ key: string; y: number; height: number }>, active: string) {
  const tops = new Map<string, number>();
  const pivot = Math.max(
    0,
    cards.findIndex(({ key }) => key === active),
  );
  let below = Number.NEGATIVE_INFINITY;
  for (const { key, y, height } of cards.slice(pivot)) {
    tops.set(key, Math.max(y, below));
    below = tops.get(key)! + height + GAP;
  }
  let above = cards[pivot]?.y ?? 0;
  for (const { key, y, height } of cards.slice(0, pivot).toReversed()) {
    above = Math.min(y, above - height - GAP);
    tops.set(key, above);
  }
  return tops;
}

const sameNumbers = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(b).every(([key, value]) => a[key] === value);
const samePlace = (a: Place | null, b: Place) =>
  a !== null &&
  a.top === b.top &&
  a.right === b.right &&
  a.viewportEnd === b.viewportEnd &&
  a.scale === b.scale &&
  sameNumbers(a.heights, b.heights) &&
  sameNumbers(a.tops, b.tops) &&
  sameNumbers(a.ends, b.ends) &&
  sameNumbers(a.above, b.above);

/**
 * `keys` are the cards that stand beside the text, one on each line, and `beside` the paragraphs
 * that have some of their own, or that the open one is about, each with the keys of those.
 */
function usePlace(
  root: HTMLElement | null,
  editor: WordEditor | null,
  keys: string,
  beside: string,
) {
  const [place, setPlace] = useState<Place | null>(null);
  // Before it is painted: a card that opens may not stand over the words that were clicked.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the editor draws its pages outside React.
  useLayoutEffect(() => {
    const scroller = root?.closest(".docx-editor__scroll-container");
    const pages = scroller?.querySelector(".docx-pages");
    if (!root || !scroller || !pages || editor === null) return;
    const paragraphs = beside === "" ? [] : beside.split("\n").map((each) => each.split("\t"));
    const cards = new Map<string, HTMLElement>();
    const all = new Set(keys.split("\n"));
    // The key of a suggestion has letters in it that no selector can name.
    for (const card of root.querySelectorAll<HTMLElement>("[data-card]"))
      if (all.has(card.dataset.card ?? "")) cards.set(card.dataset.card!, card);
    const measure = () => {
      const page = pages.querySelector(".docx-page")?.getBoundingClientRect();
      if (page === undefined) return;
      const box = scroller.getBoundingClientRect();
      // The review rail starts inside the leading gutter on platforms with classic scrollbars.
      const left = box.left + scroller.clientLeft;
      const [from, scale] = [pages.getBoundingClientRect().top, editor.getRenderScale()];
      const tops: Record<string, number> = {};
      const ends: Record<string, number> = {};
      const above: Record<string, number> = {};
      for (const paragraph of paragraphs) {
        const [id = "", ...own] = paragraph;
        const parts = pages.querySelectorAll(`[data-paragraph-id="${CSS.escape(id)}"]`);
        const boxes = [...parts].map((part) => part.getBoundingClientRect());
        if (boxes.length === 0) continue;
        const [start, end] = [boxes[0]!.top, Math.max(...boxes.map(({ bottom }) => bottom))];
        tops[id] = Math.round((start - from) / scale);
        ends[id] = Math.round((end - from) / scale);
        const tall = own.reduce((sum, key) => sum + (cards.get(key)?.offsetHeight ?? 0) + GAP, 0);
        const hasRoom = box.bottom - end >= tall || start - box.top < tall;
        above[id] = hasRoom ? 0 : tall;
      }
      const next = {
        top: Math.round(from - box.top + scroller.scrollTop),
        right: Math.round(page.right - left + scroller.scrollLeft),
        // Floating cards are positioned in scroll coordinates. Keep the whole
        // card in view even after scrolling across to a distant marker.
        viewportEnd: scroller.clientWidth + scroller.scrollLeft,
        scale,
        tops,
        ends,
        above,
        heights: Object.fromEntries([...cards].map(([key, card]) => [key, card.offsetHeight])),
      };
      setPlace((now) => (samePlace(now, next) ? now : next));
    };
    measure();
    // Gutter changes can resize the usable area without changing the outer box.
    const stopViewport = observeResize(scroller, measure);
    const stopContent = observeResize([pages, ...cards.values()], measure, { box: "border-box" });
    const stop = () => {
      stopViewport();
      stopContent();
    };
    if (paragraphs.length === 0) {
      if (!keys) return stop;
      // A narrow page can scroll horizontally even at minimum zoom. Keep
      // review markers reachable without measuring on ordinary vertical scroll.
      let left = scroller.scrollLeft;
      const follow = () => {
        if (left === scroller.scrollLeft) return;
        left = scroller.scrollLeft;
        measure();
      };
      scroller.addEventListener("scroll", follow, { passive: true });
      return () => {
        scroller.removeEventListener("scroll", follow);
        stop();
      };
    }
    // Only the pages in view are drawn, and what is typed above moves them.
    const drawn = new MutationObserver(measure);
    drawn.observe(pages, { childList: true, subtree: true });
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", measure);
      drawn.disconnect();
      stop();
    };
  }, [beside, editor, keys, root]);
  return place;
}

const itemsIn = (editor: WordEditor | null, session: OrderedSession) =>
  reviewCards(editor?.getReviewItems() ?? [], session.window).filter(
    (item): item is Item => item.kind !== "custom",
  );
const isReply = (item: Item) =>
  item.kind === "comment" && (item.parentId !== undefined || item.parentRevisionId !== undefined);
const isThread = (item: Item) => !isReply(item) && item.anchorY !== null;

/** Opens the cards for what a file has when it opens, and when there are more of them. */
function useOpenForNew(
  editor: WordEditor | null,
  session: OrderedSession,
  open: boolean,
  count: number,
) {
  const last = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- comments and suggestions also arrive from others.
  useEffect(() => {
    if (editor !== null && !open && count > last.current) {
      // What was just typed may be a draft instead. It is no suggestion then.
      session.flushPendingJournals();
      if (itemsIn(editor, session).filter(isThread).length <= last.current) return;
      editor.exec({ type: "toggleReviewPane" });
    }
    last.current = count;
  }, [count, editor, open, session]);
}

/** Writes a comment or a reply. What was typed stays until it is in the document. */
function CommentForm(props: {
  readonly quote?: string;
  /** Why it was not added. */
  readonly problem: string | null;
  readonly onSubmit: (text: string) => void;
  readonly onClose: () => void;
  /** What is written and not sent, or null. */
  readonly onUnsent: (text: string | null) => void;
}) {
  const { quote, problem, onSubmit, onClose, onUnsent } = props;
  const gt = useGT();
  const [text, setText] = useState("");
  const isUnsent = text.trim() !== "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the document keeps the text until it is sent or given up.
  useEffect(() => onUnsent(isUnsent ? text : null), [isUnsent, onUnsent, text]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sent or given up, the form goes.
  useEffect(() => () => onUnsent(null), [onUnsent]);
  const submit = () => {
    if (isUnsent) onSubmit(text);
  };
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {quote ? (
        <p
          dir="auto"
          className="line-clamp-2 border-border border-s-2 ps-2 text-muted-foreground text-xs"
        >
          {quote}
        </p>
      ) : null}
      <Textarea
        autoFocus
        dir="auto"
        aria-label={gt`Comment`}
        size="sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape" && text === "") onClose();
        }}
      />
      {problem === null ? null : (
        <p role="alert" className="text-destructive text-xs">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={onClose}>{gt`Cancel`}</Button>
        <Button size="xs" type="submit" disabled={!isUnsent}>{gt`Comment`}</Button>
      </div>
    </form>
  );
}

function ItemBody({ editor, item }: { readonly editor: WordEditor; readonly item: Item }) {
  const gt = useGT();
  const revision = item.kind === "revision";
  return (
    <div className="group/item flex flex-col gap-0.5" data-review={item.kind}>
      <div className="flex items-center gap-0.5">
        <span className="me-auto truncate text-muted-foreground text-xs">{item.author}</span>
        {revision ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Accept`}
            onClick={() => editor.acceptReviewItem(item.key)}
          >
            <Check />
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={revision ? gt`Reject` : gt`Delete`}
          onClick={() =>
            revision ? editor.rejectReviewItem(item.key) : editor.deleteReviewItem(item.key)
          }
        >
          <X />
        </Button>
      </div>
      <button
        type="button"
        className="-mx-1 wrap-break-word rounded-sm px-1 text-start"
        dir="auto"
        onClick={() => editor.setActiveReviewItem(item.key)}
      >
        {!revision ? (
          item.text
        ) : (
          <>
            {item.replacedText ? <del className="opacity-60">{item.replacedText}</del> : null}{" "}
            {item.revisionKind === "delete" ? (
              <del className="opacity-60">{item.text}</del>
            ) : (
              <ins>{item.text}</ins>
            )}
          </>
        )}
      </button>
    </div>
  );
}

/** What someone wrote while somebody else was writing there. It is in no file yet. */
function DraftBody(props: { readonly draft: WordDraft; readonly onDiscard: () => void }) {
  const { draft, onDiscard } = props;
  const { text } = draft;
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex flex-col gap-0.5" data-review="draft">
      <div className="flex items-center gap-0.5">
        <span className="me-auto truncate text-muted-foreground text-xs">
          {draft.waits ? gt`Waiting` : gt`Not added`}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Copy`}
          onClick={() => copyToClipboard(text, undefined)}
        >
          {isCopied ? <Check /> : <Copy />}
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Discard`} onClick={onDiscard}>
          <X />
        </Button>
      </div>
      <p dir="auto" className="wrap-break-word whitespace-pre-wrap">
        {text}
      </p>
    </div>
  );
}

/**
 * Comments and suggested changes, from everyone in the document, each beside its words. Where the
 * window has no room beside the page, a small button stands there and the card opens over the page.
 */
export function WordReviewCards(props: {
  readonly session: OrderedSession;
  readonly drafts: ReadonlyArray<WordDraft>;
  /** Whether a comment is typed that was not sent. */
  readonly onUnsent?: (isUnsent: boolean) => void;
}) {
  const { session, drafts, onUnsent } = props;
  const gt = useGT();
  const editor = useDocxEditor();
  const rail = useContext(ReviewRailContext);
  const roomy = useReviewGutter().inlineEnd === REVIEW_PANE_GUTTER;
  const open = useEditorState((snapshot) => snapshot.reviewPaneOpen ?? true);
  // The cards mount before the pages of a document that is still opening, and measure once they are in.
  const opening = useEditorState(({ isLoading, isOpening }) => isLoading || isOpening === true);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [replying, setReplying] = useState<{ key: string; failed: boolean } | null>(null);
  useEditorSnapshot(editor);
  const noteUnsent = useStableCallback((text: string | null) => {
    session.write(text);
    onUnsent?.(text !== null);
  });

  const register = rail?.register;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the editor keeps room beside the page while cards can stand there.
  useEffect(() => register?.(), [register]);

  const startDraft = () => {
    if (editor === null) return;
    // With a draft open, the text typed so far moves to the words selected now.
    const y = editor.getSelectionPlacement()?.anchorY;
    if (y === undefined) return;
    if (draft?.pin) editor.releaseSelection(draft.pin);
    setReplying(null);
    setDraft({
      pin: editor.retainSelection(),
      quote: editor.query({ type: "selectedText" }).trim(),
      y,
      from: JSON.stringify(editor.getSelectionRange()),
      failed: false,
    });
    root?.querySelector("textarea")?.focus();
  };
  const closeDraft = () => {
    if (draft?.pin) editor?.releaseSelection(draft.pin);
    setDraft(null);
    editor?.focus();
  };
  const closeReply = () => {
    setReplying(null);
    editor?.focus();
  };
  useCommentDraftRequest(startDraft);

  const items = itemsIn(editor, session);
  const threads = items.filter(isThread);
  useOpenForNew(editor, session, open, threads.length);
  const active = draft !== null ? DRAFT : (threads.find((item) => item.isActive)?.key ?? "");
  const selected = editor?.getSelectionPlacement() ?? null;
  const kept = drafts.map((each, at) => {
    const id = session.window?.localOf(each.paragraph) ?? each.paragraph;
    return { key: `kept:${each.edit}:${at}`, id, draft: each };
  });
  // Over the page, the card that is open is about the paragraph where the cursor is.
  const here = (roomy ? undefined : editor?.getSelectionRange()?.head.blockId) ?? "";
  const canAdd =
    selected !== null &&
    (draft === null
      ? roomy || (active === "" && !kept.some(({ id }) => id === here))
      : draft.from !== JSON.stringify(editor?.getSelectionRange()));
  const place = usePlace(
    root,
    opening ? null : editor,
    [
      ...(open ? threads.map(({ key }) => key) : []),
      ...kept.map(({ key }) => key),
      ...(draft === null ? [] : [DRAFT]),
    ].join("\n"),
    [...new Set([...kept.map(({ id }) => id), active === "" ? "" : here])]
      .filter((id) => id !== "")
      .map((id) => {
        const own = kept.flatMap((each) => (each.id === id ? [each.key] : []));
        return [id, ...own, ...(id === here && active !== "" ? [active] : [])].join("\t");
      })
      .join("\n"),
  );
  const inThread = { isAway: false, kept: null };
  const [starts, ends] = [place?.tops ?? {}, place?.ends ?? {}];
  /** The paragraph that a card over the page would cover. It goes under or above that. */
  const over = (key: string, y: number) =>
    key === active && y >= (starts[here] ?? Infinity) - 1 && y <= (ends[here] ?? 0) ? here : "";
  const places = [
    ...(open
      ? threads.map((item) => {
          const id = over(item.key, item.anchorY!);
          return { key: item.key, id, y: item.anchorY!, item, ...inThread };
        })
      : []),
    ...kept.map(({ key, id, draft: each }) => ({
      key,
      id: roomy ? "" : id,
      // Its paragraph may be gone, or on a page that is not drawn now.
      y: place?.tops[id] ?? 0,
      isAway:
        id !== "" &&
        session.window?.shown.node(each.paragraph) !== undefined &&
        place?.tops[id] === undefined,
      item: null,
      kept: each,
    })),
    ...(draft === null
      ? []
      : [{ key: DRAFT, id: over(DRAFT, draft.y), y: draft.y, item: null, ...inThread }]),
  ]
    .map((each) => {
      const tall = place?.above[each.id] ?? 0;
      const y = tall > 0 ? starts[each.id]! - tall / place!.scale : ends[each.id];
      return { ...each, y: y ?? each.y };
    })
    .sort((a, b) => a.y - b.y);
  const isCard = (key: string) => roomy || key === active;

  const heightOf = (key: string) => place?.heights[key] ?? 0;
  const toY = (y: number) => (place === null ? 0 : place.top + y * place.scale);
  const tops = stack(
    places
      .filter(({ isAway }) => !isAway)
      .map(({ key, y }) => ({ key, y: toY(y), height: heightOf(key) })),
    active,
  );
  const beside = (place?.right ?? 0) + GAP;
  const within = Math.min(beside, (place?.viewportEnd ?? 0) - WIDTH - GAP);
  const card = (key: string, children: ReactNode) => {
    const at = places.findIndex((each) => each.key === key);
    const { id } = places[at]!;
    const top = tops.get(key) ?? 0;
    // Under a paragraph that ends below what is in view, it stays at the lower edge.
    const from = starts[id] === undefined ? top : Math.min(top, toY(starts[id]));
    const next = places.slice(at + 1).filter((each) => id !== "" && each.id === id);
    const bottom = next.reduce((sum, each) => sum + heightOf(each.key) + GAP, GAP);
    return (
      <div
        key={key}
        className={`pointer-events-none absolute z-10 flex flex-col justify-end ${tops.has(key) ? "" : "invisible"}`}
        style={{
          top: from,
          minHeight: top - from + heightOf(key),
          insetInlineStart: roomy ? beside : within,
          width: WIDTH,
        }}
      >
        <div
          data-card={key}
          className={`pointer-events-auto sticky rounded-lg border bg-popover p-2 text-popover-foreground text-sm ${key === active ? "border-ring/40 shadow-md" : "border-border shadow-xs"}`}
          style={{ bottom }}
        >
          {children}
        </div>
      </div>
    );
  };
  if (editor === null) return null;
  return (
    <div
      ref={setRoot}
      className="absolute start-0 top-0"
      data-scient-word-review=""
      hidden={place === null}
    >
      {places.map(({ key, item, kept: own }) => {
        if (own !== null)
          return card(key, <DraftBody draft={own} onDiscard={() => session.discard(own)} />);
        if (item === null)
          return card(
            key,
            <CommentForm
              quote={draft!.quote}
              problem={draft!.failed ? gt`Not added. Select the words again.` : null}
              onSubmit={(text) => {
                if (editor.addComment(text).ok) closeDraft();
                else setDraft({ ...draft!, failed: true });
              }}
              onClose={closeDraft}
              onUnsent={noteUnsent}
            />,
          );
        if (!isCard(key))
          return (
            <div
              key={key}
              data-card={key}
              className="absolute z-10"
              style={{
                top: tops.get(key),
                insetInlineStart: Math.min(beside, (place?.viewportEnd ?? 0) - GAP - MARKER_WIDTH),
              }}
            >
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={item.kind === "comment" ? gt`Comment` : gt`Suggestion`}
                onClick={() => editor.setActiveReviewItem(key)}
              >
                {item.kind === "comment" ? <MessageSquare /> : <PencilLine />}
              </Button>
            </div>
          );
        return card(
          key,
          <div className="flex flex-col gap-2">
            <ItemBody editor={editor} item={item} />
            {items
              .filter((reply) => item.replyIds.includes(reply.id) && isReply(reply))
              .map((reply) => (
                <div key={reply.key} className="border-border border-t pt-1">
                  <ItemBody editor={editor} item={reply} />
                </div>
              ))}
            {replying?.key === key ? (
              <CommentForm
                problem={replying.failed ? gt`Not added.` : null}
                onSubmit={(text) => {
                  if (editor.replyToReviewItem(key, text).ok) closeReply();
                  else setReplying({ key, failed: true });
                }}
                onClose={closeReply}
                onUnsent={noteUnsent}
              />
            ) : key === active ? (
              <div className="flex">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setReplying({ key, failed: false })}
                >
                  <Reply />
                  {gt`Reply`}
                </Button>
              </div>
            ) : null}
          </div>,
        );
      })}
      {!canAdd ? null : (
        <div
          className="absolute z-20"
          style={{
            top: toY(selected.anchorY),
            insetInlineStart: beside - GAP - 36,
          }}
        >
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Add comment`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={startDraft}
          >
            <MessageSquarePlus />
          </Button>
        </div>
      )}
    </div>
  );
}

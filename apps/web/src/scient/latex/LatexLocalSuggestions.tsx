import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import type { Editor } from "@tiptap/core";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { ReviewMapping } from "./latexReviewMapping";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import {
  overlaps,
  privateExample,
  selectionRequest,
  validateSuggestion,
  type Request,
  type Result,
  type Task,
} from "./latexPrivateSuggestions";

type Bound = NonNullable<ReturnType<ReviewMapping["inspect"]>>;
// Keep short-lived selection tickets, never complete historical drafts or
// saved versions. Hash only on explicit selection, generation and decisions.
function ticket({ anchor, ...range }: Bound) {
  const { source, saved, ...address } = anchor;
  const digest = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));
  return {
    ...range,
    anchor: {
      ...address,
      fingerprint: digest(source),
      savedRevision: saved?.revision,
      savedFingerprint: saved && (saved.source === source ? "same" : digest(saved.source)),
    },
  };
}
type Hit = ReturnType<typeof ticket>;
type Card = {
  id: number;
  hit: Hit;
  task: Task;
  result: Result;
  state: "pending" | "accepted" | "declined" | "refused";
};

function current(map: ReviewMapping | null, hit: Hit) {
  const next = map?.inspect(hit.start, hit.end);
  return next && JSON.stringify(ticket(next)) === JSON.stringify(hit) ? next : null;
}

function Passage({ hit }: { hit: Hit }) {
  return (
    <div className="break-words">
      <bdi className="text-muted-foreground">
        {hit.anchor.path} · {hit.anchor.from}–{hit.anchor.to}
      </bdi>
      {hit.text && (
        <div dir="auto" className="whitespace-pre-wrap">
          {hit.text}
        </div>
      )}
    </div>
  );
}

async function runLocalExample(
  request: Request,
  signal: AbortSignal,
  onResponse: (raw: string) => void,
  onFailure: () => void,
  onFinish: () => void,
) {
  try {
    const raw = await privateExample(request, signal);
    if (!signal.aborted) onResponse(raw);
  } catch {
    if (!signal.aborted) onFailure();
  } finally {
    onFinish();
  }
}

// Session-only sibling of local review. Deliberately no persistence or chat
// client. Nothing from the review store or the physical snapshot enters a request.
export function LatexLocalSuggestions(props: {
  editor: Editor;
  visible: boolean;
  focusRequest: number;
  version: string;
  mapping: () => ReviewMapping | null;
  apply: (edit: LatexSourceEdit) => boolean;
  source: (hit: Bound) => boolean;
  close: () => void;
}) {
  const gt = useGT();
  const titles: Record<Task, string> = {
    rewrite: gt`Rewrite`,
    shorten: gt`Shorten`,
    explain: gt`Explain`,
    hebrew: gt`Translate to Hebrew`,
    english: gt`Translate to English`,
    notation: gt`Check notation`,
    references: gt`Check references`,
    theorem: gt`Draft theorem`,
    equation: gt`Suggest equation`,
    cross: gt`Compare excerpts`,
  };
  const panel = useRef<HTMLElement>(null);
  const focused = useRef(0);
  // MathLive can collapse a block selection as focus leaves it. Remember
  // only the selected node and its position for explicitly labelled, read-only
  // navigation. Never infer a slot from an adjacent paragraph.
  const display = useRef<{ start: number; node: object; end: number } | null>(null);
  const active = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<Task>("rewrite");
  const [target, setTarget] = useState<Hit | null>(null);
  const [related, setRelated] = useState<Hit | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [message, setMessage] = useState("");
  const stale = gt`Selection or version changed. Select the passage and generate again.`;
  const stop = () => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  };

  const retireSuggestions = useEffectEvent((_version: string, _visible: boolean) => {
    display.current = null;
    if (active.current) {
      stop();
      setMessage(stale);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Abort the suggestion request when the document or panel changes.
  useLayoutEffect(
    () => retireSuggestions(props.version, props.visible),
    [props.version, props.visible],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the request on unmount.
  useLayoutEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Handle explicit focus requests in the panel DOM.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!props.visible || !el) return;
    if (props.focusRequest !== focused.current) {
      focused.current = props.focusRequest;
      el.focus({ preventScroll: true });
    }
    const remember = () => {
      const { from, to, empty, $from } = props.editor.state.selection;
      if (empty) return;
      const node = $from.nodeAfter;
      display.current =
        node?.type.name === "latexDisplayMath" && from + node.nodeSize === to
          ? { start: from, end: to, node }
          : null;
    };
    remember();
    props.editor.on("selectionUpdate", remember);
    return () => {
      props.editor.off("selectionUpdate", remember);
    };
  }, [props.visible, props.focusRequest, props.editor]);

  const select = () => {
    stop();
    const map = props.mapping();
    const { from, to } = props.editor.state.selection;
    const hit = map?.inspect(from, to) ?? null;
    const previous = display.current;
    if (
      !hit &&
      from === to &&
      previous &&
      previous.end <= props.editor.state.doc.content.size &&
      props.editor.state.doc.nodeAt(previous.start) === previous.node
    ) {
      const prior = map?.inspect(previous.start, previous.end);
      if (prior?.kind === "protected") {
        setTarget(ticket(prior));
        setMessage(gt`Protected object. Last selected display, read only. No request was made.`);
        return;
      }
    }
    setTarget(hit && ticket(hit));
    setMessage(
      !hit
        ? gt`Select a single prose run or a whole object. Use the footer for other source ranges.`
        : hit.kind === "protected"
          ? gt`Protected object. Read only. No request was made.`
          : "",
    );
  };
  const generate = async () => {
    stop();
    if (!target || target.kind === "protected") return;
    const map = props.mapping();
    if (
      !current(map, target) ||
      (task === "cross" &&
        (!related || !current(map, related) || overlaps(target.anchor, related.anchor)))
    )
      return setMessage(stale);
    const request = selectionRequest(task, target.text, related?.text);
    if (!request || cards.length >= 8) return setMessage(gt`Clear finished suggestions first.`);
    if (
      cards.some(
        (c) =>
          c.result.kind === "edit" &&
          c.state === "pending" &&
          c.hit.anchor.fingerprint === target.anchor.fingerprint &&
          c.hit.anchor.revision === target.anchor.revision &&
          c.hit.anchor.savedRevision === target.anchor.savedRevision &&
          c.hit.anchor.savedFingerprint === target.anchor.savedFingerprint &&
          overlaps(c.hit.anchor, target.anchor),
      )
    )
      return setMessage(gt`Review the overlapping suggestion first.`);
    const controller = new AbortController();
    active.current = controller;
    const id = sequence.current + 1;
    sequence.current = id;
    setMessage("");
    setBusy(true);
    await runLocalExample(
      request,
      controller.signal,
      (raw) => {
        if (active.current !== controller) return;
        const result = validateSuggestion(raw, request, target.kind);
        if (!result) return setMessage(gt`Invalid response. Nothing was applied.`);
        setCards((previous) => [
          { id, hit: target, task, result, state: "pending" } as Card,
          ...previous,
        ]);
        setMessage(gt`Ready for review. Nothing applied.`);
      },
      () => setMessage(gt`Local example failed. Nothing was applied.`),
      () => {
        if (active.current === controller) stop();
      },
    );
  };
  const decide = (card: Card, accept: boolean) => {
    if (card.state !== "pending") return;
    let state: Card["state"] = "declined";
    if (accept) {
      if (card.result.kind !== "edit") return;
      const map = props.mapping();
      const bound = current(map, card.hit);
      const edit = map && bound && map.proposal(bound, card.result.text);
      state = edit && props.apply(edit) ? "accepted" : "refused";
    }
    setCards((previous) =>
      previous.map((item) => (item.id === card.id ? { ...item, state } : item)),
    );
    setMessage(
      state === "refused"
        ? stale
        : state === "accepted"
          ? gt`Accepted into the document draft. Undo is available.`
          : gt`Dismissed without editing.`,
    );
  };
  const reveal = (hit: Hit) => {
    const bound = current(props.mapping(), hit);
    if (!bound || !props.source(bound)) setMessage(stale);
  };
  const clear = () => {
    stop();
    display.current = null;
    setCards([]);
    setTarget(null);
    setRelated(null);
    setMessage("");
  };
  return (
    <section
      ref={panel}
      hidden={!props.visible}
      tabIndex={-1}
      aria-label={gt`Local suggestions`}
      className="scient-latex-dock-tool p-3 text-xs text-foreground outline-none [&_button]:rounded [&_button]:border [&_button]:px-2 [&_button]:py-1 [&_button:disabled]:opacity-50"
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          props.close();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          <T>Local suggestions</T>
        </strong>
        <span>
          <T>Private demo · No model or network</T>
        </span>
        <button type="button" className="ms-auto" onClick={props.close}>
          <T>Close suggestions</T>
        </button>
      </div>
      <p className="my-1 text-muted-foreground">
        <T>Selected excerpts only. Kept in memory until cleared or the editor closes.</T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={select}>
          <T>Use selection</T>
        </button>
        <select
          aria-label={gt`Suggestion action`}
          className="rounded border bg-background p-1"
          value={task}
          onChange={(e) => {
            stop();
            setTask(e.target.value as Task);
            setMessage("");
          }}
        >
          {Object.entries(titles).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!target || target.kind === "protected" || (task === "cross" && !related)}
          onClick={generate}
        >
          <T>Generate locally</T>
        </button>
        {busy && (
          <button
            type="button"
            onClick={() => {
              stop();
              setMessage(gt`Cancelled`);
            }}
          >
            <T>Cancel request</T>
          </button>
        )}
        <button type="button" onClick={clear}>
          <T>Clear session</T>
        </button>
      </div>
      {target && (
        <div className="my-2">
          <Passage hit={target} />
          <button type="button" onClick={() => reveal(target)}>
            <T>Locate in Source</T>
          </button>
          {task === "cross" && target.kind !== "protected" && (
            <button
              type="button"
              onClick={() => {
                stop();
                setRelated(target);
                setTarget(null);
                setMessage("");
              }}
            >
              <T>Pin as related excerpt</T>
            </button>
          )}
        </div>
      )}
      {task === "cross" && related && (
        <div>
          <T>Related excerpt</T>
          <Passage hit={related} />
          <button
            type="button"
            onClick={() => {
              stop();
              setRelated(null);
            }}
          >
            <T>Remove excerpt</T>
          </button>
        </div>
      )}
      <div role="status">{busy ? gt`Generating locally…` : message}</div>
      {cards.map((card) => (
        <article key={card.id} className="mt-2 grid gap-1 border-t pt-2">
          <strong>
            {titles[card.task]} · {card.state}
          </strong>
          <Passage hit={card.hit} />
          <p dir="auto" className="whitespace-pre-wrap break-words">
            {card.result.text}
          </p>
          <div className="flex flex-wrap gap-2">
            {card.state === "pending" && (
              <>
                {card.result.kind === "edit" && (
                  <button type="button" onClick={() => decide(card, true)}>
                    <T>Accept change</T>
                  </button>
                )}
                <button type="button" onClick={() => decide(card, false)}>
                  {card.result.kind === "edit" ? gt`Reject change` : gt`Dismiss advice`}
                </button>
              </>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}

import { memo, useLayoutEffect, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import { withOccurrenceKeys } from "./latexOccurrenceKeys";
import type { Editor } from "@tiptap/core";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import type { ReviewMapping } from "./latexReviewMapping";
import {
  type Anchor,
  type ReviewItem,
  type ReviewFile,
  excerpt,
  locate,
  openReview,
  plainReviewText,
  reviewPlan,
  sameVersion,
  versionDifference,
  windowAt,
} from "./latexReview";

type Draft =
  | { kind: "comment" | "suggestion"; anchor: Anchor }
  | { kind: "reply" | "reattach"; item: ReviewItem; anchor: Anchor };

function Context({ anchor }: { anchor: Anchor }) {
  const around = windowAt(anchor);
  return (
    <div className="break-words whitespace-pre-wrap" dir="auto">
      {anchor.source.slice(around.from, anchor.from)}
      <mark>{excerpt(anchor) || "│"}</mark>
      {anchor.source.slice(anchor.to, around.to)}
    </div>
  );
}

const Difference = memo(function Difference({ base, current }: { base: string; current: string }) {
  const diff = versionDifference(base, current);
  return (
    <pre className="whitespace-pre-wrap break-words">
      {diff.start} · <del>{diff.before}</del> <ins>{diff.after}</ins>
    </pre>
  );
});

async function withReviewLock(
  key: string,
  commit: () => void,
  onFailure: () => void,
  onFinish: () => void,
) {
  try {
    await navigator.locks.request(key, { ifAvailable: true }, (lock) => {
      if (!lock) throw Error();
      commit();
    });
  } catch {
    onFailure();
  } finally {
    onFinish();
  }
}

export function LatexLocalReview(props: {
  scope: string;
  editor: Editor;
  mapping: () => ReviewMapping | null;
  apply: (edit: LatexSourceEdit) => boolean;
  close: () => void;
  visible: boolean;
  focusRequest: number;
}) {
  const gt = useGT();
  const ref = useRef<HTMLElement>(null);
  const focused = useRef(0);
  const read = () => {
    try {
      return openReview(props.scope, localStorage);
    } catch {
      return null;
    }
  };
  const [store, setStore] = useState(read);
  const [rows, setRows] = useState(store?.items ?? []);
  const [reviewer, setReviewer] = useState("A");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [comparison, setComparison] = useState<{
    file: ReviewFile;
    canApply: boolean;
    locations: Map<string, Anchor | null>;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [archive, setArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const selection = rows.filter((item) => selected.includes(item.id));
  const stale = gt`The selected text or file changed. Compare again or reattach.`;
  const failed = gt`Local review could not be updated. The review limit is 4 MiB. Check storage or reload the review. Copy unsaved text before leaving.`;
  const unavailable = gt`Select a single literal prose run or place the caret in prose. Math, code and uncertain ranges are protected.`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Handle explicit focus requests in the review panel DOM.
  useLayoutEffect(() => {
    if (!props.visible) return;
    if (focused.current !== props.focusRequest) {
      focused.current = props.focusRequest;
      ref.current?.focus({ preventScroll: true });
    }
  }, [props.visible, props.focusRequest]);

  const reset = () => {
    setConfirmClear(false);
    setComparison(null);
    setSelected([]);
    setMessage("");
  };
  const change = async (write: (save: (items: ReviewItem[]) => void) => void) => {
    if (!store || busy) return;
    setBusy(true);
    await withReviewLock(
      store.key,
      () => {
        if (!ref.current?.isConnected || ref.current.hidden) throw Error();
        write((next) => {
          store.save(next);
          setRows(next);
          reset();
        });
      },
      () => setMessage(failed),
      () => setBusy(false),
    );
  };

  const start = (kind: Draft["kind"], item?: ReviewItem) => {
    reset();
    const { from, to } = props.editor.state.selection;
    const anchor = kind === "reply" ? item?.anchor : props.mapping()?.capture(from, to)?.anchor;
    if (!anchor || (kind === "reattach" && item?.anchor.path !== anchor.path)) {
      setMessage(unavailable);
      return;
    }
    if (kind === "reply" || kind === "reattach") {
      if (!item) return;
      setDraft({ kind, item, anchor });
    } else setDraft({ kind, anchor });
    setText(kind === "suggestion" ? excerpt(anchor) : "");
  };

  const post = () =>
    change((save) => {
      if (!draft) return;
      const { kind, anchor } = draft;
      const current = props.mapping()?.file(anchor.path);
      if (kind !== "reply" && (!current || !sameVersion(anchor, current))) {
        setMessage(stale);
        return;
      }
      if ("item" in draft) {
        if (!rows.includes(draft.item)) return setMessage(stale);
        save(
          rows.map((item) =>
            item.id !== draft.item.id
              ? item
              : kind === "reply"
                ? { ...item, replies: [...item.replies, { author: reviewer, text }] }
                : { ...item, anchor, status: "open" },
          ),
        );
      } else {
        save([
          ...rows,
          {
            id: String(rows.length + 1),
            author: reviewer,
            anchor,
            status: "open",
            replies: [],
            note: kind === "comment" ? text : "",
            replacement: kind === "suggestion" ? text : null,
          },
        ]);
      }
      setDraft(null);
      setText("");
      setMessage(gt`Recorded locally. The document is unchanged.`);
    });

  const jump = (item: ReviewItem) => {
    const mapping = props.mapping();
    const current = mapping?.file(item.anchor.path);
    const anchor = current && locate(item.anchor, current);
    const hit = anchor && mapping?.resolve(anchor);
    if (!hit) return setMessage(stale);
    props.editor.commands.setTextSelection({ from: hit.start, to: hit.end });
    props.editor.commands.scrollIntoView();
    setMessage("");
  };

  const compare = () => {
    const path = selection[0]?.anchor.path;
    if (!path || selection.some((item) => item.anchor.path !== path)) {
      setMessage(gt`Review one physical file at a time.`);
      return;
    }
    const current = props.mapping()?.file(path);
    // Capture this preview once. Applying still validates the current file and
    // rebuilds the edits before changing anything.
    setComparison(
      current
        ? {
            file: current,
            canApply: !!reviewPlan(selection, current),
            locations: new Map(
              selection.map((item) => [item.id, locate(item.anchor, current)] as const),
            ),
          }
        : null,
    );
    setMessage(current ? "" : stale);
  };

  const decide = (accept: boolean) =>
    change((save) => {
      if (!comparison) return;
      const update = (status: ReviewItem["status"]) =>
        rows.map((row) => (selected.includes(row.id) ? { ...row, status } : row));
      if (!accept) {
        save(update("rejected"));
        return;
      }
      const mapping = props.mapping();
      const current = mapping?.file(comparison.file.path);
      if (!mapping || !current || !sameVersion(comparison.file, current)) {
        setComparison(null);
        setMessage(stale);
        return;
      }
      const changes = reviewPlan(selection, current);
      const edit = changes && mapping.prepare(changes);
      if (!edit) return setMessage(unavailable);
      // An interrupted decision is inspectable and cannot be applied twice.
      save(update("applying"));
      const accepted = props.apply(edit);
      save(update(accepted ? "accepted" : "open"));
      setMessage(accepted ? gt`Accepted into the draft. Use Undo to reverse the change.` : stale);
    });

  return (
    <section
      ref={ref}
      hidden={!props.visible}
      tabIndex={-1}
      aria-label={gt`Local review`}
      className="scient-latex-dock-tool p-3 text-xs text-foreground outline-none [&_button]:rounded [&_button]:border [&_button]:px-2 [&_button]:py-1 [&_button:disabled]:opacity-50"
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          e.preventDefault();
          props.close();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          <T>Local review</T>
        </strong>
        <label>
          <T>Reviewer</T>{" "}
          <select
            className="bg-background"
            disabled={!!draft || busy}
            value={reviewer}
            onChange={(e) => setReviewer(e.target.value)}
          >
            <option>A</option>
            <option>B</option>
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !!draft}
          onClick={() => {
            const next = read();
            if (!next) return setMessage(failed);
            reset();
            setStore(next);
            setRows(next.items);
          }}
        >
          <T>Reload review</T>
        </button>
        <button type="button" className="ms-auto" onClick={props.close}>
          <T>Close review</T>
        </button>
      </div>
      <p className="my-1 text-muted-foreground">
        <T>
          This device stores your notes and a full copy of each file version you review, up to 4 MiB
          per review.
        </T>
      </p>
      {rows.length > 0 &&
        !draft &&
        (confirmClear ? (
          <div className="flex flex-wrap items-center gap-2">
            <T>Delete all notes and saved review copies? Your manuscript stays unchanged.</T>
            <button type="button" disabled={busy} onClick={() => void change((save) => save([]))}>
              <T>Delete review</T>
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>
              <T>Cancel</T>
            </button>
          </div>
        ) : (
          <button type="button" disabled={busy} onClick={() => setConfirmClear(true)}>
            <T>Delete local review</T>
          </button>
        ))}
      <div role="status" className="my-1">
        {!store ? failed : message}
      </div>
      <fieldset disabled={busy || !store}>
        {draft ? (
          <div className="grid gap-2">
            <bdi>
              {draft.anchor.path} · {draft.anchor.from}–{draft.anchor.to}
            </bdi>
            {draft.kind === "reattach" && <Context anchor={draft.item.anchor} />}
            <Context anchor={draft.anchor} />
            {draft.kind !== "reattach" && (
              <textarea
                autoFocus
                dir="auto"
                aria-label={gt`Review text`}
                className="resize-y rounded border bg-background p-2"
                value={text}
                spellCheck={false}
                maxLength={draft.kind === "suggestion" ? 512 : 4000}
                onChange={(e) => setText(e.target.value)}
              />
            )}
            {draft.kind === "suggestion" && (
              <span>
                <T>Plain prose only. Leave empty to propose a deletion.</T>
              </span>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={
                  draft.kind === "suggestion"
                    ? !plainReviewText(text) || text === excerpt(draft.anchor)
                    : draft.kind !== "reattach" && !text.trim()
                }
                onClick={post}
              >
                {draft.kind === "reattach" ? gt`Confirm new anchor` : gt`Save to review`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setText("");
                  reset();
                }}
              >
                <T>Cancel</T>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => start("comment")}>
                <T>Add comment</T>
              </button>
              <button type="button" onClick={() => start("suggestion")}>
                <T>Suggest change</T>
              </button>
              <button
                type="button"
                onClick={() => {
                  reset();
                  setArchive(!archive);
                }}
              >
                {archive ? gt`Show open` : gt`Show history`}
              </button>
              <button type="button" disabled={!selection.length} onClick={compare}>
                <T>Compare selected</T>
              </button>
            </div>
            {comparison && (
              <div className="my-2 grid gap-2 rounded bg-muted p-2">
                <strong>
                  {comparison.file.path} · {selection.length}
                </strong>
                {comparison.file.saved && (
                  <details>
                    <summary>
                      <T>Last acknowledged version</T>
                    </summary>
                    <p className="break-all">{comparison.file.saved.revision}</p>
                    {comparison.file.saved.source === comparison.file.source ? (
                      <T>Same as current text</T>
                    ) : (
                      <Difference
                        base={comparison.file.saved.source}
                        current={comparison.file.source}
                      />
                    )}
                  </details>
                )}
                {selection.map((item) => {
                  const current = comparison.locations.get(item.id);
                  return (
                    <div key={item.id}>
                      <div>
                        <T>Base</T> · {item.anchor.from} <Context anchor={item.anchor} />
                      </div>
                      <div>
                        <T>Current</T>{" "}
                        {current ? <Context anchor={current} /> : gt`Anchor conflict`}
                      </div>
                      {item.anchor.source !== comparison.file.source && (
                        <details>
                          <summary>
                            <T>Changes since review</T>
                          </summary>
                          <Difference base={item.anchor.source} current={comparison.file.source} />
                        </details>
                      )}
                      <div>
                        <T>Proposed</T> · <ins>{item.replacement || gt`Delete selection`}</ins>
                      </div>
                    </div>
                  );
                })}
                {!comparison.canApply && (
                  <strong>
                    <T>Stale or overlapping changes. Review separately or reattach.</T>
                  </strong>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!comparison.canApply}
                    onClick={() => decide(true)}
                  >
                    <T>Accept selected</T>
                  </button>
                  <button type="button" onClick={() => decide(false)}>
                    <T>Reject selected</T>
                  </button>
                  <button type="button" onClick={reset}>
                    <T>Cancel comparison</T>
                  </button>
                </div>
              </div>
            )}
            {rows
              .filter((item) => archive === !["open", "applying"].includes(item.status))
              .map((item) => (
                <article key={item.id} className="mt-2 grid gap-1 border-t pt-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {item.replacement !== null && item.status === "open" && (
                      <input
                        type="checkbox"
                        aria-label={gt`Select suggestion`}
                        checked={selected.includes(item.id)}
                        onChange={(e) => {
                          setComparison(null);
                          setMessage("");
                          setSelected(
                            e.target.checked
                              ? [...selected, item.id]
                              : selected.filter((i) => i !== item.id),
                          );
                        }}
                      />
                    )}
                    <strong>{item.author}</strong>
                    <bdi>
                      {item.anchor.path} · {item.anchor.from}–{item.anchor.to}
                    </bdi>
                    <span>{item.status}</span>
                  </div>
                  <Context anchor={item.anchor} />
                  {item.replacement === null ? (
                    <p className="break-words">{item.note}</p>
                  ) : (
                    <ins>{item.replacement || gt`Delete selection`}</ins>
                  )}
                  {withOccurrenceKeys(item.replies, (reply) =>
                    JSON.stringify([reply.author, reply.text]),
                  ).map(({ value: reply, key }) => (
                    <p className="ps-3 break-words" key={key}>
                      {reply.author} · {reply.text}
                    </p>
                  ))}
                  {item.status === "applying" && (
                    <T>Decision interrupted. Check the file before dismissing.</T>
                  )}
                  <div className="flex flex-wrap gap-1">
                    <button type="button" onClick={() => jump(item)}>
                      <T>Locate</T>
                    </button>
                    {item.status === "open" && (
                      <>
                        <button type="button" onClick={() => start("reply", item)}>
                          <T>Reply</T>
                        </button>
                        <button type="button" onClick={() => start("reattach", item)}>
                          <T>Reattach</T>
                        </button>
                      </>
                    )}
                    {(item.replacement === null || item.status === "applying") && (
                      <button
                        type="button"
                        onClick={() =>
                          change((save) =>
                            save(
                              rows.map((row) =>
                                row.id !== item.id
                                  ? row
                                  : { ...row, status: archive ? "open" : "resolved" },
                              ),
                            ),
                          )
                        }
                      >
                        {archive
                          ? gt`Reopen`
                          : item.status === "applying"
                            ? gt`Dismiss`
                            : gt`Resolve`}
                      </button>
                    )}
                  </div>
                </article>
              ))}
          </>
        )}
      </fieldset>
    </section>
  );
}

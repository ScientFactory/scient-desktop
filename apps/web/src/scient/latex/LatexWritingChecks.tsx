import { useRef, useState } from "react";
import { T, useGT } from "gt-react";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import {
  validWritingValue,
  writingMatches,
  type WritingMatch,
  type WritingMode,
} from "./latexWritingRules";

type Target = { path: string; key: string; from: number; to: number };
type Review = { doc: Node; matches: WritingMatch[]; index: number; target: Target | null };

export function LatexWritingChecks(props: {
  editor: Editor;
  prepare: () => boolean;
  inspect: (hit: WritingMatch, math: boolean) => Target | null;
  replace: (target: Target, value: string, hit: WritingMatch) => string | null;
  close: () => void;
}) {
  const gt = useGT();
  const scan = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<WritingMode>("en");
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");
  const proof = mode === "en" || mode === "he" || mode === "academic";
  const hit = review?.matches[review.index];
  const stale = gt`The selection or document changed. Check again.`;
  const reset = () => {
    setReview(null);
    setMessage("");
  };
  const choose = (doc: Node, matches: WritingMatch[], index: number) => {
    const next = matches[index];
    if (props.editor.state.doc !== doc) {
      setMessage(stale);
      return;
    }
    setMessage(next ? "" : gt`No more matches in supported text.`);
    const target = next ? props.inspect(next, mode === "math") : null;
    setValue(next?.suggestion ?? "");
    setReview({ doc, matches, index, target });
  };
  const check = () => {
    if (!props.prepare()) return setMessage(stale);
    const doc = props.editor.state.doc;
    choose(doc, writingMatches(doc, mode, query), 0);
  };
  const apply = () => {
    if (!hit || !review?.target || !validWritingValue(mode, value)) return;
    const error =
      review.doc !== props.editor.state.doc ? stale : props.replace(review.target, value, hit);
    if (error) {
      setMessage(error);
      return;
    }
    scan.current?.focus({ preventScroll: true });
    setReview(null);
    setMessage(gt`Applied. Check again to review the current text.`);
  };
  return (
    <section
      className="flex flex-wrap items-center gap-2 border-t bg-background px-3 py-2 text-xs [&_button]:rounded [&_button]:border [&_button]:px-2 [&_button]:py-1 [&_button:disabled]:opacity-50"
      aria-label={gt`Writing checks`}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          props.close();
        }
      }}
    >
      <select
        aria-label={gt`Language or search mode`}
        className="bg-background"
        autoFocus
        value={mode}
        onChange={(e) => {
          setMode(e.target.value as WritingMode);
          reset();
        }}
      >
        <option value="en">{gt`English · common errors`}</option>
        <option value="he">{gt`Hebrew · common errors`}</option>
        <option value="academic">{gt`Academic English · concision`}</option>
        <option value="bold">{gt`Find bold text`}</option>
        <option value="italic">{gt`Find italic text`}</option>
        <option value="math">{gt`Find simple inline math`}</option>
      </select>
      {!proof && (
        <input
          dir="auto"
          aria-label={gt`Exact text`}
          placeholder={mode === "math" ? gt`Whole formula, e.g. x+1` : gt`Exact text`}
          spellCheck={false}
          className="w-32 rounded border p-1"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            reset();
          }}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === "Enter") check();
          }}
        />
      )}
      <button
        ref={scan}
        type="button"
        disabled={!proof && !validWritingValue(mode, query)}
        onClick={check}
      >
        {proof ? gt`Check locally` : gt`Find exact`}
      </button>
      {hit && review && (
        <>
          <ScientTooltip content={<bdi>{hit.context}</bdi>}>
            <span dir="auto" className="max-w-64 truncate">
              {review.index + 1} / {review.matches.length} · {review.target?.path} · {hit.context}
            </span>
          </ScientTooltip>
          {review.target ? (
            <>
              <bdi>{hit.original}</bdi>
              <input
                aria-label={gt`Suggested change`}
                dir="auto"
                spellCheck={false}
                className="w-32 rounded border p-1"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <button
                type="button"
                disabled={value === hit.original || !validWritingValue(mode, value)}
                onClick={apply}
              >
                <T>Replace once</T>
              </button>
            </>
          ) : (
            <span>
              <T>Protected selection</T>
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              if (review.index + 1 === review.matches.length)
                scan.current?.focus({ preventScroll: true });
              choose(review.doc, review.matches, review.index + 1);
            }}
          >
            {proof ? gt`Ignore once` : gt`Next match`}
          </button>
        </>
      )}
      <span role="status">{message}</span>
      <button type="button" className="ms-auto" onClick={props.close}>
        <T>Close</T>
      </button>
    </section>
  );
}

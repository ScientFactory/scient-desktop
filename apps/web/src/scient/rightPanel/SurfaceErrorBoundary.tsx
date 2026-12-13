import { T, useGT } from "gt-react";
import { Component, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { isChunkLoadError } from "~/lib/chunkReloadGuard";

/** Where focus goes in a view mounted again: its own default target, else its first control. */
const FOCUS_TARGET =
  "[data-workspace-focus-default], [contenteditable='true'], textarea, input, select, button, [tabindex]:not([tabindex='-1'])";

/** Focus that fell to the page: the focused element was in the view that just went away. */
const focusLost = () => document.activeElement === null || document.activeElement === document.body;

function Failure(props: { readonly onRetry: (hadFocus: boolean) => void }) {
  const gt = useGT();
  const retry = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus the failed view held to Try again
  useLayoutEffect(() => {
    if (focusLost()) retry.current?.focus();
  }, []);
  return (
    <div
      role="alert"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
    >
      <p>{gt`Something went wrong.`}</p>
      <Button
        ref={retry}
        size="sm"
        variant="outline"
        onClick={() => props.onRetry(document.activeElement === retry.current)}
      >
        <T>Try again</T>
      </Button>
    </div>
  );
}

interface BoundaryProps {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
  readonly resetKeys: ReadonlyArray<unknown>;
}

interface BoundaryState {
  readonly failure: { readonly error: unknown } | null;
  readonly resetKeys: ReadonlyArray<unknown>;
}

/**
 * Shows `fallback` for a render failure until `resetKeys` change. A module that failed to
 * download stays failed in its lazy component, so that error goes on to the route, whose Try
 * again reloads the page.
 */
class Boundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failure: null, resetKeys: this.props.resetKeys };

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState) {
    return props.resetKeys.length === state.resetKeys.length &&
      props.resetKeys.every((key, index) => Object.is(key, state.resetKeys[index]))
      ? null
      : { failure: null, resetKeys: props.resetKeys };
  }

  static getDerivedStateFromError(error: unknown) {
    return { failure: { error } };
  }

  override render() {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    if (isChunkLoadError(failure.error)) throw failure.error;
    return this.props.fallback;
  }
}

/**
 * A view that fails alone: "Something went wrong." with Try again, which mounts it afresh.
 * A change in `resetKeys` (another file or tab) clears the failure. React logs the error.
 */
export function SurfaceErrorBoundary(props: {
  readonly children: ReactNode;
  readonly resetKeys: ReadonlyArray<unknown>;
}) {
  const [attempt, setAttempt] = useState(0);
  const view = useRef<HTMLDivElement>(null);
  // The attempt that should take focus back from Try again, if any.
  const returnFocusTo = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns focus from Try again to the view it mounted again
  useEffect(() => {
    const root = view.current;
    if (returnFocusTo.current !== attempt || !root) return;
    returnFocusTo.current = null;
    // The view may mount its field later (a lazy editor); wait for it unless focus moved on.
    const settled = () => {
      if (!focusLost()) return true;
      const target = root.querySelector<HTMLElement>(FOCUS_TARGET);
      target?.focus();
      return target !== null;
    };
    if (settled()) return;
    const mounting = new MutationObserver(() => {
      if (settled()) mounting.disconnect();
    });
    mounting.observe(root, {
      subtree: true,
      childList: true,
      attributeFilter: ["contenteditable", "tabindex", "data-workspace-focus-default"],
    });
    return () => mounting.disconnect();
  }, [attempt]);
  return (
    <div ref={view} className="contents">
      <Boundary
        resetKeys={[attempt, ...props.resetKeys]}
        fallback={
          <Failure
            onRetry={(hadFocus) => {
              returnFocusTo.current = hadFocus ? attempt + 1 : null;
              setAttempt(attempt + 1);
            }}
          />
        }
      >
        {props.children}
      </Boundary>
    </div>
  );
}

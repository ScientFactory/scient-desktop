import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Button } from "~/components/ui/button";

/**
 * A view that fails alone: "Something went wrong." with Try again, which mounts it afresh.
 * A change in `resetKeys` (another file or tab) clears the failure. React logs the error.
 */
export function SurfaceErrorBoundary(props: {
  readonly children: ReactNode;
  readonly resetKeys: ReadonlyArray<unknown>;
}) {
  const gt = useGT();
  const [attempt, setAttempt] = useState(0);
  return (
    <RenderErrorBoundary
      resetKeys={[attempt, ...props.resetKeys]}
      fallback={
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
        >
          <p>{gt`Something went wrong.`}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((count) => count + 1)}>
            <T>Try again</T>
          </Button>
        </div>
      }
    >
      {props.children}
    </RenderErrorBoundary>
  );
}

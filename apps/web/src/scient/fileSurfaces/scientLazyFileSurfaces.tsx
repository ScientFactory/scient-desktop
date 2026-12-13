import { T, useGT } from "gt-react";
import { Children, isValidElement, lazy, type ReactNode, Suspense, useState } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";

/*
 * The Scient surfaces the files panel mounts for PDFs, LaTeX, compute sources,
 * notebooks and data tables. Each loads on first use.
 */
export const ScientPdfReader = lazy(() =>
  import("~/scient/pdf/ScientPdfReader").then((module) => ({
    default: module.ScientPdfReader,
  })),
);
export const ScientLatexSurface = lazy(() =>
  import("~/scient/latex/ScientLatexSurface").then((module) => ({
    default: module.ScientLatexSurface,
  })),
);
export const ScientComputeFileSurface = lazy(() =>
  import("~/scient/compute/ScientComputeFileSurface").then((module) => ({
    default: module.ScientComputeFileSurface,
  })),
);

export const ScientDataFileTable = lazy(() =>
  import("~/scient/dataTable/DataFileTable").then((module) => ({
    default: module.DataFileTable,
  })),
);

export const ScientNotebookSurface = lazy(() => import("~/scient/notebook/ScientNotebookSurface"));

/** `.ipynb` files open as runnable notebooks. */
export const isScientNotebookFile = (path: string | null): boolean =>
  path !== null && /\.ipynb$/i.test(path);

/**
 * The loading state shared by the lazily loaded file surfaces, and their error
 * boundary: a surface that throws fails alone, and the rest of the window keeps
 * working. React logs the error as it does for the app's root boundary.
 */
export function ScientSurfaceSuspense(props: {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}) {
  const gt = useGT();
  // Each attempt mounts the surface afresh. Its draft lives outside it, with the panel.
  const [attempt, setAttempt] = useState(0);
  // Another file opening in the same place starts without the last one's failure.
  const surfaceKeys = Children.toArray(props.children).map((child) =>
    isValidElement(child) ? child.key : null,
  );
  return (
    <RenderErrorBoundary
      resetKeys={[attempt, ...surfaceKeys]}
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
      <Suspense
        fallback={
          props.fallback ?? (
            <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
              <Spinner className="size-5" />
            </div>
          )
        }
      >
        {props.children}
      </Suspense>
    </RenderErrorBoundary>
  );
}

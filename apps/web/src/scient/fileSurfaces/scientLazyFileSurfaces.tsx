import { Children, isValidElement, lazy, type ReactNode, Suspense } from "react";

import { loadLatexSurface } from "./latexSurfaceImports";
import { Spinner } from "~/components/ui/spinner";

import { SurfaceErrorBoundary } from "~/scient/rightPanel/SurfaceErrorBoundary";

/*
 * The Scient surfaces the files panel mounts for PDFs, LaTeX, compute sources,
 * notebooks and data tables. Each loads on first use.
 */
export const ScientPdfReader = lazy(() =>
  import("~/scient/pdf/ScientPdfReader").then((module) => ({
    default: module.ScientPdfReader,
  })),
);
export const ScientLatexSurface = lazy(loadLatexSurface);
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

export const ScientSheetSurface = lazy(() =>
  import("~/scient/sheets/ScientSheetSurface").then((module) => ({
    default: module.ScientSheetSurface,
  })),
);

export const EditSheetButton = lazy(() =>
  import("~/scient/sheets/EditSheetButton").then((module) => ({
    default: module.EditSheetButton,
  })),
);

export const ScientNotebookSurface = lazy(() => import("~/scient/notebook/ScientNotebookSurface"));

export const ScientWordSurface = lazy(() => import("~/scient/officeEditor/ScientWordSurface"));

/** `.docx` files open in the Word editor. */
export const isScientWordFile = (path: string | null): boolean =>
  path !== null && /\.docx$/i.test(path);

/** `.ipynb` files open as runnable notebooks. */
export const isScientNotebookFile = (path: string | null): boolean =>
  path !== null && /\.ipynb$/i.test(path);

/**
 * The loading state shared by the lazily loaded file surfaces, and their error boundary: a
 * surface that throws fails alone, and its draft, kept by the panel, is there on Try again.
 */
export function ScientSurfaceSuspense(props: {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}) {
  // Another file opening in the same place starts without the last one's failure.
  const surfaceKeys = Children.toArray(props.children).map((child) =>
    isValidElement(child) ? child.key : null,
  );
  return (
    <SurfaceErrorBoundary resetKeys={surfaceKeys}>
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
    </SurfaceErrorBoundary>
  );
}

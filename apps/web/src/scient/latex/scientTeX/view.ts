import type { CSSProperties, Ref } from "react";

export interface ChangedObject {
  readonly objectId: string;
  readonly occurrenceId: string;
}

/** A successful document write. Rebuild the view if a local target is unknown. */
export interface DocumentChange {
  readonly revision: string;
  readonly changed: readonly ChangedObject[] | "all";
}

export interface GraphicLayout {
  readonly scale?: number | undefined;
  readonly width: string | undefined;
  readonly height: string | undefined;
  readonly trim: readonly number[] | null | undefined;
  readonly clip: boolean | undefined;
  readonly keepAspectRatio: boolean | undefined;
}

export type OutlineItem = {
  id: number;
  level: number;
  label: string;
  draw?: ((element: HTMLSpanElement) => (() => void) | undefined) | undefined;
};

export interface PaperView {
  visualNotice: boolean;
  visualScroll: Ref<HTMLDivElement>;
  zoomFrame: Ref<HTMLDivElement>;
  paperStage: Ref<HTMLDivElement>;
  zoom: number;
  fit: boolean;
  inset: number;
  shownWidth: number;
  paperStyle: CSSProperties;
  direction: string;
  language: string | undefined;
  indentAfterHeading: boolean;
  documentClass: string;
  titlePage: boolean;
  onDrop: (event: DragEvent) => void;
}

/** Each connection lives for one host. Disconnect on removal or service replacement.
 * Native editing, history and all file operations belong to the session. */
export type SurfaceConnection = (host: HTMLDivElement | null) => (() => void) | undefined;
export type WorkspaceSurfaces = Readonly<
  Record<"document" | "tools" | "references" | "status", SurfaceConnection>
>;

export interface ScientTeXWorkspace {
  stable: boolean;
  covered: boolean;
  loading: boolean;
  onOpen: () => void;
  retry: () => void;
  workspace: Ref<HTMLDivElement>;
  ownerId: string;
  reveal?: ((event: MouseEvent) => void) | undefined;
  closeSearch: (() => void) | undefined;
  editing: (active: boolean) => void;
  outline: {
    file: string | undefined;
    items: readonly OutlineItem[];
    navigate: (id: number) => void;
  } | null;
  paper: PaperView;
  references: boolean;
  readonly surfaces: WorkspaceSurfaces;
}

export type {
  Artwork,
  LatexTableAction,
  ListingPresentation,
} from "@scientfactory/scientex/objects";
export type * from "@scientfactory/scientex/display";

// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { VectorBitmap, VectorRequest } from "./vector-pictures";
import type { Method } from "./worker-rpc";
// SCIENT-FORK:START
import type { TextLayout } from "~/scient/office/powerpoint/textLayout";
import type { WordSpan } from "./word-protocol";
import type { OfficeFindHit } from "~/scient/office/wordFind";
// SCIENT-FORK:END

/** What the window shows of one slide besides its bitmap. */
export type SlideSummary = {
  /** In CSS pixels. */
  readonly width: number;
  readonly height: number;
  readonly hidden: boolean;
  readonly notes: string | undefined;
  // SCIENT-FORK:START — only an editor asks for slide object positions.
  readonly part?: string | null;
  readonly objects?: readonly {
    id: number;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  // SCIENT-FORK:END
};

export type SlidePainted =
  | {
      readonly kind: "painted";
      /** The slide at the requested density, or less when that would exceed the bitmap caps. */
      readonly bitmap: ImageBitmap;
      /** SVG pictures the slide drew without, or too coarse: paint again once the worker has them. */
      readonly vectors: readonly VectorRequest[];
    }
  /** The slide does not lay out, or does not paint even without shadows. */
  | { readonly kind: "failed" }
  /** The caller aborted the paint while it ran. */
  | { readonly kind: "cancelled" };

/** The PowerPoint worker's methods. */
export type SlideMethods = {
  /** Opens the deck once per worker, its fonts included. Rejects when the engine cannot read it. */
  // SCIENT-FORK: enable geometry only in a separate editing session.
  readonly open: Method<
    { readonly bytes: ArrayBuffer; readonly edit?: boolean },
    readonly SlideSummary[]
  >;
  /** Paints one slide at `density` device pixels per CSS pixel. */
  readonly paint: Method<{ readonly index: number; readonly density: number }, SlidePainted>;
  /** Hands over SVG pictures rasterized for `VectorRequest`s. */
  readonly vectors: Method<readonly VectorBitmap[], void>;
  // SCIENT-FORK:START — the reader's text layer and find, in the Word layer's units.
  readonly editLayout: Method<{ readonly index: number }, ReadonlyMap<number, TextLayout>>;
  readonly text: Method<{ readonly index: number }, readonly WordSpan[]>;
  readonly find: Method<{ readonly query: string }, readonly OfficeFindHit[]>;
  // SCIENT-FORK:END
};

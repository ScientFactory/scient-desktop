interface ListSource {
  readonly raw: string;
  readonly items: readonly {
    readonly from: number;
    readonly to: number;
    readonly bodyFrom: number;
  }[];
}

/**
 * After an accepted edit inside one item, the canvas still holds the list's bytes from before
 * it. Whether each of the canvas's items is then the accepted item at the same place: the lists
 * have as many items, every opening is unchanged, and every other item is unchanged.
 */
export function latexListItemsBound(canvas: ListSource | undefined, accepted: ListSource): boolean {
  if (!canvas?.items || canvas.raw === accepted.raw) return false;
  if (canvas.items.length !== accepted.items.length) return false;
  const bytes = (list: ListSource, at: number) =>
    list.raw.slice(list.items[at]!.from, list.items[at]!.to);
  const opening = (list: ListSource, at: number) =>
    list.raw.slice(list.items[at]!.from, list.items[at]!.bodyFrom);
  let changed = 0;
  for (let at = 0; at < canvas.items.length; at++) {
    if (opening(canvas, at) !== opening(accepted, at)) return false;
    if (bytes(canvas, at) !== bytes(accepted, at)) changed++;
  }
  return changed === 1;
}

/** The canvas item an item of the canvas list is, by its offset and authored bytes. */
export function latexCanvasItemIndex(
  canvas: ListSource,
  item: { readonly from?: unknown; readonly source?: unknown } | undefined,
): number {
  return canvas.items.findIndex(
    (range) => item?.from === range.from && item.source === canvas.raw.slice(range.from, range.to),
  );
}

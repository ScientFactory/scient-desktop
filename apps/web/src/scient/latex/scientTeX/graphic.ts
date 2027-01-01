import { latexGraphicsLength, latexGraphicsOptions } from "../latexGraphics";

// Explicit width from a live resize wins over the authored option. Intrinsic size and cropping depend on the loaded asset.
export function compileGraphic(width: string, options = "") {
  const graphics = latexGraphicsOptions(options);
  return {
    width: latexGraphicsLength(width || graphics?.width || "") ?? undefined,
    height: graphics?.height ? (latexGraphicsLength(graphics.height) ?? undefined) : undefined,
    scale: width ? undefined : graphics?.scale,
    trim: graphics?.trim,
    keepAspectRatio: graphics?.keepAspectRatio,
    clip: graphics?.clip,
  };
}

const rightToLeft =
  /^[^\p{L}\u200e]*(?:\u200f|[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}])/u;

/** Draws every line in the order of its own first letter, as Excel does, where a canvas takes left to right for all. */
export function drawInReadingOrder(context: OffscreenCanvasRenderingContext2D): void {
  const { fillText: fill } = OffscreenCanvasRenderingContext2D.prototype;
  context.fillText = (text, ...at) => {
    context.direction = rightToLeft.test(text) ? "rtl" : "ltr";
    fill.call(context, text, ...at);
  };
}

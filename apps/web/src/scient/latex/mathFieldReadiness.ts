/** MathLive's mount event precedes its first rendered formula. Keep that event
 * intact and publish a separate, cancellable paint-readiness signal. */
export function observeMathFieldReadiness(
  field: HTMLElement,
  container: HTMLElement,
  empty: boolean,
  deadline = 3000,
) {
  let frame = 0;
  let previous = "";
  let stable = 0;
  let samples = 0;
  const started = performance.now();
  delete field.dataset.scientMathReady;
  const check = () => {
    if (!field.isConnected) return;
    const ink = field.shadowRoot?.querySelector<HTMLElement>(".ML__latex");
    const rect = ink?.getBoundingClientRect();
    const geometry = rect ? `${rect.width}:${rect.height}` : "";
    if (ink && (empty || (rect!.width > 0 && rect!.height > 0))) {
      const previousSample = previous;
      stable = geometry === previous ? stable + 1 : 0;
      previous = geometry;
      // A mounted reading preview is an independent geometry sample. Only
      // use the first live sample when the loaded ink already matches it.
      // After a reflow require consecutive live samples as before.
      const reader =
        (!previousSample || stable === 1) &&
        !empty &&
        ink.textContent?.trim() &&
        field.ownerDocument.fonts.status === "loaded"
          ? container
              .closest('[data-math-editor-staging="reading"]')
              ?.parentElement?.querySelector(
                ":scope > [data-node-view-wrapper] .scient-latex-math-preview",
              )
              ?.shadowRoot?.querySelector(".ML__latex")
          : null;
      const reference = reader?.getBoundingClientRect();
      const sameInk =
        reader &&
        reference &&
        reader.textContent === ink.textContent &&
        reference.width === rect!.width &&
        reference.height === rect!.height;
      if (stable >= 2 || sameInk) {
        field.dataset.scientMathReady = "true";
        container.dispatchEvent(new CustomEvent("scient-latex-math-ready", { bubbles: true }));
        return;
      }
    } else {
      previous = "missing";
      stable = 0;
    }
    // A long task before the first animation callback is not a failed
    // geometry sample. Allow a complete stability check before timing out.
    if (++samples >= 3 && performance.now() - started >= deadline) {
      field.dataset.scientMathReady = "failed";
      container.dispatchEvent(new CustomEvent("scient-latex-math-ready", { bubbles: true }));
    } else frame = requestAnimationFrame(check);
  };
  frame = requestAnimationFrame(check);
  return () => {
    cancelAnimationFrame(frame);
    delete field.dataset.scientMathReady;
  };
}

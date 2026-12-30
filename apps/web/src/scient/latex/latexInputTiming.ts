// An event can be queued behind an expensive editor mount before our capture
// listeners see it. Ask only about discrete input and limit speculative yields
// to one frame per slice. The actual event starts the normal burst budget.
function pendingInput() {
  const navigator = globalThis.navigator as
    | (Navigator & { scheduling?: { isInputPending?(): boolean } })
    | undefined;
  return navigator?.scheduling?.isInputPending?.() ?? false;
}

// Layout and passive math share the same quiet window. A composer keystroke
// has no dependency on document layout, unlike an edit inside the paper.
export const COMPOSER_QUIET_MS = 150;
export const COMPOSER_PROGRESS_MS = 250;

// An adjacent writer gets the next frame. During a continuous burst, still
// admit one block per second, without the regular growing minimum slice.
// An insertion can mount nested editors and take several hundred ms itself.
export function openingBudget(pending = pendingInput) {
  let deferred = false;
  let last = -Infinity;
  let deadline = Infinity;
  return {
    notify(now: number) {
      last = now;
      deadline = Math.min(deadline, now + 1_000);
    },
    next(now: number) {
      if (now - last < 200 && now < deadline) return "yield";
      if (deadline === Infinity && !deferred && pending()) {
        deferred = true;
        return "yield";
      }
      deferred = false;
      deadline = Infinity;
      return now - last < 400 ? "single" : "normal";
    },
  };
}

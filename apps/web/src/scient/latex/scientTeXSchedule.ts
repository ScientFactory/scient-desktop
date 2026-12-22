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

// Defer at most one short burst at a time so sustained typing cannot starve pagination.
export function inputBudget(pending = pendingInput) {
  let until = 0,
    limit = 0,
    yielded = false;
  return {
    notify(now: number, composer = false) {
      if (!limit) {
        yielded = false;
        limit = now + (composer ? COMPOSER_PROGRESS_MS : 80);
      }
      if (!composer) limit = Math.min(limit, now + 80);
      until = Math.min(limit, now + (composer ? COMPOSER_QUIET_MS : 32));
    },
    defer(now: number) {
      // A slow dispatch can exhaust the time allowance before the first
      // animation frame. Protect that frame once, even under sustained input.
      if ((limit !== 0 && !yielded) || now < until) {
        yielded = true;
        return true;
      }
      if (!yielded && pending()) {
        yielded = true;
        return true;
      }
      limit = 0;
      yielded = false;
      return false;
    },
  };
}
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

export function liveEnabled() {
  try {
    return import.meta.env.DEV && localStorage.getItem("scient.live") === "on";
  } catch {
    return false;
  }
}

export function traceLive(kind: string, detail: (number | string | boolean)[]) {
  if (!import.meta.env.DEV) return;
  const name = "live:" + kind;
  if (performance.getEntriesByName(name).length >= 64) performance.clearMarks(name);
  performance.mark(name, { detail });
}

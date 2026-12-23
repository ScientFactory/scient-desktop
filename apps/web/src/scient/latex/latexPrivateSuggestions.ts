import { plainReviewText } from "./latexReview";
import { validWritingValue } from "./latexWritingRules";

export type Task =
  | "rewrite"
  | "shorten"
  | "explain"
  | "hebrew"
  | "english"
  | "notation"
  | "references"
  | "theorem"
  | "equation"
  | "cross";
export type Kind = "prose" | "inline" | "reference" | "protected";
export type Result = { kind: "advice" | "edit"; text: string };
export type Request = { task: Task; text: string; related?: string };

// Construct a new value from primitives only. In particular no document,
// physical address, review record, author, chat or previous request crosses here.
export function selectionRequest(task: Task, text: string, related?: string): Request | null {
  if (!text.trim() || text.length > 512) return null;
  if (task !== "cross") return { task, text };
  if (!related?.trim() || related.length > 512) return null;
  return { task, text, related };
}

export function spacedEquation(text: string) {
  if (
    !validWritingValue("math", text) ||
    !/^[A-Za-z][A-Za-z0-9_ ]*=[A-Za-z0-9_ +*/-]+$/u.test(text)
  )
    return null;
  return text.replace(/\s*=\s*/u, " = ");
}

// No provider addresses, HTML, opaque actions, generated TeX or edit lists.
// The only permitted equation operation adds spaces around a single equality.
export function validateSuggestion(raw: unknown, request: Request, kind: Kind): Result | null {
  if (typeof raw !== "string" || raw.length > 4096 || kind === "protected") return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !data ||
    JSON.stringify(data) !== raw ||
    Object.keys(data).sort().join(",") !== "kind,text" ||
    typeof data.text !== "string" ||
    !data.text.trim() ||
    data.text.length > 1024 ||
    /[\p{Cc}\p{Cf}<>\\]/u.test(data.text)
  )
    return null;
  if (data.kind === "advice") return { kind: "advice", text: data.text };
  if (data.kind !== "edit" || data.text === request.text) return null;
  if (
    kind === "inline" &&
    request.task === "equation" &&
    spacedEquation(request.text) === data.text
  )
    return { kind: "edit", text: data.text };
  if (
    kind !== "prose" ||
    !["rewrite", "shorten", "hebrew", "english"].includes(request.task) ||
    !plainReviewText(data.text)
  )
    return null;
  return { kind: "edit", text: data.text };
}

export function overlaps(
  a: { path: string; from: number; to: number },
  b: { path: string; from: number; to: number },
) {
  return a.path === b.path && a.from < b.to && b.from < a.to;
}

// Deliberately finite local examples. There is no transport, renderer telemetry
// or fallback provider. A nonmatching selection produces a reading prompt.
function example({ task, text, related }: Request): Result {
  const advice = (value: string): Result => ({ kind: "advice", text: value });
  const offer = (value?: string | null): Result =>
    value && value !== text
      ? { kind: "edit", text: value }
      : advice("No local example for this wording. Select another passage.");
  switch (task) {
    case "rewrite":
      return offer(
        text
          .replace("Combining these relations yields", "Together these relations give")
          .replace("Direct multiplication", "Direct calculation")
          .replace("Repeated words", "Repeated terms"),
      );
    case "shorten":
      return offer(
        text
          .replace("in order to", "to")
          .replace("all three probabilities", "the probabilities")
          .replace("Combining these relations yields", "This gives"),
      );
    case "hebrew":
      return offer(
        new Map([
          ["A closed form", "צורה סגורה"],
          ["a recurrence", "נוסחת נסיגה"],
          ["three stations", "שלוש תחנות"],
          ["piecewise expression", "ביטוי למקוטעין"],
        ]).get(text),
      );
    case "english":
      return offer(
        new Map([
          ["צורה סגורה", "A closed form"],
          ["נוסחת נסיגה", "a recurrence"],
          ["שלוש תחנות", "three stations"],
          ["ביטוי למקוטעין", "piecewise expression"],
        ]).get(text),
      );
    case "explain":
      return advice(
        text.includes("stationary")
          ? "Stationary describes a distribution that stays the same after one transition."
          : "Identify the quantities in this passage and which step connects them.",
      );
    case "notation": {
      const names = [...new Set(text.match(/[A-Za-z](?:_[A-Za-z0-9])?/gu))];
      return advice(
        "Check definitions and indices for " +
          (names.join(", ").slice(0, 240) || "the selected symbols") +
          ". No mathematical verification was performed.",
      );
    }
    case "references":
      return advice(
        "Inspect the label at the destination and compare its statement with the selected claim. No reference was verified.",
      );
    case "theorem":
      return advice(
        plainReviewText(text)
          ? "Draft theorem. " + text + " State the hypotheses and supply a proof before insertion."
          : "Select a literal statement before drafting a theorem.",
      );
    case "equation":
      return spacedEquation(text)
        ? offer(spacedEquation(text))
        : advice(
            "Draft the equality with the dependent quantity on the left. Check assumptions before inserting it.",
          );
    case "cross": {
      const terms = new Set(related?.toLowerCase().match(/[\p{L}_]+/gu));
      const shared = [...new Set(text.toLowerCase().match(/[\p{L}_]+/gu))]
        .filter((word) => terms.has(word))
        .slice(0, 5);
      return advice(
        shared.length
          ? "Check these terms in context. " + shared.join(", ") + ". Compare definitions manually."
          : "No identical terms detected in these excerpts. Check the naming of variables manually.",
      );
    }
  }
}

export async function privateExample(request: Request, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 0);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
  return JSON.stringify(example(request));
}

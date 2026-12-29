import type { Plugin } from "vite-plus";

/** Where the bracket opened before `from` closes, skipping escapes and strings. */
function closes(text: string, from: number) {
  let depth = 1;
  let quote = "";
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (quote !== "") quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if ((char === ")" || char === "]") && (depth -= 1) === 0) return at;
  }
  return -1;
}

/** Whether a selector is one compound: no combinator and no list outside brackets. */
function isCompound(text: string) {
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (char === "(" || char === "[") at = closes(text, at + 1);
    else if (/[\s>+~,]/.test(char)) return false;
    if (at < 0) return false;
  }
  return true;
}
const hasList = (text: string) => {
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (char === "(" || char === "[") at = closes(text, at + 1);
    else if (char === ",") return true;
    if (at < 0) return true;
  }
  return false;
};

/**
 * What `:is()` may hold for the rewrite. `:is()` ignores what a browser does not know, while the
 * same text outside it makes the browser drop the whole rule. What is in an `:is()` or `:where()`
 * of its own, as `:dir(rtl)` is, stays in there and is ignored as before.
 */
const KNOWN =
  /^(?:has|is|where|not|hover|focus|focus-visible|focus-within|active|disabled|enabled|checked|empty|root|first-child|last-child|only-child|nth-child|nth-last-child)$/;
const isKnown = (text: string) => {
  const plain = text.replace(/\\./g, "_").replace(/"[^"]*"|'[^']*'/g, "");
  if (/::|[&|]/.test(plain)) return false;
  let own = "";
  for (let at = 0; at < plain.length; at += 1) {
    const list = /^:(?:is|where)\(/.exec(plain.slice(at, at + 7));
    if (list === null) own += plain[at]!;
    else if ((at = closes(plain, at + list[0].length)) < 0) return false;
  }
  return [...own.matchAll(/:([\w-]*)/g)].every(([, name]) => KNOWN.test(name!));
};

/**
 * Tailwind's `.x:is(A:has(B) *)` restyles the whole app on every change, 50–100 ms a key in a long
 * Word file. `A:has(B) .x` means the same: some element above `.x` matches `A:has(B)`. Inside
 * another rule that needs an `&` in place of `.x`, or `A` would have to be inside that rule too.
 */
export function unwrapHasSelector(selector: string, nested = false): string {
  const bare = selector.replace(/\\./g, "_");
  if (nested ? !/^&(?!.*&)/s.test(bare) : bare.includes("&")) return selector;
  for (let at = 0; (at = selector.indexOf(":is(", at)) >= 0; at += 4) {
    if (selector[at - 1] === "\\") continue;
    const end = closes(selector, at + 4);
    if (end < 0) return selector;
    const inner = selector.slice(at + 4, end);
    const before = selector.slice(0, at);
    const after = selector.slice(end + 1);
    if (!inner.includes(":has(") || !/[\s>]\*$/.test(inner) || hasList(inner)) continue;
    if (!isKnown(inner)) continue;
    if (nested) return before === "&" ? `${inner.slice(0, -1)}&${after}` : selector;
    if (!isCompound(before) || hasList(after)) continue;
    // Nothing else says which element it is: its nested rules do.
    if (before === "" && !/^[^\s>+~]/.test(after)) return `${inner}${after}`;
    // One such form can hold another.
    return unwrapHasSelector(`${inner.slice(0, -1)}${before}${after}`);
  }
  return selector;
}

/** The parts of a selector list. */
function listParts(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (char === "(" || char === "[") {
      at = closes(text, at + 1);
      if (at < 0) return [text];
    } else if (char === ",") {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, text.slice(start)];
}

/** Rewrites every rule of a stylesheet, minified (as in a production build) or not. */
export function unwrapHasSelectors(css: string): string {
  let out = "";
  let written = 0;
  let start = 0;
  // The blocks around this place: one that only sets conditions, a rule, or anything else.
  const around: Array<"condition" | "rule" | "other"> = [];
  for (let at = 0; at < css.length; at += 1) {
    const char = css[at]!;
    if (char === "\\") at += 1;
    else if (char === "/" && css[at + 1] === "*") {
      const end = css.indexOf("*/", at + 2);
      if (end < 0) break;
      at = end + 1;
      if (
        css
          .slice(start, at + 1)
          .trimStart()
          .startsWith("/*")
      )
        start = at + 1;
    } else if (char === '"' || char === "'") {
      do at += css[at] === "\\" ? 2 : 1;
      while (at < css.length && css[at] !== char);
    } else if (char === "(" || char === "[") {
      const end = closes(css, at + 1);
      if (end < 0) break;
      at = end;
    } else if (char === ";") start = at + 1;
    else if (char === "}") {
      around.pop();
      start = at + 1;
    } else if (char === "{") {
      const head = css.slice(start, at);
      const isRule = !head.trimStart().startsWith("@");
      if (isRule && head.includes(":is(") && head.includes(":has(") && !around.includes("other")) {
        const nested = around.includes("rule");
        const parts = listParts(head).map((part) => {
          const [, before, selector, after] = /^(\s*)([^]*?)(\s*)$/.exec(part)!;
          return `${before}${unwrapHasSelector(selector!, nested)}${after}`;
        });
        out += css.slice(written, start) + parts.join(",");
        written = at;
      }
      around.push(
        isRule
          ? "rule"
          : /^\s*@(?:media|supports|layer|container)\b/.test(head)
            ? "condition"
            : "other",
      );
      start = at + 1;
    }
  }
  return out + css.slice(written);
}

export function cheapHasSelectorsPlugin(): Plugin {
  return {
    name: "scient:cheap-has-selectors",
    enforce: "pre",
    transform(code, id) {
      if (!/\.css(?:$|\?)/.test(id) || !code.includes(":has(")) return;
      return { code: unwrapHasSelectors(code), map: null };
    },
  };
}

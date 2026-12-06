// Rejects Tailwind classes tied to the left or right side and offers their logical form, which
// follows the interface direction: identical in a left-to-right interface, mirrored in Hebrew.
import { defineRule, type ESTree } from "@oxlint/plugins";

// Physical utility prefix to its logical equivalent.
const LOGICAL: ReadonlyArray<readonly [string, string]> = [
  ["scroll-ml", "scroll-ms"],
  ["scroll-mr", "scroll-me"],
  ["scroll-pl", "scroll-ps"],
  ["scroll-pr", "scroll-pe"],
  ["rounded-tl", "rounded-ss"],
  ["rounded-tr", "rounded-se"],
  ["rounded-bl", "rounded-es"],
  ["rounded-br", "rounded-ee"],
  ["rounded-l", "rounded-s"],
  ["rounded-r", "rounded-e"],
  ["border-l", "border-s"],
  ["border-r", "border-e"],
  ["text-left", "text-start"],
  ["text-right", "text-end"],
  ["float-left", "float-start"],
  ["float-right", "float-end"],
  ["clear-left", "clear-start"],
  ["clear-right", "clear-end"],
  ["left", "start"],
  ["right", "end"],
  ["ml", "ms"],
  ["mr", "me"],
  ["pl", "ps"],
  ["pr", "pe"],
];

// Values a spacing, inset or radius utility takes; keeps words such as "right-click" out.
const SIZE_VALUE =
  /^(?:\d+(?:\.\d+)?(?:\/\d+)?|px|auto|full|none|xs|sm|md|lg|\d?xl|\[.+\]|\(.+\))$/u;
// A border side also takes a colour: `border-l-transparent`, `border-r-border/70`.
const COLOR_VALUE = /^[a-z]+(?:-\d+)?(?:\/\d+)?$/u;
// Prefixes that are a complete class on their own, as `text-left` or `border-l`.
const BARE = new Set([
  "text-left",
  "text-right",
  "float-left",
  "float-right",
  "clear-left",
  "clear-right",
  "border-l",
  "border-r",
  "rounded-l",
  "rounded-r",
  "rounded-tl",
  "rounded-tr",
  "rounded-bl",
  "rounded-br",
]);
// A class inside a string or template part: bounded by spaces, quotes or `${…}`.
const CLASS_IN_SOURCE = /(^|[\s"'`}])([^\s"'`${}]+)(?=$|[\s"'`$])/gu;

const WINDOW_EDGE = /workspace-controls|native-controls|titlebar|safe-area/u;

/** Splits `md:hover:-ml-2` into its variants and `-ml-2`, ignoring colons inside brackets. */
function splitVariants(token: string) {
  let depth = 0;
  let start = 0;
  const variants: string[] = [];
  for (let index = 0; index < token.length; index++) {
    const character = token[index];
    if (character === "[" || character === "(") depth++;
    else if (character === "]" || character === ")") depth--;
    else if (character === ":" && depth === 0) {
      variants.push(token.slice(start, index));
      start = index + 1;
    }
  }
  return { variants, utility: token.slice(start) };
}

// `left-1/2` with `-translate-x-1/2` under the same variants centres an element: it reads the same
// in both directions, while `start-1/2` would move right to left and still be pulled left.
const HALF_INSET = /^(?:left|right)-1\/2$/u;
const HALF_TRANSLATE_X = /^-translate-(?:x-)?1\/2$/u;

/** The variant prefixes (as `after:`) under which a class list translates by half its width. */
function centredVariants(tokens: readonly string[]) {
  const centred = new Set<string>();
  for (const token of tokens) {
    const { variants, utility } = splitVariants(token);
    if (HALF_TRANSLATE_X.test(utility)) centred.add(variants.join(":"));
  }
  return centred;
}

/** Whether a token is the inset half of a centring pair in its class list. */
function isCentring(token: string, centred: ReadonlySet<string>) {
  const { variants, utility } = splitVariants(token);
  return HALF_INSET.test(utility) && centred.has(variants.join(":"));
}

/** The logical form of a physical class, or undefined when the class is not physical. */
export function logicalClass(token: string): string | undefined {
  const { variants, utility } = splitVariants(token);
  // `ltr:`, `rtl:` or a variant naming `dir` (as `[:root[dir=rtl]_&]:`) choose the side on purpose.
  if (
    variants.some((variant) => variant === "ltr" || variant === "rtl" || variant.includes("dir"))
  ) {
    return undefined;
  }
  // The window's own edges do not mirror: macOS window buttons stay top left, the Windows title
  // bar overlay (`wco:`) and the screen's safe areas are physical.
  if (variants.includes("wco") || WINDOW_EDGE.test(token)) return undefined;
  const important = utility.startsWith("!") ? "!" : "";
  const unprefixed = utility.slice(important.length);
  const negative = unprefixed.startsWith("-") ? "-" : "";
  const body = unprefixed.slice(negative.length);
  for (const [physical, logical] of LOGICAL) {
    if (body === physical && BARE.has(physical)) {
      return [...variants, `${important}${negative}${logical}`].join(":");
    }
    if (!body.startsWith(`${physical}-`)) continue;
    const value = body.slice(physical.length + 1);
    const border = physical.startsWith("border-");
    if (!SIZE_VALUE.test(value) && !(border && COLOR_VALUE.test(value))) return undefined;
    return [...variants, `${important}${negative}${logical}-${value}`].join(":");
  }
  return undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    fixable: "code",
    docs: {
      description:
        "Use logical Tailwind classes (ms-, pe-, start-, text-start…) so the layout mirrors in a right-to-left interface.",
    },
  },
  create(context) {
    const check = (node: ESTree.Node, text: string) => {
      const replacements = new Map<string, string>();
      const tokens = text.split(/\s+/u);
      const centred = centredVariants(tokens);
      for (const token of tokens) {
        if (isCentring(token, centred)) continue;
        const logical = token ? logicalClass(token) : undefined;
        if (logical) replacements.set(token, logical);
      }
      if (replacements.size === 0) return;
      const source = context.sourceCode.getText(node);
      const fixed = source.replace(
        CLASS_IN_SOURCE,
        (match, boundary: string, token: string) =>
          `${boundary}${replacements.get(token) ?? token}`,
      );
      context.report({
        node,
        message: `Physical direction classes ${[...replacements.keys()].join(", ")}: use ${[...replacements.values()].join(", ")}, or an ltr:/rtl: variant when the side must stay fixed.`,
        fix: (fixer) => fixer.replaceText(node, fixed),
      });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
});

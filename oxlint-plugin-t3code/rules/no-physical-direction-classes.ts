// Rejects Tailwind classes and inline spacing tied to the left or right side and offers their
// logical form, which follows the interface direction: identical in a left-to-right interface,
// mirrored in Hebrew. Classes with no logical form (a transform origin, a mask fade) get an
// ltr:/rtl: pair.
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
// A border side also takes a colour: `border-l-transparent`, `border-r-muted-foreground/70`.
const COLOR_VALUE = /^[a-z]+(?:-[a-z]+)*(?:-\d+)?(?:\/(?:\d+|\[[^\]]+\]))?$/u;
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

// Variables measured from the window's or the screen's own edges, which do not mirror: the macOS
// window buttons stay top left, and safe areas and the title bar overlay follow the hardware.
const PHYSICAL_EDGE =
  /--workspace(?:-native)?-controls-(?:left|right)\b|safe-area-inset-(?:left|right)|titlebar-area-(?:x|width)/u;

// Utilities with no logical form, which mirror by swapping left and right under an `rtl:` variant:
// a transform origin, a horizontal gradient and a horizontal mask fade.
const MIRRORED = [
  /^origin-(?:(?:top|bottom)-)?(left|right)$/du,
  /^\[(?:-webkit-)?mask-image:linear-gradient\(to_(?:(?:top|bottom)_)?(left|right)[,_)]/du,
  /^bg-(?:linear|gradient)-to-[tb]?(l|r)$/du,
  /^mask-(l|r)-/du,
];
const OPPOSITE_SIDE: Readonly<Record<string, string>> = {
  left: "right",
  right: "left",
  l: "r",
  r: "l",
};

/** The utility with its side swapped, when it is one that has no logical form. */
function mirroredUtility(utility: string) {
  for (const pattern of MIRRORED) {
    const match = pattern.exec(utility);
    if (!match) continue;
    const [start, end] = match.indices![1]!;
    return `${utility.slice(0, start)}${OPPOSITE_SIDE[match[1]!]}${utility.slice(end)}`;
  }
  return undefined;
}

// Inline spacing tied to a side, with its logical form. An inline `left` is nearly always a
// coordinate measured from the left (a pointer, a rect), so only spacing is checked.
const LOGICAL_STYLE = new Map([
  ["paddingLeft", "paddingInlineStart"],
  ["paddingRight", "paddingInlineEnd"],
  ["marginLeft", "marginInlineStart"],
  ["marginRight", "marginInlineEnd"],
]);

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
  if (variants.includes("wco") || PHYSICAL_EDGE.test(token)) return undefined;
  const important = utility.startsWith("!") ? "!" : "";
  const unprefixed = utility.slice(important.length);
  const mirrored = mirroredUtility(unprefixed);
  if (mirrored) {
    return `${["ltr", ...variants, utility].join(":")} ${["rtl", ...variants, `${important}${mirrored}`].join(":")}`;
  }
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
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
        if (node.value?.type !== "JSXExpressionContainer") return;
        const style = node.value.expression;
        if (style.type !== "ObjectExpression") return;
        for (const property of style.properties) {
          if (property.type !== "Property" || property.computed) continue;
          const key =
            property.key.type === "Identifier"
              ? property.key.name
              : property.key.type === "Literal"
                ? String(property.key.value)
                : "";
          const logical = LOGICAL_STYLE.get(key);
          if (!logical) continue;
          context.report({
            node: property,
            message: `Physical style ${key}: use ${logical}, or allow it with a reason when the side must stay fixed.`,
          });
        }
      },
    };
  },
});

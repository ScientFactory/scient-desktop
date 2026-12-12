// Isolates the plain variables of a right-to-left catalog message tree (U+2068 … U+2069), so a
// value such as "(draft) Plan v2" keeps its own order in a Hebrew sentence. Variables joined by a
// separator (`{done}/{total}`) form one isolate, with a sign bound to the number (`#`, `%`);
// those glued to Latin text (`localhost:{port}`) or already isolated stay as they are.
import type { MessageNode, MessageTree } from "@generaltranslation/icu";

const FIRST_STRONG_ISOLATE = "⁨";
const POP_DIRECTIONAL_ISOLATE = "⁩";
const ISOLATE_OPENERS = new Set(["⁦", "⁧", FIRST_STRONG_ISOLATE]);
const LATIN = /[A-Za-z0-9]/u;
// Punctuation that binds an argument to a left-to-right run only when Latin text lies past it
// (`localhost:{port}`, `{name}.pdf`); next to Hebrew or a sentence's end it is Hebrew punctuation.
const LEFT_TO_RIGHT_JOINER = /^[:/.@_-]$/u;
// Signs that stay on their side of a number only inside its isolate: a leading hash, dollar or
// plus ("+50%"; a plus after a letter joins a key), a trailing percent, or a trailing plus that no
// letter follows ("⌘+click" joins a key).
const SIGN_BEFORE = /(?:[#$]|(?<!\p{L})\+)$/u;
const SIGN_AFTER = /^(?:%|\+(?!\p{L}))/u;

/** Whether the characters leading away from the argument (nearest first) continue a Latin run. */
function gluedToLatin(nearest: string, next: string) {
  return LATIN.test(nearest) || (LEFT_TO_RIGHT_JOINER.test(nearest) && LATIN.test(next));
}

/** `{name}`: a tuple with only its variable name. */
const isArgument = (node: MessageNode | undefined): node is readonly [string] =>
  Array.isArray(node) && node.length === 1;

/** The isolate depth after `text`, starting from `depth`. */
function depthAfter(text: string, depth: number) {
  for (const character of text) {
    if (ISOLATE_OPENERS.has(character)) depth += 1;
    else if (character === POP_DIRECTIONAL_ISOLATE && depth > 0) depth -= 1;
  }
  return depth;
}

/** Index of the last node of the run of joined arguments that starts at `start`. */
function runEnd(nodes: readonly MessageNode[], start: number) {
  let end = start;
  while (
    typeof nodes[end + 1] === "string" &&
    LEFT_TO_RIGHT_JOINER.test(nodes[end + 1] as string) &&
    isArgument(nodes[end + 2])
  ) {
    end += 2;
  }
  return end;
}

function isolateNodes(tree: MessageTree, depth: number): MessageTree {
  if (typeof tree === "string") return tree;
  const out: MessageNode[] = [];
  for (let index = 0; index < tree.length; index += 1) {
    const node = tree[index]!;
    if (typeof node === "string") {
      out.push(node);
      depth = depthAfter(node, depth);
      continue;
    }
    if (!isArgument(node)) {
      out.push(isolateInside(node, depth));
      continue;
    }
    const end = runEnd(tree, index);
    const run = tree.slice(index, end + 1);
    // The text already written before the run: a sign the previous run took as its trailing sign
    // (`{a}+{b}`) sits behind that run's closing mark there, so it is not taken again.
    const last = out.at(-1);
    const after = tree[end + 1];
    const textBefore = typeof last === "string" ? last : "";
    const textAfter = typeof after === "string" ? after : "";
    const lead = SIGN_BEFORE.exec(textBefore)?.[0] ?? "";
    const trail = SIGN_AFTER.exec(textAfter)?.[0] ?? "";
    const outsideBefore = textBefore.slice(0, textBefore.length - lead.length);
    const outsideAfter = textAfter.slice(trail.length);
    const keep =
      depth > 0 ||
      gluedToLatin(outsideBefore.at(-1) ?? "", outsideBefore.at(-2) ?? "") ||
      gluedToLatin(outsideAfter[0] ?? "", outsideAfter[1] ?? "");
    index = end;
    if (keep) {
      out.push(...run);
      continue;
    }
    // The isolate marks join the neighbouring text, as GT spells a tree parsed from ICU.
    if (typeof last === "string") {
      out[out.length - 1] = `${outsideBefore}${FIRST_STRONG_ISOLATE}${lead}`;
    } else {
      out.push(FIRST_STRONG_ISOLATE);
    }
    out.push(...run);
    if (typeof after === "string") {
      out.push(`${trail}${POP_DIRECTIONAL_ISOLATE}${outsideAfter}`);
      depth = depthAfter(after, depth);
      index += 1;
    } else {
      out.push(POP_DIRECTIONAL_ISOLATE);
    }
  }
  return out;
}

/** A select, plural or tag with its branches or children isolated. */
function isolateInside(node: MessageNode, depth: number): MessageNode {
  if (!Array.isArray(node)) return node;
  const [name, kind, children, offset] = node as readonly [string, string, unknown, number?];
  if (kind === "tag") return [name, kind, isolateNodes(children as MessageTree, depth)] as never;
  if (kind !== "select" && kind !== "plural" && kind !== "selectordinal") return node;
  const branches = Object.fromEntries(
    Object.entries(children as Record<string, MessageTree>).map(([key, branch]) => [
      key,
      isolateNodes(branch, depth),
    ]),
  );
  return (offset === undefined ? [name, kind, branches] : [name, kind, branches, offset]) as never;
}

/** A catalog message tree with its plain arguments isolated. */
export function isolateMessageVariables(tree: MessageTree): MessageTree {
  return isolateNodes(tree, 0);
}

import { attributeOf, childNamed } from "../word/props.ts";
import { isText, WORD, type WordElement, type WordNode } from "../word/tree.ts";
import type { Changed } from "./back.ts";
import { type Effect, refuse } from "./change.ts";

function word<T extends string>(
  node: WordNode | undefined,
  name: T,
): node is WordElement & { localName: T } {
  return (
    node !== undefined && !isText(node) && node.namespaceUri === WORD && node.localName === name
  );
}

const start = "customXmlDelRangeStart";
const end = "customXmlDelRangeEnd";

/** Where a comment or reply is anchored. It holds no words. */
const isCommentAnchor = (node: WordNode) =>
  word(node, "commentRangeStart") ||
  word(node, "commentRangeEnd") ||
  (word(node, "r") &&
    node.children.some((c) => word(c, "commentReference")) &&
    node.children.every((c) => word(c, "rPr") || word(c, "commentReference")));

/** A reply to a tracked result can put its anchors inside the markup ranges. */
function beside(parent: WordElement, index: number, step: -1 | 1) {
  for (let i = index + step; parent.children[i]; i += step) {
    const node = parent.children[i]!;
    if (!isCommentAnchor(node)) return node;
  }
}

function pair(a: WordNode, b: WordNode) {
  const id = attributeOf(a, "id");
  return word(a, start) && word(b, end) && !!id && id === attributeOf(b, "id");
}

function deletedText(node: WordNode) {
  return (
    word(node, "del") &&
    node.children.length > 0 &&
    node.children.every(
      (run) =>
        word(run, "r") &&
        run.children.some((child) => word(child, "delText")) &&
        run.children.every((child) => word(child, "rPr") || word(child, "delText")),
    )
  );
}

/** The editor can add a blank placeholder when the last run goes. */
function blankRun(node: WordNode) {
  if (!word(node, "r") || node.children.length !== 1) return false;
  const text = node.children[0];
  return word(text, "t") && text.children.every((c) => isText(c) && c.value.trim() === "");
}

/**
 * Word tracks deletion of an inline control with a range over its opening tag,
 * a text deletion inside it, and a range over its closing tag. Match both pairs
 * in the original paragraph. The editor's text decision alone leaves them behind.
 */
export function controlReview(
  changed: ReadonlyArray<Changed>,
  verdicts: ReadonlyMap<string, "yes" | "no">,
  nodes: ReadonlyMap<string, WordNode>,
  parentOf: (id: string) => string,
): Effect[] {
  const effects: Effect[] = [];
  // Paragraph joins can move the markers before this cleanup runs.
  const remove = (id: string, put: string[] = []) =>
    effects.push({ kind: "splice", parent: parentOf(id), after: null, gone: [id], put });
  const decidesDeletion = (node: WordNode): boolean =>
    !isText(node) &&
    ((word(node, "del") && verdicts.has(node.id)) || node.children.some(decidesDeletion));
  const check = (parent: WordElement, control: WordElement, index: number) => {
    const content = childNamed(control, "sdtContent");
    if (!content || !nodes.has(control.id)) return; // Its row or paragraph may already be gone.
    const left = beside(parent, index, -1);
    const right = beside(parent, index, 1);
    if (
      !word(left, start) &&
      !word(right, end) &&
      !content.children.some((c) => word(c, end) || word(c, start))
    )
      return;

    if (!decidesDeletion(content)) return;
    const properties = childNamed(control, "sdtPr");
    const label =
      properties &&
      (attributeOf(childNamed(properties, "alias"), "val") ||
        attributeOf(childNamed(properties, "tag"), "val"));
    const name = label ? `content control “${label.slice(0, 80)}”` : "content control";
    const tracked = content.children.filter((c) => !isCommentAnchor(c));
    const first = tracked[0];
    const last = tracked.at(-1);
    const deleted = tracked.slice(1, -1);
    const verdict = deleted[0] && verdicts.get(deleted[0].id);
    // One author can delete the value in several steps at different times.
    const sameAuthor = (n: WordNode) => attributeOf(n, "author") === attributeOf(left, "author");
    if (
      !left ||
      !right ||
      !first ||
      !last ||
      !pair(left, first) ||
      !pair(last, right) ||
      attributeOf(left, "id") === attributeOf(last, "id") ||
      !attributeOf(left, "author") ||
      !sameAuthor(last) ||
      !verdict ||
      !deleted.every((c) => deletedText(c) && sameAuthor(c) && verdicts.get(c.id) === verdict)
    )
      return refuse(`the tracked deletion of this ${name} is ambiguous. Review it in Word`);

    if (verdict === "no") {
      remove(left.id);
      remove(right.id);
      remove(first.id);
      remove(last.id);
      return;
    }

    // Never discard live content or another reviewer's work along with the control.
    const now = nodes.get(control.id);
    const inner = nodes.get(content.id);
    const props = word(now, "sdt") && childNamed(now, "sdtPr");
    const placeholder = props && childNamed(props, "showingPlcHdr");
    if (
      !word(inner, "sdtContent") ||
      inner.children.some(
        (c) =>
          c.id !== first.id &&
          c.id !== last.id &&
          verdicts.get(c.id) !== "yes" &&
          !isCommentAnchor(c) &&
          !(placeholder && blankRun(c)),
      )
    )
      return refuse(`this ${name} still contains other content. Review it in Word`);
    remove(left.id);
    // A reply to one piece of the value can stand inside the control. It stays.
    remove(
      control.id,
      inner.children.filter(isCommentAnchor).map((c) => c.id),
    );
    remove(right.id);
  };
  const visit = (node: WordElement) => {
    node.children.forEach((child, index) => {
      if (isText(child)) return;
      if (word(child, "sdt")) check(node, child, index);
      visit(child);
    });
  };
  for (const { was } of changed) if (was) visit(was);
  return effects;
}

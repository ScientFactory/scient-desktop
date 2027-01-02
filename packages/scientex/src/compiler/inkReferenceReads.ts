import type { InkContext } from "./inkProse";
import { literalLabelKey } from "../latexLabelKeys";

export interface LabelTarget {
  readonly number: string;
  readonly type: string;
  readonly destination: number;
  readonly equationTarget: string | undefined;
  readonly subfigure: string | undefined;
}

/** The same lookup serves math and prose, including nested macro expansions. */
export function readLabel(context: Pick<InkContext, "labels" | "reads">, argument: string) {
  const key = literalLabelKey(argument);
  if (!key) return;
  context.reads?.label(key);
  return context.labels.get(key);
}

/** Inputs consulted to display one block, including lookups that did not resolve.
 * Capture them at the read site so nested commands and formulas behave like prose.
 * Keep only keys here. History can retain a block long after its index is replaced.
 */
export class ReferenceReads {
  private labels?: Set<string>;
  private citations?: Set<string>;

  label(key: string) {
    (this.labels ??= new Set()).add(key);
  }

  cite(keys: readonly string[]) {
    const read = (this.citations ??= new Set());
    for (const key of keys) read.add(key);
  }

  get empty() {
    return !this.labels && !this.citations;
  }

  changed(previous: InkContext, next: InkContext) {
    if (this.labels) {
      for (const key of this.labels) {
        const a = previous.labels.get(key);
        const b = next.labels.get(key);
        if (
          a?.number !== b?.number ||
          a?.type !== b?.type ||
          a?.subfigure !== b?.subfigure ||
          a?.destination !== b?.destination ||
          a?.equationTarget !== b?.equationTarget
        )
          return true;
      }
    }
    if (this.citations) {
      if (previous.bibliography?.block !== next.bibliography?.block) return true;
      for (const key of this.citations) {
        const a = previous.citations.get(key);
        const b = next.citations.get(key);
        if (
          a?.label !== b?.label ||
          a?.authorYear?.author !== b?.authorYear?.author ||
          a?.authorYear?.year !== b?.authorYear?.year ||
          previous.bibliography?.keys.has(key) !== next.bibliography?.keys.has(key)
        )
          return true;
      }
    }
    return false;
  }
}

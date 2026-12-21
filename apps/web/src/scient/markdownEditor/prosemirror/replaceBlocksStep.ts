import { Fragment, type Node as ProseMirrorNode, type Schema } from "prosemirror-model";
import { type Mappable, Step, StepMap, StepResult } from "prosemirror-transform";

/**
 * Many replaced runs of top-level blocks (and block attribute updates) in one step: the block
 * list is rebuilt once, not once per run. The map has one range per run, as the equivalent
 * replace steps; untouched blocks stay the same objects. Positions must be on block boundaries.
 */

export interface ScientBlockRun {
  readonly from: number;
  readonly to: number;
  readonly nodes: Fragment;
}

export interface ScientBlockAttrs {
  /** Position before the top-level block. */
  readonly pos: number;
  readonly attrs: ProseMirrorNode["attrs"];
}

/**
 * Not registered with `Step.jsonID`: the step is only applied locally, outside history, and never
 * serialized; registering would also throw when the module is evaluated again (hot reload).
 */
const STEP_ID = "scientReplaceBlocks";

export class ScientReplaceBlocksStep extends Step {
  readonly runs: ReadonlyArray<ScientBlockRun>;
  readonly attrs: ReadonlyArray<ScientBlockAttrs>;

  constructor(runs: ReadonlyArray<ScientBlockRun>, attrs: ReadonlyArray<ScientBlockAttrs> = []) {
    super();
    this.runs = runs;
    this.attrs = attrs;
  }

  apply(doc: ProseMirrorNode): StepResult {
    const children: ProseMirrorNode[] = [];
    let run = 0;
    let update = 0;
    let position = 0;
    for (let index = 0; index < doc.childCount;) {
      const child = doc.child(index);
      const current = this.runs[run];
      if (current && current.from === position) {
        current.nodes.forEach((node) => children.push(node));
        // Skip the replaced blocks; the run must end on a block boundary.
        while (position < current.to && index < doc.childCount) {
          position += doc.child(index).nodeSize;
          index += 1;
        }
        if (position !== current.to) return StepResult.fail("Run does not end on a block boundary");
        run += 1;
        continue;
      }
      if (current && current.from < position) {
        return StepResult.fail("Run does not start on a block boundary");
      }
      const attrs = this.attrs[update];
      if (attrs && attrs.pos === position) {
        children.push(child.type.create(attrs.attrs, child.content, child.marks));
        update += 1;
      } else {
        if (attrs && attrs.pos < position) {
          return StepResult.fail("Attribute update is not on a block boundary");
        }
        children.push(child);
      }
      position += child.nodeSize;
      index += 1;
    }
    // Runs at the end of the document (insertions after the last block).
    for (; run < this.runs.length; run += 1) {
      const current = this.runs[run]!;
      if (current.from !== position || current.to !== position) {
        return StepResult.fail("Run is outside the document");
      }
      current.nodes.forEach((node) => children.push(node));
    }
    if (update < this.attrs.length) return StepResult.fail("Attribute update is outside a block");
    try {
      return StepResult.ok(doc.type.createChecked(doc.attrs, Fragment.from(children), doc.marks));
    } catch (error) {
      return StepResult.fail(error instanceof Error ? error.message : String(error));
    }
  }

  override getMap(): StepMap {
    const ranges: number[] = [];
    for (const run of this.runs) ranges.push(run.from, run.to - run.from, run.nodes.size);
    return new StepMap(ranges);
  }

  invert(doc: ProseMirrorNode): Step {
    const runs: ScientBlockRun[] = [];
    const attrs: ScientBlockAttrs[] = [];
    const map = this.getMap();
    for (const run of this.runs) {
      const from = map.map(run.from, -1);
      runs.push({ from, to: from + run.nodes.size, nodes: doc.slice(run.from, run.to).content });
    }
    for (const update of this.attrs) {
      attrs.push({ pos: map.map(update.pos, 1), attrs: doc.nodeAt(update.pos)!.attrs });
    }
    return new ScientReplaceBlocksStep(runs, attrs);
  }

  override map(mapping: Mappable): Step | null {
    const runs: ScientBlockRun[] = [];
    for (const run of this.runs) {
      const from = mapping.mapResult(run.from, 1);
      const to = mapping.mapResult(run.to, -1);
      if (from.deletedAcross && to.deletedAcross) return null;
      runs.push({ from: from.pos, to: Math.max(from.pos, to.pos), nodes: run.nodes });
    }
    const attrs: ScientBlockAttrs[] = [];
    for (const update of this.attrs) {
      const pos = mapping.mapResult(update.pos, 1);
      if (pos.deletedAfter) return null;
      attrs.push({ pos: pos.pos, attrs: update.attrs });
    }
    return new ScientReplaceBlocksStep(runs, attrs);
  }

  toJSON(): unknown {
    return {
      stepType: STEP_ID,
      runs: this.runs.map((run) => ({
        from: run.from,
        to: run.to,
        nodes: run.nodes.toJSON(),
      })),
      attrs: this.attrs.map((update) => ({ pos: update.pos, attrs: update.attrs })),
    };
  }

  static override fromJSON(schema: Schema, json: unknown): ScientReplaceBlocksStep {
    const value = json as {
      readonly runs?: ReadonlyArray<{ from: number; to: number; nodes: unknown }>;
      readonly attrs?: ReadonlyArray<{ pos: number; attrs: ProseMirrorNode["attrs"] }>;
    };
    if (!Array.isArray(value.runs) || !Array.isArray(value.attrs)) {
      throw new RangeError("Invalid input for ScientReplaceBlocksStep.fromJSON");
    }
    return new ScientReplaceBlocksStep(
      value.runs.map((run) => ({
        from: run.from,
        to: run.to,
        nodes: Fragment.fromJSON(schema, run.nodes),
      })),
      value.attrs.map((update) => ({ pos: update.pos, attrs: update.attrs })),
    );
  }
}

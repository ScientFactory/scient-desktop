const LIMIT = 4_000_000;

/**
 * For each item of `before`, the index of the item of `after` it is now, or -1: equal items
 * matched in order (their longest common run), and between two matches a run of changed items
 * paired place by place when both runs are as long. Any other item is not proved to survive.
 */
export function latexBlockAlignment(before: readonly string[], after: readonly string[]): number[] {
  const result = before.map(() => -1);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    result[start] = start;
    start++;
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    result[before.length - 1 - end] = after.length - 1 - end;
    end++;
  }
  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);
  const matches: [number, number][] = [];
  if (a.length && b.length && (a.length + 1) * (b.length + 1) <= LIMIT) {
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        table[i * width + j] =
          a[i] === b[j]
            ? table[(i + 1) * width + j + 1]! + 1
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    for (let i = 0, j = 0; i < a.length && j < b.length;)
      if (a[i] === b[j]) matches.push([i++, j++]);
      else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
      else j++;
  }
  const anchors: [number, number][] = [[-1, -1], ...matches, [a.length, b.length]];
  for (let index = 1; index < anchors.length; index++) {
    const [fromA, fromB] = anchors[index - 1]!;
    const [toA, toB] = anchors[index]!;
    if (index < anchors.length - 1) result[start + toA] = start + toB;
    if (toA - fromA === toB - fromB)
      for (let step = 1; step < toA - fromA; step++)
        result[start + fromA + step] = start + fromB + step;
  }
  return result;
}

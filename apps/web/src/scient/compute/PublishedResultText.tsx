import type { ComputeResultCounts } from "@t3tools/contracts/scientComputeResults";
import { useGT, useLocale, plural, part, n } from "gt-react";

export function PublishedResultText({
  counts,
}: {
  readonly counts?: ComputeResultCounts | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const items =
    counts === undefined
      ? []
      : [
          counts.values > 0
            ? gt`${plural({ count: counts.values }, { one: part`${n} value`, other: part`${n} values` })}`
            : null,
          counts.tables > 0
            ? gt`${plural({ count: counts.tables }, { one: part`${n} table`, other: part`${n} tables` })}`
            : null,
          counts.figures > 0
            ? gt`${plural({ count: counts.figures }, { one: part`${n} figure`, other: part`${n} figures` })}`
            : null,
          counts.files > 0
            ? gt`${plural({ count: counts.files }, { one: part`${n} other file`, other: part`${n} other files` })}`
            : null,
        ].filter((item) => item !== null);
  return items.length === 0
    ? gt`Results saved.`
    : gt`Saved ${{ items: new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items) }}.`;
}

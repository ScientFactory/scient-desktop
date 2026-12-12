/** Check delivery and basic data shape. Accuracy and readability need a separate review. */
export function hasInlineChart(answer: string): boolean {
  const record = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const series = (v: unknown) => Array.isArray(v) && v.length > 0;
  const vegaView = (view: unknown, inheritedData = false): boolean => {
    if (!record(view)) return false;
    const hasData =
      (view.data === undefined ? inheritedData : record(view.data) && series(view.data.values)) ||
      (record(view.datasets) && Object.values(view.datasets).some(series));
    const mark = record(view.mark) ? view.mark.type : view.mark;
    if (hasData && typeof mark === "string" && mark.length > 0) return true;
    if (vegaView(view.spec, hasData)) return true;
    return [view.layer, view.hconcat, view.vconcat, view.concat].some(
      (views) => Array.isArray(views) && views.some((child: unknown) => vegaView(child, hasData)),
    );
  };
  for (const [, lang, source] of answer.matchAll(
    /^ {0,3}```(vega-lite|plotly)[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gmu,
  )) {
    try {
      const chart: unknown = JSON.parse(source ?? "");
      if (!record(chart)) continue;
      if (lang === "plotly") {
        if (
          Array.isArray(chart.data) &&
          chart.data.some(
            (trace: unknown) =>
              record(trace) && [trace.x, trace.y, trace.z, trace.values].some(series),
          )
        )
          return true;
      } else if (vegaView(chart)) return true;
    } catch {
      // A later fence may contain the chart.
    }
  }
  return false;
}

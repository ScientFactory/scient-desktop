// Reports may come from different runner roots. Normalize to the owning package,
// and use medians when several complete CI runs supply samples for one file.
export function weightsFromReports(reports, suite = "web") {
  if (!["web", "server"].includes(suite)) throw new Error(`Unknown suite: ${suite}`);
  const samples = new Map();
  for (const report of reports) {
    if (!Array.isArray(report.testResults) || report.testResults.length === 0)
      throw new Error("Expected a nonempty Vitest JSON report");
    if (report.success !== true) throw new Error("Expected a successful Vitest report");
    const seen = new Set();
    for (const result of report.testResults) {
      const name = result.name.replaceAll("\\", "/");
      const marker = `/apps/${suite}/`;
      const key = name.slice(name.lastIndexOf(marker) + marker.length);
      // Server tests also live in T3's top-level benchmarks, replays, stories and testkit.
      const isTest =
        /^(src|integration|scripts|benchmarks|replays|stories|testkit)\/.*\.test\.tsx?$/.test(key);
      const isStory = suite === "server" && /^(src|stories|testkit)\/.*\.story\.ts$/.test(key);
      if (!name.includes(marker) || !(isTest || isStory))
        throw new Error(`Unexpected ${suite} test path: ${name}`);
      if (seen.has(key)) throw new Error(`Duplicate file in report: ${key}`);
      seen.add(key);
      if (result.status === "pending") continue;
      if (result.status !== "passed") throw new Error(`Unsuccessful file: ${key}`);
      // CI runs both suites' files in parallel, so gaps between results mean nothing; each
      // sequencer adds its own per-file start cost to these durations.
      const seconds = (result.endTime - result.startTime) / 1_000;
      if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`Invalid duration: ${key}`);
      const values = samples.get(key) ?? [];
      values.push(seconds);
      samples.set(key, values);
    }
  }
  return Object.fromEntries(
    [...samples]
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([key, values]) => {
        values.sort((a, b) => a - b);
        const middle = Math.floor(values.length / 2);
        const median =
          values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
        return [key, Math.max(0.001, Math.round(median * 1_000) / 1_000)];
      }),
  );
}

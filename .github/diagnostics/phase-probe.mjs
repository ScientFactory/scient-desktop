import { appendFileSync } from "node:fs";

async function metrics(session) {
  const { metrics } = await session.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

// Keep raw frames and generated source locations on the runner only.
export async function beginProbe(page, label) {
  if (!process.env.PROFILE_LOG) return async () => {};
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: 1000 });
  const before = await metrics(session);
  await session.send("Profiler.start");
  return async (timing) => {
    try {
      const after = await metrics(session);
      const { profile } = await session.send("Profiler.stop");
      if (!profile.samples?.length) throw Error("No samples for " + label);
      appendFileSync(
        process.env.PROFILE_LOG,
        JSON.stringify({ label, before, after, profile, timing }) + "\n",
      );
    } finally {
      await session.detach();
    }
  };
}

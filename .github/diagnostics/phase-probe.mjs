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
      // Read the document clock on both sides of the monotonic sample. Navigation
      // can replace the renderer, which can restart profiling after time zero.
      const low = timing ? await page.evaluate(() => performance.now()) : undefined;
      const after = await metrics(session);
      const high = timing ? await page.evaluate(() => performance.now()) : undefined;
      const { profile } = await session.send("Profiler.stop");
      if (!profile.samples?.length) throw Error("No samples for " + label);
      appendFileSync(
        process.env.PROFILE_LOG,
        JSON.stringify({ label, before, after, profile, timing, low, high }) + "\n",
      );
    } finally {
      await session.detach();
    }
  };
}

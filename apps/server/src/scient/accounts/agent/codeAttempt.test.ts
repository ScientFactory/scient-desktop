import { expect, it } from "@effect/vitest";
import { codeAttempt } from "./codeAttempt.ts";

it("does not count sign-ins without a code step", () => {
  expect(codeAttempt(() => 0).summary("agent", "signed_in", [])).toBeUndefined();
});
it("times the first match and entry once, even on later polls and retries", () => {
  let now = 300;
  const run = codeAttempt(() => now);
  run.observe({ stage: "detected" });
  now += 2600;
  run.observe({ stage: "lookup", match: "none" });
  now += 400;
  run.observe({ stage: "lookup", match: "multiple" });
  now += 100;
  run.observe({ stage: "detected" });
  run.observe({ stage: "lookup", match: "automatic" });
  run.observe({ stage: "offered" });
  now += 500;
  run.observe({ stage: "offered" });
  run.observe({ stage: "typed", via: "selected", source: "whatsapp" });
  now += 1000;
  run.observe({ stage: "typed", via: "provided", source: "other" });
  expect(
    run.summary("manual_tab", "passed_step", [
      { source: "whatsapp", outcome: "found" },
      { source: "messages", outcome: "unavailable" },
    ]),
  ).toEqual({
    feature: "accounts.code_attempt",
    trigger: "manual_tab",
    outcome: "passed_step",
    match: "multiple",
    entry: "selected",
    source: "whatsapp",
    whatsappRead: "found",
    messagesRead: "unavailable",
    matchMs: 3000,
    offerMs: 3100,
    entryMs: 3600,
    durationMs: 4600,
    retried: true,
  });
});
it("keeps lookup failure distinct from a skipped search and a successful sign-in", () => {
  const run = codeAttempt(() => 42);
  run.observe({ stage: "detected" });
  expect(run.summary("person", "needs_user", [])).toMatchObject({
    match: "unchecked",
    entry: "none",
  });
  run.observe({ stage: "lookup", match: "none" });
  const result = run.summary("person", "signed_in", [{ source: "mail", outcome: "timeout" }]);
  expect(result).toMatchObject({
    match: "none",
    entry: "none",
    mailRead: "timeout",
    outcome: "signed_in",
  });
  expect(result).not.toHaveProperty("entryMs");
});

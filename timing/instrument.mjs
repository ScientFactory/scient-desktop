// Adds temporary timing to one checkout. Usage: node instrument.mjs <checkout> <main|pr>
import fs from "node:fs";
import path from "node:path";
const [root, build] = process.argv.slice(2);
const pr = build === "pr";
const edit = (file, pairs) => {
  const at = path.join(root, file);
  let s = fs.readFileSync(at, "utf8");
  for (const [from, to, only] of pairs) {
    if (only && !pr) continue;
    const n = s.split(from).length - 1;
    if (n !== 1) throw new Error(`${file}: found ${n} times: ${from.slice(0, 90)}`);
    s = s.replace(from, () => to);
  }
  fs.writeFileSync(at, s);
};
const module = (proc, effect) => `// TEMPORARY TIMING, never merged. Appends JSON lines to a fixed test file.
import * as NodeFS from "node:fs";
${effect ? 'import * as Effect from "effect/Effect";\n' : ""}
const FILE = "C:/bct/timing/raw/live-${proc}.jsonl";
let lines: Array<string> = [];
let press = 0;
export const newPress = (what: string) => {
  press += 1;
  log("press.start", 0, { what });
};
/** \`t\` is the wall time at the span's end, \`ms\` its length. */
export const log = (span: string, ms: number, more: object = {}) =>
  void lines.push(JSON.stringify({ t: Date.now(), press, span, ms: Math.round(ms * 10) / 10, ...more }) + "\\n");
setInterval(() => {
  if (lines.length === 0) return;
  const text = lines.join("");
  lines = [];
  NodeFS.appendFile(FILE, text, () => {});
}, 200).unref();
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  if (now - last - 50 > 200) log("event-loop.gap", now - last - 50);
  last = now;
}, 50).unref();
log("process.start", 0, { build: "${build}", pid: process.pid });

export const span = async <A>(name: string, work: () => Promise<A>, more: object = {}): Promise<A> => {
  const started = performance.now();
  let failed: string | undefined;
  try {
    return await work();
  } catch (cause) {
    failed = String((cause as Error)?.message ?? cause).slice(0, 120);
    throw cause;
  } finally {
    log(name, performance.now() - started, failed === undefined ? more : { ...more, failed });
  }
};
/** For answered(): whether it gave up, and when the work came after all. */
export const answer = (name: string, limitMs: number, work: Promise<unknown>) => {
  const started = performance.now();
  let hit = false;
  const late = (how: string) => () => {
    if (hit) log(name + "." + how, performance.now() - started, { limitMs });
  };
  void work.then(late("came-late"), late("failed-late"));
  return {
    hit: () => { hit = true; },
    end: () => log(name, performance.now() - started, { limitMs, hit }),
  };
};
${effect ? `export const spanEffect = <A, E, R>(name: string, work: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const started = performance.now();
    return Effect.ensuring(work, Effect.sync(() => log(name, performance.now() - started)));
  });
` : ""}`;
fs.writeFileSync(path.join(root, "apps/server/src/preview/clickTiming.ts"), module("server", true));
fs.writeFileSync(path.join(root, "apps/desktop/src/preview/clickTiming.ts"), module("desktop", false));

edit("apps/server/src/mcp/toolkits/preview/handlers.ts", [
  ['import * as Effect from "effect/Effect";', 'import * as Effect from "effect/Effect";\nimport { newPress, spanEffect } from "../../../preview/clickTiming.ts";'],
  ["  // SCIENT-FORK:START — Scient Accounts: recheck existing-tab profile access before every action.\n  const request = (", "  const request = (...args: Parameters<typeof requestNow>) =>\n    spanEffect(`handler.request.${operation}`, requestNow(...args));\n  const requestNow = ("],
  ["  const page = yield* broker\n    .invoke<PreviewAutomationStatus>({", "  const page = yield* spanEffect(\"handler.status-after\", broker\n    .invoke<PreviewAutomationStatus>({"],
  ["    .pipe(Effect.orElseSucceed(() => null));\n  return {\n    result,", "    .pipe(Effect.orElseSucceed(() => null)));\n  return {\n    result,"],
  ["          const startedAt = yield* monotonicMillis;\n          const timeoutMs = \"timeoutMs\" in decoded", "          newPress(action);\n          const startedAt = yield* monotonicMillis;\n          const timeoutMs = \"timeoutMs\" in decoded"],
  ["          const result = yield* resumeAfterGesture(\n            invokeTargeted<Pick<PreviewAutomationStatus, \"dialog\" | \"download\">>(", "          const result = yield* spanEffect(\"handler.act\", resumeAfterGesture(\n            invokeTargeted<Pick<PreviewAutomationStatus, \"dialog\" | \"download\">>("],
  ["              timeoutMs,\n            ),\n          );\n          if (!observe) return result;", "              timeoutMs,\n            ),\n          ));\n          if (!observe) return result;"],
]);
edit("apps/server/src/preview/ServerBrowser.ts", [
  ['import * as Semaphore from "effect/Semaphore";', 'import * as Semaphore from "effect/Semaphore";\nimport { log as logTiming, span } from "./clickTiming.ts";'],
  ["  const runOperation = async (\n    request: PreviewAutomationRequest,\n    deadlineMs: number,\n  ): Promise<unknown> => {", "  const runOperation = (request: PreviewAutomationRequest, deadlineMs: number): Promise<unknown> =>\n    span(`browser.request.${request.operation}`, () => runOperationNow(request, deadlineMs));\n  const runOperationNow = async (\n    request: PreviewAutomationRequest,\n    deadlineMs: number,\n  ): Promise<unknown> => {"],
  ["      await tab.human.waitForPerson(deadlineMs - 1000);", "      await span(\"browser.wait-for-person\", () => tab.human.waitForPerson(deadlineMs - 1000));"],
  ["          await temporary.returnControl();", "          await span(\"browser.return-control\", () => temporary.returnControl());"],
  ["    return tab.control.agent(\n      agentSessionId,\n      async () => {\n", "    const queuedAt = performance.now();\n    return tab.control.agent(\n      agentSessionId,\n      async () => {\n        logTiming(`browser.queue.${request.operation}`, performance.now() - queuedAt);\n"],
  ["        const download = await tab.actionDownloads.after(\n          { since: clickedAt, navigation: generation },", "        const download = await span(\"browser.downloads-after\", () => tab.actionDownloads.after(\n          { since: clickedAt, navigation: generation },"],
  ["              tab.settledGeneration < tab.navigationGeneration),\n        );\n        return download === undefined ? undefined : { download };", "              tab.settledGeneration < tab.navigationGeneration),\n        ));\n        return download === undefined ? undefined : { download };"],
  ["          ServerBrowserPage.click(tab.page, clickInput, pointerFor(tab), assertCurrent),", "          span(\"page.click\", () => ServerBrowserPage.click(tab.page, clickInput, pointerFor(tab), assertCurrent)),"],
]);
edit("apps/server/src/preview/ServerBrowserPage.ts", [
  ['import * as Function from "effect/Function";', 'import * as Function from "effect/Function";\nimport { answer, span } from "./clickTiming.ts";'],
  ["const answered = <A>(promise: Promise<A>, limitMs = FRAME_ANSWER_MS) => {", "const answered = <A>(promise: Promise<A>, limitMs = FRAME_ANSWER_MS, name = \"other\") => {\n  const timing = answer(`page.answered.${name}`, limitMs, promise);"],
  ["    timer = setTimeout(() => resolve(undefined), limitMs);\n  });\n  return Promise.race([promise.catch(() => undefined), late]).finally(() => clearTimeout(timer));", "    timer = setTimeout(() => { timing.hit(); resolve(undefined); }, limitMs);\n  });\n  return Promise.race([promise.catch(() => undefined), late]).finally(() => { clearTimeout(timer); timing.end(); });"],
  ["  const track = async <A>(stage: SnapshotStage, operation: () => Promise<A>) => {", "  const track = <A>(stage: SnapshotStage, operation: () => Promise<A>) =>\n    span(`snapshot.${stage}`, () => trackNow(stage, operation));\n  const trackNow = async <A>(stage: SnapshotStage, operation: () => Promise<A>) => {"],
  ["track(\"frames\", () => read()), recordTargets(input.page)", "track(\"frames\", () => read()), span(\"snapshot.recordTargets\", () => recordTargets(input.page))", true],
  ["    await locator.waitFor({ state, timeout: waitMs });\n    if (await answered(locator.evaluate(coveredByDialog, until - Date.now()), waitMs + 250))", "    await span(\"requireTarget.waitFor\", () => locator.waitFor({ state, timeout: waitMs }));\n    if (await answered(locator.evaluate(coveredByDialog, until - Date.now()), waitMs + 250, \"coveredByDialog\"))"],
  ["(await answered(isUsable(locator, state)))", "(await answered(isUsable(locator, state), undefined, \"isUsable\"))"],
  ["  await scrollIntoView(locator, timeout());\n  const box = await locator.boundingBox({ timeout: timeout() });\n  if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };\n  const viewport = page.viewportSize();", "  await span(\"targetPoint.scrollIntoView\", () => scrollIntoView(locator, timeout()));\n  const box = await span(\"targetPoint.boundingBox\", () => locator.boundingBox({ timeout: timeout() }));\n  if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };\n  const viewport = page.viewportSize();"],
  ["(await answered((async () => locator.evaluate(isDownloadLink))()))", "(await answered((async () => locator.evaluate(isDownloadLink))(), undefined, \"onDownloadLink\"))"],
  // clickTarget
  ["  assertCurrent: () => void,\n  // SCIENT-FORK:END\n) => {\n  // SCIENT-FORK:START\n  const held = locator && (await holdTarget(page, locator, input.locator ?? input.selector));\n", "  assertCurrent: () => void,\n  // SCIENT-FORK:END\n) => {\n  // SCIENT-FORK:START\n  const held = locator && (await span(\"click.holdTarget\", () => holdTarget(page, locator, input.locator ?? input.selector)));\n", true],
  ["    await requireTarget(page, locator, input, \"visible\", Math.min(input.targetWaitMs, timeout()));\n", "    await span(\"click.requireTarget\", () => requireTarget(page, locator, input, \"visible\", Math.min(input.targetWaitMs!, timeout())));\n"],
  ["  const point = await targetPoint(page, locator, input, timeout);\n  // SCIENT-FORK\n  const downloadLink", "  const point = await span(\"click.targetPoint\", () => targetPoint(page, locator, input, timeout));\n  // SCIENT-FORK\n  const downloadLink"],
  ["  await pointer(point, \"click\");\n  // SCIENT-FORK: Stop before dispatch", "  await span(\"click.pointer\", () => Promise.resolve(pointer(point, \"click\")));\n  // SCIENT-FORK: Stop before dispatch"],
  ["          await element\n            .waitForElementState(\"enabled\", { timeout: Math.max(1, timeout() - 250) })\n            .catch((cause: Error) => {\n              if (cause.name !== \"TimeoutError\") throw cause;\n            });\n          await guard?.check();\n          assertCurrent();\n          return element.click({ ...options, timeout: timeout() });", "          await span(\"click.waitForElementState\", () => element\n            .waitForElementState(\"enabled\", { timeout: Math.max(1, timeout() - 250) }))\n            .catch((cause: Error) => {\n              if (cause.name !== \"TimeoutError\") throw cause;\n            });\n          await guard?.check();\n          assertCurrent();\n          return span(\"click.playwright-click\", () => element.click({ ...options, timeout: timeout() }));", true],
]);
if (!pr)
  edit("apps/server/src/preview/ServerBrowserPage.ts", [
    ["      : locator.click({ ...options, timeout: timeout() });", "      : span(\"click.playwright-click\", () => locator.click({ ...options, timeout: timeout() }));"],
  ]);
if (pr)
  edit("apps/server/src/scient/browser/TargetIdentity.ts", [
    ['import * as Schema from "effect/Schema";', 'import * as Schema from "effect/Schema";\nimport { answer, span } from "../../preview/clickTiming.ts";'],
    ["const answered = async <A>(work: Promise<A>, limitMs = ANSWER_MS): Promise<A | undefined> => {", "const answered = async <A>(work: Promise<A>, limitMs = ANSWER_MS, name = \"other\"): Promise<A | undefined> => {\n  const timing = answer(`identity.answered.${name}`, limitMs, work);"],
    ["    timer = setTimeout(() => resolve(undefined), limitMs);\n  });\n  return Promise.race([work.catch(() => undefined), late]).finally(() => clearTimeout(timer));", "    timer = setTimeout(() => { timing.hit(); resolve(undefined); }, limitMs);\n  });\n  return Promise.race([work.catch(() => undefined), late]).finally(() => { clearTimeout(timer); timing.end(); });"],
    ["          else dispose(handle);\n        })(),\n      ),", "          else dispose(handle);\n        })(),\n        undefined,\n        \"recordTargets.frame\",\n      ),"],
    ["answered(this.handle.evaluate((guard) => guard.changed()))", "answered(this.handle.evaluate((guard) => guard.changed()), undefined, \"check\")"],
    ["answered(this.handle.evaluate((guard) => guard.identity))", "answered(this.handle.evaluate((guard) => guard.identity), undefined, \"identity\")"],
    ["answered(this.handle.evaluate((guard) => guard.stop()))", "answered(this.handle.evaluate((guard) => guard.stop()), undefined, \"stop\")"],
    ["        const elements = await locator.elementHandles();\n", "        const elements = await span(\"hold.elementHandles\", () => locator.elementHandles());\n"],
    ["known ? await element.ownerFrame() : null", "known ? await span(\"hold.ownerFrame\", () => element.ownerFrame()) : null"],
    ["          for (const each of elements) dispose(each);\n        }\n      })(),\n    );\n    return new HeldTarget(", "          for (const each of elements) dispose(each);\n        }\n      })(),\n      undefined,\n      \"hold\",\n    );\n    return new HeldTarget("],
    ["      (await element.evaluateHandle(\n        pageTargets as (element: unknown, task: unknown) => Guard,\n        task,\n      )) as JSHandle<Guard>,", "      (await span(\"identity.guardOn.evaluate\", () => element.evaluateHandle(\n        pageTargets as (element: unknown, task: unknown) => Guard,\n        task,\n      ))) as JSHandle<Guard>,"],
    ["await answered(element.ownerFrame())", "await answered(element.ownerFrame(), undefined, \"guard.ownerFrame\")"],
    ["        forMs: Math.ceil(timeoutMs),\n      }),\n      timeoutMs,\n    );", "        forMs: Math.ceil(timeoutMs),\n      }),\n      timeoutMs,\n      \"guardOn\",\n    );"],
    ["      const element = await this.locator.elementHandle({ timeout: remaining() });", "      const element = await span(\"act.elementHandle\", () => this.locator.elementHandle({ timeout: remaining() }));"],
  ]);
edit("apps/desktop/src/preview/DesktopBrowserHost.ts", [
  ['import { createCdpRelayConnection, type CdpRelayConnection } from "./CdpRelay.ts";', `import { createCdpRelayConnection, type CdpRelayConnection } from "./CdpRelay.ts";
import { log as logTiming, span } from "./clickTiming.ts";

/** Every input command, and any other that took 100 ms or more. */
const timedCommand = (method: string, params: Record<string, unknown>, work: () => Promise<unknown>) => {
  const started = performance.now();
  const about =
    typeof params["functionDeclaration"] === "string"
      ? JSON.stringify(params["arguments"] ?? "").replace(/[^\\w .,:()=>-]/g, "").slice(0, 160)
      : String(params["type"] ?? "");
  const done = (failed: boolean) => () => {
    const ms = performance.now() - started;
    if (ms >= 100 || method.startsWith("Input.")) logTiming("cdp." + method, ms, { about, failed });
  };
  const answer = work();
  void answer.then(done(false), done(true));
  return answer;
};`],
  ["        send: (method, params, sessionId, owner, received) => {\n          // A child", "        send: (method, params, sessionId, owner, received) => timedCommand(method, params, () => {\n          // A child"],
  ["                : forward();\n        },\n        sessionDetached:", "                : forward();\n        }),\n        sessionDetached:"],
  ["    tab.focusEmulated = enabled;\n    for (", "    tab.focusEmulated = enabled;\n    logTiming(\"host.focus-emulation\", 0, { enabled });\n    for ("],
  ["    tab.painting = active;\n", "    tab.painting = active;\n    logTiming(\"host.painting\", 0, { active });\n"],
  ["            tab.frameStalled = true;\n", "            tab.frameStalled = true;\n            logTiming(\"host.frame-stalled\", 0);\n"],
  ["    webContents.capturePage().then(settled, settled);", "    void span(\"host.nudge-capture\", () => webContents.capturePage()).then(settled, settled);"],
  ["INPUT_COMPLETIONS.has(params[\"type\"]) ? undefined : waitForPerson(tab, live, epoch, deadline),", "INPUT_COMPLETIONS.has(params[\"type\"]) ? undefined : span(\"host.wait-for-person\", () => waitForPerson(tab, live, epoch, deadline)),"],
  ["    shownTabs.set(id, shown);\n", "    shownTabs.set(id, shown);\n    logTiming(\"host.shown\", 0, { shown });\n"],
  ["    tab.personUntil = at + PERSON_INPUT_HOLD_MS;\n", "    tab.personUntil = at + PERSON_INPUT_HOLD_MS;\n    logTiming(\"host.person-input\", 0);\n"],
]);
console.log("instrumented", root, build);

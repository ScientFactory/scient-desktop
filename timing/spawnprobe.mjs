// Adds, to the timing file of both builds, how long each process start blocks the server. node spawnprobe.mjs <checkout>
import fs from "node:fs";
const f = `${process.argv[2]}/apps/server/src/preview/clickTiming.ts`;
let s = fs.readFileSync(f, "utf8");
if (!s.includes("child.spawn-blocks")) {
  s = s.replace('import * as Effect', 'import { ChildProcess } from "node:child_process";\nimport * as Effect');
  s += `
// How long starting a process holds the event loop (the call itself, not the child's run).
const proto = ChildProcess.prototype as unknown as { spawn: (options: { file?: string }) => unknown };
const originalSpawn = proto.spawn;
proto.spawn = function (options) {
  const started = performance.now();
  try {
    return originalSpawn.call(this, options);
  } finally {
    const ms = performance.now() - started;
    if (ms > 50) log("child.spawn-blocks", ms, { file: String(options?.file ?? "").split(/[\\\\/]/).at(-1) });
  }
};
`;
  fs.writeFileSync(f, s);
}
console.log("ok", f);

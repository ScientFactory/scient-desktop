// Insert identical milestones in both pinned builds. All variants are runner-only.
import { readFileSync, writeFileSync } from "node:fs";
function edit(file, pairs) {
  let text = readFileSync(file, "utf8");
  for (const [needle, replacement] of pairs) {
    if (text.split(needle).length !== 2) throw Error("Mismatch: " + file + " " + needle);
    text = text.replace(needle, () => replacement);
  }
  writeFileSync(file, text);
}
const router = "const router = startAppServices();";
const load = "const initialRouteLoad = router.load();";
const root = "ReactDOM.createRoot(";
const auth = "const authGateState = await resolveInitialServerAuthGateState();";
const route = "const nextOpenKey =";
const mount = 'renderState === "ready" || renderState === "loading"';
const key = "const routeThreadKey = scopedThreadKey(routeThreadRef);";
const data = "const serverLatestRun = serverRunState?.latestRun ?? null;";
for (const name of ["candidate", "reference"]) {
  const dir = name + "/apps/web/src/";
  const scient = name === "candidate";
  edit(dir + "main.tsx", [
    [
      router,
      (scient
        ? 'import { LazyThreadRouteView as ProbeView } from "./components/LazyThreadRouteView";\n'
        : "") +
        'globalThis.__note?.("start-services");\n' +
        router,
    ],
    [
      load,
      'globalThis.__note?.("router-start");\n' +
        load +
        '\nvoid initialRouteLoad.then(()=>globalThis.__note?.("router-done"),()=>{});' +
        (scient
          ? `
      if(globalThis.__trial==="warm") {
        globalThis.__note?.("preload");
        void ProbeView.preload();
      }`
          : ""),
    ],
    [root, 'globalThis.__note?.("root");\n' + root],
  ]);
  edit(dir + "routes/__root.tsx", [
    [auth, 'globalThis.__note?.("auth-start");\n' + auth + '\nglobalThis.__note?.("auth-done");'],
  ]);
  edit(dir + "components/ThreadRouteView.tsx", [
    [
      route,
      `globalThis.__note?.("route-"+renderState+(serverThreadShell ? "-shell":"-no-shell")+(unlistedThread ? "-detail":""), serverThreadRef ? scopedThreadKey(serverThreadRef) : null);
    ` + route,
    ],
    ...(scient
      ? [
          [
            mount,
            'renderState === "ready" || (renderState === "loading" && (globalThis.__trial !== "gate" || serverThreadShell !== null))',
          ],
        ]
      : []),
  ]);
  edit(dir + "components/ChatView.tsx", [
    [key, key + '\nglobalThis.__note?.("chat-render", routeThreadKey);'],
    [
      data,
      'globalThis.__note?.(activeThread ? "has-thread" : "no-thread", routeThreadKey);\n' + data,
    ],
  ]);
  const state =
    "const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);";
  edit(dir + "state/threads.ts", [
    [
      state,
      state +
        '\nif(threadId) globalThis.__note?.("detail-"+state.status,environmentId+":"+threadId);',
    ],
  ]);
}
// Counterfactual only on the hub document. No files are edited in this fixture.
// The registration and navigation blockers still run. Only remove route notifications.
edit("candidate/apps/web/src/scient/fileSurfaces/useChatSurfaceSaveGuards.ts", [
  [
    "const location = useLocation({ structuralSharing: false });",
    `const observe = globalThis.__trial !== "quiet";
   const selected = useLocation({ structuralSharing: false, select: (next) => observe ? next : null });
   const location = selected ?? router.state.location;
   globalThis.__note?.(observe?"guard-normal":"guard-quiet");`,
  ],
]);
const page = 'const page = yield* browserPromise("page", () => context.newPage());';
const ready = "return { ...timing, ...network,";
const watch = "page.evaluate(`window.__clientMetrics.watch(location.pathname)`)";
const read = "const read = yield* evaluate(page, READ_SWITCH, SwitchRead);";
const hover = "yield* Effect.sleep(Duration.millis(350));";
edit("candidate/scripts/metrics/web/client-metrics.ts", [
  [
    "import * as NodeHttp from",
    'import { appendFileSync } from "node:fs";\nimport {install} from "./visibility.mjs";\nimport * as NodeHttp from',
  ],
  [
    page,
    page +
      `
    const probeCode="(() => {const direct=decodeURIComponent(location.pathname).endsWith("+
      JSON.stringify("/"+seeded.threads.medium)+");(" +install.toString()+ ")(direct?"+
      JSON.stringify(process.env.TRIAL)+":" + JSON.stringify(process.env.TRIAL==="warm"?"quiet":"normal")+
      ");if(direct) window.__measure("+
      JSON.stringify(rowKeyOf(seeded,"medium"))+",0);})();";
    yield* browserPromise("install visibility probe",()=>page.addInitScript(probeCode));`,
  ],
  [
    ready,
    `if(threadId!==undefined){
      const visibility = await page.evaluate("window.__collect()");
      appendFileSync(process.env.RESULTS,JSON.stringify({action:"load",cache,timing,visibility})+"\\n");
    }
    ` + ready,
  ],
  [
    hover,
    'const brief = mode.kind==="measure" && (mode.round===1 || mode.round===2);\n  yield* Effect.sleep(Duration.millis(brief ? 0 : 350));',
  ],
  [
    watch,
    "page.evaluate(`window.__target=\${JSON.stringify(rowKey)};window.__clientMetrics.watch(location.pathname)`)",
  ],
  [
    read,
    read +
      `
    const visibility=yield* browserPromise("collect switch",()=>page.evaluate("window.__collect()"));
    appendFileSync(process.env.RESULTS, JSON.stringify({action:"switch",name,round:mode.round,brief,visibility,reading:read.reading})+"\\n");`,
  ],
]);

import fs from "node:fs";
for (const n of process.argv.slice(2)) { const m = JSON.parse(fs.readFileSync(`raw/${n}-meta.json`)), T = fs.readFileSync(`trace/${n}.ndjson`, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch {} }).filter(Boolean);
  const r = (x) => ((x - m.serverAnswered) / 1000).toFixed(1), S = (t) => Number(t.startTimeUnixNano) / 1e6;
  console.log(n, "shown", r(m.threadShown), "opened", r(m.driverStarted));
  for (const t of T) if (/project.*(create|add)|scient_project|thread_launch|ThreadLaunch|launchThread|PreviewAutomationBroker.connect|^preview.list|ServerBrowser.openTab|awaitAttached|PreviewBrowser.install|ManagedProviderRuntimeActions.run$|DesktopBrowserChannel.endpoint/i.test(t.name) && !/Projection/.test(t.name)) console.log("  ", r(S(t)), Math.round(t.durationMs), t.name); } 

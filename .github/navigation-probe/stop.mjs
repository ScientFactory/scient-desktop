import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { log, machine, makeProject, playwrightFrom, prepareHome, resolveTarget, startServer } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const [spec, harness, out, count] = process.argv.slice(2);
const values={harness,out};
// Pressure on the two storage reads only. No live profile, transcript playback or model.
// Seed finished execution nodes on the active run in this throwaway server. They become
// historical when the adapter confirms Stop. Item and tool counts are independent.
function seedNodes(base, i) {
  const db = new DatabaseSync(path.join(base,"userdata/statev2.sqlite"),{timeout:2000});
  try {
    const root=db.prepare("select node_id from orchestration_v2_projection_nodes where kind='root_turn' and status='running' order by rowid desc limit 1").get();
    if(!root) throw Error("missing live root");
    const result=db.prepare(`WITH RECURSIVE ids(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM ids WHERE x<7500)
      INSERT INTO orchestration_v2_projection_nodes
      (node_id, thread_id, run_id, parent_node_id, root_node_id, kind, status, provider_thread_id, provider_turn_id, started_at, completed_at, payload_json)
      SELECT ? || x, thread_id, run_id, node_id, root_node_id, 'tool_call', 'completed',provider_thread_id,provider_turn_id,started_at,started_at,
      json_set(payload_json,'$.id',? || x,'$.parentNodeId',node_id,'$.kind','tool_call','$.status','completed','$.nativeItemRef',NULL,'$.completedAt',started_at)
      FROM orchestration_v2_projection_nodes CROSS JOIN ids WHERE node_id=?`).run("synthetic-"+i+"-","synthetic-"+i+"-",root.node_id);
    if(result.changes!==7500) throw Error("seed failed");
  }finally{db.close()}
}

const target={label:"probe",...resolveTarget(spec,process.execPath)};
const COMPOSER = '.ProseMirror[contenteditable="true"]';
async function newConversation(page) {
  // The app's own route to a blank draft: no reload, so the app stays warm.
  const button = page.getByRole("button", { name: /^New thread/ }).first();
  await button.click({ timeout: 10_000 });
  await page.waitForTimeout(600);
  const picker = page.locator('[role="dialog"] [role="option"]').first();
  if (await picker.isVisible().catch(() => false)) await picker.click();
  await page.waitForFunction(() => !document.querySelector('[data-message-role]'), undefined, { timeout: 10_000 });
  await page.locator(COMPOSER).first().waitFor({ timeout: 10_000 });
}

async function runOnce(target, round) {
  const home = path.join(os.tmpdir(), `stop-probe-${process.pid}-${target.label}-${round}`);
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const agent = path.join(home, "agent.mjs");
  const agentLog = path.join(home, "agent.ndjson");
  fs.copyFileSync(path.join(here, "agent.mjs"), agent);
  fs.writeFileSync(agentLog, "");
  const base = prepareHome({ home, agent, node: process.execPath });
  const settings = path.join(base, "userdata/settings.json");
  const parsed = JSON.parse(fs.readFileSync(settings, "utf8"));
  parsed.providerInstances.devReplay.config.commandArgs = [agent, agentLog];
  fs.writeFileSync(settings, JSON.stringify(parsed));
  const project = path.join(home, "project");
  await makeProject({ dir: project, files: 60 });
  const server = await startServer({ target, home, base });
  const result = { label: target.label, round, started: machine(), serverReadyMs: server.readyMs, samples: [] };
  let browser;
  try {
    await server.cli(["project", "add", project]);
    browser = await playwrightFrom(values.harness).chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pairing = /https?:\/\/\S+\/pair#token=\S+/.exec(await server.cli(["pair", "--label", "first-answer"]))?.[0];
    await page.goto(pairing);
    await page.waitForFunction(() => !location.pathname.startsWith("/pair"), undefined, { timeout: 30_000 });
    await page.waitForTimeout(2_000);
    result.chromium = browser.version();
    await page.goto(`${server.origin}/`);
    await page.locator(COMPOSER).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_500);

    for(let i=0;i<Number(count);i++){
      if(i) await newConversation(page);
      const composer=page.locator(COMPOSER).first();
      await composer.click();
      await page.keyboard.type("Question probe-answer-"+i);
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>document.querySelector('[data-message-role="assistant"]')?.textContent.includes("cache owner"),null,{timeout:15000});
      if(i%2) seedNodes(base,i);
      await page.waitForTimeout(600);
      const button=page.locator('button[aria-label="Stop generation"]:visible').first();
      await button.evaluate(el=>{
        const state=window.__stopSample={};
        el.addEventListener('click',e=>{
          state.click=performance.timeOrigin+e.timeStamp;
          const tick=()=>{
            const time=performance.timeOrigin+performance.now();
            const stop=document.querySelector('button[aria-label="Stopping"],button[aria-label="Stop generation"]');
            if(stop?.getAttribute('aria-label')==="Stopping") state.pending??=time;
            if(!stop){state.idle=time;return;}
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        },{once:true,capture:true})
      });
      await button.click({timeout:3000});
      await page.waitForFunction(()=>window.__stopSample.idle,null,{polling:"raf",timeout:15000});
      const state=await page.evaluate(()=>window.__stopSample);
      await composer.click();
      const follow="probe-short-"+i;
      await page.keyboard.type(follow);
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>[...document.querySelectorAll('[data-message-role="assistant"]')].some(el=>el.textContent.includes("ENDMARK")),null,{timeout:20000});
      const marks=fs.readFileSync(agentLog,"utf8").trim().split(String.fromCharCode(10)).map(x=>JSON.parse(x));
      const delta=(name)=>Math.round(marks.find(x=>x.step===name && x.at>=state.click && (!x.token || x.token===follow))?.at-state.click);
      const sample={addedNodes:i%2?7500:0,pending:state.pending?Math.round(state.pending-state.click):null, cancel:delta("cancel"), cancelled:delta("cancelled"), stopGone:Math.round(state.idle-state.click), nextPrompt:delta("prompt")};
      if(![sample.cancel,sample.cancelled,sample.nextPrompt].every(Number.isFinite)) throw Error("Missing provider receipt "+JSON.stringify(sample));
      result.samples.push(sample);
      log(sample);
      await page.waitForTimeout(750);
    }
    const trace = path.join(base,"userdata/logs/server.trace.ndjson");
    if(fs.existsSync(trace))result.spans=fs.readFileSync(trace,"utf8").trim().split(String.fromCharCode(10)).flatMap(line=>{
      try{const x=JSON.parse(line);return /^(EnvironmentCommands.interruptThreadTurn|Orchestrator.dispatchThreadStop|Orchestrator.dispatchBackgroundWorkSettle|Orchestrator.dismissPendingSecretRequests|ProviderTurnControlService.interrupt)$/.test(x.name)?[[x.name,x.durationMs]]:[];}catch{return [];}
    });
  } finally {
    await browser?.close();
    await server.stop();
    fs.writeFileSync(out,JSON.stringify(result,null,2));
    fs.rmSync(home,{recursive:true,force:true});
  }
}
await runOnce(target,0);
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { log, machine, makeProject, playwrightFrom, prepareHome, resolveTarget, startServer } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const [spec, harness, out, count] = process.argv.slice(2);
const values={harness,out};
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
    result.variant=process.env.VARIANT||'candidate';
    const network=await context.newCDPSession(page);
    await network.send('Network.enable');
    let sent,received=[];
    network.on('Network.webSocketFrameSent',event=>{
      if(event.response.payloadData.includes('thread.stop')){
        sent=event.timestamp;
        received=[];
      }
    });
    network.on('Network.webSocketFrameReceived',event=>{
      if(sent===undefined||received.length>=32)return;
      const msg=event.response.payloadData;
      const label=/interrupted|cancelled|interrupt_result/.test(msg)?'terminal-msg':/interrupt_request|thread.stop/.test(msg)?'request-msg':'other-msg';
      received.push([label,Math.round(1000*(event.timestamp-sent)),msg.length]);
    });
    await page.addInitScript(variant=>{
      window.__stopNote=label=>{
        const state=window.__stopSample;
        if(state?.click && !state.idle)state.notes.push([label,Math.round(performance.timeOrigin+performance.now()-state.click)]);
      };
      const Original=window.WebSocket;
      window.WebSocket=class extends Original {
        constructor(...args){
          super(...args);
          this.addEventListener('message',event=>{
            if(!window.__stopSample?.click || window.__stopSample.idle) return;
            const msg=typeof event.data==='string'?event.data:'';
            window.__stopNote(/interrupted|cancelled|interrupt_result/.test(msg)?'terminal-msg':/interrupt_request|thread.stop/.test(msg)?'request-msg':'other-msg');
          });
        }
        send(value){
          if(window.__stopSample?.click && !window.__stopSample.idle)window.__stopNote(typeof value==='string'&&value.includes('thread.stop')?'stop-rpc':'other-send');
          super.send(value);
        }
      }
    },result.variant);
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
      const countKids=[0,1,3,3,1,0][Math.floor(i/2)];
      const parent="probe-answer-"+i;
      const kids=Array.from({length:countKids},(_,j)=>"probe-child-"+(10*i+j+1));
      const read=()=>fs.readFileSync(agentLog,"utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
      const waitMarks=async(step,tokens)=>{
        const deadline=Date.now()+15000;
        for(;;){
          const all=read().filter(m=>m.step===step).map(m=>m.token);
          if(tokens.every(t=>all.includes(t)))return;
          if(Date.now()>deadline){
            log("Expected",step,tokens,"saw",all);
            log("fixture",fs.readFileSync(path.join(home,"timing.ndjson"),"utf8").split("\n").filter(t=>/parent-ready|child-requested|fixture-error|running/.test(t)).slice(-16));
            throw Error("Incomplete family for "+step);
          }
          await page.waitForTimeout(50);
        }
      };
      const composer=page.locator(COMPOSER).first();
      await composer.click();
      await page.keyboard.type("Question "+parent+" kids-"+countKids);
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>document.querySelector('[data-message-role="assistant"]')?.textContent.includes("cache owner"),null,{timeout:15000});

      await waitMarks("first-chunk",[parent,...kids]);
      await page.waitForTimeout(1000);
      const button=page.locator('button[aria-label="Stop generation"]:visible').first();
      await button.evaluate(el=>{
        const state=window.__stopSample={notes:[],frames:[]};
        el.addEventListener('click',e=>{
          state.click=performance.timeOrigin+e.timeStamp;
          const mask=document.querySelector('.streamed-reveal');
          state.front=mask?parseFloat(mask.style.getPropertyValue('--reveal-front')):null;
          const tick=()=>{
            const time=performance.timeOrigin+performance.now();
            state.frames.push(Math.round(time-state.click));
            const stop=document.querySelector('button[aria-label="Stopping"],button[aria-label="Stop generation"]');
            if(stop?.getAttribute('aria-label')==="Stopping") state.pending??=time;
            if(!stop){state.idle=time;return;}
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        },{once:true,capture:true})
      });
      sent=undefined; received=[];
      await button.click({timeout:3000});
      await page.waitForFunction(()=>window.__stopSample.idle,null,{polling:"raf",timeout:15000});
      const state=await page.evaluate(()=>window.__stopSample);
      const wire=received.slice();sent=undefined;
      await waitMarks("cancelled",[parent,...kids]);
      const confirmed=Date.now();
      const family=[parent,...kids].map(token=>{
        const marks=read().filter(m=>m.token===token);
        const at=step=>Math.round(marks.find(m=>m.step===step)?.at-state.click);
        const start=at('first-chunk'), cancel=at('cancel'), done=at('cancelled');
        if(!(start<0&&cancel>=0&&done>=cancel))throw Error('Bad family timing '+token);
        return {token,start,cancel,done};
      });
      await composer.click();
      const follow="probe-short-"+i;
      await page.keyboard.type(follow);
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>[...document.querySelectorAll('[data-message-role="assistant"]')].some(el=>el.textContent.includes("ENDMARK")),null,{timeout:20000});
      const marks=fs.readFileSync(agentLog,"utf8").trim().split(String.fromCharCode(10)).map(x=>JSON.parse(x));
      if(!marks.some(x=>x.step==="last-chunk"&&x.token===follow))throw Error("Missing follow-up answer");
      const delta=(name)=>Math.round(marks.find(x=>x.step===name && x.at>=state.click && (!x.token || x.token===follow))?.at-state.click);
      const sample={wire,wait:1000,countKids,childDelay:i%2?425:0,family,confirmed:confirmed-state.click,click:state.click,front:state.front,notes:state.notes,frames:state.frames,pending:state.pending?Math.round(state.pending-state.click):null, cancel:family[0].cancel, cancelled:family[0].done, stopGone:Math.round(state.idle-state.click), nextPrompt:delta("prompt")};
      if(![sample.cancel,sample.cancelled,sample.nextPrompt].every(Number.isFinite)) throw Error("Missing provider receipt "+JSON.stringify(sample));
      result.samples.push(sample);
      log(result.variant,i,sample.cancel,sample.cancelled,sample.stopGone);
      await page.waitForTimeout(750);
    }
    const trace = path.join(base,"userdata/logs/server.trace.ndjson");
    await page.waitForTimeout(1800);
    const spans=fs.readFileSync(trace,"utf8").trim().split(String.fromCharCode(10)).flatMap(line=>{
      try{
        const x=JSON.parse(line);
        if(!Number.isFinite(x.durationMs)|| !x.startTimeUnixNano) return [];
        if(x.durationMs<0.5&&!/probeReadTurn|interrupt|stop|settle|dispatch|publish|commit/i.test(x.name)) return [];
        return [[x.name,Number(x.startTimeUnixNano)/1e6,x.durationMs]];
      }catch{return []}
    });
    const ticks=fs.readFileSync(path.join(home,"timing.ndjson"),"utf8").trim().split("\n").map(x=>JSON.parse(x));
    for(const sample of result.samples){
      sample.ticks=ticks.filter(([tag,at])=>at>=sample.click && at<sample.click+Math.max(sample.stopGone,sample.confirmed)+50)
        .map(([tag,at,size])=>[tag,+(at-sample.click).toFixed(2),size]);
      log(sample.family);
      sample.spans=spans.filter(([,at])=>at>=sample.click-10 && at<=sample.click+Math.max(sample.stopGone,sample.confirmed)+100)
        .map(([name,at,duration])=>[name,+(at-sample.click).toFixed(2),+duration.toFixed(2)]).sort((a,b)=>a[1]-b[1]);
      if(!sample.ticks.some(([name])=>name.startsWith("send-")))throw Error("Missing WebSocket send");
      if(!sample.spans.some(([name])=>name==='Orchestrator.dispatchThreadStop'))throw Error('missing stop span');
    }
  } finally {
    await browser?.close();
    await server.stop();
    fs.writeFileSync(out,JSON.stringify(result,null,2));
    fs.rmSync(home,{recursive:true,force:true});
  }
}
await runOnce(target,0);
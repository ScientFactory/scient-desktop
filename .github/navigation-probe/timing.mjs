import {createRequire} from 'node:module';
import {appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
const app=createRequire(resolve('package.json'));
const runtime=createRequire(app.resolve('@effect/platform-node'));
const shared=createRequire(runtime.resolve('@effect/platform-node-shared'));
const {WebSocket}=shared('ws');
const variant=process.env.PROBE_DELIVERY;
globalThis.__strategy={defer:variant==="defer"||variant==="combined",lineage:variant==="lineage"||variant==="combined",priority:variant==="priority"||variant==="combined"};
let batch=[];
let pending=false;
globalThis.__signal=(tag,size=0)=>{
  batch.push([tag,performance.timeOrigin+performance.now(),size]);
  if(pending)return;
  pending=true;
  setImmediate(()=>{
    appendFileSync(process.env.PROBE_TICKS,batch.map(x=>JSON.stringify(x)).join("\n")+"\n");
    batch=[];pending=false;
  });
};
globalThis.__probeEvents=(tag,events)=>{
  for(const {event} of events){
    if(event?.type!=="run.updated")continue;
    const status=event.payload.status;
    if(["interrupted","cancelled","completed","failed","running"].includes(status))globalThis.__signal(tag+"-"+status);
  }
};
const original=WebSocket.prototype.send;
WebSocket.prototype.send=function(data,...args){
  if(this._isServer){
    const msg=typeof data==="string"?data:Buffer.from(data).toString();
    if(/interrupt|cancelled/.test(msg))globalThis.__signal(msg.includes('run.updated')?'send-run':'send-other',msg.length);
  }
  return original.call(this,data,...args);
};

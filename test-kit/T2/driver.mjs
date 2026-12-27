// T2 driver: one headless window kept open; runs the scenario modules dropped in q/*.go, one at a time.
import * as L from "./lib.mjs";
import { readdirSync, readFileSync, rmSync, appendFileSync, writeFileSync } from "node:fs";
const Q=new URL("./q/",import.meta.url).pathname; const END=Date.now()+Number(process.argv[2]??40)*60000;
let a=await L.openApp({width:1600,height:1000,dark:process.argv[3]==="dark"});a.page.setDefaultTimeout(6000);
const real=console.log;writeFileSync(Q+"ready","1");
try{while(Date.now()<END){
  const j=readdirSync(Q).filter(f=>f.endsWith(".go")).sort()[0];
  if(!j){await new Promise(r=>setTimeout(r,300));continue;}
  const job=readFileSync(Q+j,"utf8").trim().split(" ");rmSync(Q+j);const out=Q+j.replace(".go",".out");writeFileSync(out,"");
  if(job[0]==="quit")break;
  console.log=(...x)=>appendFileSync(out,x.map(v=>typeof v==="string"?v:JSON.stringify(v)).join(" ")+"\n");
  const t=Date.now();a.errors.length=0;
  try{const m=await import(`./${job[0]}?${Date.now()}`);
    await Promise.race([m.default(a.page,job.slice(1),a),new Promise((_,r)=>setTimeout(()=>r(new Error("job limit 100 s")),100000))]);
  }catch(e){console.log("FAILED",String(e.stack??e).slice(0,500));await L.shot(a.page,"zz-fail").catch(()=>{});}
  console.log("errors",JSON.stringify(L.errs(a.errors)),"seconds",(Date.now()-t)/1000);appendFileSync(out,"@@DONE\n");
}}finally{await a.browser.close();rmSync(Q+"ready",{force:true});}

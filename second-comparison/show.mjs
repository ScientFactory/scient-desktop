// show the thread in the app window, and take an app-window picture for my own check
import fs from "node:fs"; import { makeRun, sleep } from "file:///C:/bct/evidence/driver/lib.mjs";
const L=process.argv[2]; const T=JSON.parse(fs.readFileSync(`C:/bct/run/thread-${L}.json`)).threadId; const env=process.argv[3];
const run=makeRun({label:"x",agentPort:47820,debugPort:9477,out:"C:/bct/selftest"});
const app=await run.attach(t=>t.type==="page"&&t.url.startsWith("scient-next-dev:"));
// The tab opens in the app only once the window shows its thread; opened earlier, the server falls back to
// its own browser. While starting, the app may move to a draft, so set the thread again until it stays.
if(env!=="-"){ const want=`#/${env}/${encodeURIComponent(T)}`; let good=0;
  for(let i=0;i<600&&good<4;i++){
    const s=await app.evaluate(`(location.hash!==${JSON.stringify(want)}&&(location.hash=${JSON.stringify(want)},true))?"moved":document.querySelector("[contenteditable=true],textarea")?"shown":"loading"`).catch(()=>"loading");
    good=s==="shown"?good+1:0; await sleep(150);} }
console.log(await app.evaluate("location.href.replace(/#.*thread/,'#thread')+' '+innerWidth+'x'+innerHeight+' '+document.visibilityState"));
const {data}=await app.send("Page.captureScreenshot",{format:"jpeg",quality:50}); fs.writeFileSync("C:/bct/selftest/app.jpg",Buffer.from(data,"base64")); process.exit(0);

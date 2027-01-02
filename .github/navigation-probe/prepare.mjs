import {readFileSync,writeFileSync} from 'node:fs';
function patch(tree,file,needle,change){
  const target=tree+'/apps/web/src/'+file;
  const src=readFileSync(target,'utf8');
  if(src.split(needle).length!==2)throw new Error('missing or duplicate marker: '+target+' '+needle);
  writeFileSync(target,src.replace(needle,()=>change));
}
for (const tree of ['candidate','reference']){
  const compose='components/chat/ComposerPrimaryActions.tsx';
  const hook='  const { runId, canInterrupt, canOperateThread, onInterrupt, stopRef } = input;';
  patch(tree,compose,hook,hook+'\n  globalThis.__stopNote?.(canInterrupt ? "control-running":"control-idle");');
  const view='components/ChatView.tsx';
  const run='  const onInterruptStable = useStableCallback(onInterrupt);';
  patch(tree,view,run,run+'\n  globalThis.__stopNote?.(canInterruptRunningThread ? "view-running":"view-idle");');
}
function edit(tree,file,needle,change) {
  patch(tree,'../../server/src/'+file,needle,change);
}
const sink="orchestration-v2/EventSink.ts";
for(const tree of ['reference','candidate']){
  const start="        yield* PubSub.publishAll(liveEvents, events);";
  const thread="              if (Option.isSome(channel)) yield* PubSub.publishAll(channel.value, batch);";
  edit(tree,sink,start,`        globalThis.__probeEvents("live",events);
`+start);
  edit(tree,sink,thread,`              globalThis.__probeEvents("thread",batch);
`+thread);
  const step="          Stream.map(threadStreamEventItem),\n          coalesceThreadLiveStream,";
  edit(tree,"ws.ts",step,`          Stream.map(stored=>{globalThis.__probeEvents("rpc",[stored]);return threadStreamEventItem(stored)}),
          coalesceThreadLiveStream,
          Stream.map(item=>{globalThis.__probeEvents("coalesced",[item]);return item}),`);
}
// Diagnostic schedules only. Keep the order of events within each subscriber.
const file="candidate/apps/server/src/"+sink;
const src=readFileSync(file,"utf8");
const a=src.indexOf('        yield* PubSub.publishAll(liveEvents, events);');
const b=src.indexOf('        if (!events.some((stored) => threadChannelCounts.has(stored.event.threadId))) return;',a);
const c=src.indexOf('\n      });',b);
if(a<0||b<a||c<b||!src.slice(b,c).includes('__probeEvents("thread"'))throw Error("channel ordering");
const fanout=src.slice(a,b);
writeFileSync(file,src.slice(0,a)+`        const prioritize = globalThis.__strategy.priority && events.some(({event})=>event.type==="run.updated" && event.payload.status==="interrupted");
        const notifyOthers=()=>Effect.gen(function*(){
`+fanout+`
        });
        if(!prioritize)yield* notifyOthers();
        if(prioritize && !events.some((stored) => threadChannelCounts.has(stored.event.threadId)))return yield* notifyOthers();
`+src.slice(b,c)+`
        if(prioritize){
          yield* Effect.yieldNow;
          yield* notifyOthers();
        }`+src.slice(c));
const orchestrator='orchestration-v2/Orchestrator.ts';
const cache='  const appOwnedSubagentParentThreadId = Effect.fn("Orchestrator.appOwnedSubagentParentThreadId")(';
edit("candidate",orchestrator,cache,'  const knownRoots = new Set<ThreadId>();\n'+cache);
const existing=`      const childThread = yield* projectionStore.getThread(childThreadId);
      const lineage = childThread.lineage;
      return lineage.relationshipToParent === "subagent" &&`;
edit('candidate',orchestrator,existing,`      if(globalThis.__strategy.lineage && knownRoots.has(childThreadId)) {
        globalThis.__signal("root-cache");return undefined;
      }
      const childThread = yield* projectionStore.getThread(childThreadId);
      const lineage = childThread.lineage;
      if(globalThis.__strategy.lineage && lineage.relationshipToParent!=="subagent")knownRoots.add(childThreadId);
      return lineage.relationshipToParent === "subagent" &&`);
for(const [path,needle] of [
  ['orchestration-v2/ThreadPullRequestService.ts','    let snapshot = yield* readThreadSnapshot(request);'],
  ['pullRequest/PullRequestService.ts','    yield* refreshProjectState(projectId, options);']
]){
  edit('candidate',path,needle,`    if(globalThis.__strategy.defer){globalThis.__signal("defer-refresh");yield* Effect.sleep("250 millis");}
`+needle);
}

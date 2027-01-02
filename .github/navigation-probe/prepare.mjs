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
// Create real app-owned children through each build's own dispatcher. Only synthetic
// first prompts match. No changes to Stop, effect order, scheduling or cancellation.
for(const tree of ['reference','candidate']){
 const entry='  return ThreadManagementService.of({';
 edit(tree,'orchestration-v2/ThreadManagementService.ts',entry,`
  const runProbe=Effect.runPromiseWith(yield* Effect.context());
  const probeRuns=new Set();
  globalThis.__delegateProbe=(threadId,runId)=>{
    if(probeRuns.has(runId))return;
    probeRuns.add(runId);
    setTimeout(()=>runProbe(Effect.gen(function*(){
      const state=yield* orchestrator.getThreadProjection(threadId);
      if(state.thread.lineage.relationshipToParent==="subagent")return;
      const run=state.runs.find(r=>r.id===runId);
      if(!run || run.status!=="running")return;
      const text=state.messages.find(m=>m.id===run.userMessageId)?.text ?? "";
      const match=/^Question probe-answer-(\\d+) kids-(\\d+)$/.exec(text.trim());
      if(!match)return;
      globalThis.__signal('parent-ready',Number(match[2]));
      for(let i=1;i<=Number(match[2]);i++){
        const task="probe-child-"+(Number(match[1])*10+i);
        yield* orchestrator.dispatch({
          type:"delegated_task.request",commandId:"delegate:"+task,
          parentThreadId:threadId,parentRunId:runId,parentNodeId:run.rootNodeId,
          task,modelSelection:run.modelSelection,runtimeMode:run.runtimeMode,
          interactionMode:"default",completionWake:"always",createdBy:"agent",creationSource:"mcp"
        });
        globalThis.__signal('child-requested',i);
      }
    })).catch(()=>globalThis.__signal("fixture-error")),100);
  };
`+entry);
}

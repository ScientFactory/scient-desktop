import {readFileSync,writeFileSync} from 'node:fs';
// Only the isolated diagnostic checkout gets these runtime switches.
function patch(file,changes){
 let x=readFileSync(file,'utf8');
 for(const [key,value] of changes){
   if(x.split(key).length!==2)throw Error('missing or duplicate marker '+key);
   x=x.replace(key,()=>value);
 }
 writeFileSync(file,x);
}
patch("candidate/apps/web/src/components/chat/useStreamingBlockEntrance.ts",[
 ["const showAll = shownNow.has(messageId);","const showAll = shownNow.has(messageId) || (globalThis.__paced && !streamingRef.current);"],
 ["((REVEAL_LINES_PER_SECOND * lineHeight) / 1000)","(((globalThis.__paced && front < lineHeight * 1.6 ? 12 : REVEAL_LINES_PER_SECOND) * lineHeight) / 1000)"],
 ["known === undefined ? REVEAL_BUFFER_MS : 0","known === undefined && !globalThis.__fastFirst ? REVEAL_BUFFER_MS : 0"],
 ["waitingLines / REVEAL_MAX_LAG_LINES","waitingLines / (globalThis.__fastFirst ? (streamingRef.current ? 4 : 0.6) : REVEAL_MAX_LAG_LINES)"],
]);
patch("candidate/apps/server/src/orchestration-v2/assistantStreaming.ts",[
 ['dueAt: now + idleFlushMs,','dueAt: now + (experiment==="paced" ? 400 : idleFlushMs),'],
 ['const previous = tracks.get(key);',`const previous = tracks.get(key);
    const experiment=process.env.ACTIVITY_VARIANT;
    const thinking=event.type === "turn_item.updated" && event.turnItem.type === "reasoning";
    const firstDeadline=experiment==="partial";`],
 ['dueAt:\n          event.type === "turn_item.updated" &&',`dueAt: experiment==="paced" ?
            (previous?.held ? previous.dueAt : now + (delivered==="" ? 150 : 400)) :
            firstDeadline && delivered==="" ?
            (previous?.held ? previous.dueAt : now + (thinking ? 150 : 300)) :
          event.type === "turn_item.updated" &&`],
]);
// Timings only. No request identifiers, prompt content, paths or connector data.
const stamp = tag => 'process.stderr.write("SENDSTAGE '+tag+' "+Date.now()+"\\n");';
const before = (key,tag) => [key,stamp(tag)+'\n'+key];
for(const side of ['candidate','reference']){
  const root = side + '/apps/server/src/orchestration-v2/';
  patch(root+'ProviderTurnStartService.ts',[
    before('const { runId, threadId } = input;', 'admission'),
    before('const baseline =\n        run.startedAt', 'fork'),
    before('const sessionResult = yield* Effect.result(', 'opening'),
    before('const session = sessionResult.success;', 'opened'),
    before('const launch = runExecution.startRootRun({', 'launch'),
    before('const { providerThread: targetThread, retryHandoff } = deliveryTarget;', 'handoff')
  ]);
  patch(root+'RunExecutionService.ts',[
    before('yield* checkpointService\n        .captureBaseline({', 'capturing'),
    before('    });\n\n    return RunExecutionServiceV2.of({', 'captured'),
    before(side === 'candidate' ? 'yield* (input.baseline ?? captureRunBaseline(input)).pipe(' : 'yield* input.baseline ?? captureRunBaseline(input);', 'join'),
    before('if (\n            input.shouldStartProviderTurn !== undefined &&','ready'),
    before('const startTurn =\n','adapter')
  ]);
}
patch('candidate/apps/server/src/scient/extensions/connectors/ConnectorRuntime.ts',[
  ['yield* followSourceControlNow;\n      const initial = yield* store.read;',stamp('follow')+'\n      yield* followSourceControlNow;\n      '+stamp('followed')+'\n      const initial = yield* store.read;']
]);

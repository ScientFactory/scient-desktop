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
 ["known === undefined ? REVEAL_BUFFER_MS : 0","known === undefined && !globalThis.__fastFirst ? REVEAL_BUFFER_MS : 0"],
 ["waitingLines / REVEAL_MAX_LAG_LINES","waitingLines / (globalThis.__fastFirst ? (streamingRef.current ? 4 : 0.6) : REVEAL_MAX_LAG_LINES)"],
]);
patch("candidate/apps/server/src/orchestration-v2/assistantStreaming.ts",[
 ['const previous = tracks.get(key);',`const previous = tracks.get(key);
    const experiment=process.env.ACTIVITY_VARIANT;
    const thinking=event.type === "turn_item.updated" && event.turnItem.type === "reasoning";
    const firstDeadline=experiment==="partial" || (experiment==="paragraph" && thinking);`],
 ['dueAt:\n          event.type === "turn_item.updated" &&',`dueAt: firstDeadline && delivered==="" ?
            (previous?.held ? previous.dueAt : now + (thinking ? 150 : 300)) :
          event.type === "turn_item.updated" &&`],
]);

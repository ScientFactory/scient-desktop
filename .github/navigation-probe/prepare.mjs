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
patch('candidate','components/chat/useStreamingBlockEntrance.ts','if (reducedMotion?.matches) return;', 'if (reducedMotion?.matches || globalThis.__skipReveal) return;');
patch('candidate','components/ChatView.tsx','canInterruptRunningThread ? routeThreadDetailRef : null,\n    selectInterrupts,','!globalThis.__direct && canInterruptRunningThread ? routeThreadDetailRef : null,\n    selectInterrupts,');
patch('candidate','components/ChatView.tsx','const { isStopping, onInterrupt } = useStopGeneration({','const stopHook = useStopGeneration({');
patch('candidate','components/ChatView.tsx','  const onInterruptStable = useStableCallback(onInterrupt);',`
  const isStopping = !globalThis.__direct && stopHook.isStopping;
  const onInterrupt = globalThis.__direct ? performInterruptStable : stopHook.onInterrupt;
  const onInterruptStable = useStableCallback(onInterrupt);`);

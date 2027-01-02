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
for (const tree of ['candidate','reference']){
  const entry='export const ChatComposer = memo(function ChatComposer(props: ChatComposerProps) {';
  patch(tree,'components/chat/ChatComposer.tsx',entry,entry+'\n  globalThis.__observeProps?.("composer",props);');
  const footer='  return (\n    <>\n      <ComposerPrimaryActions';
  patch(tree,'components/chat/ComposerFooterControls.tsx',footer,'  globalThis.__observeProps?.("footer",props);\n'+footer);
}
const composer='components/chat/ChatComposer.tsx';
patch('candidate',composer,'  useLayoutEffect,\n  useRef,','  useLayoutEffect,\n  useMemo,\n  useRef,');
const child=`<OwnerRoomAgentToggle
                        threadRef={
                          props.activeThreadShell !== null && activeThreadId
                            ? { environmentId, threadId: activeThreadId }
                            : null
                        }
                      />`;
const marker='  const primaryEnvironmentId = usePrimaryEnvironmentId();';
patch('candidate',composer,marker,`
  const roomThread = props.activeThreadShell !== null && activeThreadId ? activeThreadId : null;
  const cachedRoomAction = useMemo(() => (
    <OwnerRoomAgentToggle threadRef={roomThread ? {environmentId, threadId: roomThread} : null} />
  ), [environmentId,roomThread]);
`+marker);
patch('candidate',composer,child,'{globalThis.__stableFooter ? cachedRoomAction : ('+child+')}');
function server(file,needle,change){
  patch('candidate','../../server/src/orchestration-v2/'+file,needle,change);
}
const records='      getThreadRecords: (threadId, fields, filter) =>';
server('ProjectionStore.ts',records,`
      probeReadTurn: readOnReader(Effect.fn("ProjectionStore.probeReadTurn")(function* (threadId, providerTurnId) {
        const rows = yield* sql<PayloadRow>\`
          SELECT p.payload_json FROM orchestration_v2_projection_provider_turns AS p
          WHERE p.provider_turn_id = \${providerTurnId} AND +p.thread_id = \${threadId}
          AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = \${threadId})
          LIMIT 1
        \`;
        return (yield* decodeRows(decodeProviderTurnPayload, threadId)(rows))[0];
      })),
`+records);
const turn='    const storedProviderTurn = (threadId: ThreadId, providerTurnId: ProviderTurnId) =>';
server('ProviderEventIngestor.ts',turn,turn+`
      process.env.PROBE_READ_ONE === "1" ? projections.probeReadTurn(threadId,providerTurnId) :`);

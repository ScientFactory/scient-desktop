export * from "./baseSchemas.ts";
export * from "./canonicalDigest.ts";
export * from "./assistantCitations.ts";
export * from "./fileCitations.ts";
export * from "./composerContext.ts";
export * from "./composerContextClipboard.ts";
export * from "./background.ts";
export * from "./acpRegistry.ts";
export * from "./auth.ts";
export * from "./environment.ts";
export * from "./environmentHttp.ts";
export * from "./environmentConnectHttp.ts";
export * from "./relayClient.ts";
export * from "./desktopBootstrap.ts";
export * from "./desktopBrowser.ts";
export * from "./desktopAppActivation.ts";
export * from "./remoteAccess.ts";
export * from "./ipc.ts";
export * from "./voice.ts";
export * from "./recordingSession.ts";
export * from "./terminal.ts";
export * from "./provider.ts";
export * from "./providerInstance.ts";
export * from "./providerLifecycle.ts";
export * from "./providerSetup.ts";
export * from "./providerRuntime.ts";
export * from "./providerUsageLimits.ts";
export * from "./usageLimitSourceId.ts";
export * from "./usageAccountingSourceId.ts";
export * from "./providerPolicy.ts";
export * from "./modelSelection.ts";
export * from "./chatAttachment.ts";
export * from "./checkpointDiff.ts";
export * from "./model.ts";
export * from "./keybindings.ts";
export * from "./server.ts";
export * from "./settings.ts";
// SCIENT-FORK: conversation-fork preferences.
export * from "./scientForkSettings.ts";
// SCIENT-FORK: one-time resets of saved client preferences.
export * from "./scientClientSettingsResets.ts";
export * from "./managedPolicy.ts";
export * from "./agentTools.ts";
export * from "./git.ts";
export * from "./vcs.ts";
export * from "./sourceControl.ts";
export * from "./projectClone.ts";
export * from "./projectFolderCopy.ts";
export * from "./speech.ts";
export * from "./pullRequest.ts";
// SCIENT-ORCHESTRATION:START — historical data keeps its canonical codecs
// after the V1 execution facade retires.
export * from "./legacy/orchestrationEvent.ts";
export { ScientConversationDispatchResult as DispatchResult } from "./scientConversationFork.ts";
export * from "./scientConversationOrigin.ts";
export * from "./scientConversationFork.ts";
export * from "./scientConversationView.ts";
// SCIENT-FORK: retained snapshot/view schemas have a dedicated canonical owner.
export * from "./scientOrchestrationSnapshot.ts";
export * from "./scientQuestionAnswer.ts";
// SCIENT-FORK:START — explicit exports select Scient's compatibility variants.
// Dispatch failures retain the fork disposition. Public/MCP search retains
// nullable project ids; modern RPC uses the non-null threadSearch.ts variant.
export {
  OrchestrationSearchThreadsResult,
  OrchestrationThreadSearchMatch,
} from "./scientThreadSearch.ts";
// SCIENT-FORK:END
// SCIENT-ORCHESTRATION:END
export * from "./pullRequestReviewGuide.ts";
export * from "./issue.ts";
export * from "./orchestrationDispatch.ts";
// SCIENT-FORK: current wire names stay independent of the legacy barrel.
export { ORCHESTRATION_WS_METHODS } from "./scientOrchestrationRpcMethods.ts";
export * from "./orchestrationProject.ts";
export * from "./orchestrationV2.ts";
export * from "./guestShare.ts";
export * from "./guestStream.ts";
// SCIENT-FORK: thread rooms.
export * from "./scient/threadRoom.ts";
export * from "./scient/threadRoomStream.ts";
export * from "./applicationEvent.ts";
export * from "./orchestratorMcp.ts";
export * from "./peerLink.ts";
export * from "./threadMetadataMcp.ts";
export * from "./threadMcpStatus.ts";
export * from "./threadPullRequest.ts";
export * from "./threadSearch.ts";
export * from "./threadTags.ts";
export * from "./threadTitle.ts";
export * from "./t3ProjectFile.ts";
export * from "./editor.ts";
export * from "./project.ts";
export * from "./workspaceFolders.ts";
export * from "./filesystem.ts";
export * from "./fileOpening.ts";
export * from "./agentSessions.ts";
export * from "./assets.ts";
export * from "./review.ts";
export * from "./scientProject.ts";
export * from "./scientSources.ts";
export * from "./scientReferences.ts";
// SCIENT-FORK: managed bibliography contracts (new file, no upstream edits).
export * from "./scientBibliography.ts";
// SCIENT-FORK:START — Scient PDF annotation contracts (new file, no upstream edits).
export * from "./scientAnnotations.ts";
// SCIENT-FORK:END
export * from "./scientAnalytics.ts";
export * from "./scientAnalysis.ts";
export * from "./scientCompute.ts";
export * from "./scientComputeResults.ts";
// SCIENT-FORK:START — export the portable result package contracts.
export * from "./scientResultHandoff.ts";
// SCIENT-FORK:END
export * from "./scient/computeLanguages.ts";
export * from "./scient/sourcesSettings.ts";
export * from "./scient/computeLanguageStatus.ts";
export * from "./scient/computeRunTable.ts";
export * from "./scientData.ts";
export * from "./scientNotebook.ts";
export * from "./scientSkills.ts";
// SCIENT-FORK:START — Scient Extensions contracts (new files, no upstream edits).
export * from "./scient/secrets.ts";
export * from "./scient/connectHost.ts";
export * from "./scient/extensions.ts";
export * from "./scient/whatsapp.ts";
export * from "./scient/nativeSubagentControl.ts";
// SCIENT-FORK:END
// SCIENT-FORK: chunked file uploads (new file, no upstream edits).
export * from "./scient/chunkedAttachmentUpload.ts";
// SCIENT-FORK:START — Scient Accounts contracts (new files, no upstream edits).
export * from "./scient/accounts.ts";
export * from "./scient/accountRpcs.ts";
export * from "./scient/browserHistoryRpcs.ts";
export * from "./scient/desktopAccountsBridge.ts";
export * from "./scient/feedback.ts";
// SCIENT-FORK:END
export * from "./scientLatex.ts";
export * from "./latexPdfBuild.ts";
export * from "./browserPdfExport.ts";
export * from "./htmlPdfBuild.ts";
export * from "./scientDocumentExport.ts";
export * from "./scientMarkdown.ts";
// SCIENT-FORK:START — Scient tool input schema checks (new file, no upstream edits).
export * from "./scientToolSchemas.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient idle compaction providers (new file, no upstream edits).
export * from "./scient/idleCompaction.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient thread queue contracts (new file, no upstream edits).
export * from "./scientThreadQueue.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient conversation export contracts (new file, no upstream edits).
export * from "./scientConversationExport.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient conversation import contracts (new file, no upstream edits).
export * from "./scientConversationImport.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Cloud desktop-server contracts (new file, no upstream edits).
export * from "./scientCloud.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient managed Pandoc contracts (new file, no upstream edits).
export * from "./scientPandoc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Overleaf sync contracts (new file, no upstream edits).
export * from "./scientOverleaf.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient keep-awake contracts (new file, no upstream edits).
export * from "./scientKeepAwake.ts";
// SCIENT-FORK:END
export * from "./mcpApps.ts";
export * from "./browserImport.ts";
export * from "./browserProfile.ts";
export * from "./device.ts";
export * from "./preview.ts";
export * from "./previewAutomation.ts";
export * from "./previewCapture.ts";
export * from "./usage.ts";
export * from "./scheduledTask.ts";
// SCIENT-FORK:START — scheduled task revisions (new file, no upstream edits).
export * from "./scient/scheduledTaskRevision.ts";
// SCIENT-FORK:END
export * from "./homeWidget.ts";
export * from "./milestones.ts";
export * from "./workflow.ts";
export * from "./worktreeMcp.ts";
export * from "./resourceTelemetry.ts";
export * from "./rpc.ts";
export * from "./customModels.ts";
export * from "./modelReasoning.ts";

export * from "./scientAnswerAttention.ts";
export * from "./worktreeSetup.ts";

export * from "./providerCitationPresentation.ts";
export * from "./secretRequest.ts";
export * from "./agentFeedback.ts";
export * from "./secretReference.ts";
export * from "./settingsSecretValue.ts";
export * from "./clientRpcPermissions.ts";

export * from "./scientDocumentHost.ts";
export * from "./scientPdfEdits.ts";
// SCIENT-FORK:START — Scient editor flush contracts (new file, no upstream edits).
export * from "./scient/editorFlush.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Agent voice contracts: live calls and ChatGPT dictation (new files, no upstream edits).
export * from "./scient/liveVoice.ts";
export * from "./scient/chatGptDictation.ts";
export * from "./scient/phononVoiceCatalogue.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Antigravity plugin sign-in contracts (new file, no upstream edits).
export * from "./scient/pluginSignIn.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Files panel entry changes (new file, no upstream edits).
export * from "./scient/workspaceEntryChanges.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient chat-only rewind without a file snapshot (new file, no upstream edits).
export * from "./scient/checkpointRewind.ts";
// SCIENT-FORK:END
export * from "./transcriptionWords.ts";
export * from "./readAloud.ts";

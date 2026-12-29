import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentUnaryRpcTag } from "@t3tools/client-runtime/rpc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "~/connection/runtime";
import type { SavedAccount } from "./accountsView";

const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "accounts:changes",
  tag: WS_METHODS.accountsSubscribeChanges,
});
const snapshotFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "accounts:snapshot",
  tag: WS_METHODS.accountsSnapshot,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changes({ environmentId, input: {} }),
});
/** Updated clients read external GitHub logins via accounts.externalIdentities, so snapshots omit them. */
const snapshot = ({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: Parameters<typeof snapshotFamily>[0]["input"];
}) =>
  snapshotFamily({
    environmentId,
    input: { ...input, omitExternalIdentities: true },
  });
const websiteSnapshotFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "accounts:website-snapshot",
  tag: WS_METHODS.accountsSnapshot,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
const websiteSnapshot = ({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: Parameters<typeof websiteSnapshotFamily>[0]["input"];
}) =>
  websiteSnapshotFamily({
    environmentId,
    input: { ...input, omitExternalIdentities: true },
  });
const externalIdentities = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "accounts:externalIdentities",
  tag: WS_METHODS.accountsExternalIdentities,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changes({ environmentId, input: {} }),
});
const lane = {
  scheduler: createAtomCommandScheduler(),
  concurrency: {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      `accounts:${environmentId}`,
  },
  onSuccess: (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.refresh(snapshot({ environmentId, input: {} }))),
} as const;

/** Accounts saved here since the snapshot shown was read, each with the snapshot it was saved over. */
const savedAccounts = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlyArray<SavedAccount>>([]).pipe(Atom.keepAlive),
);

/** A full check started from this window is still running. */
const checkingAll = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(false).pipe(Atom.keepAlive),
);

/** An accounts RPC command labelled `accounts:<name>`, for its `[atom-command]` log lines. */
const command = <Tag extends EnvironmentUnaryRpcTag>(name: string, tag: Tag) =>
  createEnvironmentRpcCommand(connectionAtomRuntime, { label: `accounts:${name}`, tag });
/** The same, run in this computer's accounts lane and refreshing the snapshot once it succeeds. */
const lanedCommand = <Tag extends EnvironmentUnaryRpcTag>(name: string, tag: Tag) =>
  createEnvironmentRpcCommand(connectionAtomRuntime, { label: `accounts:${name}`, tag, ...lane });

export const accountsState = {
  snapshot,
  externalIdentities,
  passwordStore: lanedCommand("passwordStore", WS_METHODS.accountsPasswordStore),
  /** The current snapshot on demand, for actions that outlive the Accounts page. */
  readSnapshot: command("read-snapshot", WS_METHODS.accountsSnapshot),
  websiteSnapshot,
  savedAccounts,
  checkingAll,
  save: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "accounts:save",
    tag: WS_METHODS.accountsSave,
    ...lane,
    // Shown at once, so a form closes onto the new counts; the refresh then replaces it.
    onSuccess: ({ environmentId }, registry, { account }) =>
      Effect.sync(() => {
        const current = snapshot({ environmentId, input: {} });
        if (account) {
          const shown = AsyncResult.getOrElse(registry.get(current), () => null);
          const saved = savedAccounts(environmentId);
          registry.set(saved, [
            ...registry.get(saved).filter((entry) => entry.before === shown),
            { before: shown, account },
          ]);
        }
        registry.refresh(current);
      }),
  }),
  remove: lanedCommand("remove", WS_METHODS.accountsRemove),
  undoPassword: lanedCommand("undoPassword", WS_METHODS.accountsUndoPassword),
  restore: lanedCommand("restore", WS_METHODS.accountsRestore),
  test: lanedCommand("test", WS_METHODS.accountsTest),
  check: command("check", WS_METHODS.accountsCheck),
  signInSeen: lanedCommand("signInSeen", WS_METHODS.accountsSignInSeen),
  googleSessionsSeen: lanedCommand("googleSessionsSeen", WS_METHODS.accountsGoogleSessionsSeen),
  sessionsSeen: lanedCommand("sessionsSeen", WS_METHODS.accountsSessionsSeen),
  keepTyped: command("keepTyped", WS_METHODS.accountsKeepTyped),
  tabCode: command("tabCode", WS_METHODS.accountsTabCode),
  sessionEnded: lanedCommand("sessionEnded", WS_METHODS.accountsSessionEnded),
  setCodeSources: lanedCommand("setCodeSources", WS_METHODS.accountsSetCodeSources),
  checkCodeSources: command("checkCodeSources", WS_METHODS.accountsCheckCodeSources),
  paperForSource: command("paperForSource", WS_METHODS.accountsPaperForSource),
  requestPapers: command("requestPapers", WS_METHODS.accountsPapersRequest),
  listPapers: command("listPapers", WS_METHODS.accountsPapersList),
  continuePapers: command("continuePapers", WS_METHODS.accountsPapersContinue),
  signInAsPerson: command("signInAsPerson", WS_METHODS.accountsSignInAsPerson),
  pageKeep: command("pageKeep", WS_METHODS.accountsPageKeep),
  pending: command("pending", WS_METHODS.accountsPending),
  /** The same sign-in under its old name, for a server older than `ACCOUNTS_PROTOCOL_1`. */
  universitySignIn: command("universitySignIn", WS_METHODS.accountsUniversitySignIn),
  universityBrowse: command("universityBrowse", WS_METHODS.accountsUniversityBrowse),
  universitySignOut: command("universitySignOut", WS_METHODS.accountsUniversitySignOut),
  searchUniversities: command("searchUniversities", WS_METHODS.accountsUniversitySearch),
  plainKeys: command("plainKeys", WS_METHODS.accountsPlainKeys),
  keepPlainKey: lanedCommand("keepPlainKey", WS_METHODS.accountsKeepPlainKey),
  linkKey: lanedCommand("linkKey", WS_METHODS.accountsLinkKey),
  unlinkKey: lanedCommand("unlinkKey", WS_METHODS.accountsUnlinkKey),
  restoreKeptKeys: lanedCommand("restoreKeptKeys", WS_METHODS.accountsRestoreKeptKeys),
  setControls: lanedCommand("setControls", WS_METHODS.accountsSetControls),
  moveVaultToKeychain: lanedCommand("moveVaultToKeychain", WS_METHODS.accountsMoveVaultToKeychain),
  setAgentAccess: lanedCommand("setAgentAccess", WS_METHODS.accountsSetAgentAccess),
  setRenewAutomatically: lanedCommand(
    "setRenewAutomatically",
    WS_METHODS.accountsSetRenewAutomatically,
  ),
  sort: lanedCommand("sort", WS_METHODS.accountsSort),
  pinTask: lanedCommand("pinTask", WS_METHODS.accountsPinTask),
  saveTask: lanedCommand("saveTask", WS_METHODS.accountsSaveTask),
  updateProfile: lanedCommand("updateProfile", WS_METHODS.accountsProfileUpdate),
  removeProfile: lanedCommand("removeProfile", WS_METHODS.accountsProfileRemove),
  claimProfile: lanedCommand("claimProfile", WS_METHODS.accountsProfilesClaim),
  profileStoreDone: lanedCommand("profileStoreDone", WS_METHODS.accountsProfilesStoreDone),
  undoProfile: lanedCommand("undoProfile", WS_METHODS.accountsProfilesUndo),
  operateProfile: lanedCommand("operateProfile", WS_METHODS.accountsProfilesOperate),
  reportProfiles: lanedCommand("reportProfiles", WS_METHODS.accountsProfilesReport),
  chooseProfile: lanedCommand("chooseProfile", WS_METHODS.accountsProfileChoose),
  mainFilled: lanedCommand("mainFilled", WS_METHODS.accountsMainFilled),
  profileSignedOut: lanedCommand("profileSignedOut", WS_METHODS.accountsProfileSignedOut),
  mainWithdrawn: lanedCommand("mainWithdrawn", WS_METHODS.accountsMainWithdrawn),
  profileResend: lanedCommand("profileResend", WS_METHODS.accountsProfileResend),
  profileSendLog: command("profileSendLog", WS_METHODS.accountsProfileSendLog),
  profileShared: command("profileShared", WS_METHODS.accountsProfileShared),
  profilesUnshared: command("profilesUnshared", WS_METHODS.accountsProfilesUnshared),
  sessionsBind: command("sessionsBind", WS_METHODS.accountsSessionsBind),
  sessionsForget: lanedCommand("sessionsForget", WS_METHODS.accountsSessionsForget),
  senderKey: command("senderKey", WS_METHODS.accountsSenderKey),
  keepSenderKey: command("keepSenderKey", WS_METHODS.accountsKeepSenderKey),
  sessionsReceive: command("sessionsReceive", WS_METHODS.accountsSessionsReceive),
  sessionsApplied: command("sessionsApplied", WS_METHODS.accountsSessionsApplied),
  sessionsWithdraw: command("sessionsWithdraw", WS_METHODS.accountsSessionsWithdraw),
  sessionsList: command("sessionsList", WS_METHODS.accountsSessionsList),
  sessionsSignOutLocal: lanedCommand(
    "sessionsSignOutLocal",
    WS_METHODS.accountsSessionsSignOutLocal,
  ),
  mainBackfilled: lanedCommand("mainBackfilled", WS_METHODS.accountsMainBackfilled),
  retireProfile: lanedCommand("retireProfile", WS_METHODS.accountsProfileRetire),
  mainFolded: lanedCommand("mainFolded", WS_METHODS.accountsMainFolded),
  sessionsQualify: command("sessionsQualify", WS_METHODS.accountsSessionsQualify),
  showHandoff: lanedCommand("showHandoff", WS_METHODS.accountsHandoffShow),
  signInLink: command("signInLink", WS_METHODS.accountsSignInLink),
  accessHandoff: command("accessHandoff", WS_METHODS.accountsHandoffAccess),
  cancelHandoff: lanedCommand("cancelHandoff", WS_METHODS.accountsHandoffCancel),
  dismissNeedsYou: lanedCommand("dismissNeedsYou", WS_METHODS.accountsNeedsYouDismiss),
  insertHandoffCode: lanedCommand("insertHandoffCode", WS_METHODS.accountsHandoffInsertCode),
  typeSavedInHandoff: lanedCommand("useSavedInHandoff", WS_METHODS.accountsHandoffUseSaved),
  respondApproval: lanedCommand("respondApproval", WS_METHODS.accountsApprovalRespond),
  connectOnePassword: lanedCommand("connectOnePassword", WS_METHODS.accountsOnePasswordConnect),
  disconnectOnePassword: lanedCommand(
    "disconnectOnePassword",
    WS_METHODS.accountsOnePasswordDisconnect,
  ),
  importPasswords: lanedCommand("importPasswords", WS_METHODS.accountsImportPasswords),
  activity: command("activity", WS_METHODS.accountsActivity),
  keychainCandidates: command("keychainCandidates", WS_METHODS.accountsKeychainCandidates),
  matchSignIn: command("matchSignIn", WS_METHODS.accountsMatchSignIn),
  fillValues: command("fillValues", WS_METHODS.accountsFillValues),
  rememberHujiId: command("rememberHujiId", WS_METHODS.accountsRememberHujiId),
  neverAsk: command("neverAsk", WS_METHODS.accountsNeverAsk),
  details: command("details", WS_METHODS.accountsDetails),
  reveal: command("reveal", WS_METHODS.accountsReveal),
  putBackPassword: command("usePassword", WS_METHODS.accountsUsePassword),
  removePasswordVersion: command("removePasswordVersion", WS_METHODS.accountsRemovePasswordVersion),
  restorePasswordVersion: command(
    "restorePasswordVersion",
    WS_METHODS.accountsRestorePasswordVersion,
  ),
};
export const accountsAvailability = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null && get(snapshot({ environmentId, input: {} }))._tag === "Success",
  ),
);

/** Something on this computer waits for the person: an approval, a hand-off or a Needs-you entry. */
export const accountsNeedYou = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const result = get(snapshot({ environmentId, input: {} }));
    return (
      result._tag === "Success" &&
      (result.value.approvals.length > 0 ||
        (result.value.handoffs?.length ?? 0) > 0 ||
        (result.value.needsYou?.length ?? 0) > 0)
    );
  }),
);

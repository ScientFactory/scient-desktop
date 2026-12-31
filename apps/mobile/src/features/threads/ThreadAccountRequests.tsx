import {
  paperRequestLine,
  accountApprovalQuestion,
  accountHandoffInstruction,
} from "@t3tools/shared/scientSignInPage";
import {
  BACKUP_CODE_ID,
  type AccountSummary,
  SAVED_KEY_CODE_ID,
  type AccountApproval,
  type AccountHandoffInsertCodeInput,
} from "@t3tools/contracts/scient/accounts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { useRef, useState } from "react";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { useNavigation } from "@react-navigation/native";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { accountsEnvironment } from "../../state/accounts";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTextedCode } from "./useTextedCode";
import {
  type AccountRequestsScope,
  accountRequestsIn,
  accountsErrorMessage,
  needSignIn,
  repairableKey,
} from "./accountRequests";

/**
 * What a sign-in in this thread, or in none the phone lists, is waiting on: an approval to answer
 * here, or a step to finish. A page's CAPTCHA or passkey still needs the desktop.
 */
export function ThreadAccountRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly scope: AccountRequestsScope;
}) {
  const { environmentId, scope } = props;
  const gt = useGT();
  const m = useMessages();
  const canSave = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { data } = useEnvironmentQuery(accountsEnvironment.snapshot({ environmentId, input: {} }));
  const respond = useAtomCommand(accountsEnvironment.respondApproval, "Answer account request");
  const cancel = useAtomCommand(accountsEnvironment.cancelHandoff, "Cancel sign-in");
  const insert = useAtomCommand(accountsEnvironment.insertHandoffCode, "Insert sign-in code");
  const dismiss = useAtomCommand(accountsEnvironment.dismissNeedsYou, "Dismiss account request");
  const typeSaved = useAtomCommand(accountsEnvironment.typeSavedInHandoff, "Use saved password");
  const answer = (approval: AccountApproval, decision: "once" | "project" | "always" | "deny") =>
    void respond({ environmentId, input: { approvalId: approval.approvalId, decision } });
  const insertInput = (input: AccountHandoffInsertCodeInput) =>
    void insert({ environmentId, input }).then((result) => {
      // Another click or Scient itself may have put a code in first.
      const message = result._tag === "Failure" ? accountsErrorMessage(result.cause) : undefined;
      if (message) Alert.alert(gt`Code not inserted`, message);
    });
  const insertCode = (handoffId: string, codeId: string) => insertInput({ handoffId, codeId });
  const texted = useTextedCode(environmentId, data, insertInput);
  const show = useAtomCommand(accountsEnvironment.showHandoff, "Open sign-in");
  const signInNow = useAtomCommand(accountsEnvironment.signInAsPerson, "Sign in");
  const signInBefore = useAtomCommand(accountsEnvironment.universitySignIn, "Sign in");
  // A server older than protocol 1 has the person's sign-in under its old name.
  const signIn = (data?.accountsProtocol ?? 0) >= 1 ? signInNow : signInBefore;
  const setControls = useAtomCommand(accountsEnvironment.setControls, "Turn on for agents");
  const resume = useAtomCommand(accountsEnvironment.continuePapers, "Continue papers");
  const currentHandoff = (id: string) =>
    data?.handoffs?.find((item) => item.accountId === id && item.tabId);
  const navigation = useNavigation();
  const [opening, setOpening] = useState<string | null>(null);
  const busy = useRef(false);
  const { approvals, handoffs, needs, papers, publisherSteps, speaks2 } = accountRequestsIn(
    data,
    scope,
  );
  const host = useEnvironments().environments.find((item) => item.environmentId === environmentId);
  if (
    approvals.length === 0 &&
    handoffs.length === 0 &&
    needs.length === 0 &&
    papers.length === 0 &&
    publisherSteps.length === 0
  )
    return null;
  return (
    <View className="gap-2 px-4 pb-2">
      {"outside" in scope && host ? (
        <Text className="font-sans text-sm text-foreground-muted">{host.label}</Text>
      ) : null}
      {approvals.map((approval) => (
        <View
          key={approval.approvalId}
          className="gap-3 rounded-[20px] border border-border bg-card-alt p-4"
        >
          <Text className="font-t3-bold text-base text-foreground">{approval.targetName}</Text>
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {accountApprovalQuestion(approval.action, m)}
            {approval.turnOn ? ` ${gt`It's off for agents.`}` : ""}
          </Text>
          {approval.turnOn ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Turn on for agents`}
                tone="primary"
                onPress={() => answer(approval, "always")}
              />
              <Button
                label={gt`This conversation`}
                tone="secondary"
                onPress={() => answer(approval, "once")}
              />
              <Button label={gt`Not now`} tone="text" onPress={() => answer(approval, "deny")} />
            </View>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt({ context: "allow this account request once" })`Allow`}
                tone="primary"
                onPress={() => answer(approval, "once")}
              />
              {approval.projectId ? (
                <Button
                  label={gt({ context: "always allow in this project" })`This project`}
                  tone="secondary"
                  onPress={() => answer(approval, "project")}
                />
              ) : null}
              <Button
                label={gt({ context: "always allow this account request" })`Always`}
                tone="secondary"
                onPress={() => answer(approval, "always")}
              />
              <Button
                label={gt({ context: "deny this account request" })`Deny`}
                tone="text"
                onPress={() => answer(approval, "deny")}
              />
            </View>
          )}
        </View>
      ))}
      {handoffs.map((handoff) => (
        <View
          key={handoff.handoffId}
          className="gap-3 rounded-[20px] border border-border bg-card-alt p-4"
        >
          <Text className="font-t3-bold text-base text-foreground">{handoff.accountName}</Text>
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {accountHandoffInstruction(handoff, m)}
            {handoff.kind === "captcha" || handoff.kind === "passkey"
              ? ` · ${gt`On your computer`}`
              : ""}
          </Text>
          {handoff.reason ? (
            <Text className="font-sans text-sm leading-5 text-foreground-muted">
              {handoff.reason}
            </Text>
          ) : null}
          {/* The server types the code; its digits never reach the phone. */}
          {(speaks2 ? (handoff.codes ?? []) : []).map((code, index, codes) => (
            <Button
              key={code.codeId}
              label={
                codes.length === 1
                  ? gt`Insert code from ${{ source: code.app === "whatsapp" ? (code.from ? `${code.from} · WhatsApp` : "WhatsApp") : code.source === "mail" ? gt`Mail` : gt`Messages` }}`
                  : gt`Insert code ${{ number: index + 1 }} of ${{ count: codes.length }}`
              }
              tone={codes.length === 1 ? "primary" : "secondary"}
              onPress={() => insertCode(handoff.handoffId, code.codeId)}
            />
          ))}
          {handoff.savedKey ? (
            <Button
              label={gt`Insert authenticator code`}
              tone={handoff.codes?.length ? "secondary" : "primary"}
              onPress={() => insertCode(handoff.handoffId, SAVED_KEY_CODE_ID)}
            />
          ) : null}
          {texted.listeningFor === handoff.handoffId ? (
            <Text className="font-sans text-sm leading-5 text-foreground-muted">
              {gt`Waiting for the text`}
            </Text>
          ) : handoff.kind === "code" && texted.canRead(handoff.handoffId) ? (
            <Button
              label={gt`Read code from text`}
              tone="secondary"
              onPress={() => texted.read(handoff.handoffId)}
            />
          ) : null}
          {handoff.backupCodes ? (
            <Button
              label={gt`Use a backup code`}
              tone="secondary"
              onPress={() => insertCode(handoff.handoffId, BACKUP_CODE_ID)}
            />
          ) : null}
          {handoff.tabId ? (
            <Button
              label={gt`Open on the computer`}
              tone="secondary"
              onPress={() => void show({ environmentId, input: { handoffId: handoff.handoffId } })}
            />
          ) : null}
          {handoff.useSaved !== undefined && handoff.useSavedRevision !== undefined ? (
            <Button
              label={
                handoff.useSaved
                  ? gt`Use saved ${{ username: handoff.useSaved }}`
                  : gt`Use saved password`
              }
              tone="primary"
              onPress={() =>
                void typeSaved({
                  environmentId,
                  input: { handoffId: handoff.handoffId, revision: handoff.useSavedRevision ?? "" },
                })
              }
            />
          ) : null}
          <Button
            label={gt`Cancel sign-in`}
            tone="text"
            onPress={() => void cancel({ environmentId, input: { handoffId: handoff.handoffId } })}
          />
        </View>
      ))}
      {/* A sign-in here, on the computer or from Accounts clears it everywhere. */}
      {needs.map((need) => {
        const signInHere = needSignIn(need, scope);
        const current = signInHere && currentHandoff(signInHere.accountId);
        const key = canSave ? repairableKey(need, data) : undefined;
        return (
          <View
            key={need.needId}
            className="gap-3 rounded-[20px] border border-border bg-card-alt p-4"
          >
            <Text className="font-t3-bold text-base text-foreground">{need.name}</Text>
            <Text className="font-sans text-sm leading-5 text-foreground-muted">{need.detail}</Text>
            {key ? (
              <ReplaceKey
                key={JSON.stringify([environmentId, key.accountId, key.updatedAt, need.since])}
                environmentId={environmentId}
                row={key}
                since={need.since}
              />
            ) : null}
            {need.browserTabId && need.threadId ? (
              <Button
                label={gt`Open page`}
                tone="primary"
                onPress={() => {
                  if (need.threadId && need.browserTabId)
                    navigation.navigate("ThreadBrowserPreview", {
                      environmentId,
                      threadId: need.threadId,
                      tabId: need.browserTabId,
                      exactTab: true,
                    });
                }}
              />
            ) : null}
            {signInHere ? (
              <Button
                label={current ? gt`Continue sign-in` : gt`Sign in`}
                tone="primary"
                onPress={() =>
                  current
                    ? void show({ environmentId, input: { handoffId: current.handoffId } })
                    : void signIn({ environmentId, input: signInHere })
                }
              />
            ) : null}
            <Button
              label={gt`Dismiss`}
              tone="text"
              onPress={() => void dismiss({ environmentId, input: { needId: need.needId } })}
            />
          </View>
        );
      })}
      {publisherSteps.map(({ root, count, publisher }) => (
        <View
          key={JSON.stringify([root, publisher])}
          className="gap-3 rounded-[20px] border border-border bg-card-alt p-4"
        >
          <Text className="font-t3-bold text-base text-foreground">
            {paperRequestLine({ ...publisher, count }, m)}
          </Text>
          <Button
            label={
              opening === JSON.stringify([root, publisher])
                ? gt`Opening…`
                : publisher.kind === "terms"
                  ? gt`Review terms`
                  : gt`Verify`
            }
            disabled={opening !== null}
            tone="primary"
            onPress={() => {
              if (busy.current) return;
              busy.current = true;
              setOpening(JSON.stringify([root, publisher]));
              void resume({ environmentId, input: { root, publisher } })
                .then((result) => {
                  if (!navigation.isFocused()) return;
                  const tabId = result._tag === "Success" ? result.value.tabId : undefined;
                  if (!tabId)
                    Alert.alert(
                      gt`Page unavailable`,
                      gt`Check the paper queue and try again if the step is still waiting.`,
                    );
                  else
                    navigation.navigate("ThreadBrowserPreview", {
                      environmentId,
                      threadId: "scient-paper-get",
                      tabId,
                      exactTab: true,
                    });
                })
                .finally(() => {
                  busy.current = false;
                  setOpening(null);
                });
            }}
          />
        </View>
      ))}
      {papers.map(({ root, request, accountId, threadId }) => (
        <View
          key={JSON.stringify([
            root,
            request.kind,
            accountId,
            request.site,
            request.profileId,
            request.tabId,
          ])}
          className="gap-3 rounded-[20px] border border-border bg-card-alt p-4"
        >
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {request.kind === "sign-in"
              ? gt`${plural({ count: request.count }, { one: part`${{ count: request.count }} paper waits`, other: part`${{ count: request.count }} papers wait` })} for you to sign in to ${{ site: request.site ?? "" }}.`
              : gt`${plural({ count: request.count }, { one: part`${{ count: request.count }} paper waits`, other: part`${{ count: request.count }} papers wait` })}: this conversation may not use ${{ site: request.site ?? "" }}.`}
          </Text>
          <Button
            label={
              request.kind === "sign-in"
                ? currentHandoff(accountId)
                  ? gt`Continue sign-in`
                  : gt`Sign in`
                : gt`Turn on for agents`
            }
            tone="primary"
            onPress={() =>
              void (request.kind === "sign-in"
                ? currentHandoff(accountId)
                  ? show({
                      environmentId,
                      input: { handoffId: currentHandoff(accountId)!.handoffId },
                    })
                  : signIn({ environmentId, input: { accountId, threadId } })
                : setControls({
                    environmentId,
                    input: { target: { type: "account", accountId }, access: "allowed" },
                  }).then((result) =>
                    result._tag === "Success"
                      ? resume({ environmentId, input: { root, allowedAccount: accountId } })
                      : undefined,
                  ))
            }
          />
        </View>
      ))}
    </View>
  );
}

/** Remounted for every version, so a draft never follows a changed key or another computer. */
function ReplaceKey({
  environmentId,
  row,
  since,
}: {
  environmentId: EnvironmentId;
  row: AccountSummary;
  since: string;
}) {
  const gt = useGT();
  const save = useAtomCommand(accountsEnvironment.save, {
    label: "Replace key",
    reportFailure: false,
    reportDefect: false,
  });
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const submit = async (text: string) => {
    if (sending.current || !text.trim()) return;
    sending.current = true;
    setBusy(true);
    const result = await save({
      environmentId,
      input: {
        accountId: row.accountId,
        name: row.name,
        details: row.details,
        keyRepair: { updatedAt: row.updatedAt, since },
        secrets: { token: { type: "scient", value: text.trim() } },
      },
    });
    setValue(null);
    setBusy(false);
    sending.current = false;
    if (result._tag === "Failure")
      Alert.alert(gt`Could not replace key`, accountsErrorMessage(result.cause));
  };
  if (value === null)
    return <Button label={gt`Replace key`} tone="primary" onPress={() => setValue("")} />;
  return (
    <View className="gap-2">
      <SecretTextInput
        accessibilityLabel={gt`API key`}
        placeholder={gt`API key`}
        value={value}
        editable={!busy}
        onChangeText={setValue}
        onSubmitEditing={(text) => void submit(text)}
      />
      <Button
        label={gt`Save`}
        tone="primary"
        disabled={busy || !value.trim()}
        onPress={() => void submit(value)}
      />
      <Button label={gt`Cancel`} tone="text" disabled={busy} onPress={() => setValue(null)} />
    </View>
  );
}

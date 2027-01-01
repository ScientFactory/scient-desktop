import { useAtomValue } from "@effect/atom-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SourceControlProviderKind,
  type SourceControlSignInPrompt,
} from "@t3tools/contracts/sourceControl";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import type { MessageResolver } from "../../i18n/messages";
import { Label } from "../../components/ui/label";
import { NativeSelect } from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { namedClipboardTarget, useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAccountBrowser } from "../accounts/useAccountBrowser";

/** A GitHub login Source Control holds; Source Control's own choice comes first. */
export interface SourceControlLogin {
  readonly login: string;
  readonly via: "gh" | "app" | "token" | undefined;
}

type SignIn =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: SourceControlSignInPrompt }
  | { readonly status: "failed"; readonly message: string };

const SIGN_IN_INPUT = { provider: SourceControlProviderKind.make("github"), host: "github.com" };

function signInFailure(result: AtomCommandResult<unknown, unknown>, m: MessageResolver): string {
  const error = result._tag === "Failure" ? squashAtomCommandFailure(result) : undefined;
  return error instanceof Error && "detail" in error
    ? error.message
    : m(msg("Scient could not sign in to GitHub. Try again."));
}

/**
 * Connect GitHub with Source Control's account: as a login it already has, or after signing in
 * with GitHub's device code, which then serves Source Control too. A token stays one link away.
 */
export function GitHubConnect({
  environmentId,
  logins,
  checkingLogins = false,
  busy,
  onConnect,
  onUseToken,
}: {
  readonly environmentId: EnvironmentId;
  readonly logins: ReadonlyArray<SourceControlLogin>;
  readonly checkingLogins?: boolean;
  readonly busy: boolean;
  readonly onConnect: (account: string) => void;
  readonly onUseToken: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const appSignIn = sourceControlClients.find(SIGN_IN_INPUT.provider)?.credentials?.appSignIn;
  const canSignIn = useAtomValue(
    sourceControlEnvironment.startSignIn.permissionAtom(environmentId),
  );
  const start = useAtomCommand(sourceControlEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(sourceControlEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(sourceControlEnvironment.cancelSignIn, { reportFailure: false });
  const openInBrowser = useAccountBrowser(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget("sign-in code"),
  });
  const [chosen, setChosen] = useState("");
  const [signIn, setSignIn] = useState<SignIn>({ status: "idle" });
  const attempts = useRef(0);
  /** The attempt still allowed to finish; any other result is dropped. */
  const current = useRef<number | null>(null);
  const selected = logins.find((entry) => entry.login === chosen) ?? logins[0];

  const abandon = () => {
    if (current.current === null) return;
    current.current = null;
    void cancel({ environmentId, input: SIGN_IN_INPUT });
  };
  const abandonOnClose = useEffectEvent(abandon);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a closed dialog ends its device sign-in on the server, so a late approval connects nothing
  useEffect(() => () => abandonOnClose(), []);

  const startSignIn = async () => {
    const attempt = ++attempts.current;
    current.current = attempt;
    setSignIn({ status: "starting" });
    const started = await start({ environmentId, input: SIGN_IN_INPUT });
    if (current.current !== attempt) {
      // Abandoned while GitHub was issuing the code: end the sign-in it just started.
      if (started._tag === "Success") void cancel({ environmentId, input: SIGN_IN_INPUT });
      return;
    }
    if (started._tag !== "Success") {
      current.current = null;
      setSignIn({ status: "failed", message: signInFailure(started, messages) });
      return;
    }
    const prompt = started.value;
    setSignIn({ status: "waiting", prompt });
    // GitHub never redirects back, so its page can open in Scient's own browser.
    void openInBrowser(prompt.verificationUri, DEFAULT_BROWSER_PROFILE_ID);
    const finished = await wait({ environmentId, input: SIGN_IN_INPUT });
    // A cancel, a closed dialog or a newer attempt owns the outcome by now.
    if (current.current !== attempt) return;
    current.current = null;
    if (finished._tag !== "Success") {
      setSignIn({ status: "failed", message: signInFailure(finished, messages) });
      return;
    }
    setSignIn({ status: "idle" });
    onConnect(finished.value.account);
  };

  if (signIn.status === "waiting") {
    const { userCode, verificationUri } = signIn.prompt;
    return (
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          {appSignIn?.appName === undefined ? (
            <T>
              Enter this code on GitHub's device page, then approve the app. Source Control uses the
              same sign-in.
            </T>
          ) : (
            <T>
              Enter this code on GitHub's device page, then approve <Var>{appSignIn.appName}</Var>.
              Source Control uses the same sign-in.
            </T>
          )}
        </p>
        <div className="flex items-center gap-2">
          <code className="font-mono text-lg font-medium tracking-widest">{userCode}</code>
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Copy sign-in code`}
            onClick={() => copyToClipboard(userCode)}
          >
            <CopyIcon aria-hidden />
            {isCopied ? gt`Copied` : gt`Copy`}
          </Button>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <InlineButton render={<a href={verificationUri} target="_blank" rel="noreferrer" />}>
            {verificationUri.replace(/^https:\/\//, "")}
          </InlineButton>
          <InlineButton
            onClick={() => {
              abandon();
              setSignIn({ status: "idle" });
            }}
          >
            <T>Cancel sign-in</T>
          </InlineButton>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {selected ? (
        <>
          {logins.length > 1 ? (
            <div className="grid gap-1.5">
              <Label htmlFor="github-account">
                <T>Account</T>
              </Label>
              <NativeSelect
                id="github-account"
                value={selected.login}
                onChange={(event) => setChosen(event.target.value)}
              >
                {logins.map((entry) => (
                  <option key={entry.login} value={entry.login}>
                    {entry.login}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <Button disabled={busy} onClick={() => onConnect(selected.login)}>
            {busy ? <Spinner /> : null}
            {gt`Connect as ${{ login: selected.login }}`}
          </Button>
          <p className="text-xs text-muted-foreground">
            <T>
              The account Source Control uses. Agents act as <Var>{selected.login}</Var>.
            </T>
          </p>
        </>
      ) : checkingLogins ? (
        <Button disabled>
          <T>Checking…</T>
        </Button>
      ) : (
        <Button
          disabled={busy || !canSignIn || signIn.status === "starting"}
          onClick={() => void startSignIn()}
        >
          {signIn.status === "starting" ? <Spinner /> : null}
          {signIn.status === "failed" ? gt`Try again` : gt`Sign in with GitHub`}
        </Button>
      )}
      {signIn.status === "failed" ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {signIn.message}
        </p>
      ) : null}
      {appSignIn && (selected === undefined || selected.via === "app") ? (
        <p className="text-xs text-muted-foreground">
          <T>
            <Var>{appSignIn.appName}</Var> reaches the accounts and organizations it is installed
            on.
          </T>{" "}
          <InlineButton render={<a href={appSignIn.installUrl} target="_blank" rel="noreferrer" />}>
            <T>Install on an organization</T>
          </InlineButton>
        </p>
      ) : null}
      <p className="text-xs">
        <InlineButton tone="muted" onClick={onUseToken}>
          <T>Use a token instead</T>
        </InlineButton>
      </p>
    </div>
  );
}

import type { ServerProvider } from "@t3tools/contracts/server";
import { T } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { feedbackAvailable } from "../feedback/FeedbackDialog";
import { requestFeedback } from "../feedback/feedbackStore";
import { providerSignInFailure, type ProviderSignInAttempt } from "./providerSignInFailure";

/**
 * "Report" beside a sign-in failure or a Reconnect reason. Desktop only, like Send feedback; a
 * provider that was never signed in has nothing to report.
 */
export function ProviderSignInReportButton(props: {
  readonly provider: ServerProvider;
  /** The sign-in on screen, when it is not yet in the provider's status. */
  readonly operation?: ProviderSignInAttempt | null;
  /** A signed-out model account, with the words shown for it. */
  readonly signedOutAccount?: { readonly message: string };
}) {
  const failure = providerSignInFailure(
    props.provider,
    props.operation ?? undefined,
    props.signedOutAccount,
  );
  if (failure === null || failure.reason === "signed-out" || !feedbackAvailable()) return null;
  const { error } = failure;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      // The deployed feedback worker knows only the existing sources; the code says sign-in.
      onClick={() => requestFeedback({ source: "turn-error", error })}
    >
      <T context="button that reports a failure to the Scient team">Report</T>
    </Button>
  );
}

/** A sign-in failure's words with its Report beside them. */
export function ProviderSignInFailureText(
  props: ComponentProps<typeof ProviderSignInReportButton> & { readonly children: ReactNode },
) {
  const { children, ...report } = props;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">{children}</div>
      <ProviderSignInReportButton {...report} />
    </div>
  );
}

/**
 * What an assisted setup's sign-in step says: the provider's sign-in failure with its Report, or
 * `children`. In the composer the banner reports a failed sign-in, so only a refused one is
 * reported here.
 */
export function ProviderSignInStatusBody(props: {
  readonly provider: ServerProvider;
  /** Scient's own error, shown instead; it has no provider failure to report. */
  readonly localError: string | null;
  /** In the setup dialog no banner reports a failed sign-in, so this does. */
  readonly reportsSignInFailure: boolean | undefined;
  /** Shown instead of the failure's own message. */
  readonly failureText?: ReactNode;
  readonly children: ReactNode;
}) {
  if (props.localError !== null) return props.localError;
  const failure = providerSignInFailure(props.provider);
  if (failure === null || failure.reason === "signed-out") return props.children;
  const text = props.failureText ?? failure.error.message;
  if (failure.reason !== "sign-in-expired" && !props.reportsSignInFailure) return text;
  return <ProviderSignInFailureText provider={props.provider}>{text}</ProviderSignInFailureText>;
}

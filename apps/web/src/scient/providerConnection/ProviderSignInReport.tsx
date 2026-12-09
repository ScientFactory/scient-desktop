import type { ProviderConnectionOperation, ServerProvider } from "@t3tools/contracts";
import { T } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { feedbackAvailable } from "../feedback/FeedbackDialog";
import { requestFeedback } from "../feedback/feedbackStore";
import { providerSignInFailure } from "./providerSignInFailure";

/**
 * "Report" beside a sign-in failure or a Reconnect reason. Desktop only, like Send feedback; a
 * provider that was never signed in has nothing to report.
 */
export function ProviderSignInReportButton(props: {
  readonly provider: ServerProvider;
  /** The sign-in on screen, when it is not yet in the provider's status. */
  readonly operation?: ProviderConnectionOperation | null;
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

import type { ProviderConnectionOperation, ServerProvider } from "@t3tools/contracts";
import { T } from "gt-react";

import { Button } from "../../components/ui/button";
import { feedbackAvailable } from "../feedback/FeedbackDialog";
import { requestFeedback } from "../feedback/feedbackStore";
import { providerSignInFailure } from "./providerSignInFailure";

/** "Report" beside a sign-in failure or a Reconnect reason. Desktop only, like Send feedback. */
export function ProviderSignInReportButton(props: {
  readonly provider: ServerProvider;
  /** The sign-in on screen, when it is not yet in the provider's status. */
  readonly operation?: ProviderConnectionOperation | null;
}) {
  const failure = providerSignInFailure(props.provider, props.operation ?? undefined);
  if (failure === null || !feedbackAvailable()) return null;
  const { error } = failure;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={() => requestFeedback({ source: "sign-in-failure", error })}
    >
      <T context="button that reports a failure to the Scient team">Report</T>
    </Button>
  );
}

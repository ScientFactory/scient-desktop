/**
 * A close the thread's agent asked for with `scient_preview_close`. It may close any of the
 * thread's tabs, including another session's or the person's, once nobody is using the tab.
 * Only that tool's handler sets this; Scient's own cleanup still closes only its own tabs.
 */
export const AGENT_CLOSE_INPUT = { scientAgentClose: true } as const;

export const agentAskedToClose = (request: {
  readonly operation: string;
  readonly input: unknown;
}): boolean =>
  request.operation === "close" &&
  typeof request.input === "object" &&
  request.input !== null &&
  (request.input as { readonly scientAgentClose?: unknown }).scientAgentClose === true;

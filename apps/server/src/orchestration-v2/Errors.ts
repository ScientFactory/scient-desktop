import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

export class OrchestrationThreadSettleBlockedError extends Schema.TaggedError<OrchestrationThreadSettleBlockedError>()(
  "OrchestrationThreadSettleBlockedError",
  {
    threadId: ThreadId,
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return (
      this.detail ??
      "This thread still needs attention. Resolve or interrupt it first, then try again."
    );
  }
}

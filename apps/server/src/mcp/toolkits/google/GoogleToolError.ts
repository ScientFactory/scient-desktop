import * as Schema from "effect/Schema";

export class GoogleToolError extends Schema.TaggedError<GoogleToolError>()("GoogleToolError", {
  message: Schema.String,
}) {}

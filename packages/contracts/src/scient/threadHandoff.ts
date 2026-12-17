import * as Schema from "effect/Schema";

/**
 * Scient: a thread move that carries only the conversation. The thread's files, uncommitted
 * edits and branches, subagent branches included, stay on the machine it leaves. Clients send
 * it only to a server whose `threadHandoff.options` reply echoes it: an older server ignores
 * the field and would move the code.
 */
export const ThreadHandoffConversationOnly = Schema.optionalKey(Schema.Boolean);

/** Kept on a move's state, so a retry, a restart or Try again moves the same way. */
export const ThreadHandoffConversationOnlyState = Schema.optionalKey(Schema.Literal(true));

# Import projects and conversations

Choose **Import previous work** when you first start in Scient or later in
**Settings → General → Import previous work**. To choose a
different connected computer, use **Settings → Projects** for that machine.
Scient checks the selected computer only when you open the importer.

Scient finds directories that Claude Code, Codex or Pi has used. The default
selection includes git repositories active within the last 30 days with at least three conversations. Select **Choose**
to include older projects or change the selection.

To import conversations stored directly in your home folder, add that folder
as a project first. The importer does not suggest your home folder,
Downloads or the system temporary folder as projects on their own.

Linked worktrees of bare repositories can be offered as separate projects.
Conversations in other linked git worktrees count toward their main checkout,
so a repository is offered even if you only worked in its worktrees. Codex
scratch directories under `Documents/Codex`, and directories under `Downloads`
are not offered.

A large or malformed history can reach the scan limit. Scient keeps the
projects it found and warns when projects or conversations may be missing.

Imported projects include Claude, Codex and Pi conversations active within the last
30 days. You can continue those conversations in Scient. Pi is off by default:
enable it in Settings, then open `/welcome` to import its sessions. Pi sessions
are read from each enabled Pi provider's session directory, which follows
`PI_CODING_AGENT_SESSION_DIR` and `PI_CODING_AGENT_DIR` in its environment. A
Pi conversation imports its active branch, the one Pi reopens.

Conversation import is best effort. Scient keeps the first user prompt and the
newest remaining visible user and assistant messages, with 200 messages total.
It omits tool activity and attachments. For Codex, it omits generated setup
context only when a canonical user event and a valid shared turn ID identify the
same user turn. Ambiguous legacy or response-only context stays in the imported
conversation so Scient does not remove user text. It reads one conversation at
a time and skips files larger than 4 GiB. It also skips a conversation when the
message text and metadata it keeps need more than 32 MiB of memory. Tool output
does not count toward that limit. It ignores malformed records and
conversations with no messages, such as a session opened in an editor but never
used. It skips unreadable or unparseable conversations.

Each import attempt reads up to 100 conversations and 4 GiB per project, with up
to 100,000 input records. Conversations with no messages count toward the 4 GiB
but not the 100. Run import again to continue a large batch.
Completed conversations are not imported again. You can continue without the
remaining history.

Closing or skipping import leaves your setup unchanged. During import, wait for it to finish
before closing. If some history fails, retry or continue without the rest; completed conversations
are not duplicated. A read-only connection cannot start an import.

## Hosted connections

Retained hosted-source builds have a separate connection flow and do not
automatically start setup from the hosted home page. Their `/welcome` route
remains distinct from Scient's local onboarding. Account linking depends on
the deployment's configuration; Scient does not operate the upstream hosted
app or enable Connect through this flow. Use the supported
[remote connection paths](./remote-access.md) for Scient.

An unreachable hosted environment or unreadable saved settings offers recovery instead of
replacing saved settings with defaults.

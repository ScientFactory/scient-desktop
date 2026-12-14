---
name: connector-authoring
description: Connect a service, or build, fix, sign in to or test a Scient connector (MCP server) for a website, API, database, file collection or local program, when existing connectors and Scient tools don't give the access needed or a connector fails or returns wrong data. Use scient-skill-authoring for reusable know-how that needs no new tools.
---

# Connector authoring

Check what this chat can already use. Use `scient_connector_list` to check the account label and `here` flag. A connection with `here: false` is outside this project's access. If several accounts fit and the request doesn't identify one, ask which to use. Pass the exact `connector` value to subsequent calls.

Search the project's Library for papers already there. For a Zotero collection, use the Library's Zotero tools or suggest linking Zotero there if needed. Suggest a connector only when it would help with the task. Wait for a request before installing anything.

- **Diagnosis only.** Inspect the status, available code and evidence of failure. Leave the installation and settings alone. `scient_connector_check` actually runs the connector and any calls you supply. For a diagnosis from existing evidence, stop with findings. For a test, use read-only calls unless a specific write was authorized.
- **Setup or sign-in.** Use `scient_connector_setup` for missing settings or keys and `scient_connector_control` with `sign-in` for a hosted sign-in. If the user closes or declines a card, leave it closed this turn and report where setup stopped.
- **Connect a service.** Use `scient_connector_add` for a requested connection. Set `scope` to `project` for this project alone. The default covers all projects. For a second hosted account, set a distinct `accountLabel` and have the user check the account at sign-in. Clarify the scope if missing. Project scope can switch this project to the new account. All projects can expose both accounts side by side. Never broaden access to retry a failed add. Build only the missing access.

To verify that a connector works, compare a real installed read with the source. Use `scient_connector_check` with `connector` and no `folder`, even for a connector just added in this chat. Startup and `ok: true` only prove the transport. Report installed, configured and verified separately, including the exact step that blocked further work.

Keep passwords, tokens, cookies and captured sessions out of chat, code, manifests and logs. Leave human challenges to the user. Stop and report persistent rate limits or bot protection.

## Build

1. Read the references the job needs (below). Design a few tools around the user's tasks: strict schemas, bounded outputs, stable identifiers, explicit paging and truncation, writes separate from reads.
2. `scient_connector_copy` gives a working folder (`name` for a new connector, `connector` for an installed local one). Read its README and code, replace the example tools and update the manifest. Scient supplies Node; keep any dependencies inside the folder, since npm may be absent.
3. Test the folder with `scient_connector_check`: startup, the tool list, then sample calls. Read each call's `isError` and `text`, plus `missing`, `error` and `log`, and compare the data with the source. Try a next page, an empty result and bad input where they apply. Done when each tool has a checked result and every page cap or cut field (such as shortened author lists) is written down.
4. For a keyed service, confirm in the folder check that a protected read returns a setup message without the key. For website sign-ins, read `references/auth-and-sessions.md`.
5. Save once with `scient_connector_save`, complete any needed setup and verify the installed read as above.

## Repair

For a hosted connector, follow the setup or sign-in guidance above or report the service failure. For local code, read `references/fixing.md` and use `scient_connector_copy` with the installed connector’s name. Reproduce the failing read, make the smallest change that preserves the tools’ contracts, retest that case and previously working reads, then save over that same connector and verify the installed result.

## After a build or repair

Test the user’s actual task using `references/testing.md`. Report what the connector does, its tools, a real result you inspected and the gaps, with links to its source. Tell the user they can remove it from its page in **Settings → Extensions** (**Remove**), and after a repair that **Undo last change** is there.

## References

Read with `scient_skill_read_resource` (this skill's name and the path):

- `references/tool-design.md`: schemas, paging, errors and writes.
- `references/auth-and-sessions.md`: keys, website sessions and expiry.
- `references/study-a-website.md`: before building for a site with no documented API.
- `references/science-apis.md`: scholarly APIs and their limits.
- `references/local-tools.md`: local files, databases and command-line tools.
- `references/testing.md`: acceptance and honest completion.
- `references/fixing.md`: diagnosis and repair.

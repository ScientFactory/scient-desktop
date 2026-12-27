# Extensions

Extensions is where you see and manage everything that adds to what Scient and
its agents can do: services you connect, such as a literature database or an
issue tracker; Scient's own plugins; and the plugins and servers your agents
manage themselves.

Open **Settings → Extensions**. The picker at the top, **Tools on**, chooses
which Scient environment you are looking at. Each environment keeps its own
extensions.

- **Discover** lists services you can add. Curated sections come first: **Most used**
  (Gmail, Google Calendar, Google Drive, Outlook Email, Outlook Calendar, iMessage, Telegram,
  WhatsApp, Figma, Capture, Zotero, GitHub, Slack, Notion, Dropbox, Linear, PubMed,
  Semantic Scholar, Hugging Face, Exa, Canva, Playwright, Context7, Vercel and Cloudflare), then
  one section per kind of work: Papers & literature, Biology & medicine, Code & developer tools,
  AI & machine learning, Data & databases, Cloud, DevOps & security, and more. Categories with
  only a few picks, such as Social science, economics & finance, appear as links after these
  sections. Each section shows its
  most useful picks, up to eight and in full rows; select its title to see the whole category,
  including the matching plugins from each agent's store. After them come the features built into Scient,
  each agent's store in its own section, which says how its first plugins are chosen:
  **Most installed** for Claude Code, **Featured by OpenAI** for Codex and **Suggested by
  Scient** for Antigravity. Last is **Browse all MCP servers**, which lists the public MCP Registry. Sections and categories list
  official services, run by the service itself or by Anthropic for it. Community
  servers and MCP Registry servers appear only when you search. Search lists Scient's picks and
  what you have added first, then your agents' stores, then a few servers from the public MCP
  Registry, where anyone can publish. In each part, an extension with the name you typed leads.
  Select a store's or the registry's title to see all its matches.
- **Installed** lists what this environment already has. **Yours** is one table of
  what you added and what your agents have themselves; **Type** and **Works with**
  say what each row is and who can use it. **Built into Scient** lists Scient's own
  features.

Select a service, plugin or app to open its page. Use the back link to return to
the same place in the list, with your search, filters and expanded results intact.
In **Installed**, choose **Show all** to see more than the first 24 items in **Yours**.

To give your agents access to your messages, see [Link WhatsApp as a device](./whatsapp.md).

## Add a connected service

A connected service is a remote MCP server: a service that offers tools to AI
agents over the internet.

1. In **Discover**, choose **Connect** on a service's row or page.
2. When more than one of your agents can use it, a small card asks which agents
   get it. Every agent is ticked; untick the ones that should not have it and
   choose **Connect**.
3. If the service asks you to sign in, Scient opens its sign-in page in your
   browser. Complete it there, then return to Scient.

When the setup form shows **Available in**, choose a project to limit access from
the start. The default is **All projects**.

To add a service that is not listed, choose **Add** at the top of **Extensions**, then
**Add from a file, folder or link** if a menu opens. Paste the server's URL, choose
**Open**, and, optionally, enter a name. Online services use `https://`. A server on this
computer or your local network or tailnet, such as `http://192.168.1.20:8080/mcp`, can use
`http://` too; Scient reaches only that exact address, and only while its name still points
inside your network. Link-local and cloud metadata addresses are never reachable. If a
server on your network uses a self-signed certificate, Scient says the certificate isn't
trusted: use `http://` for it, or install its certificate on this computer. If the server
says it moved to another path on the same site, Scient shows the new address and
**Use this address** puts it in the form; for a service already added, its **Test** offers
**Save new address**. Under **Authentication**, keep **Sign in if the server asks**, or choose
**API key** when the service gives you a key instead of a sign-in page. With
sign-in, **Advanced** lets you use an OAuth client that you registered with the
service yourself. If the service needs anything else with each request, such as an
organization ID, choose **Add header**. Tick **Key** on a header that holds a key: Scient
hides it wherever the service repeats it. To change headers later, open the service's page and
use **Edit** beside **Request headers**, or **⋯ → Request headers…** when it has none. Saving
them checks the service again, so one that was refused for a wrong header is connected once it
answers. A typed key leaves the form when it is sent. If the save fails, the field asks for the
key again, and **Save** waits until you type it.

With **API key**, choose **Use an existing account** in the key picker when a
matching API-key account is saved in **Settings → Accounts & secrets**, or paste a key, which
Scient saves there as a new API key (an `https://` service only). Updating that account's key
updates the service too. Account access set to **Off**, or the global **Agent access** switch,
prevents its use. A key typed into a service before Accounts held them moved there once, as a
key for that service only: Accounts shows it as **Only for** the service, and agents can't see it.

### GitHub

GitHub uses the account Source Control already has, so one sign-in serves both.

- When Source Control has a GitHub account, Scient adds GitHub on its own, for all
  projects. Remove it to stop that: it is not added again until you add it yourself.
- **Add GitHub** offers **Connect as** that account. When Source Control has several
  GitHub accounts, pick one; Source Control's own choice comes first.
- Without one, **Sign in with GitHub** shows a code to copy and opens GitHub's
  device page in Scient's browser. Enter the code there and approve Scient for
  GitHub. Source Control uses the same sign-in.
- Scient for GitHub reaches only the accounts and organizations it is installed
  on. **Install on an organization** adds one.
- **Use a token instead** adds GitHub with a personal access token.

The connector stays with the account it was connected as. If Source Control no
longer has that account, GitHub shows **Account missing** until you sign in as
that account again; it never switches to another account. Scient sends this
credential only to GitHub's own MCP server.

Scient holds the sign-in or key. Every agent that Scient runs can use the
service through Scient, and agents never receive your credentials: they are
not written into agent configuration, environment variables, or transcripts.

## Add a local connector

A local connector is an MCP server that runs as a program on the computer
running this environment, for example a connector for your university's
course site or for files on your disk. Scient starts it and every agent can
use its tools, exactly like a connected service.

Choose **Add** at the top of **Extensions** (on Discover or Installed), then **Add from a
file, folder or link** if a menu opens. Under search results, choose **Not here? Add your
own**. Then:

- Drop a file or folder on the dialog, or use **Choose…** (a `.mcpb` bundle, the
  format Claude Desktop uses for its extensions, a `.zip`, or a folder). You can
  also paste its path.
  Scient works out how to run it and asks only what the connector needs, in plain
  words. An [Agent Plugins](https://agent-plugins.org) folder is installed as a plugin, and a pasted `https://`
  address adds a connected service that runs online.
- Or open **From your other apps**: servers you already set up in Claude
  Desktop, Claude Code, Codex or Cursor on that computer, or in a project's
  `.mcp.json`. One click adds it for every agent, with the keys and headers it has there.
  An online service that signs in asks you to sign in once more, in Scient. Servers that
  only run inside their own app, such as an app's built-in helpers, are not listed, nor
  are ones that need a variable Scient can't find or have a key in their web address. The
  list shows where each one goes and which variables it takes from this computer.
- **Run a command…** (for developers) takes a command such as `uvx my-mcp-server` and
  environment variables. Tick **Key** on a variable that holds a key. The command runs in
  the folder of the project the chat works in.

Servers in **Browse all MCP servers** that are published as npm or PyPI packages
can be added with **Connect** too. They run through `npx` (Node.js) or `uvx` (uv), which
must be installed on that computer.

After adding, Scient starts the connector once and shows **Ready** with its tools,
what it still needs, or the program's own error.

### Keys and settings

- Keys are saved in **Settings → Accounts & secrets** as API keys and linked to the
  connector. You can choose a key you already saved instead of pasting one, and a
  key saved under the same variable name is linked on its own. Turning a key off in
  Accounts stops the connector from using it. Removing the connector keeps its keys.
- You can leave anything empty. The connector is added anyway and its row says
  **Needs setup**. When an agent uses it, the agent asks you in the chat: plain
  settings in a message, keys in a private card. Or open its page and choose **Edit
  setup**.
- Keys reach the program only through environment variables. A connector that would
  pass a key on the command line is refused, because other programs on the computer
  can read command lines.

### How it runs

- Each chat gets its own copy of the program. Scient starts it once to read its
  tools and remembers them for up to four hours. Later chats show the tools at
  once and start the program when the agent first uses it. Agents that connect
  to it in the same way share what is remembered. An agent that connects
  differently starts it once more to read the tools, and so does a chat in
  another project when the program runs in the project folder. Some programs
  start with every chat, such as one that offers more than tools. If startup
  fails, the next chat retries.
- For a program that watches files, listens for events or waits for another app
  to connect to it (such as a browser extension), choose **Edit setup**
  and turn on **Start with every chat**. This also keeps it running during long
  pauses, until the chat's agent session ends. Otherwise Scient can stop an idle
  copy after 30 minutes.
- If the tools change outside Scient, choose **Restart** to refresh the list.
  If a running copy stops, the agent gets a warning about lost state on its
  next tool result.
- It runs in its own folder. Scient keeps that folder in its data folder (a folder
  you chose is used where it is); **Show in folder** on its page opens it. Changes
  to the folder apply after **Restart**.
- Node.js bundles run on Scient's own Node.js, so nothing else is needed. Python
  bundles bring their packages with them; bundles of type `uv` need uv.
- If the program fails, its row shows **Stopped with an error** and its page shows
  the program's last error line. **Restart** stops every running copy; the next
  request starts a fresh one. Turning it off stops them too.

A local connector runs with your user account's permissions, like any program you
start yourself. Add only programs you trust.

## Manage a connected service

A service's page has three cards.

**Connection** shows whether the service is ready, needs sign-in, or is missing
its key. **Sign in** appears when the service needs it. To switch accounts on a
service you are signed in to, open **⋯** and choose **Sign in again**. A service with a key has a
**Key** row: choose another saved key or **Add new…** there when the key is gone or refused. If
the service refuses the key you choose, the row says why and the service keeps the key it had. The
**⋯** menu offers **Test**, which checks that the service answers and connects a service with a
refused key again when it does. Some services answer without sign-in and then refuse a tool:
**Sign in** opens the sign-in that the tool asked for. If the service should work without one,
for example after you corrected a header, choose **⋯ → Try without sign-in**. A service that
loses its sign-in
or key, even in a chat or scheduled task you aren't watching, is listed once in **Needs you** in
Accounts & secrets, with **Sign in** or **Manage**, until it works again.

In a chat, choose **Retry** beside a service to see the result there.
**Reachable** means the service answered. The current session may still need
to restart before it can use the service. **Manage** opens that service's settings.

- **Use with agents** turns the service on or off for every agent.
- **Agents** chooses **All agents** or **Selected agents**. With selected
  agents, turn each agent on or off in the list below. It lists every agent that
  is installed and turned on, including one that is signed out or not working
  right now. An agent you add later gets the service only while **All agents** is set.
- **Projects** chooses **All projects** or **Selected projects**. With
  selected projects, turn each project on or off in the list below.

Turning a service off, or narrowing where it is available, applies to an
agent's next call. A service you add or turn on reaches an agent when its next
session starts.

**Tools** lists what the service offers. Choose **See tools** to ask the
service; Scient groups the answer into tools that change things, tools that
only read, and others. The list is cleared when the service's sign-in changes.

**About** shows where the service came from, its website, its URL, the name
agents see, and **Works with**. Use **Remove** at the top of the page to remove
the service. Agents stop getting it from your next message. Agents can remove a
service too. For 30 days a removed service is listed under **Recently removed**
in **Installed**, where **Undo** brings it back with its sign-in or key. After
that its stored sign-in or key is deleted. A key from Accounts stays in Accounts.

## Manage connectors on your phone

Open **Settings → Environments**, choose a computer, then tap **Extensions**.
Connectors that need you appear first. Tap one to see its last error, test it,
replace a key, or turn it on or off. For a service with a key, Scient checks
the new key before replacing the old one. If **Test** finds that the service
moved to another path on the same site, tap **Save new address**. A local
connector whose program is missing says what to install on the computer.

- Turn off **All projects** and select the projects that can use the connector.
  **Account by project** lets a project use just this account for the service.
- Turn off **All agents** to choose individual agents. Keep at least one
  selected, or turn off **Use with agents** to pause the connector.
- Tap **Remove** to stop sharing the connector. Tap **Undo removal** on its
  page or under **Recently removed** within 30 days. If the computer doesn't
  support Undo, update Scient there first.

**Sign in** and **Reconnect** open your phone's browser on a direct HTTPS
connection or through a Scient Connect HTTPS tunnel. Finish within 10 minutes,
then return to Scient. If the connection uses plain HTTP or SSH, a connector
that needs a sign-in says **Sign in on the computer**.

Use the computer to add connectors, set up local programs, sign in to GitHub
and edit request headers.

A read-only connection shows the extensions without letting you change them.
Scient plugins, agents' own plugins and servers from settings are listed for
reference. Turn a plugin on or off on the computer.

## Works with

An item's page says who can use it beside **Works with**: **All your agents**,
the agents you chose by name, **Claude and Scient Agent**, **Codex only**, or
**Claude only**. Hover over it or select it to see the agents and any limits.
On **Installed**, the **Works with** column shows the agents' logos and
**Type** says what each row is: a **Connector** Scient manages, an **App** an
agent reaches through its own ChatGPT or Claude account, a **Plugin**, an
agent's own **MCP server**, or **Built in**. Apps use their owning agent's
account. A standalone server configured in Claude stays
with Claude.

On **Installed**, the **Works with** filter shows only what a chosen agent can
use.

## Choose when an agent can use a skill

A skill gives the agent instructions for a task. A connector gives it tools
to work with a service. For example, a skill can tell an agent how to review
your notes. If the notes are in Google Drive, the agent also needs access to
the files. You can attach them or [connect the service](#add-a-connected-service).

Open **Settings → Extensions** and select **Skills**. Use **Discover** to
find a built-in skill and turn it on. Under **Installed**, look for active
built-in skills under **Scient skills**, your own under **Your skills**, and
provider-managed ones under **Agent skills**. For instructions that belong
to one project, see [Project skills](project-settings.md#manage-project-skills).

For a Scient skill, choose **Agent access** to let an agent use it when it
fits your request. Choose **$name only** to decide each time. Type `$` in
your message and select the skill by name. Switch a skill off to deactivate
it. To turn a built-in skill back on, find it in **Discover**.

## Your skills

A skill is guidance an agent follows for one kind of work: how your lab writes
methods, how to review a draft, how to run a protocol. Skills you add are yours:
they work in every project and with every agent.

**Add a skill.** Choose **Add** at the top of **Extensions**. On the **Skills** tab
its **From your other agents** list has the skills you already have in Claude Code,
Codex, Cursor or other agents, one click each. Give it any of these:

- a skill folder, a `.zip` or `.skill` file, or a folder or archive with several
  skills;
- a `SKILL.md`, or a Markdown or text file;
- a web address, such as a GitHub repository or folder with skills;
- text you paste into the same box as a path or web address.

Scient adds a complete skill at once and fixes small things itself, such as a
missing name. When what you gave is not a complete skill yet, for example notes
or a document, choose **Finish with an agent**: a new chat opens with a first
message ready for you, with your material attached. Read it, add anything you
want, and send it. The agent writes the skill and saves it for you.

You can also ask any agent, in any chat, to make or improve a skill for you; it
saves it the same way.

**Use and change them.** A skill you add is on at once, from your next message.
Under **Your skills** on **Installed** (Skills), each skill can be turned off or
set to **$name only**. Its menu has **Improve with an agent**, **Show in
folder**, **Export as .zip** (to share with classmates), **Undo last change**
and **Remove**. When an agent changed a skill, **Undo** appears on its row.
Removing a skill can be undone from the notice that follows. If you edit a
skill's folder and it no longer loads, Scient lists it with what is wrong and
offers **Fix with an agent**.

## Scient plugins and agents' own items

**Built into Scient** on **Installed** lists the features built into Scient, such
as Library and Documents. A built-in plugin's page lists the skills and tools it
gives your agents and links to its settings when it has a settings page. A plugin
you installed is in **Yours**, with **Plugin** under **Type**.

Choose **Add** at the top of **Extensions**, then **Add from a file, folder or
link** if a menu opens, and select a plugin folder on the computer running
the environment, or paste its path. Scient accepts [Agent Plugins](https://agent-plugins.org)
folders with a root `plugin.json`. You can also install and update older
`scient.plugin.json` bundles. To copy a standard package from an agent, such as
Claude or Codex, open the agent's plugin from **Yours** and choose **Add to
Scient**. The button appears when the agent keeps the package in a folder on the
computer and Scient does not have that plugin yet. When Scient has it, the page
shows **Scient copy** instead, and **Update in Scient** only if the agent's
version is newer.

Scient makes each supported skill and connector available to your agents.
Standard package skills start on. Change them under **Extensions → Discover →
Skills**. Choose which agents and projects can use each connector under
**Connected services**. Online services work at once; one that needs a sign-in
then shows **Sign in**. Local servers
run programs from the installed package. A server whose program is missing stays
listed as **Program not installed** until you install it. **Notes** on the plugin
page lists what is left out and why: servers that use SSE, links that lead out of the
folder, or a skill whose name another skill already has. That skill starts working when
the other one is removed or turned off.

An agent can also have its own copy. Scient checks for matching skills and
servers individually. Turning off the Scient copy leaves separate installations
under the agent’s control. If an agent gets a newer version of a plugin you also
have in Scient, its page offers **Update in Scient**.

Hooks run programs when an agent handles events such as a submitted message.
**Hook support** lists compatible Scient Agent installations. Older versions
can use the skills and connectors without running Scient’s hooks. Switching
agents may change which hooks are available. Changes to hooks take effect
when the conversation starts a new agent process. A running server or
background task can keep the old process alive. Until it closes, hooks
can still run even after you turn the plugin off. **Hook support** covers the
standard package's hooks only. Hooks in Claude Code's own format run in Claude.

Use the plugin switch to turn the Scient copy off or on. **Remove** also
deletes the data shared by its local servers and hooks. Its installed files, and
those of a version you updated, go when Scient next starts, because an open
conversation may still use them. Updates keep that data and what you
set for each connector: on or off, its agents, its projects and headers that are not
secret. They keep its sign-in and keys too, unless the plugin moves the service to
another address: then you sign in again. One you removed stays removed when you update
the plugin, and when you remove the plugin and add it again. To get it back, use
**Undo**, or install the version you have once more. If you remove a plugin and later add
the same one, your connector and skill settings come back, but not the sign-ins and keys.

If you add a different plugin with the same name, Scient asks whether to replace the first
one. The same repository shows that it is the same plugin, or the same author when one of
the two names no repository. So a new version that still names one of them can be enough.
Scient also asks when it cannot tell: when the new version names neither the author nor the
repository that an earlier one named, or when no version ever named one and you add it from
another folder. Replacing removes the first plugin's saved data, sign-ins, and connector and skill settings. If either plugin
changes while you decide, Scient stops the installation so you can review the change and try
again.

**Yours** also shows the plugins, apps and MCP servers that each agent manages in
its own configuration. **Works with** names the agent. Scient lists them so
you can see everything in one place, but the agent remains in charge. Project-scoped
items include all known projects in the selected environment, even projects you have
not opened recently. The list reports when inventory is still being checked or could
not be fully read. If an agent shows **Unavailable** on a service page or in a
**Connect** card, Scient could not read what that agent has; choose
**Check again** to refresh its status. For a service the agent reaches through its
ChatGPT or Claude account, **Manage in ChatGPT** or **Manage on claude.ai** beside
it opens that account's own page, where you can see and connect it.
**Uninstall** and **Sign in** appear only where that agent allows Scient to do
them. When a plugin needs you to sign in, look for **Sign in** beside its server
on the plugin page or in **Installed**.
If the agent leaves out which plugin owns a server, use the server row in **Installed**.

An MCP server saved in this environment's settings is in **Yours** too, as an
**MCP server**. Its **⋯** menu has **Move to connectors…**, which makes it a
connector and leaves the original in settings, turned off. More agents may be
able to use the connector; Scient first says whether the same agents get it or
names the ones that would gain access. Tool names can change, so an agent may ask
for approval again. Scient keeps the server in settings when it cannot move it
unchanged. See [MCP servers and skills](./tools.md).

If a service and its Codex plugin share a row, open the service and choose
**Manage plugin** under Codex to see its skills and settings.

## Setting up an agent for a plugin

**Works with** lists compatible agents. **Your agents** shows the actions
available on the selected computer. If an agent needs setup, choose **Set up**
beside its name. This opens that agent in **Settings → Providers**, where you
can install it, update it or sign in. Return to the plugin page to add it.
If another agent can already use the plugin, choose its **Connect** button.

## Plugins for Claude and Scient Agent

Discover lists plugins from Claude Code's locally available stores and stores
configured in Scient Agent. Select the heading to search and browse the full
list. A plugin's page shows its contents when available and the store's review
state, such as **Reviewed by Anthropic** or **Reviewed by a partner**. When other
agents' stores have the same service, such as Stripe in Claude's, Codex's and
Antigravity's stores, Discover lists it once and its page shows **Your agents**,
with a Connect for each agent's own copy. The store shelves leave out a plugin that
is the same service as one of Scient's connectors, which every agent gets from
one Connect.

Choose **Connect** for the agent that should have the plugin. For Claude, Scient uses
Claude Code's own installer; if that Claude does not have the store yet, Scient asks
it to add the store first, and stops if it has a different store of the same name.
With no Claude instance, Scient Agent installs the plugin itself. **Add Claude Code's store** adds the official
store to Scient Agent only when you choose it.

Shared plugins can include hooks, local MCP servers, and extension modules,
as well as skills and commands. They follow the installing agent's own
lifecycle. Follow that agent's reload or restart instructions when new parts
do not appear in an existing session.

Scient Agent 0.1.3 or newer uses your Claude Code plugins automatically. It
reads that server's `CLAUDE_CONFIG_DIR` or default Claude home; it does not
combine separate Claude profiles. Adding a plugin for Scient Agent installs it
into the Claude profile that reads that same home, or into Scient Agent itself
when none does. **Installed** shows the agents that can use that copy.
Plugins you turn off in Claude Code stay off, and Scient Agent's own
disabled-source settings still apply.

## Codex apps and Claude connectors

**Codex Store** needs a Codex instance signed in with ChatGPT.
Discover highlights apps you can add. Search also finds installed Codex plugins
and marks them **Added**. Select the store heading to browse the full store. Apps that duplicate Scient's curated
services appear through the wider Scient version in Discover.

To install a Codex plugin, sign in to Codex with ChatGPT in **Providers**,
then choose **Connect** on the plugin's row and again for Codex. Signing in to Scient Agent
alone does not install Codex. If Codex takes more than three minutes to
confirm the install, check **Installed** before trying again.

On an app's page, choose **Connect to Codex**, then **Connect <app>** when
sign-in is required. Complete sign-in on ChatGPT and return to Scient. The
connection status updates after Codex confirms it. Some apps **connect the
first time Codex uses them**. Plan and administrator restrictions appear beside
a disabled action.

A Scient Agent build that supports it also uses the skills and MCP servers of
the Codex plugins installed and turned on in Codex (in `~/.codex/config.toml`,
or its `CODEX_HOME`). In **Installed**, the plugin shows which agents
can use that copy. Codex and Scient Agent need to share the same Codex home.
Turning off `codex-plugins` in Scient Agent's disabled sources turns this
off. A Codex plugin server that limits its tools (`enabled_tools` or
`disabled_tools`) is not loaded, because Scient Agent could not enforce the
limit. OpenAI's bundled plugins, such as Browser, Computer Use and Messages, need
the Codex app itself and stay **Codex only**. Plugins Codex installs from
OpenAI's online catalog, such as Capture, live with your ChatGPT account rather
than in `config.toml`: when a Scient Agent conversation starts, Scient asks Codex
which of them are installed and turned on and passes that list to Scient Agent.
A Scient Agent build that cannot read the list leaves them **Codex only**.

**Services your agents reach through their own accounts or stores** each appear
once in Discover, whichever way each agent reaches them: Gmail, Google Calendar,
Google Drive, Outlook Email, Outlook Calendar, Microsoft Teams, SharePoint, Zoom,
Figma and Readwise through each agent's ChatGPT or Claude account, and iMessage,
Capture and Boltz through a plugin from each agent's store. Any other app your ChatGPT or Claude account
has is a service too, and appears in Installed as an **App** when any agent has
it. The store shelves leave out plugins these services list. Scient never holds
those sign-ins.

A service's page lists **Your agents**, one row per agent, each with its own
state and action, so one page connects every agent:

- **Connect in ChatGPT** for Codex and Scient Agent. One connection there
  serves both when they use the same ChatGPT account. Scient Agent needs its
  ChatGPT sign-in. Choose **Set up** to sign in through Providers.
- **Connect on claude.ai** for Claude, when claude.ai has a connector for that
  app. It opens that connector's own page. Where claude.ai names it differently
  (Outlook, Teams and SharePoint are part of Microsoft 365), the button uses
  that name. An app claude.ai does not have shows no Claude row.
- **Connect** for a service an agent has no account app for, such as iMessage (Anthropic's iMessage plugin for Claude and
  Scient Agent, OpenAI's Messages plugin for Codex). It installs the plugin from
  that agent's store right there.
  One Claude Code plugin serves Claude and Scient Agent. The row then says
  **Added**, not Connected: any setup the plugin needs happens in chat.

**Connect** on a service's or a store plugin's row opens the same list in a small card, so you
choose the agent before anything opens or installs. For Telegram and WhatsApp it opens the
service's page, where setup starts. Once an agent has the service,
the same button shows where each agent stands. Under each agent's action is the account it
uses, so you can tell two Claude agents apart. Return to Scient after a provider page and the rows update. Under the Installed table,
**Add apps on ChatGPT** and **Add connectors on claude.ai** open each account's
own page. Scient does not add Google's official MCP servers itself.

## Antigravity plugins

**Antigravity Marketplace** lists Google's own Antigravity plugins and
partner plugins from other developers. It needs an Antigravity agent that uses
the agy command-line runtime; otherwise the store explains what to change.
Category pages show these plugins under the same heading.

Choose **Connect**, then **Connect** for Antigravity. A partner plugin first says which developer makes
it; add it only if you trust them. The plugin goes into Antigravity's plugins
for your user account on the computer Scient runs on, so the Antigravity app
there gets it too. Installed lists it with an On/Off switch and **Remove from
Antigravity**.

Gmail, Google Drive, Google Calendar, Google Docs, Sheets and Slides list
Antigravity under **Your agents** on their page, with **Connect** right there. Once added, the row says the plugin signs in the first time a chat
uses it; Scient does not see that sign-in. If this version of
Antigravity cannot add plugins, choose **Set up** to open its settings.
Depending on the installation, you can update Antigravity, switch to
Scient-managed Antigravity or change its custom path. Then return to the
plugin and choose **Connect**. Partner plugins that connect through
their own MCP server, such as Notion, Linear, Figma or Canva, stay in the
Antigravity Marketplace and are not offered on service pages: Antigravity signs
their connection in only in its own plugin manager, so in Scient's chats they
bring only their skills.

## See what a conversation received

When a conversation's agent has received connected services, a small plug
indicator appears in the thread header with the number delivered. Select it to
see which services the current agent session received and which were skipped,
with the reason, such as **Needs sign-in**, **Off for this project**, or **Not
supported by this agent**. **Manage connected services** opens the Installed
page.

## Use a different account for a project

Open a connected service in **Installed**. Next to its sign-in status, open **…**
and choose **Add another account**. Give it a name such as Work. Check which
account you sign in to on the service’s website. The name only helps you tell
the connections apart in Scient.

Choose a project under **Available in** to have that project use the new account
alone. With **All projects**, both accounts can be available together.
On the service page, **Account** switches the connection you’re viewing.
**Account by project** lets you choose which one a project uses. If that account
is off, signed out, removed or disabled for this project, the project has no
access to this service until you restore access or choose another account.
Choose **All available accounts** to use each connection’s project settings again.

## Other ways to connect

- Telegram’s page offers two ways, and both use a bot you make first: open **Set
  up a bot** for the steps. **Let agents post to Telegram** opens the GhostPaw
  connector, which your agents can use to send, edit and pin messages where your
  bot has permission. It does not fetch incoming messages or chat history. Enter
  the bot's token in the connector's setup. **Text Claude from Telegram** adds
  Anthropic’s plugin to Claude Code. The plugin forwards your messages to Claude
  Code only while you run it in a terminal with `--channels` enabled, and you
  give it the token there with `/telegram:configure`. Installing the plugin in
  Scient alone does not receive messages.
- On Figma’s page, **More options** links to the Claude Code plugin when an
  agent can use it. The Figma connection through your Claude account stays separate.
- Open an installed Antigravity skill and choose **… → Add to my skills…** to
  review a personal copy. You can also import personal skills from Antigravity,
  pick an MCP server in **Settings → Tools**, or choose a plugin folder under
  **Add** to review its local servers. Sign in again if a server asks.

## Remote environments

When **Tools on** names a remote environment, services are added to and used
from that environment. The sign-in page returns to that environment when you finish in your browser.

## Current limits

- Registry entries that run locally as anything other than an npm or PyPI
  package (for example a Docker image), need command-line arguments, or need
  extra configuration are listed with the reason and cannot be added yet.
- Double-clicking a `.mcpb` file does not open Scient yet; use **Add**.
- A plugin you install cannot add interface panels to Scient, and its servers
  that use SSE are left out. Older `scient.plugin.json` bundles hold only skills
  and online services.
- Signing in with Scient for GitHub does not let `git clone` reach private
  repositories; cloning still uses your git credential helper, such as
  `gh auth setup-git`.

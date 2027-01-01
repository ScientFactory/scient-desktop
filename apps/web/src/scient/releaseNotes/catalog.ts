import type { ScientReleaseNote } from "./model";

/**
 * Scient-owned, release-specific copy belongs here.
 *
 * Entries are added only after their exact release candidate and user-facing
 * copy have been approved. T3 release notes are not inherited as Scient
 * product communication.
 */
export const SCIENT_RELEASE_NOTES = [
  {
    version: "0.6.46",
    publishedAt: "2026-12-31",
    format: "paragraphs",
    artwork: "office",
    headline: "Edit Word documents, slides and spreadsheets in Scient",
    highlights: [
      {
        id: "word-0646",
        title: "Edit and review Word documents together",
        description:
          "Open a Word document directly in Scient to write, format text, insert tables and images, add comments and review tracked changes. Select a sentence and ask your agent to suggest a rewrite. You can accept or reject suggestions, undo edits and keep working while your changes save automatically.",
      },
      {
        id: "powerpoint-0646",
        title: "Edit PowerPoint presentations",
        description:
          "Revise text, move and resize objects, add pictures and create or duplicate slides without leaving Scient. Save changes directly to your presentation or recover unfinished edits when you return. Speaker notes, tables and charts remain view-only for now.",
      },
      {
        id: "excel-0646",
        title: "Try Excel editing in Labs",
        description:
          "Edit and format cells, write formulas, select ranges across sheets, insert rows and columns, and move cells while keeping their references intact. Scient indicates when a formula needs Excel to calculate its result.\n\nEnable Excel editing in Settings → Labs. This feature is experimental, so we recommend working on a copy of important workbooks.",
      },
      {
        id: "dictation-0646",
        title: "A much better dictation experience",
        description:
          "Dictate beyond three minutes, keep recording while switching conversations and see words appear as you speak with supported local models. If part of a recording fails, retry just the missing pieces.\n\nYou can also dictate with Apple Speech on macOS 26 or later, use ChatGPT across connected computers, and dictate directly into comments, reviews and browser annotations.",
      },
      {
        id: "whatsapp-0646",
        title: "Give Scient its own WhatsApp number",
        description:
          "Connect a separate WhatsApp number so Scient can reply under its own name. Link any WhatsApp chat to an existing Scient conversation, choose who can ask questions and decide whether Scient responds when mentioned, when it can help or to every message.\n\nOnly you can ask by default. Anyone you allow to participate can make requests using the connected conversation’s permissions.",
      },
      {
        id: "memory-0646",
        title: "Your projects remember where you left off",
        description:
          "Start a new conversation and ask “Where were we?”\n\nAgents can now maintain project notes covering progress, decisions, important findings and next steps. You can read and edit these notes yourself, so your project's knowledge carries forward between conversations.",
      },
      {
        id: "accounts-0646",
        title: "Personal details and smarter account management",
        description:
          "Save your contact details, addresses and other frequently used information in Accounts & secrets. Organize them into profiles and use them to fill forms in Scient’s browser. You control which projects can access your saved details.\n\nScheduled tasks can also run using a specific account, helping keep personal, university and work accounts separate.",
      },
      {
        id: "latex-0646",
        title: "A smoother LaTeX writing experience",
        description:
          "Select and copy equations alongside surrounding text, paste formulas directly into paragraphs and find text across formatting changes. Visual editing is more reliable across multiple project files, with better draft recovery, more precise PDF navigation and a steadier layout as equations and images load.",
      },
      {
        id: "downloads-0646",
        title: "Find and manage your downloads",
        description:
          "Open Downloads in Scient’s browser to check progress, pause or resume transfers and search by filename. Open a downloaded paper directly beside the website where you found it, even without a project.",
      },
    ],
    alsoIncluded:
      "An option to group conversations by project, safer Markdown editing and saving, improved Zotero compatibility, easier Antigravity setup, more reliable Python startup on Windows, improved update reminders and numerous performance and reliability improvements.",
  },
  {
    version: "0.6.45",
    publishedAt: "2026-12-28",
    format: "paragraphs",
    headline: "Your year in Scient, and better tools for your next one",
    highlights: [
      {
        id: "wrapped-0645",
        title: "Discover your 2026 Wrapped 🎁",
        description:
          "Open the colourful gift in the sidebar to look back at your year in Scient. Discover your busiest hours, your longest conversations, the agents you worked with most and your working style. Share your results without revealing project or computer names.",
      },
      {
        id: "links-0645",
        title: "Preview links and save papers directly from chat",
        description:
          "Hover over a link to see what's behind it. Academic papers show their title, authors, journal and publication year. Save the reference directly to your Library or add it to your current project. You can also preview websites, repositories and YouTube videos.",
      },
      {
        id: "extensions-0645",
        title: "One place for your extensions",
        description:
          "Discover services, plugins and skills in Extensions. Choose which agent to connect, see what's already available and manage your connections in one place. Install compatible Agent Plugins once and make their tools and skills available across your agents.",
      },
      {
        id: "compute-0645",
        title: "More reproducible scientific computing",
        description:
          "Agents can turn exploratory analyses into saved scripts and run them from a clean start. This helps catch results that depend on leftover variables. Python package installation is also more reliable and can record dependencies in your project's environment.",
      },
      {
        id: "continuity-0645",
        title: "Pick up where you left off",
        description:
          "Your browser tabs now survive restarts and updates. Each conversation remembers its pages and browser profiles. Drafts are also safer across windows, including when you add an attachment while another window sends a message.",
      },
      {
        id: "threads-0645",
        title: "More control over your conversations",
        description:
          "Choose which queued message to send next, resume a paused queue and stop an agent even while it's preparing to start. Thread groups are now available in the Sections view, and favorite stars stay in a consistent position.",
      },
      {
        id: "agent-0645",
        title: "Improvements to Scient Agent",
        description:
          "Use /loop to repeat a task a specified number of times, for a period of time or until a condition is met. Model availability, account switching and sign-in messages have also improved.",
      },
    ],
    alsoIncluded:
      "GitHub Copilot support, better PDF and conversation search, improved LaTeX editing, more reliable connections between computers, better management of shared conversations and automatic monitoring of GitHub Actions workflows.",
  },
  {
    version: "0.6.44",
    publishedAt: "2026-12-23",
    format: "paragraphs",
    headline: "Work across projects from one chat",
    highlights: [
      {
        id: "library-0644",
        title: "Search your whole Library",
        description:
          "Ask your agent to find papers across My Library and add the ones you choose to another project. For example, while working on a literature review, you can ask it to add three papers to your thesis without leaving the conversation.\n\nIf your thesis folder sits inside a larger research project, its papers also appear in that project’s Library. Each project keeps its own citation keys, notes and bibliography.",
      },
      {
        id: "favorites-0644",
        title: "Keep favorite conversations close",
        description:
          "Star a conversation, then choose Favorites in the project picker to see starred chats from all your projects. Even older, settled chats are easy to find. Favorites stay on this device.",
      },
      {
        id: "university-0644",
        title: "Get back into journal articles",
        description:
          "Choose which browser profiles use your university access. If your session expires and automatic sign-in is set up, Scient can sign you back in and reload the article you were opening.",
      },
      {
        id: "files-0644",
        title: "Open files without losing your place",
        description:
          "In Settings → Chat, choose whether file links open in the side panel or in a dialog over your conversation. On desktop, right-click a file link and choose Copy file to paste the file itself into another app.",
      },
      {
        id: "claude-0644",
        title: "Change direction while Claude works",
        description:
          "Use Steer to give Claude new instructions while a command or another agent is running. Claude can move that work into the background and read your message sooner. Background agents can also ask for approval after Claude has replied.",
      },
      {
        id: "conversations-0644",
        title: "Pick up long conversations faster",
        description:
          "Long chats open faster and take less time to stop or hand off to another agent. When you move a conversation to another folder, the agent resumes work there.",
      },
    ],
    alsoIncluded:
      "Better Hebrew text selection in PDFs, right-to-left paragraphs in Word previews, more accurate text extraction from attachments, voice model search by language and more reliable connections on Mac when Wi-Fi interrupts server lookups.",
  },
  {
    version: "0.6.43",
    publishedAt: "2026-12-20",
    format: "paragraphs",
    headline: "Work directly in Google Docs and Sheets",
    highlights: [
      {
        id: "google-docs-sheets-0643",
        title: "Edit Google Docs and Sheets with your agent",
        description:
          "Ask your agent to revise a document, suggest changes, respond to comments or update a spreadsheet. Scient can read formulas, work across sheets and update individual cells while preserving formatting.\n\nIt works through your signed-in Scient browser, including university accounts, without requiring a separate Google integration.",
      },
      {
        id: "whatsapp-0643",
        title: "A much more capable WhatsApp assistant",
        description:
          "Send several files together, forward messages, share videos or ask Scient to catch up on a group discussion. When you tag Scient, it can now understand the conversation leading up to your request.\n\nYour agent can also create polls, check votes, react to messages, send voice notes and manage your chats.",
      },
      {
        id: "browser-0643",
        title: "Keep working while your agent browses",
        description:
          "Your agent can work in background tabs while you do something else. If you step in to help, it waits and continues automatically when you’re done.\n\nScient also reuses your existing sign-ins more reliably, including for scheduled tasks. You can even finish a sign-in from another device.",
      },
      {
        id: "large-files-0643",
        title: "Send larger files between computers",
        description:
          "Attach datasets, videos and other files up to 2 GB each over Scient Connect. If part of an upload fails, Scient retries that part without starting over.",
      },
      {
        id: "papers-0643",
        title: "Pick up where you left off",
        description:
          "Switch between a PDF, your Library and other tabs without waiting for your paper to reload. When downloading several papers, Scient can continue with the others while one waits for you to sign in.",
      },
      {
        id: "conversations-0643",
        title: "Faster, more reliable conversations",
        description:
          "Long conversations open more efficiently and use less memory. Follow-up messages avoid unnecessary loading, and a slow conversation no longer holds up others.\n\nYour unsent drafts also survive more interruptions, including moving a conversation between computers.",
      },
      {
        id: "models-0643",
        title: "A simpler model picker",
        description:
          "Scient now shows a shorter selection of models tailored to your subscription. You can still choose which additional models appear.",
      },
    ],
    alsoIncluded:
      "Better Hebrew and right-to-left support, improved equation recognition in document attachments, more reliable dictation and transcription, smaller Mac updates, easier university sign-in, and fixes to the LaTeX editor, keyboard navigation and message sending.",
  },
  {
    version: "0.6.42",
    publishedAt: "2026-12-17",
    format: "paragraphs",
    headline: "A Better LaTeX Editor",
    highlights: [
      {
        id: "latex-visual-0642",
        title: "Edit more of your LaTeX paper in Visual",
        description:
          "Edit author names and affiliations, tables, equations and nested lists directly on the page. If your paper spans several files, Scient saves each edit in the file it belongs to.\n\nYou can also work on Beamer slides and exam questions in Visual. In a narrow window, the text wraps to stay readable without changing the layout of your PDF.",
      },
      {
        id: "windows-0642",
        title: "Work across multiple windows",
        description:
          "Drag a tab out to open it in a new window, or move it between existing windows. Read a paper on one screen while writing on another.\n\nEach window remembers its own layout. Browser tabs keep their live content as you move them, and you can reopen accidentally closed tabs with ⌘⇧T or Ctrl+Shift+T.",
      },
      {
        id: "browser-quotes-0642",
        title: "Ask about anything you’re reading",
        description:
          "Select text on a website or in an HTML document and choose Ask in chat or Ask in side chat. Scient keeps the original passage, page title and source with your message.\n\nYou can also draw on a page, annotate individual elements and attach a screenshot to your question.",
      },
      {
        id: "pdf-search-0642",
        title: "Better PDF search and document previews",
        description:
          "Find scientific terms even when they break across lines. Search for p-value or pvalue and find both when the hyphen falls at the end of a line.\n\nImproved Japanese and Chinese search, more accurate document zooming, and better previews of scientific files, Word documents, presentations and ebooks.",
      },
      {
        id: "notebook-output-0642",
        title: "Your agent understands notebook results better",
        description:
          "Agents can now read equations, formatted text, tables and error messages from your notebooks and Compute sessions more accurately. Scient also prevents results from an earlier run from being mistaken for new ones.",
      },
      {
        id: "move-conversation-0642",
        title: "Continue a conversation on another computer",
        description:
          "Choose Move conversation only to continue working on another connected computer while leaving your files and unfinished changes exactly where they are.",
      },
      {
        id: "university-sign-in-0642",
        title: "Easier university sign-in",
        description:
          "Manage your university credentials, share a password across selected academic websites and access your saved verification codes from one place. Hebrew University users also get guided authenticator setup.\n\nOpen Accounts & secrets directly from the sidebar. When you connect a website or university account, you can finish signing in without leaving your conversation or replacing the document you’re reading.",
      },
      {
        id: "conversations-0642",
        title: "Faster and smoother conversations",
        description:
          "Scient starts faster and does less work while you type or receive a reply. Side chats retain their context more reliably when you switch models or turn them into independent conversations.\n\nChanging unrelated settings no longer interrupts an agent while it’s working.",
      },
      {
        id: "grok-build-0642",
        title: "Cursor is now Grok Build",
        description:
          "The legacy Grok CLI provider has been retired. Your previous conversations remain available and can be continued with another model.",
      },
    ],
    alsoIncluded:
      "Simpler onboarding, guided system permissions, easier panel resizing, improved Hebrew support, more reliable dictation and scheduled tasks, safer recovery of unsaved edits, improved storage efficiency, and the ability to hide the terminal without ending its session.",
  },
  {
    version: "0.6.41",
    publishedAt: "2026-12-15",
    format: "paragraphs",
    headline: "Turn your papers into a podcast 🎙️",
    highlights: [
      {
        id: "podcasts-0641",
        title: "Listen to your research",
        description:
          "Select papers in your Library, choose files from your project or paste some text. Scient can turn them into a podcast with one or two speakers. Choose the language, voices and length, review the script before recording, or generate everything in one click.\n\nFind your episodes, transcripts and original sources in Collections → Podcasts.",
      },
      {
        id: "sublibraries-0641",
        title: "Organize your papers into sublibraries",
        description:
          "Create separate reading lists for different courses, studies or chapters within the same project. A paper can belong to several libraries without duplicating its PDF. Each library keeps its own citation keys, notes and reviews.",
      },
      {
        id: "chrome-profiles-0641",
        title: "Use your existing Chrome profiles",
        description:
          "Connect a Chrome profile and let Scient work with websites you're already signed into. Ask it to download a paper through your university account or continue working in a tab you already have open.\n\nChoose which profiles and projects your agents can access in Settings → Accounts & secrets → Browser profiles.",
      },
      {
        id: "whatsapp-memory-0641",
        title: "Give your WhatsApp assistant a memory",
        description:
          "Your dedicated WhatsApp assistant can remember preferences, corrections and follow-ups across conversations. Choose how quickly it responds, enable a daily review, or use /remember, /memory and /forget to manage what it remembers.",
      },
      {
        id: "project-inbox-0641",
        title: "Start a project in seconds",
        description:
          "Give your project a name, choose an existing folder or import a ZIP. New Study and Research templates help you get organized from the start.\n\nEvery new project also comes with an Inbox. Drop files there and choose Organize with agent when you're ready to sort them.",
      },
      {
        id: "project-accounts-0641",
        title: "Use different accounts for different projects",
        description:
          "Connect multiple accounts for the same service and choose which one each project uses. Keep your university, work and personal accounts separate.",
      },
      {
        id: "automatic-updates-0641",
        title: "Updates that work around you",
        description:
          "Scient downloads updates in the background and can install them when you quit or after 30 minutes of inactivity. It waits while your agents are working. You can change this in Settings → About.\n\nYou can also opt into automatic updates for your AI providers.",
      },
    ],
    alsoIncluded:
      "Faster long conversations, more efficient storage, cleaner Markdown documents, searchable archived threads, customizable thread groups, improved dictation and read-aloud, more reliable scheduled tasks, and better handling of conversation forks and saved drafts.",
  },
  {
    version: "0.6.40",
    publishedAt: "2026-12-13",
    format: "paragraphs",
    headline: "Talk to Scient on WhatsApp!",
    highlights: [
      {
        id: "whatsapp-talk-0639",
        title: "Talk to Scient from your phone",
        description:
          "Send a message, a voice note or a file on WhatsApp. Continue an existing conversation, start a new task or check on work in progress. You can even reply to a document in a group chat with @scient Summarize this for me and get the answer right there.\n\nGet started in Settings → Extensions → WhatsApp → Talk to Scient.",
      },
      {
        id: "expiring-resets-0639",
        title: "Automatically use your banked resets",
        description:
          "Scient automatically uses your banked resets in the last two minutes before they expire, even while your computer is locked. It's on by default and works with Codex and supported Claude Code accounts. Your computer needs to be awake and online. Claude resets aren't available on macOS yet.",
      },
      {
        id: "quote-data-0639",
        title: "Ask questions about your data",
        description:
          "Select cells in a spreadsheet or rows in a data table and choose Ask in chat. Scient remembers exactly what you selected, including your filters and sorting. Click the quote to return to the same data.\n\nYou can also quote passages from Word documents and PowerPoint slides you've already sent in chat.",
      },
      {
        id: "papers-library-0639",
        title: "Keep your papers in your Library",
        description:
          "When you ask Scient to download a paper, it now adds the paper to your Library and attaches the PDF automatically. If a publisher asks you to verify your access, complete the check once and waiting downloads can continue.",
      },
      {
        id: "thread-windows-0639",
        title: "Work across multiple windows",
        description:
          "Pop a thread out onto a second screen and keep its files, terminal and side panel with it. Review changes or run commands without switching back to the main window.\n\nEnable Thread pop-out windows in Settings → Labs.",
      },
      {
        id: "document-formatting-0639",
        title: "More control over your documents",
        description:
          "Underline text, add superscripts and subscripts, use small caps or clear formatting in Markdown and LaTeX. Try different fonts and sizes without reopening the menu after every change.",
      },
      {
        id: "scheduled-gates-0639",
        title: "Run scheduled tasks only when needed",
        description:
          "Have Scient check whether there's new data before starting an analysis, for example. If nothing has changed, it can skip the run without using any tokens.",
      },
      {
        id: "accounts-extensions-0639",
        title: "Find your accounts and extensions faster",
        description:
          "Search saved accounts, API keys and secrets in one place. Save named secrets for your agents to use in scripts, and choose when they need your permission. Browsing extensions is faster, and returning to the list keeps your search and filters.",
      },
    ],
    alsoIncluded:
      "Faster opening of long conversations, more reliable stopping and resuming of tasks, improved Hebrew and right-to-left text, a dedicated Subagents tab, better handling of daylight-saving changes in scheduled tasks, and the ability to edit text files outside your project.",
  },
  {
    version: "0.6.39",
    publishedAt: "2026-12-13",
    format: "paragraphs",
    headline: "Talk to Scient on WhatsApp!",
    highlights: [
      {
        id: "whatsapp-talk-0639",
        title: "Talk to Scient from your phone",
        description:
          "Send a message, a voice note or a file on WhatsApp. Continue an existing conversation, start a new task or check on work in progress. You can even reply to a document in a group chat with @scient Summarize this for me and get the answer right there.\n\nGet started in Settings → Extensions → WhatsApp → Talk to Scient.",
      },
      {
        id: "expiring-resets-0639",
        title: "Automatically use your banked resets",
        description:
          "Scient automatically uses your banked resets in the last two minutes before they expire, even while your computer is locked. It's on by default and works with Codex and supported Claude Code accounts. Your computer needs to be awake and online. Claude resets aren't available on macOS yet.",
      },
      {
        id: "quote-data-0639",
        title: "Ask questions about your data",
        description:
          "Select cells in a spreadsheet or rows in a data table and choose Ask in chat. Scient remembers exactly what you selected, including your filters and sorting. Click the quote to return to the same data.\n\nYou can also quote passages from Word documents and PowerPoint slides you've already sent in chat.",
      },
      {
        id: "papers-library-0639",
        title: "Keep your papers in your Library",
        description:
          "When you ask Scient to download a paper, it now adds the paper to your Library and attaches the PDF automatically. If a publisher asks you to verify your access, complete the check once and waiting downloads can continue.",
      },
      {
        id: "thread-windows-0639",
        title: "Work across multiple windows",
        description:
          "Pop a thread out onto a second screen and keep its files, terminal and side panel with it. Review changes or run commands without switching back to the main window.\n\nEnable Thread pop-out windows in Settings → Labs.",
      },
      {
        id: "document-formatting-0639",
        title: "More control over your documents",
        description:
          "Underline text, add superscripts and subscripts, use small caps or clear formatting in Markdown and LaTeX. Try different fonts and sizes without reopening the menu after every change.",
      },
      {
        id: "scheduled-gates-0639",
        title: "Run scheduled tasks only when needed",
        description:
          "Have Scient check whether there's new data before starting an analysis, for example. If nothing has changed, it can skip the run without using any tokens.",
      },
      {
        id: "accounts-extensions-0639",
        title: "Find your accounts and extensions faster",
        description:
          "Search saved accounts, API keys and secrets in one place. Save named secrets for your agents to use in scripts, and choose when they need your permission. Browsing extensions is faster, and returning to the list keeps your search and filters.",
      },
    ],
    alsoIncluded:
      "Faster opening of long conversations, more reliable stopping and resuming of tasks, improved Hebrew and right-to-left text, a dedicated Subagents tab, better handling of daylight-saving changes in scheduled tasks, and the ability to edit text files outside your project.",
  },
  {
    version: "0.6.38",
    publishedAt: "2026-12-10",
    format: "paragraphs",
    headline: "Scient in Hebrew.",
    highlights: [
      {
        id: "hebrew-0638",
        title: "Use Scient in Hebrew",
        description:
          "Choose Hebrew in Settings → General → Language, or from Getting started. The whole interface switches to right to left: the sidebar moves to the right, the side panel to the left, and text aligns to the right. LaTeX and Compute stay in English, and the mobile app isn't in Hebrew yet.",
      },
    ],
    alsoIncluded:
      "Sign-in codes read from connected mailboxes, WhatsApp and your Android phone; university sign-in from the Library; fixing refused keys and connectors from Needs you; fixes for Antigravity sign-out and Windows updates.",
  },
  {
    version: "0.6.37",
    publishedAt: "2026-12-09",
    format: "paragraphs",
    headline: "Scient in Hebrew.",
    highlights: [
      {
        id: "hebrew-0637",
        title: "Use Scient in Hebrew",
        description:
          "Choose Hebrew in Settings → General → Language, or from Getting started. The whole interface switches to right to left: the sidebar moves to the right, the side panel to the left, and text aligns to the right. LaTeX and Compute stay in English, and the mobile app isn't in Hebrew yet.",
      },
    ],
    alsoIncluded:
      "Sign-in codes read from connected mailboxes, WhatsApp and your Android phone; university sign-in from the Library; fixing refused keys and connectors from Needs you; fixes for Antigravity sign-out and Windows updates.",
  },
  {
    version: "0.6.36",
    publishedAt: "2026-12-08",
    format: "paragraphs",
    headline: "Take your work between computers. Connect more of your tools.",
    highlights: [
      {
        id: "continue-on-another-machine-0636",
        title: "Continue on another computer",
        description:
          "Choose Continue on another machine to move an idle thread to a linked computer. Git threads can bring unpushed commits and working changes; ignored files and other repositories stay behind. Threads outside Git bring only the conversation. Both computers need compatible Scient versions and Linked environments enabled in Settings → Labs; this feature remains in beta.",
      },
      {
        id: "copy-project-0636",
        title: "Copy a project without Git hosting",
        description:
          "From a new thread, use Run on → Add to another machine → Copy to to copy a project without a Git remote. Hidden files, binary files and empty folders come along, while Git history stays behind. Both computers need folder-copy support; keep the dialog open until it finishes. This is a one-time copy, so later edits do not sync.",
      },
      {
        id: "connectors-0636",
        title: "Connect more of your tools",
        description:
          "Add connectors on your computer, local network or tailnet. Your settings MCP servers now appear under Yours in Extensions → Installed, and also work with Scient Agent, Pi and Muse. Removed connectors can be restored for 30 days from Recently removed.",
      },
      {
        id: "agents-across-projects-0636",
        title: "Let agents help across your projects",
        description:
          "Ask an agent to find and message threads, manage scheduled tasks, or work with issues and pull requests across your projects. Agents can also organize sidebar sections and file threads into them. Your chat’s permission mode still applies; creating or deleting sections requires full access.",
      },
      {
        id: "read-aloud-0636",
        title: "Listen to replies",
        description:
          "Turn on Read aloud in Settings → Voice & Transcription, then use it on a finished reply. Choose system voices, a downloaded voice model on an environment, or a cloud service; cloud voices send the text to that service and need a key. Pause, resume or change the speed as you listen. Read aloud starts off.",
      },
      {
        id: "background-service-0636",
        title: "Keep a computer reachable without the app",
        description:
          "The optional background service keeps Scient available to your other devices with no app or terminal open. Set it up with scient up on macOS, Windows or Linux; Node.js and npm or pnpm must already be installed. The service and desktop app cannot use the same Scient data folder at the same time.",
      },
      {
        id: "long-threads-0636",
        title: "Move through long threads faster",
        description:
          "Long conversations open sooner and load older turns as you scroll. Find in thread opens older matches directly. File previews also gain keyboard scrolling with Space and Shift+Space, and Cmd/Ctrl+F searches rendered Markdown previews.",
      },
      {
        id: "reading-writing-0636",
        title: "Read and write with fewer interruptions",
        description:
          "Saved project videos play in the file panel again, with clearer reasons when a file cannot open. Short inline equations stay within their sentence, numbered list markers fit, and Hebrew paragraphs keep their direction when nearby text changes. Switch between writing-bar menus with one click.",
      },
      {
        id: "ready-ai-0636",
        title: "Start with an AI that’s ready",
        description:
          "New chats prefer a provider that can answer. If a message needs a model or sign-in, Scient keeps your draft and offers Connect models, Sign in or Choose your AI. You can also install and sign in to Claude Code, Codex and Antigravity from the Welcome page.",
      },
    ],
    alsoIncluded:
      "A refreshed Workflows page, controls to hide sidebar navigation entries, more reliable Claude conversation forks, university sign-in fixes, notebooks that open without Git, more reliable LaTeX package installation, and Linux AppImage entries in the application menu.",
  },
  {
    version: "0.6.35",
    publishedAt: "2026-11-29",
    format: "paragraphs",
    headline: "Fewer sign-ins. Better tools for reading and recording.",
    highlights: [
      {
        id: "accounts-0635",
        title: "Keep accounts ready for your agents",
        description:
          "Accounts & secrets brings website sign-ins, passwords, API keys and browser profiles together. Scient can sign back in with saved passwords and two-factor codes, asking you when a step needs you. New accounts start allowed for agents; choose Ask me, turn access off, or limit them to selected projects.",
      },
      {
        id: "background-0635",
        title: "Keep working after you close the window",
        description:
          "Keep Scient running in the background lets agents, scheduled tasks and sign-ins continue after you close the last window. It starts on for macOS and off for Windows and Linux. Change it in Settings → General; quitting Scient completely still stops its work.",
      },
      {
        id: "recording-0635",
        title: "Record lectures, meetings and interviews",
        description:
          "Follow live captions, mark important moments, and turn a recording into a transcript and notes suited to the session. With voice chat configured, use Talk to ask a question aloud; recording pauses until you finish the conversation.",
      },
      {
        id: "sessions-0635",
        title: "Bring recordings and research together",
        description:
          "The new Sessions page brings transcripts, notes and supporting material together. Combine recordings from one project into a single timeline, link slides or Library papers, and send selected material to chat. Timestamp links keep pointing to the saved transcript even after you reorder or split a session.",
      },
      {
        id: "scanned-pdfs-0635",
        title: "Read and annotate scanned PDFs",
        description:
          "Scient recognizes English and Hebrew text on scanned pages locally, so you can search, select, copy and quote it in chat. Mark an area to add a note to a figure, table or part of a page. Recognition can make mistakes; check important text and numbers against the scan.",
      },
      {
        id: "paper-downloads-0635",
        title: "Fetch papers with fewer interruptions",
        description:
          "Connect your university from the Library and use Get PDF or Get missing PDFs. Papers that need the same sign-in wait together, then continue when access is restored. The queue also resumes after a restart.",
      },
      {
        id: "whatsapp-0635",
        title: "Use WhatsApp with your agent",
        description:
          "Link WhatsApp in Extensions to let agents find chats, read and search messages, and send a text when you ask. This is an unofficial connection, and WhatsApp may restrict accounts linked this way; Scient explains the risks before linking.",
      },
      {
        id: "image-folder-context-0635",
        title: "Show your agent exactly what you mean",
        description:
          "Draw on image attachments before sending them. In the desktop app, attach a folder when your agent runs on the same computer; it reads the folder in place without uploading it.",
      },
      {
        id: "windows-download-0635",
        title: "A lighter Windows download",
        description:
          "The Windows installer is smaller and includes improvements to first launch after installation or an update. This release runs directly on Windows; the bundled WSL backend is no longer included.",
      },
    ],
    alsoIncluded:
      "Polish interface translation, restored Antigravity limits, provider usage access on by default with an off switch, browser-tab previews, restored spreadsheet scroll positions, Library and Zotero fixes, and warnings when low memory, disk space or machine load may slow your agents.",
  },
  {
    version: "0.6.34",
    publishedAt: "2026-11-25",
    format: "paragraphs",
    headline: "Recordings, more powerful notebooks, and easier ways to work with your research",
    highlights: [
      {
        id: "recordings-0634",
        title: "Record and transcribe audio and video",
        description:
          "Open Recordings from the sidebar or a project. Record with your microphone, add audio or video files, or import an existing transcript. Choose a local model, ChatGPT, or a cloud service. You can pause and resume long jobs, queue several files, and search across transcripts. Transcription requires FFmpeg on the computer running the Scient server.",
      },
      {
        id: "transcript-notes-0634",
        title: "Turn recordings into useful notes",
        description:
          "Read the transcript as the recording plays and replay uncertain words to check them. Add names and technical terms to Words to help with transcription. Export the transcript, ask Scient questions about the recording, or save a summary, study notes, or action items in your project.\n\nWords and aliases from older versions carry over. Use the updated Words editor to edit or delete them. Deleting a Word in an older version only clears that older version’s view.",
      },
      {
        id: "notebook-runs-0634",
        title: "Run notebooks with different settings",
        description:
          "Choose parameters and input files, then run a notebook with different values. Open Reader view to explore saved results, tables and figures alongside the code that produced them. When a run stops at an error, jump to the failed cell or run the earlier cells again to restore its setup.",
      },
      {
        id: "compare-results-0634",
        title: "Compare and share your results",
        description:
          "Compare saved runs to see changes in code, parameters, inputs, tables and figures. Link a result to a Markdown or LaTeX paper, or export the code, results, environment details and selected data so someone else can rerun the analysis.",
      },
      {
        id: "data-views-0634",
        title: "Explore and save data views",
        description:
          "Inspect columns and missing values in your data. Filter and sort a table, save it as a reusable SQL view, and export the matching rows as CSV or Parquet.",
      },
      {
        id: "python-packages-0634",
        title: "Add missing Python packages",
        description:
          "When your code needs a package Scient recognizes, choose Add beside the error. Scient adds it separately from your existing environment, and your current session keeps its variables.",
      },
      {
        id: "library-0634",
        title: "Do more with your Library",
        description:
          "Select papers in My Library and add them directly to a project. Large libraries reopen faster, and Zotero sync and retraction checks are more reliable. Agents connected from outside Scient can also use your Library with the permissions you choose.",
      },
      {
        id: "editor-fonts-0634",
        title: "Choose fonts and sizes in your documents",
        description:
          "In the Markdown and LaTeX Visual editors, choose a font and size for selected text. You can also set the document’s main font and base size in Document settings.",
      },
      {
        id: "agent-sign-in-0634",
        title: "Sign in to services when your agent needs them",
        description:
          "When an agent needs an MCP server that requires sign-in, a button appears in the conversation. New threads keep your default model unless its usage limit is confirmed to be reached. Scient also supports newer compatible versions of Scient Agent.",
      },
    ],
    alsoIncluded:
      "Pinch to zoom browser tabs on Mac, or use Ctrl+scroll on Windows and Linux. Find past release notes in Settings → About → Release history. OpenAthens checks recognize active university sign-ins more reliably. Extensions can offer an Antigravity update when one is needed.",
  },
  {
    version: "0.6.33",
    publishedAt: "2026-11-22",
    format: "paragraphs",
    headline: "A new sidebar rail, multi-repository projects, journal covers and Antigravity.",
    highlights: [
      {
        id: "icon-rail-0633",
        title: "Open common pages from the new icon rail",
        description:
          "The sidebar’s new icon rail opens Home, Library, Scheduled tasks, Extensions and Code review. Settings, Usage and Scient Connect sit at the bottom. Library opens My Library over the whole window, no project needed. New threads pick their project in a chip above the message box. Turn the rail off in Settings → Labs → Sidebar icon rail.",
      },
      {
        id: "multi-repo-0633",
        title: "Work across several repositories in one project",
        description:
          "A folder of repositories, or a repository with others it depends on, is now one project. Manage them in Settings → Projects → Repositories. Each turn groups changes by repository, and the Diff pane lets you switch between them. Commit, push or open a pull request in each from thread details. New worktree checks out the repositories you select. In a plain folder, files outside the repositories are shared by worktree threads.",
      },
      {
        id: "library-covers-0633",
        title: "See publishers and journal covers in your Library",
        description:
          "Library rows and cards show publisher and journal icons when Scient can identify them. Cards show the current journal cover when available, including covers from some Elsevier, Wiley and Springer Nature journals, Science, PNAS and NEJM Evidence. Covers are saved for offline use.",
      },
      {
        id: "side-threads-0633",
        title: "Keep subagents and side chats beside your thread",
        description:
          "Click a subagent or side chat to open it in the right panel. ⌘-click, or Ctrl-click on Windows and Linux, opens it in the main view. Swap these in Settings → Chat → Open subagents and side chats in. After sending a message in a side chat, choose Add to chat or type @ and part of its title in your thread’s composer, even while the thread is busy.",
      },
      {
        id: "remote-0633",
        title: "Forward ports and see your machines on a map",
        description:
          "In the desktop app, use a thread’s Servers list or Forwarded ports in the command palette to reach a connected computer’s port at localhost. Turn off Settings → Sharing & access → Preview tunnel on that computer to disable forwarding and stream its browser tabs. On a wide window, Settings → Environments offers Map and List views. With Linked environments on in Labs, link several machines at once and read their threads.",
      },
      {
        id: "agents-0633",
        title: "Sign in to MCP servers and spot custom endpoints",
        description:
          "When an MCP server you added to Claude or Codex needs access, choose Sign in in the thread and follow the prompts. If ANTHROPIC_BASE_URL sends Claude elsewhere, Settings → Providers shows the server and how it was configured. Request errors can name it too. Antigravity follows your global AGENTS.md and GEMINI.md; use its own provider, not Scient Agent.",
      },
      {
        id: "antigravity-0633",
        title: "Add Antigravity plugins and sign in from chat",
        description:
          "Extensions now has an Antigravity Marketplace with Google’s official and partner plugins, Add and Remove. Partner plugins show a third-party notice before Add. Supported plugins offer sign-in from chat. Choose Update Antigravity to move an existing managed install to Google’s agy CLI. You’ll need to sign in to Google again once after the switch. Each instance keeps its own sign-in. Antigravity usage also recognizes more Gemini model variants.",
      },
      {
        id: "reading-0633",
        title: "Clearer chat text and quicker everyday actions",
        description:
          "The default themes use new text colors. Chat follows your Interface font size, with tighter line spacing in agent replies. Copy tables as Markdown, CSV or HTML, and use Copy contents in a text file’s preview. Edit from here skips its dialog when the thread uses only the project folder and Scient confirms later turns changed no files. Duplicate browser tabs with their pages, and search actions in Settings → Shortcuts.",
      },
    ],
    alsoIncluded:
      "Empty old thread databases no longer trigger a restoration warning. The composer shows the provider’s icon when a model name won’t fit. Browser sign-in suggests reloading a blank page; on macOS and Windows, Cancel stays after Done. With the icon rail on, a ready update shows Update at the top of the sidebar. Issues can hide projects and show several Linear teams.",
  },
  {
    version: "0.6.32",
    publishedAt: "2026-11-21",
    format: "paragraphs",
    headline: "A new sidebar rail, projects with several repositories, and journal covers.",
    highlights: [
      {
        id: "icon-rail-0632",
        title: "Open common pages from the new icon rail",
        description:
          "The sidebar’s new icon rail opens Home, Library, Scheduled tasks, Extensions and Code review, with Settings, Usage and Scient Connect at the bottom. When both are available, Code review switches between Pull requests and Issues. Library opens My Library over the whole window, no project needed. A new thread asks “What should we work on?” and picks its project in a chip above the message box. Turn the rail off in Settings → Labs → Sidebar icon rail.",
      },
      {
        id: "multi-repo-0632",
        title: "Work across several repositories in one project",
        description:
          "A plain folder of repositories, or a repository with others it depends on, is now one project. Settings → Projects → Repositories lists them and adds outside folders. Each turn’s changes are grouped by repository, the Diff pane has a repository picker, and thread details commits, pushes or opens a pull request in each. New worktree checks out each repository you select, and Revert repositories too restores them. In a plain folder, files outside the repositories are shared by worktree threads.",
      },
      {
        id: "library-covers-0632",
        title: "See publishers and journal covers in your Library",
        description:
          "Library rows and cards show a publisher icon when the DOI, publisher or link identifies one, or an icon for the type of source. Journals with their own icon, such as The Lancet, Cell and Nature, show it instead. Cards show the current cover when Scient can find it, including covers for some Elsevier, Wiley and Springer Nature journals, as well as Science, PNAS and NEJM Evidence. Covers are saved for offline use.",
      },
      {
        id: "side-threads-0632",
        title: "Keep subagents and side chats beside your thread",
        description:
          "Click a subagent or side chat to open it as a tab in the right panel, keeping your thread in view. ⌘-click, or Ctrl-click on Windows and Linux, opens it in the main view instead; Settings → Chat → Open subagents and side chats in swaps the two. After sending a message in a side chat, choose Add to chat or type @ and part of its title in the thread’s composer, even while the thread is busy.",
      },
      {
        id: "remote-0632",
        title: "Forward ports and see your machines on a map",
        description:
          "In the desktop app, use a thread’s Servers list or Forwarded ports in the command palette to forward a port from a connected computer, so any app on yours reaches it at localhost. Turn off Settings → Sharing & access → Preview tunnel on a computer to disable port forwarding and stream browser tabs from it. On a wide window, switch between Map and List in Settings → Environments. With Linked environments on in Labs, link several machines at once and read a linked machine’s threads.",
      },
      {
        id: "agents-0632",
        title: "Sign in to MCP servers and spot custom endpoints",
        description:
          "When an MCP server you added to Claude or Codex needs a sign-in, the thread shows Sign in; approve access, paste the address you land on and choose Finish sign-in. If ANTHROPIC_BASE_URL sends Claude elsewhere, Settings → Providers shows that server and how it was configured, and request errors can name it. Each Antigravity instance keeps its own Google sign-in and follows your global AGENTS.md and GEMINI.md. For Antigravity, use the separate Antigravity provider, not Scient Agent.",
      },
      {
        id: "reading-0632",
        title: "Clearer chat text and quicker everyday actions",
        description:
          "The default themes use new text colors, chat follows your Interface font size, and agent replies have tighter line spacing. Copy chat tables as Markdown, CSV or HTML, and copy a text file from its preview with Copy contents. Edit from here rewinds chat without a dialog when the thread uses only the project folder and Scient can confirm later turns changed no files. Duplicate a browser tab with its page, and search actions when adding a shortcut in Settings → Shortcuts.",
      },
    ],
    alsoIncluded:
      "An empty old thread database no longer triggers a restoration warning. When the model name won’t fit, the composer shows the provider’s icon. Scient’s browser sign-in dialog tells you to reload a blank page; on macOS and Windows, Cancel stays after Done. With the icon rail on, a ready update shows Update at the top of the sidebar. Issues can hide projects and show several Linear teams.",
  },
  {
    version: "0.6.31",
    publishedAt: "2026-11-19",
    format: "paragraphs",
    headline: "Linked results for your papers, issues, and ten languages.",
    highlights: [
      {
        id: "linked-results-markdown-0631",
        title: "Link numbers, tables and figures to your runs",
        description:
          "Run a saved script fresh so it writes values, CSV tables or figures to SCIENT_RESULTS_DIR, then use Insert ▸ Result to tie them to a Markdown paper. When the script or observed project files read by a Python run change, affected results are marked with the cause. Re-run to capture a new revision, then apply Update to refresh that script’s results in the document in one undoable edit, or ask an agent to check them. Outputs stay plain Markdown; run records stay on the Compute machine.",
      },
      {
        id: "linked-results-latex-0631",
        title: "Keep LaTeX papers in sync with your analysis",
        description:
          "Insert ▸ Result writes ordinary LaTeX macros, booktabs tables and figure files beside your paper, so it compiles anywhere, including Overleaf, with those generated files and required packages. A status badge beside the build bar flags out-of-date or newer results and when the PDF needs rebuilding, showing what an update will change with Re-run, Update files and Undo update. Macros used in included chapters are checked before updating.",
      },
      {
        id: "issues-0631",
        title: "Track and link issues beside your conversations",
        description:
          "Open the new Issues page for GitHub, GitLab, Azure DevOps, Forgejo and Linear projects. Filter, sort and save reusable views, read and comment on issues, edit labels and assignees, and hover issue links in chat for previews. Choose Link to this thread from an issue to see it beside pull requests in Linked items so both you and your agents keep it in context.",
      },
      {
        id: "languages-0631",
        title: "Use Scient in ten languages",
        description:
          "Choose English, Chinese, French, German, Japanese, Korean, Portuguese (Brazil), Russian, Spanish or Swedish in Settings → General → Display → Language, or follow your system default. Desktop menus, dialogs and Scient’s own panels, such as Library, Compute, documents, Overleaf and Accounts, follow the same choice.",
      },
      {
        id: "updates-0631",
        title: "Keep working while updates prepare",
        description:
          "Choosing Restart now saves open workspaces and shows progress right beside the update control, with Retry for recoverable failures. On macOS, Scient prepares and verifies the downloaded update while you keep working, then runs a final save so edits made in the meantime are kept. Unreadable update feeds no longer stall on checking.",
      },
      {
        id: "agents-chat-0631",
        title: "Edit earlier messages and keep context together",
        description:
          "Edit from here now rewinds Cursor sessions and restarts Antigravity with your kept conversation, and ACP agents keep the earlier conversation when you revert. Side chats started with /side keep your attachments and context, pressing Enter while an image compresses sends once it is ready, and failed sends or steers explain why.",
      },
      {
        id: "previews-0631",
        title: "Inspect remote localhost pages locally",
        description:
          "When connected to another computer in the desktop app, localhost preview tabs you open render locally through a tunnel, so the element picker, screenshots and annotations work just as they do locally. Preview pages ask before reading your location, edited HTML files open fresh from Files, and open HTML previews refresh without flashing white.",
      },
      {
        id: "windows-signin-0631",
        title: "More reliable Windows installs and Claude sign-in",
        description:
          "On Windows, the installer now protects eligible custom per-user folders so saving works reliably there, plain file reads no longer fail when the native helper is unavailable, and you can drag file pills into Explorer. A new Claude sign-in can finish after its next account check and verification even if its login process stays open.",
      },
    ],
    alsoIncluded:
      "The Fork this chat card returns with an editable title and worktree switch, also from /fork-worktree. New direct pairings can renew with use. Choose an fx backend per thread, use Full access on fx 0.0.14+, and update supported fx installs in Settings. Save Pull request views, unassign default shortcuts, set a terminal shell, usage retention or sparse worktrees, plus faster Find in thread.",
  },
  {
    version: "0.6.30",
    publishedAt: "2026-11-17",
    format: "paragraphs",
    headline: "An agentic library for your research.",
    highlights: [
      {
        id: "personal-library-0630",
        title: "Keep your papers across projects",
        description:
          "Sources becomes Library: one collection for all your projects on this computer. Organize papers with collections, tags, reading status and stars, find possible duplicates, and undo bulk changes. Each project keeps its own references and notes. Libraries on different computers are separate for now.",
      },
      {
        id: "library-import-export-0630",
        title: "Bring your references with you",
        description:
          "Import Zotero libraries, groups and collections, PDFs, or reference files. Add papers by identifier, refresh them from Zotero, or send them back with their PDFs. Back up your Library or save a project package to share its papers, notes and highlights.",
      },
      {
        id: "library-reading-0630",
        title: "Read, highlight and ask about your papers",
        description:
          "Highlight passages, add notes and search your papers’ full text. Ask the Library to help answer a question from your papers, with citations and checked quotations. Quote a passage directly into your document with its source and page.",
      },
      {
        id: "library-citations-0630",
        title: "Cite as you write, and check your references",
        description:
          "Find Library references while writing citations in Markdown or LaTeX, and choose a citation style for your project and Word exports. Check references in your Library or documents, including Word files, for incorrect details, missing entries, retractions and published versions of preprints.",
      },
      {
        id: "systematic-reviews-0630",
        title: "Keep a systematic review organized",
        description:
          "Record searches, screen titles and abstracts, track full-text decisions and resolve disagreements in the Library. Scient builds a PRISMA flow diagram from those records. Agents can help with screening, and their decisions are marked for you to review.",
      },
      {
        id: "feedback-0630",
        title: "Send feedback without leaving Scient",
        description:
          "Use the lightbulb beside Settings, type /feedback, or choose Report after a failed turn. Review what will be sent and optionally attach a screenshot, logs or the conversation. Reports saved offline are sent when the connection returns.",
      },
      {
        id: "scient-agent-0630",
        title: "Improvements to Scient Agent",
        description:
          "Continue works after Stop or a usage limit, and recovered turns no longer keep an earlier failure. Long idle conversations can be compacted before their cache expires, while supported agents load optional tools when needed to leave more room for your work. Usage now includes background requests such as titles and prompt suggestions.",
      },
      {
        id: "windows-browser-import-0630",
        title: "Bring Windows browser sign-ins into Scient",
        description:
          "Import Chrome and Edge profiles on Windows through the browser’s own approval flow, without closing it. Saved passwords remain in the browser. Google sign-ins can work directly in Scient again, with clearer alternatives when Google refuses.",
      },
    ],
    alsoIncluded:
      "A smoother update flow with background downloads and automatic retries. Fork conversations in one click or into a new worktree. Edit queued messages without losing their place. Faster loading of long conversations, less storage used by forks, and startup and crash fixes. Font sizes reset once to the new defaults; you can adjust them again in Settings.",
  },
  {
    version: "0.6.29",
    publishedAt: "2026-11-15",
    format: "paragraphs",
    headline: "Connect your computers. Talk with your agent.",
    highlights: [
      {
        id: "scient-connect-0629",
        title: "Reach your computers with Scient Connect",
        description:
          "Sign in to Scient on your computer, then reach its projects, files and agents from another device or at app.scientfactory.com, without opening ports or setting up a VPN. Keep Scient running on the computer you want to reach.",
      },
      {
        id: "invite-people-0629",
        title: "Invite people to a conversation",
        description:
          "Choose Share in a conversation to invite people with a link. They follow it live in their browser, even without Scient, and talk with you there. Their messages reach the agent only when someone who can use the agent sends them on. Choose whether each person can chat or also use the agent, for 1, 7 or 30 days, and manage everyone from People. Guest links are in beta.",
      },
      {
        id: "voice-0629",
        title: "Talk with Scient Agent, or dictate with ChatGPT",
        description:
          "The waveform button in the composer starts a spoken conversation with Scient Agent. Say what you want done and hear its replies as it works, even in a new conversation. In Voice settings, choose ChatGPT to dictate without downloading a speech model; those recordings are sent to OpenAI and kept there for 30 days. Both need a ChatGPT sign-in in Scient Agent.",
      },
      {
        id: "account-apps-0629",
        title: "Connect a service once, for every agent",
        description:
          "Connect Gmail, Google Calendar, Google Drive and other services from Settings → Extensions. Each agent uses them through an account you already have: Claude through claude.ai, Codex and Scient Agent through ChatGPT. Each service has one row that shows which of your agents can use it.",
      },
      {
        id: "connector-agents-0629",
        title: "Choose which agents get your tools",
        description:
          "When you add a connector, choose which agents may use it, as well as which projects, and change that later on its page. Installed lists your connectors, apps and plugins once each and shows who can use them. Discover keeps each agent’s store separate, and Most used adds Playwright, Vercel, Cloudflare and Telegram.",
      },
      {
        id: "agent-connectors-0629",
        title: "Ask an agent to make or fix a connector",
        description:
          "Need a tool for a service or website you use? Choose Make a connector in Extensions and describe it. Your agent builds it, tests it and adds it. A connector that stops working offers Fix with an agent. Connectors can use saved sign-ins and keys from Accounts, and you can export your copy or undo the last change.",
      },
      {
        id: "plan-goal-0629",
        title: "Plan first, set a goal, and keep going",
        description:
          "Pick /plan and Scient Agent drafts a plan for you to approve before it changes anything. Give it a goal with /goal and it works across turns; a chip in the composer shows progress, with pause and resume. Usage shows Scient Agent’s limits and reset times. When an account runs out, continue with another signed-in account, and work resumes when the limit resets.",
      },
      {
        id: "agent-rows-images-0629",
        title: "See what Scient Agent does, and make images",
        description:
          "Commands, file changes and web searches appear as clear rows with their output, diffs and sources, and a subagent’s steps show in its own thread. Scient Agent can create and edit pictures with a connected ChatGPT or Google Antigravity account; they appear in the conversation and are saved as files. Edit from here can rewind newly recorded turns.",
      },
      {
        id: "workspace-0629",
        title: "A smoother workspace for larger projects",
        description:
          "Very large folders open without freezing the Files panel. Compute finds saved figures from the files a run writes, without scanning the whole project. Agents recover from tool calls that cannot work instead of repeating them, and failed Antigravity and Droid turns say why. Background process cleanup and storage handling improve reliability in long sessions.",
      },
    ],
    alsoIncluded:
      "Overleaf sync gives clearer results and recovery messages. Updates you start restart Scient at once only when no local work is running. Scient Agent installs and updates in the background, and interrupted downloads resume. Computer control works right after you grant access on macOS. Themes support custom CSS. Browser tools, chat scrolling and model selection receive further fixes.",
  },
  {
    version: "0.6.28",
    publishedAt: "2026-11-10",
    format: "paragraphs",
    headline: "Your skills, your tools, and smoother reading.",
    highlights: [
      {
        id: "personal-skills-0628",
        title: "Keep your skills across agents",
        description:
          "Add a skill from a folder, file, web address or pasted notes, or import skills from your other coding agents. Skills you add or ask an agent to save are available across projects and agents in Scient. Improve them with an agent, export them, or undo the last change from Extensions.",
      },
      {
        id: "local-connectors-0628",
        title: "Bring your own connected tools",
        description:
          "Add local connectors from a bundle, folder or command, or import ones you already use in Claude Desktop, Claude Code, Codex or Cursor. Manage them in Extensions and make them available to your agents. Required keys are kept in Accounts, and missing setup is shown before you get started.",
      },
      {
        id: "office-reader-0628",
        title: "Read Word files and slides like PDFs",
        description:
          "Word and PowerPoint gain page thumbnails, search, zoom and page controls. Select a passage and ask about it in chat, with its page or slide attached. Long Word documents preview more completely, and saving a copy of a filled PDF now keeps the values you entered.",
      },
      {
        id: "document-return-0628",
        title: "Return to the document you left",
        description:
          "Recently opened PDFs, Word files and slide decks stay ready when you switch away and back. Your page, scroll position and zoom stay with them. An unchanged document or data table also stays put while your agent works, instead of reloading after each command.",
      },
      {
        id: "accounts-0628",
        title: "Keep sign-ins and keys together",
        description:
          "Accounts brings API keys into one list showing where each key is kept and what uses it. Keep a key from an agent’s settings in Accounts and update it there later. Removing an agent keeps its saved keys. Browser sign-in and autofill are improved, with a Chrome-window option for sites that refuse embedded sign-in.",
      },
      {
        id: "fresh-context-0628",
        title: "Start fresh without losing the conversation",
        description:
          "Use /clear to give your agent a fresh context while keeping the conversation’s earlier messages visible. Scheduled tasks can also start each run with a fresh context. Provider switching, resuming work and queued follow-ups receive further fixes.",
      },
      {
        id: "streaming-charts-0628",
        title: "See charts as answers arrive",
        description:
          "Charts appear as soon as their chart block is complete, while the agent continues writing. Vega-Lite, Plotly and Mermaid share a more consistent default palette, with clearer chart labels and styling.",
      },
    ],
    alsoIncluded:
      "Typing and scrolling are smoother with documents open, alongside broader speed and reliability improvements. Julia setup is improved, Scient Agent downloads are smaller, and Droid supports rewinding its conversation context. Browser profiles, Google sign-ins and Overleaf recovery receive fixes.",
  },
  {
    version: "0.6.27",
    publishedAt: "2026-11-03",
    format: "paragraphs",
    headline: "Notebooks, side chats, and more room for your work.",
    highlights: [
      {
        id: "compute-0627",
        title: "Run your analysis inside Scient",
        description:
          "Open and edit Jupyter notebooks, run cells, and keep results with the file. Try code in the new Console, then save it as a notebook. Run scripts in more languages using tools already on your computer, inspect figures and tables, and send a failed run to your agent for help.",
      },
      {
        id: "multiple-windows-0627",
        title: "Open your work in separate windows",
        description:
          "Keep two conversations side by side, or give a paper, document or analysis its own window. Choose Open in new window from a conversation or tab, or drag a side-panel tab out. Your windows share the same projects and conversations.",
      },
      {
        id: "side-chats-0627",
        title: "Explore a detail in a side chat",
        description:
          "Ask a follow-up beside your main conversation without adding to it. Select text in an answer, PDF, document or code file and choose Ask in side chat; the quote goes with your question. Bring the discussion back to the main conversation when you’re ready.",
      },
      {
        id: "university-papers-0627",
        title: "Reach papers through your university",
        description:
          "Connect your university from Sources to use its journal subscriptions inside Scient. Open articles through your library, choose Get PDF to attach an available copy to a source, or ask your agent to fetch papers for you.",
      },
      {
        id: "browser-0627",
        title: "A browser that remembers your way around",
        description:
          "New tabs bring search, apps and your own shortcuts together. Find past pages in History and get address suggestions as you type. Each browser profile keeps its own history and shortcuts, sign-ins survive restarts, and saved accounts can fill login forms for you. More sites now open correctly inside Scient.",
      },
      {
        id: "file-management-0627",
        title: "Organize files without leaving Scient",
        description:
          "Create, rename, duplicate, move and trash files and folders from the Files panel. Drag items between folders, or bring files in from Finder or Explorer. Name clashes offer Keep Both or Replace, and Undo lets you reverse the last file change.",
      },
      {
        id: "document-saving-0627",
        title: "Save your documents with fewer interruptions",
        description:
          "Markdown and LaTeX saves retry temporary failures automatically and keep earlier versions in file history. If saving still fails, Scient shows the reason and offers Save a copy. A recovered draft that differs from the file waits for you to choose which one to keep.",
      },
      {
        id: "scient-agent-0627",
        title: "Improvements to Scient Agent",
        description:
          "Scient Agent can ask you questions directly in the composer, with choices and room for your own answer. Supported models offer Fast mode, compaction shows its progress, and usage-limit messages explain why work stopped. Use /stats and /trace to explore usage and the current conversation.",
      },
    ],
    alsoIncluded:
      "PDFs reopen faster, Overleaf sync is quicker, and math rendering and chat scrolling receive fixes. You can keep your computer awake while agents work. Conversation forks, provider switching and resuming imported Claude sessions are more reliable.",
  },
  {
    version: "0.6.26",
    publishedAt: "2026-10-28",
    format: "paragraphs",
    headline: "Overleaf inside Scient. Sign in once, everywhere.",
    highlights: [
      {
        id: "overleaf-0626",
        title: "Work on your Overleaf papers without leaving Scient",
        description:
          "Connect a folder to an Overleaf project, edit as usual, and press Sync to send your changes and receive your collaborators'. If both sides changed the same text, you choose what to keep, or ask your agent to help. Sent something by mistake? Undo brings it back, and earlier versions of every file are kept.",
      },
      {
        id: "accounts-0626",
        title: "Sign in once, and let your agents use it",
        description:
          "Add your website logins, API keys, library access and browser profiles in Settings → Accounts. For each one, you decide whether agents may use it and in which projects. If a site asks for something only you can do (approve on your phone, enter a code), Scient waits with the sign-in open in your conversation. Your passwords stay in Scient's encrypted store, your keychain, 1Password, Bitwarden or Proton Pass, and agents never see them.",
      },
      {
        id: "extensions-0626",
        title: "All your plugins and skills in one place",
        description:
          "Settings → Extensions now brings plugins, connectors and skills together, each showing which agents can use it. Browse a catalogue organized by research field, install what you need, and add any required key through Accounts; it reaches the service without your agent seeing it.",
      },
      {
        id: "side-panel-0626",
        title: "Tabs that work like your browser's",
        description:
          "Press + or ⌘T to open a new tab with Files, Browser, Document, Sources, Scientific computing, Diff and Terminal. Switch tabs with Ctrl+Tab, and move Back and Forward through your files, just like web pages.",
      },
      {
        id: "pdf-pages-0626",
        title: "Fix a PDF's pages as you read",
        description:
          "Rotate a scanned page, move pages around, remove one, or add pages from another PDF, right in the reader's sidebar, with undo if you change your mind. Papers in Sources and compiled PDFs are never changed directly; Scient saves an edited copy.",
      },
      {
        id: "scient-agent-0626",
        title: "Improvements to Scient Agent",
        description:
          "Stop now pauses Scient Agent in the middle of its work, so your next message continues right where it left off. Long conversations can be compacted to free up space, token use and cost are visible as it works, and you can stop one delegated task while the rest keep going.",
      },
      {
        id: "design-0626",
        title: "A fresh, simpler look",
        description:
          "Scient has a new design throughout. Settings is reorganized and opens over your conversation, and ⌘K now finds words inside your messages, not just conversation titles.",
      },
    ],
    alsoIncluded:
      "Conversations that need you stay near the top of the sidebar. The message queue above the composer is tidier. Word files, notebooks, e-books and zip files open as previews. New setups search Google by default; if you already chose a search engine, yours stays. Scient Agent updates to 0.1.3.",
  },
  {
    version: "0.6.25",
    publishedAt: "2026-10-22",
    format: "paragraphs",
    headline: "Write visually. Ask about papers. Connect your tools.",
    highlights: [
      {
        id: "visual-latex-0625",
        title: "Write LaTeX in a visual workspace",
        description:
          "Open a LaTeX document in Visual to edit text, headings, lists, tables, figures, and references on the page. Switch to Source or use Split to work with both. Supported edits preserve the underlying LaTeX, while unsupported content remains accessible as source. The compiled PDF remains the authority for final layout.",
      },
      {
        id: "math-authoring-0625",
        title: "Build equations as you write",
        description:
          "Edit formulas directly in the visual document, browse mathematical symbols, and use command suggestions to insert structures such as fractions. Keep favorite and recent symbols close at hand, or open a formula's LaTeX source for precise changes. English and Hebrew documents support mixed text directions while formulas retain left-to-right entry.",
      },
      {
        id: "document-templates-0625",
        title: "Start a document from a template",
        description:
          "Choose Documents → LaTeX to start writing from your default template. Preview templates, choose English or Hebrew, and save your own. Settings → Documents brings templates, opening views, compiler readiness, and document tools together. Visual writing works before TeX is installed; building a PDF needs a local compiler and the document's packages.",
      },
      {
        id: "extensions-0625",
        title: "Connect services for your agents in one place",
        description:
          "Settings → Extensions lets you discover and connect services, manage Scient plugins, and inspect supported agents' own plugins and servers. Sign in to a service once through Scient, choose which projects may use it, and see which agents it works with. You can also add a service by URL or install a plugin bundle from a folder.",
      },
      {
        id: "pdf-passages-0625",
        title: "Ask about a passage in a PDF",
        description:
          "Select text in a PDF and choose Ask in chat. Your question carries the quote, its page, and nearby text. Click the quote to reopen the passage with a highlight. If the PDF has changed, Scient reports whether it can still locate the text. This works with project PDFs, LaTeX output, Sources papers, and sent PDF attachments that have a text layer.",
      },
      {
        id: "unread-app-badge-0625",
        title: "See unread answers on the app icon",
        description:
          "The desktop app icon now reflects unread conversations across your connected environments, using the sidebar's read state. Windows shows a taskbar overlay; macOS and supported Linux docks show a badge where system permissions allow it. Control it from Settings → General → App icon badge.",
      },
    ],
    alsoIncluded:
      "More reliable LaTeX tool detection and compiler installation on Windows, including fixes for Windows profiles whose names contain accents or Hebrew letters.",
  },
  {
    version: "0.6.24",
    publishedAt: "2026-10-19",
    format: "paragraphs",
    headline: "Voice on Windows. A faster, clearer workspace.",
    highlights: [
      {
        id: "windows-local-dictation-0624",
        title: "Set up offline dictation on Windows",
        description:
          "Choose the microphone in the composer, download a voice model, and dictate into your draft. Windows setup no longer requires extra system libraries. Speech recognition runs on your computer; optional AI correction sends transcript text, not your recording.",
      },
      {
        id: "performance-reliability-0624",
        title: "Work with a faster, steadier Scient",
        description:
          "Performance improvements make streaming answers, typing, and moving through conversations smoother. Startup is faster with large conversation histories, with reliability fixes across chat, model selection, file handling, and remote connections.",
      },
      {
        id: "source-quotes-0624",
        title: "Ask about code and document source",
        description:
          "Select text in code, Markdown, LaTeX, or compute source and choose Ask in chat. Your question keeps the exact quote and its file location. Click the quote to return to the source; Scient warns if it can no longer verify the passage’s location.",
      },
      {
        id: "cross-computer-context-0624",
        title: "Bring in a conversation from another computer",
        description:
          "Drag a conversation from another connected computer into your prompt to attach a saved transcript. Your agent can use it even after that computer disconnects. It’s a snapshot, not a live link; later messages and attached-file contents are not included.",
      },
      {
        id: "answers-and-delegated-work-0624",
        title: "See useful answers and delegated work more clearly",
        description:
          "Earlier substantial answers stay visible after a long turn, while short progress notes and tool activity fold away.\n\nExpand Scient Agent task groups to inspect each member’s assignment and available result. When Claude runs a team, each member’s work now streams into its own child conversation.",
      },
      {
        id: "sidebar-updates-0624",
        title: "Update your setup from the sidebar",
        description:
          "A new sidebar control brings updates for connected computers and supported AI providers together. Update one item or all available items, follow progress, and retry failures. Scient asks before server updates interrupt running work, and lets you postpone this app’s restart.",
      },
      {
        id: "multi-computer-sections-0624",
        title: "Clearer organization when you use several computers",
        description:
          "If you connect Scient on your laptop to an office computer or server, each computer now keeps its own conversation sections. They appear consistently wherever you connect to that computer. Matching names stay separate. Some remote conversations may move to General; file them again on their own computer. Update Scient on each computer.",
      },
      {
        id: "muse-code-0624",
        title: "Connect Muse Code (beta)",
        description:
          "Use Meta’s Muse Code agent directly in Scient. Install it and sign in from Settings → Providers, or connect an existing installation. Work with your project’s files and the models available to your Muse account.",
      },
      {
        id: "review-guides-0624",
        title: "Take a guided tour of a pull request (beta)",
        description:
          "Enable Review guides in Settings → Source Control, then choose Write guide in a pull request’s Guide tab. Claude or Codex prepares a tour of the changes, highlights decisions needing your attention, and lets you ask questions or collect review comments as you read.",
      },
    ],
    alsoIncluded:
      "Per-project agent controls; multilingual spell-checking; Antigravity subscription limits and Pi usage reports; improved conversation-fork recovery; and more time for Claude health checks on busy computers.",
  },
  {
    version: "0.6.23",
    publishedAt: "2026-10-10",
    format: "paragraphs",
    headline: "Meet Scient Agent. Keep the conversation going.",
    highlights: [
      {
        id: "scient-agent-0622",
        title: "Meet Scient Agent",
        description:
          "Scient’s own agent can work with your files, run code, use Skills and connected tools, and delegate tasks. Install it from Settings → Providers, then connect supported model accounts, custom models, or local models. Scient Agent currently runs with Full access.\n\nIt can launch and manage multiple subagents in the background, analyze data, create documents, and run checks on its work.",
      },
      {
        id: "same-conversation-switching-0622",
        title: "Switch agents in the same conversation",
        description:
          "Start with Codex, continue with Claude, then move to Gemini, all in the same conversation. Choose another agent or model from the model picker. Scient hands relevant saved context to the new agent, with earlier history available to retrieve when needed. You can still fork into a separate conversation.",
      },
      {
        id: "scheduled-tasks-0622",
        title: "Schedule recurring tasks",
        description:
          "Ask an agent to run a recurring check or prepare a regular report. In Settings → Scheduled Tasks, choose its project, model, and schedule. Pause tasks or run them immediately whenever needed. The computer running the task must stay on with Scient’s server running.",
      },
      {
        id: "agent-registry-0622",
        title: "Discover and connect more AI agents",
        description:
          "Add agents such as Devin, Pi, and Google Antigravity through the ACP Registry in Settings → Providers → Add provider. Scient guides you through installation and sign-in. Agents that support it can also bring their existing conversations into a Scient project.",
      },
      {
        id: "conversation-context-0622",
        title: "Use another conversation as context",
        description:
          "Type @ to find a conversation, or drag conversations from the sidebar into your prompt. Your agent can read their saved history when needed, and the references let you open the original conversations. References work within the same connected environment.",
      },
      {
        id: "delegated-agents-0622",
        title: "Follow work delegated to other agents",
        description:
          "The Agents view shows supported agents’ delegated tasks and progress. Open a child conversation to inspect its work; send instructions through the parent. Tool activity is easier to scan, with lighter styling and clearer file names.",
      },
      {
        id: "usage-limit-resume-0622",
        title: "Resume automatically after a usage limit",
        description:
          "Choose Resume at reset to continue work automatically when your AI provider says its allowance resets. Prefer to return later? Snooze until reset hides the conversation and brings it back without starting work. You can enable automatic resuming in Settings, or resume manually. Automatic continuation requires the connected environment to be running.",
      },
      {
        id: "queue-resume-0622",
        title: "Decide when waiting messages resume",
        description:
          "After Stop, an interruption, a failed start, or a restart, queued messages wait for your explicit Resume. Sending the first waiting message runs only that message; the rest remain held. Finishing another answer no longer restarts the queue. Pending messages stay above the composer.",
      },
      {
        id: "attention-sections-0622",
        title: "Find conversations that need you",
        description:
          "Sections keep working conversations, unread answers, and requests for attention near the top while respecting manual moves. In Status view, the optional Working section (beta) hides busy threads until they finish or need your input.",
      },
    ],
    alsoIncluded:
      "A new Möbius app symbol, cleaner model pickers, High reasoning defaults where supported, source links in conversation exports, provider update shortcuts, customizable branch names, and fixes across sign-in, composer undo, and agent tool activity. Your saved model and reasoning choices are preserved.",
  },
  {
    version: "0.6.22",
    publishedAt: "2026-10-08",
    format: "paragraphs",
    headline: "Meet Scient Agent. Keep the conversation going.",
    highlights: [
      {
        id: "scient-agent-0622",
        title: "Meet Scient Agent",
        description:
          "Scient’s own agent can work with your files, run code, use Skills and connected tools, and delegate tasks. Install it from Settings → Providers, then connect supported model accounts, custom models, or local models. Scient Agent currently runs with Full access.\n\nIt can launch and manage multiple subagents in the background, analyze data, create documents, and run checks on its work.",
      },
      {
        id: "same-conversation-switching-0622",
        title: "Switch agents in the same conversation",
        description:
          "Start with Codex, continue with Claude, then move to Gemini, all in the same conversation. Choose another agent or model from the model picker. Scient hands relevant saved context to the new agent, with earlier history available to retrieve when needed. You can still fork into a separate conversation.",
      },
      {
        id: "scheduled-tasks-0622",
        title: "Schedule recurring tasks",
        description:
          "Ask an agent to run a recurring check or prepare a regular report. In Settings → Scheduled Tasks, choose its project, model, and schedule. Pause tasks or run them immediately whenever needed. The computer running the task must stay on with Scient’s server running.",
      },
      {
        id: "agent-registry-0622",
        title: "Discover and connect more AI agents",
        description:
          "Add agents such as Devin, Pi, and Google Antigravity through the ACP Registry in Settings → Providers → Add provider. Scient guides you through installation and sign-in. Agents that support it can also bring their existing conversations into a Scient project.",
      },
      {
        id: "conversation-context-0622",
        title: "Use another conversation as context",
        description:
          "Type @ to find a conversation, or drag conversations from the sidebar into your prompt. Your agent can read their saved history when needed, and the references let you open the original conversations. References work within the same connected environment.",
      },
      {
        id: "delegated-agents-0622",
        title: "Follow work delegated to other agents",
        description:
          "The Agents view shows supported agents’ delegated tasks and progress. Open a child conversation to inspect its work; send instructions through the parent. Tool activity is easier to scan, with lighter styling and clearer file names.",
      },
      {
        id: "usage-limit-resume-0622",
        title: "Resume automatically after a usage limit",
        description:
          "Choose Resume at reset to continue work automatically when your AI provider says its allowance resets. Prefer to return later? Snooze until reset hides the conversation and brings it back without starting work. You can enable automatic resuming in Settings, or resume manually. Automatic continuation requires the connected environment to be running.",
      },
      {
        id: "queue-resume-0622",
        title: "Decide when waiting messages resume",
        description:
          "After Stop, an interruption, a failed start, or a restart, queued messages wait for your explicit Resume. Sending the first waiting message runs only that message; the rest remain held. Finishing another answer no longer restarts the queue. Pending messages stay above the composer.",
      },
      {
        id: "attention-sections-0622",
        title: "Find conversations that need you",
        description:
          "Sections keep working conversations, unread answers, and requests for attention near the top while respecting manual moves. In Status view, the optional Working section (beta) hides busy threads until they finish or need your input.",
      },
    ],
    alsoIncluded:
      "A new Möbius app symbol, cleaner model pickers, High reasoning defaults where supported, source links in conversation exports, provider update shortcuts, customizable branch names, and fixes across sign-in, composer undo, and agent tool activity. Your saved model and reasoning choices are preserved.",
  },
  {
    version: "0.6.21",
    publishedAt: "2026-10-02",
    format: "paragraphs",
    headline: "Start without a project. Keep conversations on track.",
    highlights: [
      {
        id: "scratch-conversations-0621",
        title: "Chat without a project",
        description:
          "Choose No project or use the sidebar shortcut to chat in its own folder. Files remain after deletion; moving a started chat into a project is not yet available.",
      },
      {
        id: "queue-editing-0621",
        title: "Better queue editing",
        description:
          "Queue messages with files. Editing makes a draft that sends only when you choose. Your previous draft stays in Stash. Send no longer needs a retry when an answer finishes.",
      },
      {
        id: "droid-conversations-0621",
        title: "Clearer Droid conversations",
        description:
          "Droid preserves output on Stop and resumes on your next message. Subagents show progress; model, reasoning, and permission choices are checked. You can stop conversation sync to Factory.",
      },
      {
        id: "custom-models-0621",
        title: "Clearer custom models",
        description:
          "Choose which agents use a model and test through a selected agent. Missing keys and connection errors are clearer. Saved custom-model keys stay out of Droid’s settings and environment.",
      },
      {
        id: "file-recovery-0621",
        title: "Better file recovery",
        description:
          "Files outside the project open read-only in Files. Save a copy to your device, with clearer missing-file choices and explanations when a file cannot be edited.",
      },
      {
        id: "fork-recovery-0621",
        title: "Clearer fork recovery",
        description:
          "Fork requests recover after a lost connection, failures remain visible after leaving the dialog, and copied history no longer shows old tools as running.",
      },
      {
        id: "agent-tool-refresh-0621",
        title: "Reload your agent’s tools",
        description:
          "Reload skills, plugins, and MCP servers with Restart agent session in the command palette, keeping the conversation.",
      },
    ],
    alsoIncluded:
      "Claude compaction and subagent model labels are corrected. Agent-triggered downloads save without a dialog. Provider switches compare versions. Screen-reader suggestions, Tab shortcuts, theme imports, and Codex Ultrafast indicators are improved.",
  },
  {
    version: "0.6.20",
    publishedAt: "2026-10-01",
    format: "paragraphs",
    headline: "Easier AI setup, better defaults, smoother conversations.",
    highlights: [
      {
        id: "ai-setup-0620",
        title: "Connect your AI more easily",
        description:
          "Choose from one scrollable provider list during setup. Install or sign in when needed, with Manage always available. Settings are more compact, and browser sign-in keeps your setup page open.",
      },
      {
        id: "conversation-defaults-0620",
        title: "Better defaults for new conversations",
        description:
          "Codex prefers GPT 6.1 Sol; Claude prefers Opus 5.5. Both use Medium reasoning where supported, while Antigravity prefers High. Automatic defaults are clearer; your saved choices stay intact.",
      },
      {
        id: "section-interactions-0620",
        title: "Smoother conversation organization",
        description:
          "Create sections in a compact form beside its starting point. Conversation drags follow the pointer and land more accurately. Failed moves no longer reorder the original section.",
      },
      {
        id: "reading-end-0620",
        title: "Stay with the latest answer",
        description:
          "Reading-end detection follows the latest answer rather than later messages or tool activity. A small allowance for covered answer lines makes scrolling and sending more consistent.",
      },
      {
        id: "agent-questions-0620",
        title: "See what your agent is asking",
        description:
          "When an agent needs your input, the conversation timeline shows the actual question, making it easier to see what needs an answer.",
      },
      {
        id: "grok-recovery-0620",
        title: "Recover from interrupted Grok sessions",
        description:
          "Crashed Grok sessions are no longer reused. Active requests settle before Scient replaces the session, helping conversations recover cleanly.",
      },
    ],
    alsoIncluded:
      "Updated Codex support recognizes Pro Max and eligible Ultrafast access. Workspace-root links open the file explorer; model IDs stay inline code; multi-PR badges open linked pull requests. Menu descriptions and diff filenames display more clearly, and shared OpenCode Go usage limits are grouped correctly.",
  },
  {
    version: "0.6.19",
    publishedAt: "2026-09-30",
    format: "paragraphs",
    headline: "A more portable, organized Scient.",
    highlights: [
      {
        id: "conversation-portability-0619",
        title: "Take conversations with you",
        description:
          "Export conversations as Markdown, PDF, Word, or portable .scic files. Import .scic or Markdown into a project through a compact review flow, then continue in a fresh session; agent work never starts automatically.",
      },
      {
        id: "oh-my-pi-0619",
        title: "Connect Oh My Pi",
        description:
          "Use Oh My Pi as an optional provider in Scient, with custom models, tools, and Skills. Scient-managed installation is supported on Apple silicon Macs.",
      },
      {
        id: "sidebar-sections-0619",
        title: "Organize conversations your way",
        description:
          "Switch the sidebar between Status and Sections. Group, reorder, rename, and move conversations between sections, then start a thread right where it belongs. New thread also offers Add project.",
      },
      {
        id: "reading-position-0619",
        title: "Keep your place while reading",
        description:
          "Scient restores your reading position when you return or reload. Sending near the end gently reveals the answer; sending from earlier history leaves your place intact. A badge counts unread replies below.",
      },
      {
        id: "file-recovery-0619",
        title: "Recover files with clearer guidance",
        description:
          "File paths now copy correctly for workspace and host files. If a file or PDF can't open, get a clear explanation, a retry where available, and details on demand. Unsaved edits stay intact.",
      },
      {
        id: "conversation-context-0619",
        title: "Keep conversation branches and long requests on track",
        description:
          "Forks preserve prior context more reliably through provider recovery. Long Pi requests can compact and continue within the selected model's context limit.",
      },
    ],
    alsoIncluded:
      "Provider names and setup are clearer; managed updates wait until active work is idle. Long table values stay readable, citations and queued attachments scan more easily, and voice formatting and new-thread reasoning choices are preserved.",
  },
  {
    version: "0.6.18",
    publishedAt: "2026-09-29",
    format: "paragraphs",
    headline: "A more portable, organized Scient.",
    highlights: [
      {
        id: "conversation-portability-0618",
        title: "Take conversations with you",
        description:
          "Export conversations as Markdown, PDF, Word, or portable .scic files. Import .scic or Markdown into a project through a compact review flow, then continue in a fresh session; agent work never starts automatically.",
      },
      {
        id: "oh-my-pi-0618",
        title: "Connect Oh My Pi",
        description:
          "Use Oh My Pi as an optional provider in Scient, with custom models, tools, and Skills. Scient-managed installation is supported on Apple silicon Macs.",
      },
      {
        id: "sidebar-sections-0618",
        title: "Organize conversations your way",
        description:
          "Switch the sidebar between Status and Sections. Group, reorder, rename, and move conversations between sections, then start a thread right where it belongs. New thread also offers Add project.",
      },
      {
        id: "reading-position-0618",
        title: "Keep your place while reading",
        description:
          "Scient restores your reading position when you return or reload. Sending near the end gently reveals the answer; sending from earlier history leaves your place intact. A badge counts unread replies below.",
      },
      {
        id: "file-recovery-0618",
        title: "Recover files with clearer guidance",
        description:
          "File paths now copy correctly for workspace and host files. If a file or PDF can't open, get a clear explanation, a retry where available, and details on demand. Unsaved edits stay intact.",
      },
      {
        id: "conversation-context-0618",
        title: "Keep conversation branches and long requests on track",
        description:
          "Forks preserve prior context more reliably through provider recovery. Long Pi requests can compact and continue within the selected model's context limit.",
      },
    ],
    alsoIncluded:
      "Provider names and setup are clearer; managed updates wait until active work is idle. Long table values stay readable, citations and queued attachments scan more easily, and voice formatting and new-thread reasoning choices are preserved.",
  },
  {
    version: "0.6.17",
    publishedAt: "2026-09-24",
    format: "paragraphs",
    headline: "More dependable agents and richer scientific work.",
    highlights: [
      {
        id: "stop-queue-recovery-0617",
        title: "Stop and queue recover more cleanly",
        description:
          "Stop recovery is more reliable, reduces stale Thinking states, and lets waiting messages be recovered and sent after a failed or stopped turn.",
      },
      {
        id: "reload-preserves-edits-0617",
        title: "Reload without losing edits",
        description:
          "View reloads protect pending file saves, surface files that still need attention, and leave Browser-tab shortcuts focused on the Browser.",
      },
      {
        id: "device-3d-workspace-0617",
        title: "Explore devices in 3D",
        description:
          "Supported devices gain interactive 3D models with touch, orbit, trackpad, screenshots, and a flat-view fallback.",
      },
      {
        id: "visible-browser-automation-0617",
        title: "Agents use the visible browser tab",
        description:
          "New browser sessions prefer the tab you can see, preserving its page, cookies, and interaction context.",
      },
      {
        id: "latex-project-root-0617",
        title: "Build complete LaTeX projects",
        description:
          "Opening an included source resolves the project root and builds the complete document, including related files.",
      },
      {
        id: "models-provider-updates-0617",
        title: "See new models and provider updates sooner",
        description:
          "Newly discovered models appear by default, while Scient-managed Codex updates are surfaced with a clear path to install them.",
      },
      {
        id: "provider-settings-flow-0617",
        title: "More coherent provider and settings flows",
        description:
          "Provider compatibility guidance, shared sign-in flows, and clearer settings scope and navigation make common actions easier to understand.",
      },
    ],
    alsoIncluded:
      "Accessibility and CSV fixes, previous-worktree branch details, fewer duplicate alerts after restarts, SnapShot polish, Pi tool-result correctness, telemetry safety controls, and other reliability improvements.",
  },
  {
    version: "0.6.16",
    publishedAt: "2026-09-22",
    format: "paragraphs",
    headline: "More control over your workspace and providers.",
    highlights: [
      {
        id: "provider-skills-0616",
        title: "Discover and manage provider skills more reliably",
        description:
          "Discover skills when needed instead of adding them to every prompt. Provider catalogs and native activation are more reliable, with state readback after changes.",
      },
      {
        id: "openrouter-spend-0616",
        title: "Understand OpenRouter usage and spend",
        description:
          "Optionally connect a management key to see provider-reported spend, usage, requests, model and key breakdowns, trends, and budgets. Cached or incomplete data is marked.",
      },
      {
        id: "shortcuts-and-math-0616",
        title: "Customize shortcuts and math input",
        description:
          "Markdown, math, and PDF shortcuts share one settings system. Rebind, disable, or restore them without losing editing and undo behavior.",
      },
      {
        id: "scientific-computing-0616",
        title: "More dependable scientific-computing workflows",
        description:
          "Compute sessions protect workspace ownership and runtime lifetimes, keep deferred visualizations offline, and offer clearer Python runtime choices.",
      },
      {
        id: "shared-file-sessions-0616",
        title: "Safer editing across multiple file views",
        description:
          "Shared saving for a file opened in several views reduces conflicting writes, stale revisions, and lost buffers.",
      },
      {
        id: "workspace-layout-0616",
        title: "A more comfortable workspace",
        description:
          "Small windows enlarge once; right panels and file explorers can be narrower while compact search remains usable.",
      },
      {
        id: "appearance-typography-0616",
        title: "More control over typography",
        description:
          "Interface weight choices, clearer font defaults, accurate previews, and improved conversation and Markdown reading scale.",
      },
    ],
    alsoIncluded:
      "Reliability improvements across pull-request actions, worktrees, updates, the composer, attachments, the sidebar, mobile surfaces, accessibility, and source control.",
  },
  {
    version: "0.6.15",
    publishedAt: "2026-09-20",
    format: "paragraphs",
    headline: "More dependable voice and agent sessions.",
    highlights: [
      {
        id: "first-run-mac-microphone-access",
        title: "Start voice dictation on macOS more reliably",
        description:
          "Scient now asks macOS for microphone access before opening the recorder on first use. Denied or restricted access explains how to recover, while existing grants continue to work. Your voice remains on this device for local transcription.",
      },
      {
        id: "useful-provider-startup-errors",
        title: "See useful provider startup errors",
        description:
          "When an ACP provider cannot start, Scient keeps a bounded, redacted error detail so you can understand what happened instead of seeing only a generic closed-session message.",
      },
      {
        id: "pending-question-draft-recovery",
        title: "Keep your draft when answering a question",
        description:
          "Text you typed while an agent was waiting for an answer returns to the composer after you choose an option, with your cursor and draft state preserved.",
      },
      {
        id: "preview-and-snapshot-reliability",
        title: "More reliable previews and SnapShots",
        description:
          "Preview annotations no longer depend on a network fetch for local images, and SnapShots can recover application text in more Linux accessibility setups.",
      },
    ],
    alsoIncluded:
      "Additional reliability improvements across Claude continuation, provider setup, ACP sessions, desktop accessibility, and scientific workspace previews.",
  },
  {
    version: "0.6.14",
    publishedAt: "2026-09-18",
    format: "paragraphs",
    headline: "More ways to work with agents.",
    highlights: [
      {
        id: "python-and-matlab-compute",
        title: "Run Python and MATLAB in Scient",
        description:
          "Work with Python and MATLAB in shared Code, Split, and Results views. Inspect variables, tables, figures, and diagnostics; stop, restart, and recover sessions; and configure runtimes and scientific toolkits from Settings.",
      },
      {
        id: "compare-several-models",
        title: "Compare several models at once",
        description:
          "Choose multiple models when starting a task. Scient gives each one a separate worktree so you can compare approaches without mixing their changes.",
      },
      {
        id: "ask-in-chat-from-more-places",
        title: "Ask in chat from more places",
        description:
          "Select text in an answer or rendered Markdown, including code and editable Mermaid source, and add it to chat with an optional typed or voice note. Saved quotes can reopen the source.",
      },
      {
        id: "compose-with-richer-context",
        title: "Compose with richer context",
        description:
          "Put files, terminal excerpts, review comments, previews, and pull requests directly in a rich-text prompt. Large pastes become attachments instead of crowding the message.",
      },
      {
        id: "control-follow-ups",
        title: "Stay in control while agents work",
        description:
          "Choose whether follow-ups queue or steer, edit or reorder waiting messages, and keep composing while projects and worktrees finish setting up in the background.",
      },
    ],
    alsoIncluded:
      "Faster project and review navigation; Mermaid repair and exports; thinking traces and native commands; usage limits for OpenCode Go, Cursor, and Grok; clearer Skills; safer custom-model tests; storage cleanup; browser editing; preview fixes; Git and checkpoints; mixed Hebrew/English direction; stable desktop updates.",
  },
  {
    version: "0.6.13",
    publishedAt: "2026-09-09",
    format: "paragraphs",
    headline: "Bring what you see into the conversation.",
    highlights: [
      {
        id: "snapshots",
        title: "Capture windows with SnapShots",
        description:
          "Capture the window you are working in and attach it directly to your draft. When available, Scient can include the app's text and controls for richer context. SnapShots are optional on macOS, Windows, and supported Linux Wayland desktops.",
      },
      {
        id: "scientific-markdown",
        title: "Clearer scientific Markdown",
        description:
          "Scientific formulas such as subscripts and chemical charges now render and copy more reliably. Mixed Hebrew and English tables keep more consistent direction, column alignment, and scrolling in chat, previews, and the Markdown editor.",
      },
      {
        id: "dock-unread-answers",
        title: "Know when your work is ready",
        description:
          "On macOS, Scient's Dock badge shows how many conversations have unread completed answers, even while the app is minimized or running in the background.",
      },
      {
        id: "question-answer-attachments",
        title: "Answer questions with files",
        description:
          "Attach images and files directly when an agent asks you a question. Each question keeps its own attachments, failed submissions remain available to retry, and retained answers and files remain available in conversation forks.",
      },
      {
        id: "sidebar-file-attachments",
        title: "Attach files from the sidebar",
        description:
          "Drag files onto any conversation in the sidebar to open it and add those files to its composer, ready for your next message without sending automatically.",
      },
    ],
    alsoIncluded:
      "Steadier composer controls, resizable previews, turn navigation, clearer provider setup, better browser and terminal interactions, smoother updates, consistent project icons and sidebar behavior, and reliability fixes for conversation forks, provider sessions, imports, and restarts.",
  },
  {
    version: "0.6.12",
    publishedAt: "2026-09-07",
    format: "paragraphs",
    headline: "More AI choices. Smoother work.",
    highlights: [
      {
        id: "gemini-model-discovery-hotfix",
        title: "Gemini model discovery hotfix",
        description: "Fixed Gemini model discovery for the Antigravity provider.",
      },
      {
        id: "bring-your-own-models-0612",
        title: "Bring your own models",
        description:
          "Connect your own API keys or local models to Pi and Droid. Save a connection once and reuse it across models.",
      },
      {
        id: "pi-available-0612",
        title: "Pi is now available",
        description:
          "Pi is a lightweight, extensible coding agent that supports multiple model providers. You can now use it directly in Scient.",
      },
      {
        id: "continue-existing-conversations-0612",
        title: "Continue your Codex and Claude conversations in Scient",
        description:
          "Import recent projects and conversations through Getting Started, then pick up where you left off.",
      },
      {
        id: "project-preferences-0612",
        title: "Set your preferences once",
        description:
          "Choose defaults across your projects, with individual adjustments whenever a project needs something different.",
      },
      {
        id: "smoother-markdown-editing-0612",
        title: "Smoother Markdown editing",
        description:
          "Large documents respond faster, tables are easier to edit, and recovery of unsaved changes is improved.",
      },
      {
        id: "faster-more-reliable-work-0612",
        title: "Faster, more reliable work",
        description:
          "Improvements across project opening, conversation forks, provider update checks, and chat make everyday work in Scient smoother and more dependable.",
      },
    ],
    alsoIncluded:
      "The improvements below were originally released in Scient 0.6.11. Also included: clearer remaining AI allowances, cleaner Settings controls, and better handling of your selected panel so automatic previews do not interrupt what you are viewing.",
  },
  {
    version: "0.6.11",
    publishedAt: "2026-09-06",
    format: "paragraphs",
    headline: "More AI choices. Smoother work.",
    highlights: [
      {
        id: "bring-your-own-models",
        title: "Bring your own models",
        description:
          "Connect your own API keys or local models to Pi and Droid. Save a connection once and reuse it across models.",
      },
      {
        id: "pi-available",
        title: "Pi is now available",
        description:
          "Pi is a lightweight, extensible coding agent that supports multiple model providers. You can now use it directly in Scient.",
      },
      {
        id: "continue-existing-conversations",
        title: "Continue your Codex and Claude conversations in Scient",
        description:
          "Import recent projects and conversations through Getting Started, then pick up where you left off.",
      },
      {
        id: "project-preferences",
        title: "Set your preferences once",
        description:
          "Choose defaults across your projects, with individual adjustments whenever a project needs something different.",
      },
      {
        id: "smoother-markdown-editing",
        title: "Smoother Markdown editing",
        description:
          "Large documents respond faster, tables are easier to edit, and recovery of unsaved changes is improved.",
      },
      {
        id: "faster-more-reliable-work",
        title: "Faster, more reliable work",
        description:
          "Improvements across project opening, conversation forks, provider update checks, and chat make everyday work in Scient smoother and more dependable.",
      },
    ],
    alsoIncluded:
      "Clearer remaining AI allowances, cleaner Settings controls, and better handling of your selected panel so automatic previews do not interrupt what you are viewing.",
  },
  {
    version: "0.6.10",
    publishedAt: "2026-09-04",
    kicker: "Direct Markdown editing and a smoother research workflow",
    headline: "Edit scientific Markdown directly",
    summary:
      "Scient 0.6.10 puts direct Markdown editing at the center of the workspace, while making agent follow-ups more reliable, authenticated browser research easier to reuse, provider limits clearer, and large workspaces faster to review.",
    highlights: [
      {
        id: "direct-markdown-editing",
        title: "Edit Markdown directly in the workspace",
        description:
          "Work directly with Markdown source while preserving formatting and previewing TeX, Mermaid diagrams, aligned tables, and image captions as you write.",
      },
      {
        id: "reliable-follow-up-messages",
        title: "More reliable follow-up messages",
        description:
          "Queued messages stay attached to their original thread and send one at a time after the active answer finishes. Editing preserves your draft and queue position, and stopping leaves pending messages waiting until a later answer finishes successfully.",
      },
      {
        id: "browser-session-import",
        title: "Reuse authenticated browser sessions",
        description:
          "Import supported browser profiles into Scient so authenticated sites can be opened without signing in again.",
      },
      {
        id: "provider-usage-limits",
        title: "See provider limits and reset options together",
        description:
          "The Usage page brings token usage, subscription limits, reset dates, and available reset credits into one place for supported providers. Open its Limits view to see your remaining subscription allowance.",
      },
      {
        id: "smoother-workspace-review",
        title: "Review large workspaces more smoothly",
        description:
          "Improved syntax highlighting, file presentation, and panel controls make large files and workspace reviews faster to navigate.",
      },
    ],
  },
  {
    version: "0.6.9",
    publishedAt: "2026-08-31",
    kicker: "More ways to share, clearer figures, and smoother everyday work.",
    headline: "Share more files and work with cleaner figures",
    summary:
      "Scient 0.6.9 expands file attachments, makes figure controls movable, improves citations and PDF output, and fixes the release-notes link shown during updates.",
    highlights: [
      {
        id: "more-file-attachments",
        title: "Attach more kinds of files",
        description:
          "Share PDFs, spreadsheets, code, archives, and videos directly in conversations. Play supported videos inside Scient. File-size limits and provider capabilities still apply.",
      },
      {
        id: "compact-visual-cards",
        title: "Cleaner images and charts",
        description:
          "Figures have less surrounding clutter, with compact controls you can move out of the way. Available in chat and Markdown previews.",
      },
      {
        id: "clearer-citations-and-sources",
        title: "Find the right source",
        description:
          "Codex citations appear as readable, clickable links. When a source contains multiple PDFs, Scient asks which one you want instead of silently choosing.",
      },
      {
        id: "pdf-and-latex-fixes",
        title: "Better PDFs and clearer build feedback",
        description:
          "Exported PDFs avoid unnecessary page gaps around figures and captions. LaTeX build messages remain distinct, with repeated diagnostics removed and important errors preserved.",
      },
      {
        id: "refresh-and-update-links",
        title: "Less manual refreshing, fewer broken links",
        description:
          "Files and Git changes refresh after agent edits. Update notifications now open the correct Scient release notes instead of a missing page.",
      },
    ],
  },
  {
    version: "0.6.8",
    publishedAt: "2026-08-29",
    kicker: "Deeper scientific work, safer provider updates, and files that stay current.",
    headline: "Run stateful Python, give projects their own Skills, and build PDFs with agents",
    summary:
      "Scient 0.6.8 adds a stateful Python workspace, project-specific guidance for agents, and controlled PDF authoring. It also makes Scient-managed provider updates safer and reduces stale previews and unnecessary setup.",
    highlights: [
      {
        id: "stateful-python",
        title: "Run Python as a working session",
        description:
          "Run a selection, # %% cell, or complete Python file; inspect results and variables; interrupt, restart, or stop safely; and keep generated figures with the project. Scient uses a compatible Python environment you already control and never silently modifies it.",
      },
      {
        id: "project-skills",
        title: "Give each project its own Skills",
        description:
          "Add reusable instructions that apply only inside a project, and choose whether agents can select them automatically, use them only through $name, or not see them. The built-in Skill Authoring guidance helps create and improve them.",
      },
      {
        id: "agent-pdf-authoring",
        title: "Build PDFs with agents",
        description:
          "Agents can create editable project-owned HTML and turn it into a validated PDF through Scient's controlled local build. Source files and finished documents stay together, with local assets preserved and remote resources blocked.",
      },
      {
        id: "managed-provider-updates",
        title: "Update managed providers safely",
        description:
          "Scient now shows updates for supported Scient-managed providers. Every replacement is checked and tested before activation, the previous working version remains available if something fails, and system or custom installations are left untouched. Updates always require your action.",
      },
      {
        id: "current-files-and-simpler-defaults",
        title: "Spend less time refreshing and configuring",
        description:
          "File previews and HTML-exported PDFs follow changes on disk while preserving the last successful result on failure. Provider settings open on Models by default, signed-in account addresses are visible, and browser and Sources access start enabled while remaining fully configurable.",
      },
    ],
  },
  {
    version: "0.6.7",
    publishedAt: "2026-08-25",
    kicker: "Reusable guidance, simpler connections, and better local voice.",
    headline: "Guide agents with Skills, manage providers easily, and dictate more accurately",
    summary:
      "Scient 0.6.7 introduces reusable Skills, makes AI providers easier to install and manage, lets you continue a conversation with another provider, and gives you more choices for private voice dictation.",
    highlights: [
      {
        id: "scient-skills",
        title: "Teach agents how you like to work",
        description:
          "Skills are reusable instructions for common tasks. Open Settings → Skills to activate Scient's built-in skills, let agents use them automatically or call them yourself with $name, and see skills available from your connected providers.",
      },
      {
        id: "provider-management",
        title: "Set up and manage providers in one place",
        description:
          "Install, sign in, repair, update, or remove supported providers from a consistent screen. Keep using an existing installation or let Scient manage a private copy without changing the one already on your computer.",
      },
      {
        id: "continue-with-another-ai",
        title: "Start with one AI and continue with another",
        description:
          "Begin a conversation with one AI, then continue its context using a different provider or model. Scient creates a connected copy, keeps the original conversation unchanged, and carries over your unfinished message after you confirm.",
      },
      {
        id: "multilingual-voice-models",
        title: "Choose the right voice model for your computer",
        description:
          "Select Multilingual Small, Medium, or Turbo, choose your language, and continue editing while recording. Optional AI correction can improve spelling and punctuation; recorded audio remains on your computer.",
      },
      {
        id: "thread-and-attachment-refinements",
        title: "Smoother work across threads and attachments",
        description:
          "Attach HEIC photos, keep pull requests connected to their conversations, and open agent and file links more reliably across macOS and Windows.",
      },
    ],
  },
  {
    version: "0.6.6",
    publishedAt: "2026-08-23",
    kicker: "More ways to connect. Less friction once you're working.",
    headline:
      "Connect Antigravity, Cursor, or Grok; preserve browser documents as PDFs; and move through projects more easily",
    summary:
      "Scient 0.6.6 expands provider choice while tightening the desktop experience around it: onboarding stays short and optional, connection problems are easier to recover from, exported documents retain useful structure, and everyday navigation feels more direct.",
    highlights: [
      {
        id: "assisted-provider-connections",
        title: "Connect Antigravity, Cursor, and Grok",
        description:
          "Install and manage Scient-reviewed app-private runtimes for Antigravity and Cursor, or keep using existing CLIs, and sign in through their supported browser flows. Early Access Grok also gains assisted installation, repair, and browser or device-code sign-in from Settings or the composer.",
      },
      {
        id: "browser-pdf-export",
        title: "Export browser documents to PDF",
        description:
          "Export HTML open in Scient's integrated browser as an immutable PDF snapshot, then open it in Scient's PDF reader or save a copy. The export preserves selectable text, embedded fonts, RTL layout, outlines, and supported links where Chromium can retain them.",
      },
      {
        id: "provider-setup-recovery",
        title: "Start and recover setup more clearly",
        description:
          "A short, skippable flow helps a new empty workspace connect an AI, save optional local preferences, and start with a project. Provider screens also distinguish installation, sign-in, repair, removal, and account actions more clearly.",
      },
      {
        id: "thread-workflow-refinements",
        title: "Move faster through files, chats, and remotes",
        description:
          "Use clickable file breadcrumbs and copy relative or full paths. Follow-up messages keep their order, chats can be renamed directly, Mod+Enter can create a thread in the background, and remotes and terminals receive focused reliability fixes.",
      },
    ],
  },
  {
    version: "0.6.5",
    publishedAt: "2026-08-22",
    kicker: "New agent providers, a message queue, and effortless LaTeX navigation",
    headline: "More ways to run agents, fewer reasons to wait",
    summary:
      "Scient connects to Factory Droid in early access, ships built-in SyncTeX navigation with every install, queues messages while your agent works, and continues to absorb workspace improvements from the maintained T3 foundation.",
    highlights: [
      {
        id: "droid-provider",
        title: "Connect Factory Droid",
        description:
          "Work with Factory's Droid agent from Scient in early access. Sign in by device pairing or API key, pick models with per-model reasoning effort and cost labels, switch mid-thread, and steer running turns.",
      },
      {
        id: "built-in-synctex-navigation",
        title: "Jump between PDF and source anywhere",
        description:
          "Double-click navigation between PDF and LaTeX source now ships built in on every desktop platform and works with TinyTeX, TeX Live, MiKTeX, or Tectonic without extra setup.",
      },
      {
        id: "thread-message-queue",
        title: "Queue messages while the agent works",
        description:
          "Messages sent during a turn wait in a queue that auto-sends in order when the turn finishes. Steer immediately with Cmd/Ctrl+Enter, edit, reorder, delete, and rely on the queue across restarts.",
      },
      {
        id: "latex-managed-install-macos-linux",
        title: "One-click LaTeX setup on macOS and Linux x64",
        description:
          "The managed TinyTeX installation extends beyond Windows to macOS and Linux x64, and build errors become clickable links that open the exact file and line.",
      },
      {
        id: "agent-added-sources-review",
        title: "Let agents add sources for review",
        description:
          "Agents can add project PDFs to your Sources library and attach them to references. Additions are flagged for your review before they become part of the project record.",
      },
    ],
  },
  {
    version: "0.6.4",
    publishedAt: "2026-08-14",
    kicker: "MATLAB analysis, source notes, and smoother project work",
    headline: "Run MATLAB analyses inside Scient",
    summary:
      "Scient can now run project MATLAB files with your installed MATLAB, keep their results and figures close to the code, and make sources, projects, and local previews more dependable.",
    highlights: [
      {
        id: "matlab-run-file",
        title: "Run MATLAB files from your project",
        description:
          "Open a saved .m file, connect your existing MATLAB installation, follow its output and errors, and stop or revisit runs without leaving Scient.",
      },
      {
        id: "latex-editing-and-preview",
        title: "Edit and preview LaTeX documents",
        description:
          "Open a .tex file to edit the source, compile it, and preview the generated PDF side by side. Scient reports compiler errors and warnings, keeps build files out of your project, and can install TinyTeX automatically on Windows x64 when no LaTeX installation is available.",
      },
      {
        id: "matlab-results-and-figures",
        title: "Keep figures and results with each run",
        description:
          "Review captured figures in the workspace, open movable figure cards, download native FIG files, and see when results no longer match the saved source.",
      },
      {
        id: "source-notes",
        title: "Add notes directly to research sources",
        description:
          "Write persistent source notes with bold, italic, and bidirectional text support. Agents can work with the same project-owned notes when you ask them to.",
      },
    ],
  },
  {
    version: "0.6.3",
    publishedAt: "2026-08-13",
    kicker: "Complete source intake and a stronger everyday workspace",
    headline: "Scient 0.6.3",
    summary:
      "This release completes the first Sources intake workflow and brings a broad set of focused workspace improvements from the maintained T3 foundation.",
    highlights: [
      {
        id: "complete-source-intake",
        title: "Bring research sources into Scient more reliably",
        description:
          "Import local PDFs, selected Zotero references, collections, or a whole local library through clearer, recoverable workflows with stronger duplicate and metadata handling.",
      },
      {
        id: "source-awareness",
        title: "Let agents work with your project library",
        description:
          "Agents can now inspect the active project's source list and bounded reference details without exposing attachment paths or sources from another project.",
      },
      {
        id: "pull-request-workspace",
        title: "A more capable pull-request workspace",
        description:
          "Filter and review pull requests, inspect checks and smarter diffs, update branches, edit details, and work with reactions across supported source-control providers.",
      },
      {
        id: "workspace-polish-and-reliability",
        title: "More room for content and fewer interruptions",
        description:
          "File previews open content-first, restored non-PDF tabs no longer crash the workspace, and composer, sidebar, theme, diff, OAuth, and mobile interactions receive focused refinements.",
      },
    ],
  },
  {
    version: "0.6.2",
    publishedAt: "2026-08-13",
    kicker: "Sources, citations, and stronger scientific documents",
    headline: "Scient 0.6.2",
    summary:
      "This release introduces a project-owned Sources library and strengthens the foundations for reliable scientific documents.",
    highlights: [
      {
        id: "project-sources",
        title: "Keep research sources with your project",
        description:
          "Build a durable project library for papers and PDFs without making Zotero or another external service the source of truth.",
      },
      {
        id: "zotero-and-local-import",
        title: "Import from Zotero or local PDFs",
        description:
          "Bring references in from a local Zotero library or add PDFs directly, with duplicate review and recoverable import operations.",
      },
      {
        id: "citations-and-metadata",
        title: "Review metadata and copy citations",
        description:
          "Inspect and correct source details, resolve DOI and PMID metadata, open attached PDFs, and copy references in common citation styles.",
      },
      {
        id: "scientific-document-foundation",
        title: "Stronger scientific document foundations",
        description:
          "Adds governed generated-PDF artifacts and safer Markdown preview handling, alongside release and documentation reliability improvements.",
      },
    ],
  },
  {
    version: "0.6.1",
    publishedAt: "2026-08-12",
    kicker: "Pull requests and reliability fixes",
    headline: "Scient 0.6.1",
    summary:
      "This release adds pull-request tools and improves Codex sign-in, themes, and platform reliability.",
    highlights: [
      {
        id: "pull-requests",
        title: "Pull requests",
        description:
          "Browse and manage pull requests from GitHub, GitLab, Bitbucket, and Azure DevOps. View code and timelines, submit reviews, and create local checkouts.",
      },
      {
        id: "codex-setup-and-sign-in",
        title: "Codex setup and sign-in",
        description:
          "Improved runtime selection, sign-in confirmation, diagnostics, and recovery when multiple Codex installations are available.",
      },
      {
        id: "other-improvements",
        title: "Other improvements",
        description:
          "Includes voice-dictation fixes, theme and sidebar refinements, clearer usage information, and additional mobile, terminal, Git, and Windows fixes.",
      },
    ],
  },
  {
    version: "0.6.0",
    publishedAt: "2026-08-10",
    kicker: "A stronger foundation for scientific work",
    headline: "A more capable Scient for your next investigation",
    summary:
      "This first migrated release brings the refreshed Scient desktop together with the first workflows designed for scientific work.",
    highlights: [
      {
        id: "guided-provider-connection",
        title: "Connect your AI subscription with less friction",
        description:
          "Set up Codex or Claude from inside Scient with clear installation, sign-in, and model guidance.",
      },
      {
        id: "scientific-documents",
        title: "Read scientific documents in your project",
        description:
          "Open PDFs directly in the workspace with reliable project file discovery and a focused reading experience.",
      },
      {
        id: "voice-and-conversation-branches",
        title: "Speak, branch, and keep exploring",
        description:
          "Use local voice dictation and fork conversations when you want to pursue a different line of thought.",
      },
      {
        id: "math-and-bidirectional-text",
        title: "Keep Hebrew, English, and mathematics readable",
        description:
          "Improved bidirectional text handling keeps mixed-language prose, formulas, tables, and flow details coherent.",
      },
      {
        id: "project-start",
        title: "Start a project with less setup work",
        description:
          "Create a Scient project safely, preserve existing project guidance, and begin with a clearer general workspace.",
      },
    ],
  },
] as const satisfies readonly ScientReleaseNote[];

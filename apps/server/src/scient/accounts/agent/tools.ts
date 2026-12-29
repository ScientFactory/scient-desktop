import { AccountsService } from "../AccountsService.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AccountSessionFiles } from "./sessionFiles.ts";
import { McpInvocationContext } from "../../../mcp/McpInvocationContext.ts";
import { OrchestratorMcpService } from "../../../mcp/OrchestratorMcpService.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import {
  AccountId,
  AccountSignInOutcome,
  AccountSite,
  AccountSummary,
  AccountsError,
  EnvironmentVariableName,
  PaperAsked,
  PaperItem,
  PaperItemState,
  PaperVersion,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { WorkspaceBindingResolver } from "../../projectScope/WorkspaceBindingResolver.ts";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { ScientOperation, type OperationDefinition } from "../../../mcp/ScientOperationTool.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";

import { AGENT_CONNECTOR_STATUSES } from "../../extensions/connectors/agentStatus.ts";
import { MAX_PROFILE_CHECKS, ProfileResult } from "./profileClassification.ts";

const ResultFiles = Schema.Struct({ paths: Schema.Array(Schema.String), usage: Schema.String });
const accountOperation = (id: string): OperationDefinition => ({
  id: `accounts.${id}`,
  scope: "thread",
  requiredCapabilities: ["accounts"],
});
const metadata = <T extends Tool.Any>(
  tool: T,
  id: string,
  title: string,
  options: { readonly readOnly?: boolean; readonly openWorld?: boolean } = {},
) => {
  const readOnly = options.readOnly ?? false;
  const openWorld = options.openWorld ?? true;
  return tool
    .annotate(Tool.Title, title)
    .annotate(Tool.Readonly, readOnly)
    .annotate(Tool.Destructive, !readOnly && !openWorld)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, openWorld)
    .annotate(ScientOperation, accountOperation(id)) as T;
};
const common = {
  failure: AccountsError,
  dependencies: [
    AgentInvocationContext,
    AccountsService,
    ProjectionStoreV2,
    PreviewAutomationBroker,
    AccountSessionFiles,
  ],
};
const personalDetails = metadata(
  Tool.make("scient_personal_details", {
    ...common,
    description:
      "Project-shared details. Browse by type or informationProfile (empty for unassigned). Use purpose and links. Forms need field, task, tabId. Ask on ties or mismatches. IDs and signatures cannot be shared. Owner fills in Scient. Never infer permission to submit.",
    parameters: Schema.Struct({
      type: Schema.optional(Schema.Literals(["name", "email", "address", "phone", "text"])),
      informationProfile: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
      field: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
      task: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
      tabId: Schema.optional(PreviewTabId),
      query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
      id: Schema.optional(TrimmedNonEmptyString),
      offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      accountId: Schema.optional(AccountId),
      profileId: Schema.optional(BrowserProfileId),
    }),
    success: Schema.Struct({
      reason: Schema.optional(Schema.String),
      guidance: Schema.optional(Schema.String),
      count: Schema.Int,
      matches: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: Schema.String,
          label: Schema.String,
          cards: Schema.Array(Schema.String),
          accountIds: Schema.optional(Schema.Array(AccountId)),
          browserProfileIds: Schema.optional(Schema.Array(BrowserProfileId)),
          purpose: Schema.String,
          value: Schema.optional(Schema.String),
        }),
      ),
    }),
  }),
  "personal-details",
  "Find a shared personal detail",
  { readOnly: true, openWorld: false },
);
const list = metadata(
  Tool.make("scient_accounts_list", {
    ...common,
    description:
      "List accounts and browser profiles for this session: how each may be used and its sign-in state. Using an Off one asks the user to turn it on. Never returns values. preview_open signs in by itself with Allowed saved sign-ins; read its accountsNote.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({
      accounts: Schema.Array(
        Schema.Struct({
          accountId: AccountId,
          name: Schema.String,
          kind: Schema.String,
          sites: Schema.Array(Schema.String),
          username: Schema.optional(Schema.String),
          access: Schema.String,
          readable: Schema.Boolean,
          usage: Schema.Array(Schema.String),
          status: Schema.String,
          signIn: Schema.optional(Schema.String),
          reason: Schema.optional(Schema.String),
          lastWorked: Schema.optional(Schema.String),
          profileId: Schema.optional(Schema.String),
          /** Other rows certainly into the same account. */
          sameAccount: Schema.optional(Schema.Array(AccountId)),
          /** Scient won't sign in by itself until the person does or the saved value changes. */
          held: Schema.optional(Schema.Boolean),
          /** A 2FA key is stored; Scient types its codes. */
          twoFactor: Schema.optional(Schema.Boolean),
          /** How many unused backup codes are stored; only the person's tap uses one. */
          backupCodes: Schema.optional(Schema.Int),
          /** Something wrong with the saved password; the person's row offers Fix. */
          passwordHealth: Schema.optional(Schema.Literals(["leaked", "reused", "weak"])),
          /** What applies in this project and profile, and why when it isn't Allowed. */
          effective: Schema.optional(Schema.Literals(["allowed", "ask", "off"])),
          why: Schema.optional(Schema.String),
        }),
      ),
      profiles: Schema.Array(
        Schema.Struct({
          profileId: BrowserProfileId,
          name: Schema.String,
          email: Schema.optional(Schema.String),
          usage: Schema.Array(Schema.String),
          access: Schema.String,
          scriptSignIn: Schema.Boolean,
        }),
      ),
      /** The person's "Renew sign-ins automatically"; off, renewal only looks. */
      renewAutomatically: Schema.Boolean,
    }),
  }),
  "list",
  "List available accounts",
  { readOnly: true, openWorld: false },
);
const credentials = metadata(
  Tool.make("scient_account_credentials", {
    ...common,
    description:
      "Write a readable account's credentials to private session files. Returns paths and a shell usage hint. A hidden account (website passwords by default) is used through sign_in, fill and request instead.",
    parameters: Schema.Struct({ accountId: AccountId }),
    success: ResultFiles,
  }),
  "credentials",
  "Prepare account credentials",
  { openWorld: false },
);
/** A one-time code as sites send it: digits, sometimes letters or a dash. */
const SignInCode = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{4,12}$/));
const signIn = metadata(
  Tool.make("scient_account_sign_in", {
    ...common,
    // A sign-in that works releases the papers waiting for it.
    dependencies: [
      ...common.dependencies,
      FileSystem.FileSystem,
      Path.Path,
      McpInvocationContext,
      OrchestratorMcpService,
      SecretRequests,
    ],
    description:
      "Sign in with a website or library account on your browser tab, typing stored 2FA codes. When the user asks to be signed in, call this: it shows them the card and waits through a CAPTCHA, passkey or approval. password-rejected and code-rejected are held until the user acts; limited: wait. If the result has `code` and you can read the user's mail, call again with the code from those domains sent after that time; never ask the user for it.",
    parameters: Schema.Struct({
      accountId: AccountId,
      tabId: Schema.optional(PreviewTabId),
      code: Schema.optional(SignInCode),
    }),
    success: Schema.Struct({
      outcome: AccountSignInOutcome,
      message: Schema.optional(Schema.String),
      tabId: Schema.optional(PreviewTabId),
      code: Schema.optional(
        Schema.Struct({ from: Schema.Array(Schema.String), sentAfter: Schema.String }),
      ),
    }),
  }),
  "sign-in",
  "Sign in to an account",
);
const fill = metadata(
  Tool.make("scient_account_fill", {
    ...common,
    description:
      "Type one saved field of a website or library account into your browser tab without showing you the value. For needs-user or failed from scient_account_sign_in on a page you can read: fill the field, then press the page's button. field code with `code` types a code from the user's mail. A refused password: scient_account_add (secret: password).",
    parameters: Schema.Struct({
      accountId: AccountId,
      field: Schema.Literals(["username", "password", "code"]),
      tabId: Schema.optional(PreviewTabId),
      selector: Schema.optional(Schema.String),
      code: Schema.optional(SignInCode),
    }),
    success: Schema.Struct({ filled: Schema.Boolean, message: Schema.optional(Schema.String) }),
  }),
  "fill",
  "Fill a saved sign-in field",
);
const request = metadata(
  Tool.make("scient_account_request", {
    ...common,
    description:
      "Make an HTTPS request to an API account's sites using its hidden key. Read-only accounts permit GET and HEAD. Responses redact credentials; large or binary bodies go to a session file.",
    parameters: Schema.Struct({
      accountId: AccountId,
      method: Schema.String.check(Schema.isPattern(/^[A-Za-z]+$/)),
      url: Schema.String.check(Schema.isMaxLength(4096)),
      headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      body: Schema.optional(Schema.String.check(Schema.isMaxLength(4 * 1024 * 1024))),
    }),
    success: Schema.Struct({
      status: Schema.Int,
      body: Schema.optional(Schema.String),
      path: Schema.optional(Schema.String),
      note: Schema.optional(Schema.String),
    }),
  }),
  "request",
  "Request with an account",
);
const browserSession = metadata(
  Tool.make("scient_account_browser_session", {
    ...common,
    description:
      "Export one site's browser cookies to private Netscape and JSON session files for curl or requests. Pass exactly one of accountId (a website account) or profileId; requires the profile's script sign-ins permission.",
    parameters: Schema.Struct({
      accountId: Schema.optional(AccountId),
      profileId: Schema.optional(BrowserProfileId),
      url: Schema.String.check(Schema.isMaxLength(4096)),
    }).check(
      Schema.makeFilter(
        (input) =>
          (input.accountId === undefined) !== (input.profileId === undefined) ||
          "Choose exactly one account or profile.",
      ),
    ),
    success: ResultFiles,
  }),
  "browser-session",
  "Prepare a browser session",
  { openWorld: false },
);
const check = metadata(
  Tool.make("scient_account_check", {
    ...common,
    description:
      "Check an account without changing or signing in to it: a website in a hidden tab in its profile, other kinds by their saved value.",
    parameters: Schema.Struct({ accountId: AccountId }),
    success: Schema.Struct({
      state: Schema.String,
      reason: Schema.optional(Schema.String),
      lastWorked: Schema.optional(Schema.String),
      profileId: Schema.optional(Schema.String),
      held: Schema.optional(Schema.Boolean),
    }),
  }),
  "check",
  "Check an account",
  { readOnly: true, openWorld: true },
);
const FoundProfile = Schema.Struct({
  profileId: BrowserProfileId,
  name: Schema.String,
  email: Schema.optional(Schema.String),
  result: ProfileResult,
  desktopMissed: Schema.optional(Schema.Boolean),
  account: Schema.optional(Schema.String),
  unverifiedAccount: Schema.optional(Schema.String),
  openUrl: Schema.optional(Schema.String),
});
const FIND_PROFILE_URLS = 10;
const findProfile = metadata(
  Tool.make("scient_account_find_profile", {
    ...common,
    description: `Try up to ${MAX_PROFILE_CHECKS} Allowed profiles, and each one's Google accounts, for url, or for each of urls in one call. Optional ordered IDs in scient_accounts_list.`,
    parameters: Schema.Struct({
      url: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
      urls: Schema.optional(
        Schema.Array(Schema.String.check(Schema.isMaxLength(2048))).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(FIND_PROFILE_URLS),
        ),
      ),
      profileIds: Schema.optional(
        Schema.Array(BrowserProfileId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(MAX_PROFILE_CHECKS),
        ),
      ),
    }).check(
      Schema.makeFilter(
        (input) => (input.url === undefined) !== (input.urls === undefined) || "Pass url or urls.",
      ),
    ),
    success: Schema.Struct({
      profiles: Schema.Array(FoundProfile),
      best: Schema.optional(BrowserProfileId),
      next: Schema.optional(Schema.String),
      skipped: Schema.optional(Schema.Array(Schema.String)),
      profileWarning: Schema.optional(Schema.String),
      uncheckedProfileIds: Schema.optional(Schema.Array(BrowserProfileId)),
      pages: Schema.optional(
        Schema.Array(
          Schema.Struct({
            url: Schema.String,
            best: Schema.optional(BrowserProfileId),
            account: Schema.optional(Schema.String),
            unverifiedAccount: Schema.optional(Schema.String),
            openUrl: Schema.optional(Schema.String),
            profiles: Schema.Array(FoundProfile),
          }),
        ),
      ),
    }),
  }),
  "find-profile",
  "Find a browser profile for a page",
);
const add = metadata(
  Tool.make("scient_account_add", {
    failure: AccountsError,
    dependencies: [
      ...common.dependencies,
      FileSystem.FileSystem,
      Path.Path,
      McpInvocationContext,
      OrchestratorMcpService,
      SecretRequests,
    ],
    description:
      "Keep a key or password in Accounts; use this, not request_secret. api-key: always a new account unless accountId. Without value, the user enters it in a private card you never see. website or university: secret asks for its password or 2FA key; without, the user signs in on its own page. Give the user the returned `open` link.",
    parameters: Schema.Struct({
      kind: Schema.optional(Schema.Literals(["api-key", "website", "university"])).annotate({
        description: "Default api-key.",
      }),
      name: AccountSummary.fields.name.annotate({ description: "The service, e.g. OpenAI." }),
      reason: TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
        description: "What it is for and where to get it.",
      }),
      envName: Schema.optional(EnvironmentVariableName).annotate({
        description: "Variable for commands, e.g. OPENAI_API_KEY.",
      }),
      sites: Schema.optional(Schema.Array(AccountSite).check(Schema.isMaxLength(16))).annotate({
        description: "API hosts the key may be sent to, e.g. api.openai.com.",
      }),
      header: Schema.optional(TrimmedNonEmptyString).annotate({
        description: "Header name when the API doesn't use Authorization: Bearer.",
      }),
      accountId: Schema.optional(AccountId).annotate({
        description: "Replace this account's key, password or 2FA key.",
      }),
      secret: Schema.optional(Schema.Literals(["password", "totp"])).annotate({
        description: "website or university: ask for its password or 2FA key.",
      }),
      placeholder: Schema.optional(TrimmedNonEmptyString),
      value: Schema.optional(Schema.String.check(Schema.isMaxLength(65_536))).annotate({
        description:
          "api-key: the key, when the user gave it in this chat or you created it; saved as is.",
      }),
      site: Schema.optional(AccountSite).annotate({
        description: "website: the site to sign in to, e.g. github.com.",
      }),
      loginUrl: Schema.optional(
        TrimmedNonEmptyString.check(Schema.isPattern(/^https:\/\//)),
      ).annotate({ description: "website: its sign-in page, when not on the site's home page." }),
      username: Schema.optional(Schema.String.check(Schema.isMaxLength(256))).annotate({
        description: "website: who signs in, when the user has several there.",
      }),
      institution: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))).annotate({
        description: "university: its name or email domain, e.g. huji.ac.il.",
      }),
    }),
    success: Schema.Union([
      Schema.Struct({
        status: Schema.Literals(["saved", "exists", "signed-in"]),
        accountId: AccountId,
        usage: Schema.Array(Schema.String),
        open: Schema.optional(Schema.String),
      }),
      Schema.Struct({
        status: Schema.Literals(["turned_off", "linked"]).annotate({
          description:
            "turned_off: the user turned this account off. linked: its key lives in 1Password or Keychain; the user updates it there.",
        }),
        accountId: AccountId,
        name: Schema.String,
      }),
      Schema.Struct({
        status: Schema.Literals(["declined", "cancelled", "timed_out"]),
        note: Schema.String,
      }),
      Schema.Struct({ status: Schema.Literal("unavailable"), message: Schema.String }),
      Schema.Struct({
        status: Schema.Literal("choose").annotate({
          description: "Several universities match: call again with the right one's domain.",
        }),
        universities: Schema.Array(Schema.Struct({ name: Schema.String, domain: Schema.String })),
      }),
    ]),
  }),
  "add",
  "Add an account key",
);
const connectorSetup = metadata(
  Tool.make("scient_connector_setup", {
    failure: AccountsError,
    dependencies: [
      ...common.dependencies,
      McpInvocationContext,
      OrchestratorMcpService,
      SecretRequests,
    ],
    description:
      "Local setup saves plain settings and privately asks for keys or links saved ones. replaceKeys retries rejected keys. Then retry the tool. Hosted setup reports what is missing and who provides it.",
    parameters: Schema.Struct({
      connector: TrimmedNonEmptyString.annotate({ description: "Its MCP server name." }),
      settings: Schema.optional(
        Schema.Record(
          TrimmedNonEmptyString,
          Schema.Union([
            Schema.String.check(Schema.isMaxLength(4096)),
            Schema.Number,
            Schema.Boolean,
          ]),
        ),
      ).annotate({ description: "Plain answers by setting key." }),
      replaceKeys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
      signIn: Schema.optional(TrimmedNonEmptyString).annotate({
        description: "Which Accounts sign-in to use for its site.",
      }),
    }),
    success: Schema.Struct({
      status: Schema.Literals(["ready", "needs"]),
      missing: Schema.Array(Schema.String),
      message: Schema.String,
    }),
  }),
  "connector-setup",
  "Set up a connector",
  { openWorld: false },
);
const connectorDependencies = [
  ...common.dependencies,
  McpInvocationContext,
  WorkspaceBindingResolver,
];
const ConnectorName = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const FolderPath = TrimmedNonEmptyString.check(Schema.isMaxLength(4096)).annotate({
  description: "Full path, or relative to this chat's folder.",
});
const ConnectorStatus = Schema.Literals(AGENT_CONNECTOR_STATUSES);
const connectorList = metadata(
  Tool.make("scient_connector_list", {
    failure: AccountsError,
    dependencies: common.dependencies,
    description:
      "List connections, account labels and setup issues. The here flag means project access and on means enabled. Use the exact connector value. Pass query to find services. Prefer official ones. Gmail and Outlook use the agent's account. Hosts see traffic.",
    parameters: Schema.Struct({
      query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))).annotate({
        description: "e.g. slack.",
      }),
    }),
    success: Schema.Struct({
      connectors: Schema.Array(
        Schema.Struct({
          connector: Schema.String,
          name: Schema.String,
          account: Schema.optional(Schema.String),
          kind: Schema.Literals(["hosted", "local"]),
          host: Schema.optional(Schema.String),
          scope: Schema.Literals(["all-projects", "projects"]),
          here: Schema.Boolean,
          on: Schema.Boolean,
          status: ConnectorStatus,
          lastError: Schema.optional(Schema.String),
          missing: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
      found: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            title: Schema.optional(Schema.String),
            description: Schema.optional(Schema.String),
            host: Schema.optional(Schema.String),
            hosting: Schema.String,
            addable: Schema.Boolean,
            reason: Schema.optional(Schema.String),
            added: Schema.optional(Schema.String),
          }),
        ),
      ),
      message: Schema.optional(Schema.String),
    }),
  }),
  "connector-list",
  "List connectors",
  { readOnly: true, openWorld: true },
);
const connectorAdd = metadata(
  Tool.make("scient_connector_add", {
    failure: AccountsError,
    dependencies: [...connectorDependencies, OrchestratorMcpService, SecretRequests],
    description:
      "Add by catalog name, MCP URL, .mcpb/.zip path or command. Asks for keys and sign-in app details privately. Never ask in chat. Then scient_connector_setup for missing settings, scient_connector_control for sign-in.",
    parameters: Schema.Struct({
      from: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
      args: Schema.optional(Schema.Array(Schema.String)).annotate({
        description: "Runs `from` as a program.",
      }),
      values: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String))).annotate({
        description: "Program variables or URL headers. null asks for a key.",
      }),
      scope: Schema.optional(Schema.Literals(["project", "all"])).annotate({
        description: "This project or all (default).",
      }),
      accountLabel: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).annotate({
        description: "Names a second hosted account. Project scope switches this project to it.",
      }),
    }),
    success: Schema.Struct({
      connector: Schema.String,
      status: ConnectorStatus,
      tools: Schema.Array(Schema.String),
      missing: Schema.Array(Schema.String),
      message: Schema.String,
    }),
  }),
  "connector-add",
  "Add a connector",
);
const connectorControl = metadata(
  Tool.make("scient_connector_control", {
    failure: AccountsError,
    // A restart starts the connector once, with only what the chat's project may use.
    dependencies: connectorDependencies,
    description:
      "Turn on/off, restart a local connector, sign in or remove (30-day undo). Hosted sign-in opens in the user’s browser tab, hidden from preview tools.",
    parameters: Schema.Struct({
      connector: TrimmedNonEmptyString.check(Schema.isMaxLength(120)).annotate({
        description: "Its MCP server name.",
      }),
      action: Schema.Literals(["on", "off", "restart", "sign-in", "remove"]),
    }),
    success: Schema.Struct({
      connector: Schema.String,
      status: ConnectorStatus,
      message: Schema.String,
      signInUrl: Schema.optional(Schema.String),
    }),
  }),
  "connector-control",
  "Control a connector",
);
const connectorCopy = metadata(
  Tool.make("scient_connector_copy", {
    failure: AccountsError,
    dependencies: connectorDependencies,
    description:
      "Load connector-authoring first. name creates a template in connectors/<name>/ here. connector copies an installed local connector there with status, errors and any npm or PyPI code. Then scient_connector_check and scient_connector_save.",
    parameters: Schema.Struct({
      connector: Schema.optional(ConnectorName).annotate({
        description: "Its MCP server name.",
      }),
      name: Schema.optional(ConnectorName).annotate({
        description: "e.g. HUJI Moodle.",
      }),
    }),
    success: Schema.Struct({
      folder: Schema.String,
      connector: Schema.optional(Schema.String),
      status: Schema.optional(ConnectorStatus),
      lastError: Schema.optional(Schema.String),
      problem: Schema.optional(Schema.String),
      missing: Schema.optional(Schema.Array(Schema.String)),
      log: Schema.optional(Schema.String),
      source: Schema.optional(Schema.String),
      manifest: Schema.optional(
        Schema.Struct({
          name: Schema.String,
          version: Schema.String,
          runtime: Schema.String,
          entryPoint: Schema.String,
          settings: Schema.Array(Schema.String),
          signInSite: Schema.optional(Schema.String),
        }),
      ),
    }),
  }),
  "connector-copy",
  "Copy a connector to change",
  { openWorld: false },
);
const connectorCheck = metadata(
  Tool.make("scient_connector_check", {
    failure: AccountsError,
    dependencies: connectorDependencies,
    description:
      "Start a connector folder as Scient would, list its tools, make each call, stop it; installs nothing. connector: use its settings, keys and sign-in. signIn: an Accounts sign-in for the manifest's site. Missing keys are listed in missing; a failure returns the error and error output. connector without folder: tests the installed one, hosted too, and makes calls; that is how to use one added in this chat.",
    parameters: Schema.Struct({
      folder: Schema.optional(FolderPath),
      connector: Schema.optional(ConnectorName),
      signIn: Schema.optional(ConnectorName),
      calls: Schema.optional(
        Schema.Array(
          Schema.Struct({
            tool: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
            arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
          }),
        ).check(Schema.isMaxLength(10)),
      ),
    }),
    success: Schema.Struct({
      ok: Schema.Boolean,
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          description: Schema.optional(Schema.String),
          parameters: Schema.optional(Schema.Unknown),
        }),
      ),
      calls: Schema.Array(
        Schema.Struct({ tool: Schema.String, isError: Schema.Boolean, text: Schema.String }),
      ),
      missing: Schema.Array(Schema.String),
      error: Schema.optional(Schema.String),
      log: Schema.optional(Schema.String),
    }),
  }),
  "connector-check",
  "Check a connector folder",
);
const connectorSave = metadata(
  Tool.make("scient_connector_save", {
    failure: AccountsError,
    dependencies: connectorDependencies,
    description:
      "Install a checked connector folder as the user's own, on for every project. connector: replace that one, keeping its settings, keys and sign-in (a vendor's bundle becomes their copy). The user can undo on its page. needs-setup: call scient_connector_setup.",
    parameters: Schema.Struct({ folder: FolderPath, connector: Schema.optional(ConnectorName) }),
    success: Schema.Struct({
      connector: Schema.String,
      status: ConnectorStatus,
      tools: Schema.Array(Schema.String),
      missing: Schema.Array(Schema.String),
      message: Schema.String,
    }),
  }),
  "connector-save",
  "Save a connector",
  { openWorld: false },
);
const paperDependencies = [
  ...common.dependencies,
  FileSystem.FileSystem,
  Path.Path,
  WorkspaceBindingResolver,
];
const AddToLibrary = Schema.Boolean.annotate({
  description:
    "Defaults to true. File the PDF in the Library. Set false for a file only, even if sourceId is supplied.",
});
const LibrarySourceId = TrimmedNonEmptyString.annotate({
  description: "Attach the PDF to this Library source instead of finding one by DOI.",
});
const paperGet = metadata(
  Tool.make("scient_paper_get", {
    failure: AccountsError,
    dependencies: paperDependencies,
    description:
      "Save a PDF by DOI/link (look up titles first) via open or university access, preferring published. Returns a path or status. If queued, keep working and check scient_papers_status later. Files in the Library by default when permitted. For citations pass the libraryId managing the document's references.bib. Batch: scient_papers_queue.",
    parameters: Schema.Struct({
      doi: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
      url: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
      libraryId: PaperAsked.fields.libraryId,
      addToLibrary: Schema.optional(AddToLibrary),
      sourceId: Schema.optional(LibrarySourceId),
    }),
    success: Schema.Union([
      Schema.Struct({
        status: Schema.Literal("saved"),
        path: Schema.String,
        route: Schema.Literals([
          "saved-before",
          "open-access",
          "publisher",
          "university",
          "library",
        ]),
        published: Schema.Boolean.annotate({
          description: "False for an accepted manuscript or preprint.",
        }),
        version: Schema.optional(PaperVersion),
        title: Schema.optional(Schema.String),
        doi: Schema.optional(Schema.String),
        sourceId: Schema.optional(
          Schema.String.annotate({ description: "The Library source the PDF is on." }),
        ),
        through: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String),
      }),
      Schema.Struct({
        status: Schema.Literals(["not-found", "no-access", "needs-you", "waiting"]),
        message: Schema.String,
      }),
    ]),
  }),
  "paper-get",
  "Get a paper's PDF",
);
const paperQueue = metadata(
  Tool.make("scient_papers_queue", {
    failure: AccountsError,
    dependencies: paperDependencies,
    description:
      "Queue any number of papers, each by DOI or link, and keep working. Scient saves PDFs in papers/ and adds them to the Library by default when permitted. Use saved results from scient_papers_status as they arrive. Leave pending downloads and sign-ins to Scient.",
    parameters: Schema.Struct({
      papers: Schema.Array(
        Schema.Struct({
          doi: PaperAsked.fields.doi,
          url: PaperAsked.fields.url,
          libraryId: PaperAsked.fields.libraryId,
          addToLibrary: Schema.optional(AddToLibrary),
          sourceId: Schema.optional(LibrarySourceId),
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(5000)),
    }),
    success: Schema.Struct({ queued: Schema.Number, message: Schema.optional(Schema.String) }),
  }),
  "paper-queue",
  "Queue papers to fetch",
);
const paperStatus = metadata(
  Tool.make("scient_papers_status", {
    failure: AccountsError,
    dependencies: paperDependencies,
    description:
      "Check status of queued papers: counts and each paper's state, path and reason. Use state=saved now. Continue other work while waiting or needs-you. Do not resubmit or repeat prompts. Report unread papers. Page with nextOffset.",
    parameters: Schema.Struct({
      state: Schema.optional(PaperItemState),
      offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
    success: Schema.Struct({
      waiting: Schema.Number,
      saved: Schema.Number,
      needsYou: Schema.Number,
      notFound: Schema.Number,
      noAccess: Schema.Number,
      items: Schema.Array(
        Schema.Struct({
          state: PaperItemState,
          doi: PaperItem.fields.doi,
          url: PaperItem.fields.url,
          title: PaperItem.fields.title,
          route: PaperItem.fields.route,
          published: PaperItem.fields.published,
          version: PaperItem.fields.version,
          path: PaperItem.fields.path,
          sourceId: PaperItem.fields.sourceId,
          message: PaperItem.fields.message,
        }),
      ),
      nextOffset: Schema.optional(Schema.Number),
    }),
  }),
  "paper-status",
  "Read queued papers",
  { readOnly: true, openWorld: true },
);
const Page = {
  cursor: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
};
const Tighter = {
  access: Schema.optional(Schema.Literals(["ask", "off"])),
  scope: Schema.optional(
    Schema.Array(ProjectId).annotate({ description: "Narrow to these projects only." }),
  ),
};
const ManagedAccount = Schema.Struct({
  accountId: AccountId,
  name: Schema.String,
  kind: Schema.String,
  sites: Schema.Array(Schema.String),
  username: Schema.optional(Schema.String),
  envName: Schema.optional(Schema.String),
  oneSession: Schema.optional(Schema.Boolean),
  access: Schema.String,
  readable: Schema.Boolean,
  scope: Schema.optional(Schema.Array(Schema.String)),
  version: Schema.String,
  signIn: Schema.optional(Schema.String),
  lastWorked: Schema.optional(Schema.String),
});
const accountManage = metadata(
  Tool.make("scient_account_manage", {
    ...common,
    description:
      "Manage a saved account, never its value: get (returns its version), activity, edit (name, a website's username, fewer sites, oneSession: a new sign-in there ends the other session, so Scient won't sign in by itself), controls (tighter only), remove (returns undo), undo, check_all (never signs in), save_offer, pin_task/unpin_task (the task runs as this account; only: this sign-in). Writes take the version from get.",
    parameters: Schema.Struct({
      action: Schema.Literals([
        "get",
        "activity",
        "edit",
        "controls",
        "remove",
        "undo",
        "check_all",
        "save_offer",
        "pin_task",
        "unpin_task",
      ]),
      accountId: Schema.optional(AccountId),
      scheduledTaskId: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
      only: Schema.optional(Schema.Boolean),
      version: Schema.optional(Schema.String),
      name: Schema.optional(AccountSummary.fields.name),
      username: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
      sites: Schema.optional(Schema.Array(AccountSite)),
      oneSession: Schema.optional(Schema.Boolean),
      ...Tighter,
      hidden: Schema.optional(Schema.Literal(true)),
      readOnly: Schema.optional(Schema.Literal(true)),
      undo: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
      ...Page,
    }),
    success: Schema.Struct({
      account: Schema.optional(ManagedAccount),
      entries: Schema.optional(
        Schema.Array(
          Schema.Struct({
            at: Schema.String,
            action: Schema.String,
            outcome: Schema.optional(Schema.String),
            detail: Schema.optional(Schema.String),
            byChat: Schema.optional(Schema.String),
          }),
        ),
      ),
      checked: Schema.optional(
        Schema.Array(
          Schema.Struct({
            accountId: AccountId,
            name: Schema.String,
            state: Schema.String,
            reason: Schema.optional(Schema.String),
          }),
        ),
      ),
      undo: Schema.optional(Schema.String),
      undoUntil: Schema.optional(Schema.String),
      nextCursor: Schema.optional(Schema.Number),
      message: Schema.optional(Schema.String),
    }),
  }),
  "manage",
  "Manage an account",
  { openWorld: false },
);
const browserProfiles = metadata(
  Tool.make("scient_browser_profiles", {
    ...common,
    description:
      "Browser profiles in this session: list, sites (a profile's saved sign-ins), and with the version from list: controls (tighter only), sign_out (a site), clear, remove, transfer (sites into another profile), merge (into another, then remove), fold_main (merge into Main), sources (the user's desktop browser profiles), import (a sourceId's cookies and/or passwords into a new profile or profileId), refresh (re-import a linked profile). undo and status take an operationId; all but an import or refresh can be undone for an hour. An import may wait for the user to allow it: check status.",
    parameters: Schema.Struct({
      action: Schema.Literals([
        "list",
        "sites",
        "controls",
        "sign_out",
        "clear",
        "remove",
        "transfer",
        "merge",
        "fold_main",
        "sources",
        "import",
        "refresh",
        "undo",
        "status",
      ]),
      cookies: Schema.optional(Schema.Boolean),
      passwords: Schema.optional(Schema.Boolean),
      into: Schema.optional(BrowserProfileId),
      mode: Schema.optional(Schema.Literals(["copy", "move"])),
      sites: Schema.optional(Schema.Array(AccountSite).check(Schema.isMaxLength(100))),
      profileId: Schema.optional(BrowserProfileId),
      version: Schema.optional(Schema.String),
      site: Schema.optional(AccountSite),
      operationId: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
      sourceId: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
      ...Tighter,
      scriptSignIn: Schema.optional(Schema.Literal(false)),
      ...Page,
    }),
    success: Schema.Struct({
      profiles: Schema.optional(
        Schema.Array(
          Schema.Struct({
            profileId: BrowserProfileId,
            version: Schema.String,
            name: Schema.String,
            access: Schema.String,
            scope: Schema.optional(Schema.Array(Schema.String)),
            scriptSignIn: Schema.Boolean,
            fromAnotherComputer: Schema.optional(Schema.Boolean),
          }),
        ),
      ),
      sources: Schema.optional(
        Schema.Array(
          Schema.Struct({
            sourceId: Schema.String,
            name: Schema.String,
            email: Schema.optional(Schema.String),
            computer: Schema.String,
            linkedTo: Schema.optional(BrowserProfileId),
            offline: Schema.optional(Schema.Boolean),
          }),
        ),
      ),
      sites: Schema.optional(
        Schema.Array(
          Schema.Struct({
            site: Schema.String,
            accountId: AccountId,
            username: Schema.optional(Schema.String),
            signIn: Schema.optional(Schema.String),
          }),
        ),
      ),
      operation: Schema.optional(
        Schema.Struct({
          operationId: Schema.String,
          kind: Schema.String,
          undoUntil: Schema.String,
          server: Schema.optional(Schema.String),
          desktop: Schema.optional(Schema.String),
          notCopied: Schema.optional(Schema.Array(Schema.String)),
          stopped: Schema.optional(Schema.String),
          undone: Schema.optional(Schema.Boolean),
          keptSince: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
      /** The profile an import made. */
      profileId: Schema.optional(BrowserProfileId),
      openIn: Schema.optional(Schema.Array(Schema.String)),
      nextCursor: Schema.optional(Schema.Number),
      message: Schema.optional(Schema.String),
    }),
  }),
  "browser-profiles",
  "Manage browser profiles",
  { openWorld: false },
);
export const ScientAccountsToolkit = Toolkit.make(
  personalDetails,
  list,
  accountManage,
  browserProfiles,
  credentials,
  signIn,
  fill,
  request,
  browserSession,
  check,
  findProfile,
  add,
  connectorSetup,
  connectorList,
  connectorAdd,
  connectorControl,
  connectorCopy,
  connectorCheck,
  connectorSave,
  paperGet,
  paperQueue,
  paperStatus,
);

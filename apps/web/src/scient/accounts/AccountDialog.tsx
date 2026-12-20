import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "~/state/server";
import { keyUseLabel, keyUseLink, referencedKeyUses } from "./keyUses";
import { Link } from "@tanstack/react-router";
import { extensionsInventory } from "~/scient/extensions/extensionsState";
import { useEnvironmentQuery } from "~/state/query";
import {
  ACCOUNTS_PROTOCOL_2,
  ACCOUNTS_PROTOCOL_7,
  ACCOUNTS_PROTOCOL_8,
  ACCOUNTS_PROTOCOL_9,
  ACCOUNTS_PROTOCOL_10,
  ACCOUNTS_PROTOCOL_13,
  defaultAccountControls,
  type AccountAccess,
  ACCOUNTS_PROTOCOL_1,
  AccountSaveInput,
  PROVIDER_DISPLAY_NAMES,
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  type AccountDetails,
  type AccountId,
  type ApiKeyAuth,
  type AccountSecretInput,
  type AccountSecretSummary,
  type AccountsSnapshot,
  type AccountSummary,
  type AccountWriteStore,
  type EnvironmentId,
  type KeychainCandidatesResult,
} from "@t3tools/contracts";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  GlobeIcon,
  KeyRoundIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { toastManager } from "~/components/ui/toast";
import { PasswordReveal } from "./PasswordReveal";
import { wrongAccountField } from "./accountsView";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { DiscoveryList, DiscoveryListRow } from "~/components/ui/discovery-list";
import {
  hujiAccount,
  hujiSetupDetails,
  localPassword,
  universityChoices,
  samePeer,
  HUJI_SIGN_IN_FIELDS,
  universityPassword,
  passwordWritePlan,
} from "@t3tools/shared/scientLoginIdentity";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { ACCESS_LABELS } from "./AccountControls";
import { NativeSelect } from "~/components/ui/select";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readLocalApi } from "~/localApi";
import { ExtensionIcon } from "../extensions/ExtensionRow";
import { passwordFindingLabel } from "@t3tools/shared/scientSignInPage";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { AccountLogo } from "./AccountLogo";
import { UniversityPicker, UniversityProfiles } from "./University";
import { accountsState } from "./accountsState";
import {
  CLI_LOGIN_COMMANDS,
  KIND_LABELS,
  accountCatalogue,
  accountCatalogueGroups,
  accountIconUrl,
  accountManagePage,
  catalogueDetails,
  libraryLinkTemplate,
  recognizeAccountKey,
  secretFields,
  type CatalogueEntry,
} from "./accountsView";
import { CliPasswordPicker } from "./CliPasswordStores";
import { SaveStores } from "./SaveStores";
import { useAccountBrowser } from "./useAccountBrowser";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { HujiSetup } from "./HujiSetup";
import { useSignIn } from "./useSignIn";
import { useAccountCommand } from "./useAccounts";

const decodeSave = Schema.decodeOption(AccountSaveInput);

export function AccountField({
  label,
  action,
  children,
}: {
  label: string;
  /** A small trailing control on the label line, outside the label element. */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return action ? (
    <div className="grid gap-1.5 text-sm">
      <div className="flex items-center justify-between gap-3">
        <Label render={<span aria-hidden />}>{label}</Label>
        {action}
      </div>
      <label className="grid">
        <span className="sr-only">{label}</span>
        {children}
      </label>
    </div>
  ) : (
    <label className="grid gap-1.5 text-sm">
      <Label render={<span />}>{label}</Label>
      {children}
    </label>
  );
}

const FIELD_LABELS: Readonly<Record<string, string | Msg>> = {
  SCIENT_SECRET: msg("Secret value"),
  password: msg("Password"),
  totp: msg("2FA key"),
  recovery: msg("Backup codes"),
  token: msg({ context: "an API key, the secret value" })`Key`,
  clientCert: msg("Client certificate"),
  clientKey: msg("Client key"),
  caCert: msg("CA certificate"),
};
const OPTIONAL_FIELDS = new Set(["totp", "recovery", "clientCert", "clientKey", "caCert"]);

type ValueSource = AccountSecretSummary["source"]["type"];
const LINK_LABELS: Readonly<Record<Exclude<ValueSource, "scient">, string>> = {
  bitwarden: msg("Bitwarden item"),
  "proton-pass": msg("Proton Pass item"),
  keychain: msg("Keychain item"),
  "1password": msg("1Password item"),
  "custom-model": msg("Custom models key"),
};

function SecretField({
  field,
  saved,
  snapshot,
  environmentId,
  onChange,
  inputRef,
  onKeyPaste,
  reveal,
}: {
  /** Show and Copy belong to the saved value, never an unsaved draft. */
  reveal?: ReactNode;
  inputRef?: (node: HTMLInputElement | null) => void;
  onKeyPaste?: ((value: string) => boolean) | undefined;
  field: string;
  saved?: AccountSecretSummary | undefined;
  snapshot: AccountsSnapshot;
  environmentId: EnvironmentId;
  onChange: (input: AccountSecretInput | undefined) => void;
}) {
  const [editingValue, setEditingValue] = useState(false);
  const [source, setSource] = useState<ValueSource>(saved?.source.type ?? "scient");
  const [service, setService] = useState(
    saved?.source.type === "keychain" ? saved.source.service : "",
  );
  const [account, setAccount] = useState(
    saved?.source.type === "keychain" ? saved.source.account : "",
  );
  const [reference, setReference] = useState(
    saved?.source.type === "1password" ? saved.source.reference : "",
  );
  const [connection, setConnection] = useState(
    saved?.source.type === "custom-model" ? saved.source.connectionId : "",
  );
  const [candidates, setCandidates] = useState<KeychainCandidatesResult | null>(null);
  const load = useAccountCommand(accountsState.keychainCandidates, environmentId);
  const gt = useGT();
  const messages = useMessages();
  const fieldLabel = FIELD_LABELS[field];
  const label = fieldLabel ? messages(fieldLabel) : field;
  const links: ReadonlyArray<Exclude<ValueSource, "scient">> = [
    ...(snapshot.stores.cli ? (["bitwarden", "proton-pass"] as const) : []),
    ...(snapshot.stores.keychain.available ? (["keychain"] as const) : []),
    ...(snapshot.stores.onePassword.state === "connected" ? (["1password"] as const) : []),
    ...(field === "token" && snapshot.customModelKeys.length > 0
      ? (["custom-model"] as const)
      : []),
  ];
  const changed = (next: ValueSource) => {
    setSource(next);
    onChange(
      next === saved?.source.type ||
        next === "scient" ||
        next === "bitwarden" ||
        next === "proton-pass"
        ? undefined
        : next === "keychain"
          ? { type: next, service, account }
          : next === "1password"
            ? { type: next, reference }
            : { type: next, connectionId: connection },
    );
    if (next === "keychain")
      void load({}).then((result) => {
        if (result.ok) setCandidates(result.value);
      });
  };
  return (
    <div className="grid gap-1.5 text-sm">
      <div className="flex items-center justify-between gap-3">
        <Label render={<span />}>
          {label}
          {source !== "scient" ? (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {messages(LINK_LABELS[source])}
            </span>
          ) : null}
        </Label>
        {source !== "scient" && reveal}
        {links.length > 0 ? (
          <Menu>
            <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
              {source === "scient" ? gt`Use existing` : gt`Change`}
              <ChevronDownIcon aria-hidden className="-me-1 size-3 shrink-0 opacity-50" />
            </MenuTrigger>
            <MenuPopup align="end">
              {source !== "scient" ? (
                <MenuItem onClick={() => changed("scient")}>
                  <T>Enter a value</T>
                </MenuItem>
              ) : null}
              {links
                .filter((link) => link !== source)
                .map((link) => (
                  <MenuItem key={link} onClick={() => changed(link)}>
                    {messages(LINK_LABELS[link])}
                  </MenuItem>
                ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {source === "scient" ? (
        <div className="flex min-w-0 items-center gap-1">
          <Input
            ref={inputRef}
            onPaste={(event) => {
              if (onKeyPaste?.(event.clipboardData.getData("text"))) event.preventDefault();
            }}
            aria-label={label}
            type="password"
            autoComplete="off"
            placeholder={
              saved
                ? field === "password"
                  ? "••••••••"
                  : gt`Saved`
                : OPTIONAL_FIELDS.has(field)
                  ? gt`Optional`
                  : undefined
            }
            onChange={(event) => {
              setEditingValue(!!event.target.value);
              onChange(undefined);
            }}
          />
          {reveal && !editingValue && (
            <div className="flex max-w-[60%] shrink-0 items-center">{reveal}</div>
          )}
        </div>
      ) : source === "keychain" ? (
        candidates?.listed ? (
          <div className="grid gap-2">
            <Input
              type="search"
              aria-label={gt`Search keychain`}
              placeholder={gt`Search keychain`}
              onChange={(event) => {
                const query = event.target.value.trim();
                void load(query ? { query } : {}).then((result) => {
                  if (result.ok) setCandidates(result.value);
                });
              }}
            />
            <NativeSelect
              aria-label={gt`Keychain item`}
              value={String(
                candidates.candidates.findIndex(
                  (item) => item.service === service && item.account === account,
                ),
              )}
              onChange={(event) => {
                const item = candidates.candidates[Number(event.target.value)];
                if (item) {
                  setService(item.service);
                  setAccount(item.account);
                  onChange({ type: "keychain", service: item.service, account: item.account });
                }
              }}
            >
              <option value="-1" disabled>
                {gt`Choose an item`}
              </option>
              {candidates.candidates.map((item, index) => (
                <option key={`${item.service}:${item.account}`} value={index}>
                  {item.label ?? `${item.service} · ${item.account}`}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Input
              aria-label={gt`Keychain service`}
              placeholder={gt({ context: "keychain item service name" })`Service`}
              value={service}
              onChange={(event) => {
                setService(event.target.value);
                onChange({ type: "keychain", service: event.target.value, account });
              }}
            />
            <Input
              aria-label={gt`Keychain account`}
              placeholder={gt({ context: "keychain item account name" })`Account`}
              value={account}
              onChange={(event) => {
                setAccount(event.target.value);
                onChange({ type: "keychain", service, account: event.target.value });
              }}
            />
          </div>
        )
      ) : source === "bitwarden" || source === "proton-pass" ? (
        <CliPasswordPicker
          key={source}
          store={source}
          environmentId={environmentId}
          onChange={onChange}
        />
      ) : source === "1password" ? (
        <Input
          aria-label={gt`1Password reference`}
          placeholder="op://vault/item/field"
          value={reference}
          onChange={(event) => {
            setReference(event.target.value);
            onChange({ type: "1password", reference: event.target.value });
          }}
        />
      ) : (
        <NativeSelect
          aria-label={gt`Custom models key`}
          value={connection}
          onChange={(event) => {
            setConnection(event.target.value);
            onChange({ type: "custom-model", connectionId: event.target.value });
          }}
        >
          <option value="" disabled>
            {gt`Choose a connection`}
          </option>
          {snapshot.customModelKeys.map((key) => (
            <option key={key.connectionId} value={key.connectionId}>
              {key.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </div>
  );
}

function SitesField({
  sites,
  onChange,
}: {
  sites: ReadonlyArray<string>;
  onChange: (sites: ReadonlyArray<string>) => void;
}) {
  const [draft, setDraft] = useState(sites.join(", "));
  const gt = useGT();
  return (
    <AccountField label={gt`Site`}>
      <Input
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(event.target.value.split(",").map(normalizedSite).filter(Boolean));
        }}
        placeholder="example.com"
      />
    </AccountField>
  );
}

/** A typed site as Accounts keeps it: an address keeps only its origin, a host stays bare. */
function normalizedSite(text: string) {
  const site = text.trim().toLowerCase().replace(/\/+$/, "");
  if (!site.includes("://")) return site.split("/")[0] ?? "";
  return URL.canParse(site) ? new URL(site).origin : site;
}

function DetailsFields({
  details,
  onChange,
}: {
  details: AccountDetails;
  onChange: (details: AccountDetails) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <>
      {"sites" in details ? (
        <SitesField sites={details.sites} onChange={(sites) => onChange({ ...details, sites })} />
      ) : null}
      {details.kind === "website" ? (
        <AccountField label={gt`Username`}>
          <Input
            value={details.username ?? ""}
            autoComplete="off"
            onChange={(event) => onChange({ ...details, username: event.target.value })}
          />
        </AccountField>
      ) : null}
      {details.kind === "database" ? (
        <>
          {(
            [
              ["host", msg({ context: "database server address" })`Host`],
              ["database", msg("Database")],
              ["user", msg({ context: "database user name" })`User`],
            ] as const
          ).map(([field, label]) => (
            <AccountField key={field} label={messages(label)}>
              <Input
                value={details[field]}
                onChange={(event) => onChange({ ...details, [field]: event.target.value })}
              />
            </AccountField>
          ))}
          <AccountField label={gt`Port`}>
            <Input
              type="number"
              value={details.port}
              onChange={(event) => onChange({ ...details, port: Number(event.target.value) })}
            />
          </AccountField>
          <AccountField label="SSL">
            <NativeSelect
              value={details.sslmode ?? "prefer"}
              onChange={(event) =>
                onChange({ ...details, sslmode: event.target.value as typeof details.sslmode })
              }
            >
              {["disable", "prefer", "require", "verify-ca", "verify-full"].map((mode) => (
                <option key={mode}>{mode}</option>
              ))}
            </NativeSelect>
          </AccountField>
        </>
      ) : null}
    </>
  );
}

function MoreOptionsFields({
  snapshot,
  details,
  onChange,
}: {
  details: AccountDetails;
  onChange: (details: AccountDetails) => void;
  snapshot: AccountsSnapshot;
}) {
  const profiles = resolveBrowserProfiles(
    useClientSettings((settings) => settings.browserProfiles),
  );
  const gt = useGT();
  const university =
    (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_13 && universityDetails(details);
  return (
    <>
      {details.kind === "website" ? (
        // The profile it signs in is shown: two logins of one site differ by it.
        <AccountField label={university ? gt`Sign-in profile` : gt`Browser profile`}>
          <NativeSelect
            value={details.profileId ?? (university ? DEFAULT_BROWSER_PROFILE_ID : "")}
            onChange={(event) => {
              const { profileId: _, ...rest } = details;
              onChange(event.target.value ? { ...details, profileId: event.target.value } : rest);
            }}
          >
            {!university && <option value="">{gt`New tabs profile`}</option>}
            {profiles
              .filter((profile) => profile.kind !== "incognito")
              .map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
          </NativeSelect>
        </AccountField>
      ) : null}
      {university && !university.oneSession && (
        <UniversityProfiles
          home={university.profileId ?? DEFAULT_BROWSER_PROFILE_ID}
          records={snapshot.profiles}
          value={university.universityProfiles ?? []}
          onChange={(universityProfiles) => onChange({ ...university, universityProfiles })}
        />
      )}
      {details.kind === "website" ? (
        <details className="grid gap-3">
          <summary className="cursor-pointer text-sm text-muted-foreground">
            <T>More options</T>
          </summary>
          <div className="grid gap-4 pt-3">
            <AccountField label={gt`Sign-in address`}>
              <Input
                value={details.loginUrl ?? ""}
                onChange={(event) => {
                  const { loginUrl: _, ...rest } = details;
                  onChange(
                    event.target.value ? { ...details, loginUrl: event.target.value } : rest,
                  );
                }}
                placeholder={gt`Optional`}
              />
            </AccountField>
            {universityDetails(details) ? (
              <AccountField label={gt`Library link`}>
                <Input
                  value={details.proxyUrl ?? ""}
                  onChange={(event) => onChange({ ...details, proxyUrl: event.target.value })}
                  onBlur={(event) =>
                    onChange({ ...details, proxyUrl: libraryLinkTemplate(event.target.value) })
                  }
                  placeholder={gt`Paste a link from your library`}
                />
              </AccountField>
            ) : null}
          </div>
        </details>
      ) : null}
      {details.kind === "api-key" ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">
            <T>More options</T>
          </summary>
          <div className="grid gap-4 pt-3">
            <AccountField label={gt`Environment variable`}>
              <Input
                value={details.envName ?? ""}
                onChange={(event) => {
                  const { envName: _, ...rest } = details;
                  onChange(event.target.value ? { ...details, envName: event.target.value } : rest);
                }}
              />
            </AccountField>
            <AccountField label={gt`Authentication`}>
              <NativeSelect
                value={details.auth.type}
                onChange={(event) => {
                  const type = event.target.value as typeof details.auth.type;
                  onChange({
                    ...details,
                    auth:
                      type === "bearer"
                        ? { type }
                        : type === "basic"
                          ? { type, username: "" }
                          : { type, name: "" },
                  });
                }}
              >
                <option value="bearer">
                  {gt({ context: "HTTP authentication scheme" })`Bearer`}
                </option>
                <option value="header">
                  {gt({ context: "API key sent in an HTTP header" })`Header`}
                </option>
                <option value="basic">
                  {gt({ context: "HTTP authentication scheme" })`Basic`}
                </option>
                <option value="query">
                  {gt({ context: "API key sent as a URL query parameter" })`Query`}
                </option>
              </NativeSelect>
            </AccountField>
            {details.auth.type !== "bearer" ? (
              <AccountField
                label={details.auth.type === "basic" ? gt`Username` : gt`Parameter name`}
              >
                <Input
                  value={"name" in details.auth ? details.auth.name : details.auth.username}
                  onChange={(event) =>
                    onChange({
                      ...details,
                      auth:
                        details.auth.type === "basic"
                          ? { ...details.auth, username: event.target.value }
                          : {
                              type: details.auth.type === "query" ? "query" : "header",
                              name: event.target.value,
                            },
                    })
                  }
                />
              </AccountField>
            ) : null}
          </div>
        </details>
      ) : null}
    </>
  );
}

/** A login left without a name is called by its site. */
const nameOrSite = (name: string, details: AccountDetails) =>
  name.trim() || (details.kind === "website" ? (details.sites[0] ?? "").slice(0, 80) : "");

/** A new key's editor, pre-filled for the use that asked for it. */
export interface InitialApiKey {
  readonly name: string;
  readonly envName?: string;
  readonly customModelProtocol?: "openai-completions" | "openai-responses" | "anthropic-messages";
  readonly sites?: ReadonlyArray<string>;
  /** How the use sends the key; Bearer unless named. */
  readonly auth?: ApiKeyAuth;
}

export function AccountDialog({
  environmentId,
  snapshot,
  account,
  canWrite,
  onClose,
  initialApiKey,
  onSaved,
  onHujiReady,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  account: AccountSummary | null;
  canWrite: boolean;
  onClose: () => void;
  initialApiKey?: InitialApiKey;
  onSaved?: (accountId: AccountId) => void;
  onHujiReady?: (accountId: AccountId) => void;
}) {
  const openBrowser = useAccountBrowser(environmentId);
  const signIn = useSignIn(environmentId);
  const newTabProfileId =
    useClientSettings((settings) => settings.browserDefaultProfileId) ?? DEFAULT_BROWSER_PROFILE_ID;
  const [guiding, setGuiding] = useState(false);
  const local = useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId);
  const [connecting, setConnecting] = useState(false);
  const configuredProfiles = useClientSettings((settings) => settings.browserProfiles);
  const searchUrlTemplate = useClientSettings(resolveSearchUrlTemplate);
  const profiles = resolveBrowserProfiles(configuredProfiles);
  const [signedSites, setSignedSites] = useState<
    ReadonlyArray<{ domain: string; profileId: string; profileName: string }>
  >([]);
  const [keychain, setKeychain] = useState<KeychainCandidatesResult | null>(null);
  const loadKeychain = useAccountCommand(accountsState.keychainCandidates, environmentId);
  const loadKeychainStable = useStableCallback(loadKeychain);
  const secretInputs = useRef(new Map<string, HTMLInputElement>());
  const profileKey = JSON.stringify(
    profiles.filter((profile) => profile.kind !== "incognito").map(({ id, name }) => [id, name]),
  );
  // Keyed on profile ids and names, so a rebuilt profile list doesn't refetch in a loop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read only domain metadata from native browser profiles when the picker opens.
  useEffect(() => {
    let active = true;
    void Promise.all(
      (JSON.parse(profileKey) as Array<[string, string]>)
        .map(([id, name]) => ({ id, name }))
        .map(async (profile) => {
          const sites = await window.desktopBridge?.accounts
            ?.signedInSites(profile.id, environmentId)
            .catch(() => []);
          return (sites ?? []).map(({ domain }) => ({
            domain,
            profileId: profile.id,
            profileName: profile.name,
          }));
        }),
    ).then((sites) => {
      if (active) setSignedSites(sites.flat());
    });
    return () => {
      active = false;
    };
  }, [environmentId, profileKey]);
  const focusEmptyField = useStableCallback((node: HTMLDivElement | null) => {
    const inputs = node?.querySelectorAll<HTMLInputElement>("input");
    const first = [...(inputs ?? [])].find(
      (input) => !input.value && !input.closest("details:not([open])"),
    );
    first?.focus();
  });
  const [query, setQuery] = useState("");
  const [secretAccess, setSecretAccess] = useState<AccountAccess>(
    defaultAccountControls("cli-login").access,
  );
  const [details, setDetails] = useState<AccountDetails | null>(
    account?.details ??
      (initialApiKey
        ? {
            kind: "api-key",
            sites: initialApiKey.sites ?? [],
            auth:
              initialApiKey.auth ??
              (initialApiKey.customModelProtocol === "anthropic-messages"
                ? { type: "header", name: "x-api-key" }
                : { type: "bearer" }),
            ...(initialApiKey.envName ? { envName: initialApiKey.envName } : {}),
            ...(initialApiKey.customModelProtocol ? { purpose: "custom-models" } : {}),
          }
        : null),
  );
  const [name, setName] = useState(account?.name ?? initialApiKey?.name ?? "");
  const [secrets, setSecrets] = useState<Record<string, AccountSecretInput>>({});
  const [saveTo, setSaveTo] = useState<ReadonlyArray<AccountWriteStore>>([{ type: "scient" }]);
  const [error, setError] = useState<string | false>(false);
  const [busy, setBusy] = useState(false);
  const save = useAccountCommand(accountsState.save, environmentId);
  const putBack = useAccountCommand(accountsState.putBackPassword, environmentId);
  const removeVersion = useAccountCommand(accountsState.removePasswordVersion, environmentId);
  const restoreVersion = useAccountCommand(accountsState.restorePasswordVersion, environmentId);
  const gt = useGT();
  const messages = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const inventory = useEnvironmentQuery(extensionsInventory({ environmentId, input: {} }));
  const universityFinding =
    account && universityDetails(account.details)
      ? snapshot.passwordHealth?.find((entry) => entry.accountId === account.accountId)?.finding
      : undefined;
  const usedBy = account
    ? (referencedKeyUses(
        {
          keyConsumers: snapshot.keyConsumers,
          accounts: snapshot.accounts,
          keyLinks: snapshot.keyLinks,
          instances: settings?.providerInstances,
          driverName: (driver) =>
            PROVIDER_DISPLAY_NAMES[driver as keyof typeof PROVIDER_DISPLAY_NAMES] ?? driver,
          connectors: inventory.data?.connectors,
          keyRefusals: snapshot.keyRefusals,
          textGenerators: settings?.textGenerators,
          libraryKeys: settings?.scientSources?.keys,
        },
        messages,
      ).get(account.accountId) ?? [])
    : [];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce local keychain metadata discovery and discard stale responses.
  useEffect(() => {
    if (details || !query.trim() || !snapshot.stores.keychain.available) return;
    let active = true;
    const timer = setTimeout(() => {
      void loadKeychainStable({ query: query.trim().slice(0, 128) }).then((result) => {
        if (active && result.ok) setKeychain(result.value);
      });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [details, query, snapshot.stores.keychain.available, loadKeychainStable]);
  const recognizePaste = (value: string) => {
    const entry = recognizeAccountKey(value);
    if (!entry) return false;
    const nextDetails = catalogueDetails(entry);
    flushSync(() => {
      setSecrets({});
      setQuery("");
      setName(entry.name);
      setDetails(nextDetails);
    });
    const field = secretFields(nextDetails)[0];
    const input = field ? secretInputs.current.get(field) : undefined;
    if (input) input.value = value.trim();
    return true;
  };
  const typedSite = query
    .trim()
    .replace(/^https?:\/\//, "")
    .split("/")[0]!
    .toLowerCase();
  const choose = (entry: CatalogueEntry | null, kind: "website" | "api-key" = "website") => {
    if (entry && "university" in entry) return setConnecting(true);
    const details = catalogueDetails(entry, entry ? "" : typedSite);
    setDetails(
      !entry && kind === "api-key"
        ? { kind: "api-key", sites: typedSite ? [typedSite] : [], auth: { type: "bearer" } }
        : details,
    );
    setName(entry?.name ?? query.trim());
  };
  const expandedHuji = (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_10;
  const setupEligible = expandedHuji ? hujiSetupDetails : hujiAccount;
  const currentAccount = snapshot.accounts.find((row) => row.accountId === account?.accountId);
  const choices =
    account && details?.kind === "website" && details.institution
      ? universityChoices(details, account.accountId, snapshot.accounts)
      : [];
  // History acts on the saved selection, never on unsaved checkbox changes.
  const restorePlan =
    account?.secrets.password?.history?.length &&
    universityPassword(snapshot.accounts, account.accountId)
      ? passwordWritePlan(snapshot.accounts, account.accountId)
      : undefined;
  const selectedPeers = details?.kind === "website" ? (details.passwordPeers ?? []) : [];
  const stalePeers = selectedPeers.filter(
    (p) =>
      !choices.some(
        (group) =>
          group.some((peer) => samePeer(p, peer)) &&
          group.every((peer) => selectedPeers.some((s) => samePeer(s, peer))),
      ),
  );
  const submit = async () => {
    if (!canWrite || !details || busy) return;
    const fieldSecrets = { ...secrets };
    for (const [field, input] of secretInputs.current) {
      if (input.value)
        fieldSecrets[field] = {
          type: "scient",
          value: field === "hujiId" ? input.value.trim() : input.value,
        };
    }
    if (details.kind === "website" && details.hujiOtp) {
      const id = fieldSecrets.hujiId;
      const legacyId =
        account?.details.kind === "website" &&
        account.details.hujiOtp &&
        details.username === account.details.username &&
        /^\d+$/.test(details.username ?? "");
      if (
        id ? id.type !== "scient" || !/^\d+$/.test(id.value) : !account?.secrets.hujiId && !legacyId
      ) {
        setError(messages(msg("Enter your ID number using digits only.")));
        return;
      }
      for (const field of ["hujiPin", "hujiKey"]) {
        if (!fieldSecrets[field] && !account?.secrets[field]) {
          setError(messages(msg("Enter your HUJI PIN and authenticator key.")));
          return;
        }
      }
    }
    if (
      details.kind === "website" &&
      details.passwordPeers?.some(
        (peer) =>
          account?.details.kind !== "website" ||
          !account.details.passwordPeers?.some((old) => samePeer(old, peer)),
      ) &&
      fieldSecrets.password?.type !== "scient"
    ) {
      setError(messages(msg("Enter the university password to start sharing it.")));
      return;
    }
    const input = decodeSave({
      ...(account?.details.kind === "website" &&
      account.details.hujiOtp &&
      details.kind === "website" &&
      !details.hujiOtp
        ? { removeHujiOtp: true }
        : {}),
      ...(!account && details.kind === "cli-login" && details.simpleSecret
        ? { controls: { ...defaultAccountControls("cli-login"), access: secretAccess } }
        : {}),
      ...(account ? { accountId: account.accountId } : {}),
      name: nameOrSite(name, details),
      details,
      secrets: Object.fromEntries(
        Object.entries(fieldSecrets).map(([field, input]) => [
          field,
          input.type === "scient" &&
          !HUJI_SIGN_IN_FIELDS.some((key) => key === field) &&
          !(details.kind === "api-key" && details.speechOnly)
            ? { ...input, saveTo }
            : input,
        ]),
      ),
    });
    if (Option.isNone(input)) {
      // Name the field to fix; the draft stays as typed.
      const field = wrongAccountField(name, details);
      setError(field ? messages(field) : messages(msg("Check the account fields.")));
      return;
    }
    setBusy(true);
    setError(false);
    const result = await save(input.value);
    setBusy(false);
    if (result.ok) {
      setSecrets({});
      onSaved?.(result.value.accountId);
      // Each copy that didn't take the new password says so; it needs attention on its row.
      const [first, ...rest] = result.value.warnings ?? [];
      if (first)
        toastManager.add({
          type: "warning",
          title: first,
          ...(rest.length ? { description: rest.join(" ") } : {}),
        });
      onClose();
    }
  };
  if (connecting)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogPopup data-accounts-dialog>
          <DialogHeader>
            <DialogTitle>
              <T>University library</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <UniversityPicker environmentId={environmentId} autoFocus onChosen={onClose} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <DialogTitle>{account ? gt`Edit account` : gt`Add an account`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {details === null ? (
              <>
                <Input
                  autoFocus
                  type="search"
                  aria-label={gt`Find an account`}
                  placeholder={gt`Search or enter a website address`}
                  value={query}
                  onPaste={(event) => {
                    if (recognizePaste(event.clipboardData.getData("text"))) event.preventDefault();
                  }}
                  onChange={(event) => {
                    setKeychain(null);
                    setQuery(event.target.value);
                  }}
                />
                <DiscoveryList>
                  {(snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_7 ? (
                    <DiscoveryListRow
                      icon={
                        <ExtensionIcon
                          name="Secret"
                          glyph={KeyRoundIcon}
                          environmentId={environmentId}
                        />
                      }
                      title={gt`Secret`}
                      description={gt`Save a value for use in scripts`}
                      onClick={() => {
                        setName("");
                        setDetails({
                          kind: "cli-login",
                          tool: "other",
                          simpleSecret: {},
                          variables: [{ name: "SCIENT_SECRET", secret: true }],
                        });
                      }}
                    />
                  ) : null}
                  {accountCatalogueGroups.map((group) => {
                    const entries = accountCatalogue.filter(
                      (entry) =>
                        group.entries.some((name) => name === entry.name) &&
                        `${entry.name} ${entry.site}`
                          .toLowerCase()
                          .includes(query.trim().toLowerCase()),
                    );
                    return entries.length ? (
                      <div key={group.name}>
                        <div className="px-3 pb-1 pt-3 text-xs text-muted-foreground">
                          {messages(group.name)}
                        </div>
                        {entries.map((entry) => (
                          <DiscoveryListRow
                            key={entry.name}
                            icon={
                              <CatalogueIcon
                                name={entry.name}
                                site={entry.site}
                                environmentId={environmentId}
                              />
                            }
                            title={entry.name}
                            description={messages(KIND_LABELS[entry.kind])}
                            onClick={() => choose(entry)}
                          />
                        ))}
                      </div>
                    ) : null;
                  })}
                  {query.trim() &&
                  !accountCatalogue.some(
                    (entry) =>
                      entry.name.toLowerCase() === query.trim().toLowerCase() ||
                      entry.site === typedSite,
                  ) ? (
                    <>
                      {signedSites
                        .filter((site) => site.domain.includes(typedSite))
                        .map((site) => (
                          <DiscoveryListRow
                            key={`${site.profileId}:${site.domain}`}
                            icon={
                              <CatalogueIcon
                                name={site.domain}
                                site={site.domain}
                                environmentId={environmentId}
                                fallback={GlobeIcon}
                              />
                            }
                            title={site.domain}
                            description={gt`Signed in on ${{ profile: site.profileName }}`}
                            onClick={() => {
                              setName(site.domain);
                              setDetails({
                                kind: "website",
                                sites: [site.domain],
                                profileId: site.profileId,
                              });
                            }}
                          />
                        ))}
                      {(keychain?.candidates ?? []).map((item) => {
                        const site = item.service.replace(/^https?:\/\//, "").split("/")[0]!;
                        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(site)) return null;
                        return (
                          <DiscoveryListRow
                            key={`${item.service}:${item.account}`}
                            icon={
                              <CatalogueIcon
                                name={site}
                                site={site}
                                environmentId={environmentId}
                                fallback={GlobeIcon}
                              />
                            }
                            title={item.label ?? site}
                            description={gt`In your Keychain`}
                            onClick={() => {
                              setName(site);
                              setDetails({
                                kind: "website",
                                sites: [site],
                                username: item.account,
                              });
                              setSecrets({
                                password: {
                                  type: "keychain",
                                  service: item.service,
                                  account: item.account,
                                },
                              });
                            }}
                          />
                        );
                      })}
                    </>
                  ) : null}
                  <DiscoveryListRow
                    icon={
                      <ExtensionIcon
                        name="Website"
                        glyph={GlobeIcon}
                        environmentId={environmentId}
                      />
                    }
                    title={query.trim() || gt`Any website`}
                    description={messages(KIND_LABELS.website)}
                    onClick={() => choose(null)}
                  />
                  <DiscoveryListRow
                    icon={
                      <ExtensionIcon
                        name="API key"
                        glyph={KeyRoundIcon}
                        environmentId={environmentId}
                      />
                    }
                    title={query.trim() || gt`Any API key`}
                    description={messages(KIND_LABELS["api-key"])}
                    onClick={() => choose(null, "api-key")}
                  />
                  {query.trim() ? (
                    <DiscoveryListRow
                      icon={
                        <ExtensionIcon
                          name="Search"
                          glyph={SearchIcon}
                          environmentId={environmentId}
                        />
                      }
                      description={gt`Open in Scient browser`}
                      title={gt`Search the web for '${{ query: query.trim() }}'`}
                      onClick={() => {
                        // Searched like the browser's address bar, with its search engine.
                        let url: string;
                        try {
                          url = resolveAddressBarInput(query, searchUrlTemplate);
                        } catch {
                          return;
                        }
                        void openBrowser(url).then((opened) => {
                          if (opened) onClose();
                        });
                      }}
                    />
                  ) : null}
                </DiscoveryList>
              </>
            ) : (
              <div className="grid gap-4" ref={focusEmptyField}>
                {!account && details.kind === "cli-login" && CLI_LOGIN_COMMANDS[details.tool] ? (
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <code className="text-xs text-muted-foreground">
                      {CLI_LOGIN_COMMANDS[details.tool]}
                    </code>
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      onClick={() => {
                        void navigator.clipboard.writeText(CLI_LOGIN_COMMANDS[details.tool]!);
                      }}
                    >
                      <T>Copy</T>
                    </Button>
                  </div>
                ) : null}
                <AccountField
                  label={gt`Name`}
                  action={
                    !account &&
                    details.kind === "website" &&
                    (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_1 ? (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={
                          !canWrite ||
                          !details.sites[0] ||
                          details.profileId === "incognito" ||
                          busy
                        }
                        onClick={async () => {
                          setBusy(true);
                          // A row for the sign-in, which goes again if nothing comes of it.
                          const saved = await save({
                            name: nameOrSite(name, details),
                            details: {
                              ...details,
                              profileId: details.profileId ?? newTabProfileId,
                              origin: "browser-session",
                            },
                            secrets: {},
                          });
                          const opened =
                            saved.ok &&
                            (await signIn(saved.value.accountId, { made: saved.value }));
                          setBusy(false);
                          if (opened) onClose();
                        }}
                      >
                        <T>Sign in with the browser</T>
                        <ArrowUpRightIcon aria-hidden className="-me-1 size-3 opacity-60" />
                      </Button>
                    ) : !account &&
                      details.kind === "api-key" &&
                      accountManagePage(details.sites) ? (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => {
                          void readLocalApi()?.shell.openExternal(
                            accountManagePage(details.sites)!.url,
                          );
                        }}
                      >
                        <T>Get a key</T>
                        <ArrowUpRightIcon aria-hidden className="-me-1 size-3 opacity-60" />
                      </Button>
                    ) : null
                  }
                >
                  <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={80}
                  />
                </AccountField>
                <DetailsFields details={details} onChange={setDetails} />
                {details.kind === "cli-login" && details.simpleSecret ? (
                  <AccountField label={gt`Identifier (optional)`}>
                    <Input
                      autoComplete="off"
                      maxLength={256}
                      value={details.simpleSecret.identifier ?? ""}
                      onChange={(event) =>
                        setDetails({
                          ...details,
                          simpleSecret: { ...details.simpleSecret, identifier: event.target.value },
                        })
                      }
                    />
                  </AccountField>
                ) : null}
                {usedBy.length ? (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Used by{" "}
                      <Var>
                        {usedBy.map((use, index) => (
                          <Fragment
                            key={`${use.href}:${use.consumerId ?? use.link?.variable ?? index}`}
                          >
                            {index > 0 ? ", " : null}
                            <Link {...keyUseLink(use, environmentId)} className="underline">
                              {keyUseLabel(use, messages)}
                            </Link>
                          </Fragment>
                        ))}
                      </Var>
                    </T>
                  </p>
                ) : null}
                {account &&
                (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_8 &&
                details.kind === "website" &&
                details.institution ? (
                  <>
                    {setupEligible(details) || details.hujiOtp ? (
                      <>
                        {(snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_9 &&
                        setupEligible(account.details) ? (
                          <>
                            <Button
                              variant="outline"
                              disabled={!canWrite || busy}
                              onClick={() => {
                                if (
                                  name !== account.name ||
                                  JSON.stringify(details) !== JSON.stringify(account.details) ||
                                  Object.keys(secrets).length ||
                                  [...secretInputs.current.values()].some((field) => field.value)
                                ) {
                                  setError(
                                    gt`Save or discard your edits before setting up HUJI codes.`,
                                  );
                                  return;
                                }
                                setError(false);
                                setGuiding(true);
                              }}
                            >
                              {account.secrets.hujiKey
                                ? gt`Manage sign-in`
                                : gt`Sign in automatically`}
                            </Button>
                            {guiding && currentAccount && setupEligible(currentAccount.details) ? (
                              <HujiSetup
                                key={account.accountId}
                                environmentId={environmentId}
                                account={currentAccount}
                                snapshot={snapshot}
                                accountsProtocol={snapshot.accountsProtocol ?? 0}
                                canEnroll={
                                  local &&
                                  !!window.desktopBridge?.accounts?.enrollHuji &&
                                  !!snapshot.pendingFeatures?.includes("page-seal")
                                }
                                onClose={() => setGuiding(false)}
                                onSaved={() => {
                                  setGuiding(false);
                                  onHujiReady?.(account.accountId);
                                  onSaved?.(account.accountId);
                                  onClose();
                                }}
                              />
                            ) : null}
                          </>
                        ) : null}
                        {(snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_9 &&
                        setupEligible(account.details) ? (
                          account.details.kind === "website" && account.details.hujiOtp ? (
                            details.hujiOtp ? (
                              <Button
                                variant="ghost-muted"
                                size="xs"
                                onClick={() => {
                                  const { hujiOtp: _, ...rest } = details;
                                  setDetails(rest);
                                }}
                              >{gt`Turn off automatic sign-in`}</Button>
                            ) : (
                              <p className="text-xs text-muted-foreground">{gt`Saving removes the ID number, PIN and setup key.`}</p>
                            )
                          ) : null
                        ) : (
                          <>
                            <AccountField label={gt`University sign-in method`}>
                              <NativeSelect
                                aria-label={gt`University sign-in method`}
                                value={details.hujiOtp ?? ""}
                                onChange={(event) => {
                                  const { hujiOtp: _, ...rest } = details;
                                  setDetails(
                                    event.target.value
                                      ? { ...rest, hujiOtp: event.target.value === "30" ? 30 : 60 }
                                      : rest,
                                  );
                                }}
                              >
                                <option value="">{gt`Password`}</option>
                                <option value="30">{gt`HUJI PIN + code every 30 seconds`}</option>
                                <option value="60">{gt`HUJI PIN + code every 60 seconds`}</option>
                              </NativeSelect>
                            </AccountField>
                            {details.hujiOtp ? (
                              <>
                                <p className="text-xs text-muted-foreground">{gt`Keep your usual username above. Only Scient stores your ID number, PIN and setup key.`}</p>
                                {HUJI_SIGN_IN_FIELDS.map((field) => (
                                  <div
                                    key={field}
                                    className={
                                      field === "hujiKey"
                                        ? undefined
                                        : "mx-auto w-full max-w-56 [&_[data-slot=label]]:justify-center"
                                    }
                                  >
                                    <AccountField
                                      label={
                                        field === "hujiId"
                                          ? gt`ID number (ת״ז)`
                                          : field === "hujiPin"
                                            ? gt`HUJI PIN`
                                            : gt`HUJI authenticator setup key`
                                      }
                                    >
                                      <Input
                                        focusTone={field === "hujiId" ? "neutral" : "default"}
                                        type={field === "hujiId" ? "text" : "password"}
                                        autoComplete={field === "hujiId" ? "off" : "new-password"}
                                        inputMode={field === "hujiKey" ? undefined : "numeric"}
                                        dir="ltr"
                                        className={
                                          field === "hujiKey" ? undefined : "[&_input]:text-center"
                                        }
                                        placeholder={
                                          account.secrets[field]
                                            ? gt`Saved. Type to replace`
                                            : undefined
                                        }
                                        ref={(node) => {
                                          if (node) secretInputs.current.set(field, node);
                                          else secretInputs.current.delete(field);
                                        }}
                                      />
                                    </AccountField>
                                  </div>
                                ))}
                              </>
                            ) : account.details.kind === "website" && account.details.hujiOtp ? (
                              <p className="text-xs text-muted-foreground">{gt`Saving removes the ID number, PIN and setup key.`}</p>
                            ) : null}
                          </>
                        )}
                      </>
                    ) : null}
                    {details.hujiOtp ? (
                      <p className="text-xs text-muted-foreground">{gt`Your regular password and 2FA key below stay separate from HUJI codes.`}</p>
                    ) : null}
                    {selectedPeers.length > 0 && !localPassword(account) && (
                      <p role="status" className="text-xs text-muted-foreground">
                        {account.controls.access === "off"
                          ? gt`Password sharing is paused while access is off.`
                          : gt`Password sharing is paused. Check this account or uncheck the linked logins.`}
                      </p>
                    )}
                    {stalePeers.length ? (
                      <Button
                        variant="outline"
                        onClick={() =>
                          setDetails({
                            ...details,
                            passwordPeers: selectedPeers.filter((p) => !stalePeers.includes(p)),
                          })
                        }
                      >
                        <T>Stop sharing with changed or unavailable logins</T>
                      </Button>
                    ) : null}
                    {choices.length > 0 && (
                      <details open={selectedPeers.length > 0} className="grid gap-2">
                        <summary className="cursor-pointer text-sm">{gt`Share password with other logins`}</summary>
                        {choices.map((group) => {
                          const selected = group.every((peer) =>
                            selectedPeers.some((s) => samePeer(s, peer)),
                          );
                          if (
                            !selected &&
                            (account.secrets.password?.copies?.length ||
                              group.some((peer) =>
                                stalePeers.some((s) => s.accountId === peer.accountId),
                              ))
                          )
                            return null;
                          const profile = group
                            .map(
                              (peer) =>
                                profiles.find((p) => p.id === peer.profileId)?.name ??
                                gt`Other profile`,
                            )
                            .join(", ");
                          const { origin, tenant } = group[0]!;
                          const site = new URL(origin).host;
                          const accountPath = tenant === "/" ? "" : tenant;
                          return (
                            <label
                              key={group[0]!.accountId}
                              className="flex items-center gap-2 text-sm wrap-anywhere"
                            >
                              <Checkbox
                                checked={selected}
                                onCheckedChange={(checked) => {
                                  const others = selectedPeers.filter(
                                    (s) => !group.some((p) => samePeer(s, p)),
                                  );
                                  setDetails({
                                    ...details,
                                    passwordPeers: checked ? [...others, ...group] : others,
                                  });
                                }}
                              />
                              <span className="grid min-w-0">
                                <span>
                                  <span className="sr-only">{gt`Share password with`} </span>
                                  {site} · {profile}
                                </span>
                                {accountPath && (
                                  <span
                                    className="text-xs break-all text-muted-foreground"
                                    dir="ltr"
                                  >
                                    {accountPath}
                                  </span>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </details>
                    )}
                    {details.passwordPeers?.length ? (
                      <p className="text-xs text-muted-foreground">{gt`Enter the password below to share it across the listed profiles. Sessions stay separate.`}</p>
                    ) : null}
                  </>
                ) : null}
                {secretFields(details).map((field) => (
                  <Fragment
                    key={`${details.kind}:${details.kind === "cli-login" ? details.tool : ""}:${field}`}
                  >
                    <SecretField
                      field={field}
                      {...(account?.details.kind === "website" &&
                      field === "password" &&
                      (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_2 &&
                      account.secrets.password
                        ? {
                            reveal: (
                              <PasswordReveal
                                // A new password, from anywhere, hides what was shown of the old.
                                key={account.updatedAt}
                                environmentId={environmentId}
                                accountId={account.accountId}
                                field="password"
                              />
                            ),
                          }
                        : {})}
                      saved={
                        account?.secrets[field] ??
                        (secrets[field]?.type === "keychain"
                          ? { source: secrets[field] }
                          : undefined)
                      }
                      inputRef={(node) => {
                        if (!node) {
                          secretInputs.current.delete(field);
                          return;
                        }
                        secretInputs.current.set(field, node);
                      }}
                      onKeyPaste={
                        details.kind === "api-key" ||
                        (details.kind === "cli-login" && !details.simpleSecret)
                          ? recognizePaste
                          : undefined
                      }
                      environmentId={environmentId}
                      snapshot={snapshot}
                      onChange={(input) =>
                        setSecrets((current) => {
                          const next = { ...current };
                          if (input) next[field] = input;
                          else delete next[field];
                          return next;
                        })
                      }
                    />
                    {field === "password" && account?.secrets.password?.passwordOrigin && (
                      <p className="text-xs text-muted-foreground">
                        {[
                          account.secrets.password.passwordOrigin === "import"
                            ? gt`Imported`
                            : gt`Saved in Scient`,
                          account.secrets.password.changedAt &&
                            formatRelativeTimeLabel(
                              account.secrets.password.changedAt,
                              undefined,
                              messages,
                            ),
                          account.secrets.password.refusedAt
                            ? gt`Rejected`
                            : account.secrets.password.verifiedAt
                              ? gt`Verified`
                              : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    {field === "password" && universityFinding ? (
                      <p className="text-xs text-muted-foreground">
                        {messages(FIELD_LABELS.password!)} ·{" "}
                        {passwordFindingLabel(universityFinding, messages)}
                      </p>
                    ) : null}
                    {field === "password" &&
                    account &&
                    (account.secrets.password?.history ||
                      account.secrets.password?.removedVersions) ? (
                      <>
                        {restorePlan?.incomplete ? (
                          <p className="text-xs text-muted-foreground">{gt`Review sharing in the university login before restoring a password.`}</p>
                        ) : restorePlan?.copies.length ? (
                          <p className="text-xs text-muted-foreground wrap-anywhere">
                            <T>
                              Restoring a password also updates{" "}
                              <Var>
                                {restorePlan.copies
                                  .map((row) => {
                                    const id =
                                      row.details.kind === "website"
                                        ? (row.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
                                        : undefined;
                                    const profile = profiles.find((p) => p.id === id)?.name;
                                    return profile ? `${row.name} (${profile})` : row.name;
                                  })
                                  .join(", ")}
                              </Var>
                              .
                            </T>
                          </p>
                        ) : null}
                        {(account.secrets.password?.history ?? []).map((earlier) => (
                          <div
                            key={earlier.version}
                            className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
                          >
                            <T>
                              Previous password ·{" "}
                              <Var>
                                {earlier.savedAt
                                  ? formatRelativeTimeLabel(earlier.savedAt, undefined, messages)
                                  : ""}
                              </Var>
                            </T>
                            <span className="flex items-center gap-1">
                              <PasswordReveal
                                key={account.updatedAt}
                                environmentId={environmentId}
                                accountId={account.accountId}
                                field="version"
                                version={earlier.version}
                              />
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                disabled={busy || restorePlan?.incomplete}
                                onClick={() =>
                                  void putBack({
                                    accountId: account.accountId,
                                    ...(restorePlan?.copies.length
                                      ? {
                                          sharedWith: restorePlan.copies.map(
                                            (row) => row.accountId,
                                          ),
                                        }
                                      : {}),
                                    version: earlier.version,
                                  })
                                }
                              >
                                {gt`Use this one`}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                disabled={busy}
                                onClick={() =>
                                  void removeVersion({
                                    accountId: account.accountId,
                                    version: earlier.version,
                                  })
                                }
                              >
                                {gt`Remove`}
                              </Button>
                            </span>
                          </div>
                        ))}
                        {/* Each removal keeps its own Undo until it ends (the server lists them). */}
                        {(account.secrets.password?.removedVersions ?? []).map(({ undoId }) => (
                          <div
                            key={undoId}
                            className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
                          >
                            <T>Password removed</T>
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={busy}
                              onClick={() => void restoreVersion({ undoId })}
                            >
                              {gt`Undo`}
                            </Button>
                          </div>
                        ))}
                      </>
                    ) : field === "password" &&
                      (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_2 &&
                      account?.secrets.password?.previousAt ? (
                      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                        <T>
                          Previous password ·{" "}
                          <Var>
                            {formatRelativeTimeLabel(
                              account.secrets.password.previousAt,
                              undefined,
                              messages,
                            )}
                          </Var>
                        </T>
                        <PasswordReveal
                          key={account.updatedAt}
                          environmentId={environmentId}
                          accountId={account.accountId}
                          field="previous"
                        />
                      </div>
                    ) : null}
                  </Fragment>
                ))}
                {details.kind === "cli-login" && details.simpleSecret ? (
                  <>
                    <AccountField label={gt`Note (optional, not secret)`}>
                      <Input
                        autoComplete="off"
                        maxLength={1000}
                        value={details.simpleSecret.note ?? ""}
                        onChange={(event) =>
                          setDetails({
                            ...details,
                            simpleSecret: { ...details.simpleSecret, note: event.target.value },
                          })
                        }
                      />
                    </AccountField>
                    {!account ? (
                      <AccountField label={gt`Agent access`}>
                        <NativeSelect
                          value={secretAccess}
                          onChange={(event) => setSecretAccess(event.target.value as AccountAccess)}
                        >
                          {(["allowed", "ask", "off"] as const).map((access) => (
                            <option key={access} value={access}>
                              {messages(ACCESS_LABELS[access])}
                            </option>
                          ))}
                        </NativeSelect>
                      </AccountField>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      <T>
                        With access, agents can read this value in a private file as SCIENT_SECRET.
                      </T>
                    </p>
                  </>
                ) : details.kind === "api-key" && details.speechOnly ? null : (
                  <MoreOptionsFields snapshot={snapshot} details={details} onChange={setDetails} />
                )}
                {secretFields(details).length > 0 &&
                !(details.kind === "api-key" && details.speechOnly) ? (
                  <SaveStores
                    kept={account ? Object.values(account.secrets)[0] : undefined}
                    stores={snapshot.stores}
                    selected={saveTo}
                    onChange={setSaveTo}
                  />
                ) : null}
              </div>
            )}
            {error ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        {details ? (
          <DialogFooter>
            {!account && !initialApiKey ? (
              <div className="me-auto">
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDetails(null);
                    setSecretAccess(defaultAccountControls("cli-login").access);
                    setSaveTo([{ type: "scient" }]);
                    setSecrets({});
                    setError(false);
                  }}
                >
                  <T>Back</T>
                </Button>
              </div>
            ) : null}
            <Button variant="outline" disabled={busy} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button disabled={!canWrite || busy} onClick={() => void submit()}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function CatalogueIcon({
  name,
  site,
  environmentId,
  fallback,
}: {
  readonly name: string;
  readonly site?: string | undefined;
  readonly environmentId: EnvironmentId;
  /** Arbitrary sites have no brand entry; a plain glyph beats the extension placeholder. */
  readonly fallback?: LucideIcon;
}) {
  const iconUrl = accountIconUrl(site ? [site] : [], name);
  return iconUrl ? (
    <AccountLogo src={iconUrl} className="size-10 rounded-[25%]" />
  ) : (
    <ExtensionIcon name={name} glyph={fallback} environmentId={environmentId} />
  );
}

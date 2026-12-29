import { extensionSearchTerms, rankExtensions } from "@t3tools/shared/scientExtensionSearch";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import type { MessageResolver } from "../../i18n/messages";
import {
  ACCOUNT_SERVICES,
  type AccountService,
  type AccountServiceAlternativeLink,
  accountServiceAlternatives,
  accountServiceSearchText,
  accountServicesFrom,
  accountServiceTagline,
  isAccountRoute,
  telegramClaudeDescription,
} from "./accountServices";
import {
  AboutCard,
  DetailLayout,
  DetailHeader,
  DetailSection,
  RELATED_EXTENSION_LINK_CLASS,
  RelatedExtension,
} from "./ExtensionDetailPages";
import { codexPluginCompatibility, listLabels } from "./extensionsView";
import { ConnectService } from "./ConnectService";
import { ExtensionRow } from "./ExtensionRow";
import { ExtensionsPage, MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { ServiceAgents, useAccountService } from "./ServiceAgents";
import { WhatsAppDetail, WhatsAppServiceItem } from "./WhatsAppSetup";

export function AccountServiceItem({ service }: { readonly service: AccountService }) {
  return service.scientSetup === "whatsapp" ? (
    <WhatsAppServiceItem service={service} />
  ) : (
    <AgentAccountServiceItem service={service} />
  );
}

function AgentAccountServiceItem({ service }: { readonly service: AccountService }) {
  const messages = useMessages();
  const access = useAccountService(service);
  return (
    <ExtensionRow
      target={{ kind: "account", serviceId: service.id }}
      name={service.name}
      audience={access.audience}
      tagline={accountServiceTagline(service, messages) || undefined}
      trailing={<ConnectService service={service} access={access} />}
    />
  );
}

/** The services in `category` that match `query`, best first. */
export function accountServicesFor(
  category: string | undefined,
  query: string,
  resolve: MessageResolver,
): AccountService[] {
  return rankExtensions(
    ACCOUNT_SERVICES.filter(
      (service) => category === undefined || service.categories.some((entry) => entry === category),
    ),
    extensionSearchTerms(query),
    (service) => accountServiceSearchText(service, resolve),
  );
}

function AgentAccountServiceSetup({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const { routes, open, providers } = useAccountService(service);
  if (!routes.length && accountServiceAlternatives(service, providers).length) return null;

  const accountRoutes = routes.filter(isAccountRoute);
  // An unavailable agent's row offers its account's page itself, so it is not offered twice.
  const pageOf = (family: "chatgpt" | "claude") => {
    const ofFamily = accountRoutes.filter((route) => route.family === family);
    return ofFamily.some((route) => route.state === "unavailable") ? undefined : ofFamily[0]?.page;
  };
  const chatgptPage = pageOf("chatgpt");
  const claudePage = pageOf("claude");
  return (
    <DetailSection title={gt`Your agents`}>
      <ServiceAgents service={service} showPluginLink />
      <div className="flex flex-wrap gap-2">
        {chatgptPage ? (
          <Button variant="ghost-muted" size="sm" onClick={() => open(chatgptPage)}>
            <ExternalLinkIcon aria-hidden />
            <T>Manage in ChatGPT</T>
          </Button>
        ) : null}
        {claudePage ? (
          <Button variant="ghost-muted" size="sm" onClick={() => open(claudePage)}>
            <ExternalLinkIcon aria-hidden />
            <T>Manage on claude.ai</T>
          </Button>
        ) : null}
      </div>
    </DetailSection>
  );
}

/** An alternative's link, styled as a related extension's, with the service's own icon. */
function AlternativeLink({
  link,
  iconName,
}: {
  readonly link: AccountServiceAlternativeLink;
  readonly iconName: string;
}) {
  const messages = useMessages();
  const content = <RelatedExtension name={messages(link.label)} iconName={iconName} />;
  switch (link.kind) {
    case "server":
      return (
        <Link
          to="/settings/extensions/item/server/$"
          params={{ _splat: link.name }}
          className={RELATED_EXTENSION_LINK_CLASS}
        >
          {content}
        </Link>
      );
    case "store":
      return (
        <Link
          to="/settings/extensions/item/store/$instanceId/$entryId"
          params={{ instanceId: link.instanceId, entryId: link.entryId }}
          className={RELATED_EXTENSION_LINK_CLASS}
        >
          {content}
        </Link>
      );
    case "provider-plugin":
      return (
        <Link
          to="/settings/extensions/item/provider/$instanceId/plugin/$pluginId"
          params={{ instanceId: link.instanceId, pluginId: link.pluginId }}
          className={RELATED_EXTENSION_LINK_CLASS}
        >
          {content}
        </Link>
      );
  }
}

/** Telegram works through a bot the person makes first, whichever option they choose. */
function TelegramBotSetup() {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-fit items-center gap-1.5 text-start text-sm text-muted-foreground transition-colors hover:text-foreground">
        <T>Set up a bot</T>
        <ChevronRightIcon
          aria-hidden
          className="size-4 transition-transform group-data-[panel-open]:rotate-90 rtl:-scale-x-100 rtl:group-data-[panel-open]:scale-x-100"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <p className="pt-1.5 text-sm text-muted-foreground">
          <T>
            In Telegram, send /newbot to @BotFather. For GhostPaw, enter the token in the connector
            setup. For Claude Code, use /telegram:configure in the terminal.
          </T>
        </p>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** Other extensions for the same service, each its own page; absent when none applies here. */
function MoreOptions({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const { providerInventory, providers } = useExtensionsEnvironment();
  const links = accountServiceAlternatives(
    service,
    providerInventory.providers.length > 0 ? providerInventory.providers : providers,
  );
  if (links.length === 0) return null;
  return (
    <DetailSection title={gt`More options`}>
      <div className="grid gap-1">
        {links.map((link) => (
          <AlternativeLink
            key={link.kind === "server" ? link.name : `${link.kind}:${link.instanceId}`}
            link={link}
            iconName={service.name}
          />
        ))}
      </div>
    </DetailSection>
  );
}

function TelegramOptions({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <>
      <DetailSection title={gt`Let agents post to Telegram`}>
        <MutedLine>{messages(service.description)}</MutedLine>
        {accountServiceAlternatives(service, []).map((link) => (
          <AlternativeLink key={link.label.toString()} link={link} iconName={service.name} />
        ))}
      </DetailSection>
      <DetailSection title={gt`Text Claude from Telegram`}>
        <MutedLine>{messages(telegramClaudeDescription)}</MutedLine>
        <ServiceAgents service={service} showPluginLink />
      </DetailSection>
      <TelegramBotSetup />
    </>
  );
}

function AccountServiceDetail({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  const messages = useMessages();
  const telegram = service.id === "telegram";
  const compatibility = telegram
    ? undefined
    : service.stores?.codex
      ? codexPluginCompatibility(service.stores.codex, messages, Boolean(service.stores.claude))
      : service.stores?.claude
        ? listLabels(["Claude Code", "Scient Agent"], messages)
        : undefined;
  return (
    <DetailLayout
      back="installed"
      header={
        <DetailHeader
          name={service.name}
          tagline={accountServiceTagline(service, messages) || undefined}
          actions={null}
        />
      }
      description={telegram ? undefined : messages(service.description)}
    >
      {telegram ? (
        <TelegramOptions service={service} />
      ) : (
        <>
          <AgentAccountServiceSetup service={service} />
          <MoreOptions service={service} />
        </>
      )}
      {compatibility || service.websiteUrl ? (
        <AboutCard
          rows={[
            compatibility ? [gt`Works with`, compatibility] : null,
            service.websiteUrl
              ? [gt`Website`, service.websiteUrl.replace(/^https:\/\//, "")]
              : null,
          ]}
        />
      ) : null}
    </DetailLayout>
  );
}

/** Gmail and the like by their own id, any other ChatGPT app once the agents report it. */
function AccountServiceDetailContent({
  serviceId,
  retry,
}: {
  readonly serviceId: string;
  readonly retry: () => void;
}) {
  const gt = useGT();
  const { providerInventory, providers } = useExtensionsEnvironment();
  const service = accountServicesFrom(
    providerInventory.providers.length > 0 ? providerInventory.providers : providers,
  ).find((candidate) => candidate.id === serviceId);
  if (service)
    return service.scientSetup === "whatsapp" ? (
      <WhatsAppDetail service={service} />
    ) : (
      <AccountServiceDetail service={service} />
    );
  if (providerInventory.readDenied) return <MutedLine>{providerInventory.errors[0]}</MutedLine>;
  if (providerInventory.phase === "partial" || providerInventory.phase === "error")
    return (
      <div className="flex items-center gap-2">
        <MutedLine>
          <T>Unavailable</T>
        </MutedLine>
        <Button size="xs" variant="ghost-muted" onClick={retry}>
          <T>Check again</T>
        </Button>
      </div>
    );
  return (
    <MutedLine>
      {providerInventory.phase === "ready" ? gt`Not found.` : gt`Reading your agents…`}
    </MutedLine>
  );
}

export function AccountServiceDetailPage({ serviceId }: { readonly serviceId: string }) {
  const [attempt, setAttempt] = useState(0);
  const hasScientSetup = ACCOUNT_SERVICES.some(
    (service) => service.id === serviceId && service.scientSetup !== undefined,
  );
  return (
    <ExtensionsPage key={attempt} loadProviderInventory={!hasScientSetup}>
      <AccountServiceDetailContent serviceId={serviceId} retry={() => setAttempt((n) => n + 1)} />
    </ExtensionsPage>
  );
}

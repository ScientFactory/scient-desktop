import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderInputIcon,
  PlusIcon,
  PlugIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";

import { useMcpServerDialog } from "../../components/settings/McpServerDialog";
import { useEnvironment } from "../../state/environments";
import { useCanAddSettingsServer } from "./extensionActions";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { AddConnectorDialog } from "./AddConnectorDialog";
import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";
import { MAKE_CONNECTOR_PROMPT, useConnectorAgentChat } from "./connectorAgentChat";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import type { ExtensionKind } from "./extensionsView";

type Shown = { readonly step: "choose" } | { readonly step: "web"; readonly url: string };

/**
 * The one way in for anything not in the catalog. As a button it is a small "Add" menu: create a
 * connector with an agent, or bring a skill, connector or plugin from a file, a folder, a web
 * address, pasted text or another app. The advanced server form keeps its own permission.
 * With only one choice the button opens it directly. The link sits under Discover search results.
 */
export function AddYourOwn({
  variant = "button",
  kind,
}: {
  readonly variant?: "button" | "link";
  /** The tab it is on: Skills offers other agents' skills first. */
  readonly kind?: ExtensionKind | undefined;
}) {
  const gt = useGT();
  const addLabel = gt({ context: "verb, adds an extension" })`Add`;
  const { environmentId, canWrite, callbackOrigin } = useExtensionsEnvironment();
  const startChat = useConnectorAgentChat(environmentId);
  const mayConfigure = useCanAddSettingsServer();
  const configure = mayConfigure && variant === "button" && kind !== "skills";
  const settings = useEnvironment(environmentId)?.serverConfig?.settings.mcpServers;
  const serverDialog = useMcpServerDialog({
    environmentId,
    names: new Set(Object.keys(settings ?? {})),
    refusesStaleChanges: true,
  });
  const create =
    variant === "button" && kind !== "skills" && startChat !== undefined
      ? () => void startChat(MAKE_CONNECTOR_PROMPT, "make")
      : undefined;
  const [shown, setShown] = useState<Shown | null>(null);
  const onOpenChange = (open: boolean) => {
    if (!open) setShown(null);
  };
  const open = () => setShown({ step: "choose" });
  return (
    <>
      {configure ? serverDialog.dialog : null}
      {variant === "button" && (create || configure) ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="outline"
                disabled={!canWrite && !configure}
                aria-label={addLabel}
              />
            }
          >
            <PlusIcon aria-hidden />
            {addLabel}
            <ChevronDownIcon aria-hidden className="-me-1 size-3.5 opacity-60" />
          </MenuTrigger>
          <MenuPopup align="end" className="w-max">
            {create ? (
              <MenuItem disabled={!canWrite} onClick={create}>
                <PlugIcon aria-hidden />
                <T>Create a connector with an agent</T>
              </MenuItem>
            ) : null}
            <MenuItem disabled={!canWrite} onClick={open}>
              <FolderInputIcon aria-hidden />
              <T>Add from a file, folder or link</T>
            </MenuItem>
            {configure ? (
              <MenuItem onClick={serverDialog.add}>
                <SlidersHorizontalIcon aria-hidden />
                <T>Configure MCP server…</T>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : variant === "button" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!canWrite}
          onClick={open}
          aria-label={addLabel}
        >
          <PlusIcon aria-hidden />
          {addLabel}
        </Button>
      ) : (
        <Button
          size="xs"
          variant="ghost-muted"
          className="-ms-2"
          disabled={!canWrite}
          onClick={open}
        >
          <T>Not here? Add your own</T>
        </Button>
      )}
      {shown?.step === "choose" ? (
        <AddLocalConnectorDialog
          open
          onOpenChange={onOpenChange}
          environmentId={environmentId}
          entry={null}
          kind={kind}
          onWebAddress={(url) => setShown({ step: "web", url })}
        />
      ) : null}
      {shown?.step === "web" ? (
        <AddConnectorDialog
          open
          onOpenChange={onOpenChange}
          environmentId={environmentId}
          entry={null}
          callbackOrigin={callbackOrigin}
          initialUrl={shown.url}
          onBack={open}
        />
      ) : null}
    </>
  );
}

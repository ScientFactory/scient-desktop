import {
  AuthProvidersManageScope,
  McpServerName,
  type McpServerConfig,
  type McpServers,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useOptionalSettingsScope } from "../../components/settings/SettingsScopeContext";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/select";
import { ensureLocalApi } from "../../localApi";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ActionError, commandFailureMessage } from "./ExtensionsFeedback";
import { ExtensionsSection, SectionAction, useExtensionsEnvironment } from "./ExtensionsPage";

const validName = Schema.is(McpServerName);
const stringArray = Schema.is(Schema.Array(Schema.String));

/** The environment settings record stays the owner. Managed connectors keep their own accounts and grants. */
export function SharedMcpServers() {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const environment = useEnvironment(environmentId);
  const scope = useOptionalSettingsScope()?.scope;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [editing, setEditing] = useState<{ name?: string } | null>(null);
  if (
    environment?.serverConfig?.mcpServerSettings !== true ||
    scope?.kind === "project" ||
    scope?.kind === "checkout"
  )
    return null;
  const servers = environment.serverConfig.settings.mcpServers;
  const editable = canManage && environment.connection.phase === "connected";
  const entries = Object.entries(servers).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0 && !editable) return null;
  return (
    <ExtensionsSection
      title={gt("Environment MCP servers")}
      action={
        editable ? (
          <SectionAction icon={PlusIcon} onClick={() => setEditing({})}>
            {gt("Add MCP server")}
          </SectionAction>
        ) : undefined
      }
    >
      {entries.map(([name, config]) => (
        <div key={name} className="flex items-center justify-between gap-3 border-b py-2 text-sm">
          <span className="min-w-0 break-all">{name}</span>
          <span className="ms-auto text-muted-foreground">
            {config.enabled ? gt("On") : gt("Off")}
          </span>
          {editable ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setEditing({ name })}
              aria-label={gt("Edit {name}", { name })}
            >
              <T>Edit</T>
            </Button>
          ) : null}
        </div>
      ))}
      {editable &&
      editing &&
      (editing.name === undefined || Object.hasOwn(servers, editing.name)) ? (
        <ServerDialog
          key={editing.name ?? ""}
          name={editing.name}
          servers={servers}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </ExtensionsSection>
  );
}

function ServerDialog({
  name,
  servers,
  onClose,
}: {
  name: string | undefined;
  servers: McpServers;
  onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const existing = name === undefined ? undefined : servers[name];
  const [original] = useState(existing);
  const transport = original?.transport;
  const hasVariables =
    transport?.type === "http" ? transport.headers.length > 0 : (transport?.env.length ?? 0) > 0;
  const [kind, setKind] = useState(transport?.type ?? "http");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const write = async (key: string, config: McpServerConfig | null) => {
    setBusy(true);
    const result = await update({
      environmentId,
      input: { patch: { mcpServers: { [key]: config } } },
    });
    if (result._tag === "Success") onClose();
    else {
      setError(commandFailureMessage(result));
      setBusy(false);
    }
  };
  const save = (data: FormData) => {
    if (JSON.stringify(existing) !== JSON.stringify(original)) {
      setError(gt("This server changed. Reopen it to edit the latest settings."));
      return;
    }
    const key = name ?? String(data.get("name") ?? "").trim();
    if (!validName(key)) {
      setError(
        gt(
          "Use a non-reserved name starting with a lowercase letter, up to 48 letters, digits, hyphens or underscores.",
        ),
      );
      return;
    }
    if (name === undefined && Object.hasOwn(servers, key)) {
      setError(gt("A server already uses this name."));
      return;
    }
    const target = String(data.get("target") ?? "").trim();
    const enabled = data.has("enabled");
    // Existing servers can use environment expansion in their URL. Carry their transport
    // unchanged for an enable switch, including every redacted variable.
    if (transport && (hasVariables || (transport.type === "http" && transport.url === target))) {
      void write(key, { enabled, transport });
      return;
    }
    if (!target) {
      setError(gt("Enter a URL or command."));
      return;
    }
    if (kind === "http") {
      if (!URL.canParse(target) || !["https:", "http:"].includes(new URL(target).protocol)) {
        setError(gt("Enter an HTTP or HTTPS URL."));
        return;
      }
      void write(key, {
        enabled,
        transport: {
          type: "http",
          url: target,
          headers: transport?.type === "http" ? transport.headers : [],
        },
      });
    } else {
      let args: unknown;
      try {
        args = JSON.parse(String(data.get("args") || "[]"));
      } catch {
        args = null;
      }
      if (!stringArray(args)) {
        setError(gt("Enter arguments as a JSON list of strings."));
        return;
      }
      void write(key, {
        enabled,
        transport: {
          type: "stdio",
          command: target,
          args,
          env: transport?.type === "stdio" ? transport.env : [],
        },
      });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{name ? gt("Edit {name}", { name }) : gt("Add MCP server")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id="shared-mcp-server"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) save(new FormData(event.currentTarget));
            }}
          >
            {!name ? (
              <label className="grid gap-1">
                <T>Server name</T>
                <Input name="name" required />
              </label>
            ) : null}
            <label className="grid gap-1">
              <T>Connection</T>
              <NativeSelect
                aria-label={gt("Connection")}
                value={kind}
                disabled={!!existing}
                onChange={(event) => setKind(event.target.value === "http" ? "http" : "stdio")}
              >
                <option value="http">{gt("URL")}</option>
                <option value="stdio">{gt("Command")}</option>
              </NativeSelect>
            </label>
            <label className="grid gap-1">
              {kind === "http" ? gt("Server URL") : gt("Command")}
              <Input
                key={kind}
                name="target"
                readOnly={hasVariables}
                required
                defaultValue={transport?.type === "http" ? transport.url : transport?.command}
              />
            </label>
            {kind === "stdio" ? (
              <label className="grid gap-1">
                <T>Arguments (JSON list)</T>
                <Input
                  name="args"
                  readOnly={hasVariables}
                  defaultValue={transport?.type === "stdio" ? JSON.stringify(transport.args) : "[]"}
                />
              </label>
            ) : null}
            {hasVariables ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Ask your agent to change the connection and its saved headers or environment
                  variables together.
                </T>
              </p>
            ) : null}
            <label className="flex items-center gap-2">
              <input name="enabled" type="checkbox" defaultChecked={existing?.enabled ?? true} />
              <T>Enabled on this environment</T>
            </label>
            <ActionError message={error} />
          </form>
        </DialogPanel>
        <DialogFooter>
          {name ? (
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={busy}
              onClick={async () => {
                if (
                  await ensureLocalApi().dialogs.confirm(
                    gt("Remove {name} from this environment?", { name }),
                    { variant: "destructive" },
                  )
                )
                  await write(name, null);
              }}
            >
              <T>Remove</T>
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm" type="submit" form="shared-mcp-server" disabled={busy}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseMcpElicitationUrl } from "@t3tools/shared/mcpElicitationUrl";
import { msg, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { Button } from "../../components/ui/button";

/**
 * The link a URL-mode MCP elicitation asks the person to open: its host, the whole link, and,
 * while the request is live, a button that opens it through the thread's environment, so a
 * remote server's localhost link reaches that machine.
 */
export function McpElicitationUrlDetails({
  url,
  environmentId,
  live,
  disabled,
}: {
  readonly url: string;
  readonly environmentId: EnvironmentId;
  readonly live: boolean;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const [openError, setOpenError] = useState<string | null>(null);
  const link = parseMcpElicitationUrl(url);
  if (link === undefined) return null;
  const open = () => {
    setOpenError(null);
    openInSystemBrowser(link.url).catch((error: unknown) => {
      setOpenError(error instanceof Error ? error.message : m(msg("Unable to open link.")));
    });
  };
  return (
    <div className="my-1 flex min-w-0 flex-col gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-medium text-foreground select-text wrap-anywhere">
          {link.host}
        </span>
        {live ? (
          <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={open}>
            <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
            {m(msg("Open link"))}
          </Button>
        ) : null}
      </div>
      <code className="block min-w-0 font-mono text-[11px] text-muted-foreground select-text break-all">
        {link.url}
      </code>
      {openError ? (
        <span role="alert" className="text-xs text-destructive">
          {openError}
        </span>
      ) : null}
    </div>
  );
}

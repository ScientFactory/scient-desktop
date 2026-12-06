import type { EnvironmentId } from "@t3tools/contracts";
import { msg, T, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { Button } from "../../components/ui/button";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

function parseSafeElicitationUrl(
  rawUrl: string,
): { readonly url: string; readonly host: string } | undefined {
  if (rawUrl.length === 0 || CONTROL_CHAR_PATTERN.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  const afterScheme = rawUrl.slice(parsed.protocol.length);
  if (!afterScheme.startsWith("//")) return undefined;
  const authority = afterScheme.slice(2).split(/[/?#]/u, 1)[0] ?? "";
  if (authority.includes("@")) return undefined;
  const hostname = parsed.hostname.toLowerCase();
  if (hostname.length === 0) return undefined;
  if (parsed.protocol === "https:") return { url: parsed.href, host: parsed.host };
  if (
    parsed.protocol === "http:" &&
    (hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1")
  ) {
    return { url: parsed.href, host: parsed.host };
  }
  return undefined;
}

/**
 * Shows a URL-mode elicitation's host and full link. Opening goes through the owning
 * environment, so a loopback link from a remote server reaches that machine (by port forward or
 * its reachable address) instead of the viewer's own localhost.
 */
export function McpElicitationUrlDetails({
  url,
  environmentId,
  canRespond,
  canOperateThread,
}: {
  readonly url: string;
  readonly environmentId: EnvironmentId;
  readonly canRespond: boolean;
  readonly canOperateThread: boolean;
}) {
  const m = useMessages();
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const [openError, setOpenError] = useState<string | null>(null);
  const parsed = parseSafeElicitationUrl(url);
  if (parsed === undefined) return null;

  const handleOpen = () => {
    setOpenError(null);
    void openInSystemBrowser(parsed.url).catch((error) => {
      setOpenError(error instanceof Error ? error.message : m(msg("Unable to open link.")));
    });
  };

  return (
    <div
      data-approval-detail="mcp-elicitation-url"
      className="my-1 flex min-w-0 flex-col gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          data-approval-url-host
          className="min-w-0 font-medium text-foreground select-text wrap-anywhere"
        >
          {parsed.host}
        </span>
        {canRespond ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canOperateThread}
            onClick={handleOpen}
          >
            <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
            <T>Open link</T>
          </Button>
        ) : null}
      </div>
      <code
        data-approval-url-full
        className="block min-w-0 font-mono text-[11px] text-muted-foreground select-text break-all"
      >
        {parsed.url}
      </code>
      {openError ? (
        <span role="alert" className="text-xs text-destructive">
          {openError}
        </span>
      ) : null}
    </div>
  );
}

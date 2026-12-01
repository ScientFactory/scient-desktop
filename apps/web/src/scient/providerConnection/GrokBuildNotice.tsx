import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { T } from "gt-react";

import { Button } from "../../components/ui/button";
import { useServerConfigs } from "../../state/entities";

/** How legacy Grok CLI users move to Grok Build, and what Windows cannot do there. */
export function GrokBuildNotice(props: {
  readonly driver: ProviderDriverKind;
  readonly environmentId: EnvironmentId;
  readonly onOpenGrokBuild: () => void;
}) {
  const isWindows =
    useServerConfigs().get(props.environmentId)?.environment.platform.os === "windows";
  const isLegacy = props.driver === "grok";
  if (!isLegacy && !(isWindows && props.driver === "cursor")) return null;
  return (
    <div className="grid max-w-xl gap-1.5 pt-1 text-xs leading-snug">
      {isLegacy ? (
        <p>
          <T>
            Grok Build runs in Scient without this CLI. Sign in to Grok Build, then choose one of
            its models in a chat. It starts a new session with the chat's context, and the chat's
            history stays.
          </T>
        </p>
      ) : null}
      {isWindows ? (
        <p>
          <T>
            Grok Build can't restrict file access on Windows. Auto and Supervised run without file
            isolation, and Auto-accept edits can't start.
          </T>
        </p>
      ) : null}
      {isLegacy ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="w-fit"
          onClick={props.onOpenGrokBuild}
        >
          <T>Open Grok Build</T>
        </Button>
      ) : null}
    </div>
  );
}

import {
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ChevronDown, LoaderCircle } from "lucide-react";

import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";

import { computeSessionOwnerLabel } from "./computeContextStore";
import { computeRuntimeVersionLabel } from "./computeFileSurfaceModel";

function busy(session: ComputeSessionRecord): boolean {
  return (
    !TERMINAL_COMPUTE_SESSION_STATUSES.has(session.status) &&
    (session.status !== "ready" || session.activity === "busy")
  );
}

/** "Python 3.14" with a spinner while busy; the session switcher when there is more than one. */
export function ComputeSessionIndicator(props: {
  readonly sessions: ReadonlyArray<ComputeSessionRecord>;
  readonly selected: ComputeSessionRecord;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly onChoose: (sessionId: string) => void;
}) {
  const gt = useGT();
  const { selected } = props;
  const content = (
    <>
      {busy(selected) ? <LoaderCircle className="animate-spin" aria-label={gt`Busy`} /> : null}
      <span
        className={cn(
          "truncate font-normal",
          TERMINAL_COMPUTE_SESSION_STATUSES.has(selected.status) && "text-muted-foreground/70",
        )}
      >
        {computeRuntimeVersionLabel(selected.label, selected.runtime?.languageVersion)}
      </span>
    </>
  );
  if (props.sessions.length < 2) {
    return (
      <span className="flex min-w-0 items-center gap-1 px-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
        {content}
      </span>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="min-w-0"
            aria-label={gt`Choose session`}
          />
        }
      >
        {content}
        <ChevronDown className="size-3.5 shrink-0" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="max-h-72 min-w-56 overflow-y-auto">
        <MenuRadioGroup value={selected.sessionId} onValueChange={props.onChoose}>
          {props.sessions.map((session) => (
            <MenuRadioItem key={session.sessionId} value={session.sessionId} size="compact">
              <span className="flex min-w-0 items-center gap-2">
                <span className="size-3.5 shrink-0">
                  <MenuRadioItemIndicator />
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {computeSessionOwnerLabel(session, props.environmentId, props.cwd)}
                </span>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                  <RelativeTime timestamp={session.createdAt} />
                </span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

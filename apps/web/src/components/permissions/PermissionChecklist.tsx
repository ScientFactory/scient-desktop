import { T, useGT } from "gt-react";
import { CircleCheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "../ui/button";

export interface PermissionItem {
  id: string;
  icon: ReactNode;
  title: string;
  description: string;
  granted: boolean;
  onAllow: () => void;
}

export function PermissionChecklist({
  permissions,
  busy = false,
  guided = false,
}: {
  permissions: readonly PermissionItem[];
  busy?: boolean;
  guided?: boolean;
}) {
  // SCIENT-FORK:START — emphasize the next step while keeping either pane available.
  const gt = useGT();
  const next = guided ? permissions.find((item) => !item.granted) : undefined;
  return (
    <div className={guided ? "divide-y rounded-xl border" : "space-y-2"}>
      {permissions.map((permission) => (
        <div
          key={permission.id}
          className={
            guided
              ? "flex items-center gap-3 px-3 py-3"
              : "flex items-center gap-3 rounded-lg border px-3 py-2"
          }
        >
          {permission.icon}
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="font-medium">{permission.title}</p>
            <p className="text-xs text-muted-foreground">{permission.description}</p>
          </div>
          {permission.granted ? (
            <span role="status" className="flex items-center gap-1 text-xs text-success">
              <CircleCheckIcon
                className={guided ? "size-4 motion-safe:animate-step-in" : "size-4"}
                aria-hidden="true"
              />
              <T context="permission status">Allowed</T>
            </span>
          ) : guided ? (
            <Button
              size="sm-pill"
              focus="edge"
              variant={permission === next ? "default" : "outline"}
              aria-label={gt`Set up ${{ title: permission.title }}`}
              disabled={busy}
              onClick={permission.onAllow}
            >
              <T>Set up</T>
            </Button>
          ) : (
            <Button size="xs" variant="outline" disabled={busy} onClick={permission.onAllow}>
              <T context="verb, grant a permission">Allow</T>
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

// SCIENT-FORK:END

export function PermissionContinueButton({
  ready,
  busy = false,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "disabled"> & { ready: boolean; busy?: boolean }) {
  const gt = useGT();
  return (
    <Button {...props} disabled={!ready || busy}>
      {children ?? gt`Continue`}
    </Button>
  );
}

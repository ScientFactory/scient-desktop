import { useState } from "react";
import { toastManager } from "~/components/ui/toast";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import type { AccountAccess, AccountTarget } from "@t3tools/contracts/scient/accounts";
import type { GrantScope } from "@t3tools/contracts/scient/secrets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChevronDownIcon, MoreHorizontalIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuCheckboxItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
} from "~/components/ui/menu";
import { useProjects } from "~/state/entities";
import { accountsState } from "./accountsState";
import { toggleScope } from "./accountsView";
import { useAccountCommand } from "./useAccounts";

export const ACCESS_LABELS = {
  allowed: msg({ context: "whether agents may use this account or profile" })`Allowed`,
  ask: msg({ context: "agents ask before using this account or profile" })`Ask me`,
  off: msg({ context: "agents may not use this account or profile" })`Off`,
} satisfies Readonly<Record<AccountAccess, string | Msg>>;

type AccessTarget = AccountTarget & { readonly updatedAt?: string };

export function useChangeAccess(environmentId: EnvironmentId) {
  const update = useAccountCommand(accountsState.setControls, environmentId);
  const [saving, setSaving] = useState(false);
  const gt = useGT();
  const apply = async (
    targets: ReadonlyArray<AccessTarget>,
    access: AccountAccess,
  ): Promise<void> => {
    setSaving(true);
    const results = await Promise.all(
      targets.map(({ updatedAt, ...target }) =>
        update({ target, access, ...(updatedAt ? { updatedAt } : {}) }),
      ),
    ).finally(() => setSaving(false));
    const failed = targets.filter((_, i) => !results[i]?.ok);
    const retry = targets.filter((_, i) => {
      const result = results[i];
      return result && !result.ok && !result.conflict;
    });
    if (targets.length > 1 && failed.length)
      toastManager.add({
        type: "error",
        title: gt`Changed access for ${{ count: targets.length - failed.length }} of ${{ total: targets.length }} items`,
        ...(retry.length
          ? { actionProps: { children: gt`Retry`, onClick: () => void apply(retry, access) } }
          : {}),
      });
  };
  return { saving, apply };
}

export function AccessChip({
  environmentId,
  target,
  access,
  disabled,
  copies,
}: {
  environmentId: EnvironmentId;
  target: AccountTarget;
  /** `mixed`: the copies of one login differ. */
  access: AccountAccess | "mixed";
  disabled: boolean;
  /** Every copy of a login; a choice applies to each. */
  copies?: ReadonlyArray<AccessTarget>;
}) {
  const { saving, apply } = useChangeAccess(environmentId);
  const messages = useMessages();
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        data-account-access
        render={
          <Button
            size="xs"
            variant={access === "allowed" ? "ghost-muted" : "ghost"}
            disabled={disabled || saving}
          />
        }
      >
        {access === "mixed"
          ? gt({ context: "copies of one login have different agent access" })`Mixed`
          : messages(ACCESS_LABELS[access])}
        <ChevronDownIcon aria-hidden className="-me-1 size-3 shrink-0 opacity-50" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup
          value={access}
          onValueChange={(next) => {
            if (next === "allowed" || next === "ask" || next === "off")
              void apply(copies ?? [target], next);
          }}
        >
          {(["allowed", "ask", "off"] as const).map((value) => (
            <MenuRadioItem key={value} value={value} closeOnClick>
              <span className="flex min-w-0 items-center justify-between gap-3">
                {messages(ACCESS_LABELS[value])}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** "Available in" as a submenu of the row's menu; every tick applies at once. */
export function ScopeSubmenu({
  environmentId,
  target,
  scope,
}: {
  environmentId: EnvironmentId;
  target: AccountTarget;
  scope: GrantScope;
}) {
  const update = useAccountCommand(accountsState.setControls, environmentId);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const projectIds = projects.map((project) => project.id);
  const apply = (next: GrantScope) => void update({ target, scope: next });
  return (
    <MenuSub>
      <MenuSubTrigger>
        <T>Available in</T>
      </MenuSubTrigger>
      <MenuSubPopup>
        <MenuCheckboxItem
          checked={scope.type === "all-projects"}
          onCheckedChange={(checked) =>
            apply(toggleScope(scope, projectIds, { type: "all" }, checked))
          }
        >
          <T>All projects</T>
        </MenuCheckboxItem>
        {projects.length ? <MenuSeparator /> : null}
        {projects.map((project) => (
          <MenuCheckboxItem
            key={project.id}
            checked={scope.type === "all-projects" || scope.projectIds.includes(project.id)}
            onCheckedChange={(checked) =>
              apply(
                toggleScope(scope, projectIds, { type: "project", projectId: project.id }, checked),
              )
            }
          >
            {project.title}
          </MenuCheckboxItem>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}

export function ControlsMenu({
  disabled,
  children,
}: {
  disabled: boolean;
  children: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Account menu`}
            disabled={disabled}
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup>{children}</MenuPopup>
    </Menu>
  );
}

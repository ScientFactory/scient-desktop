import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientSkillCatalogItem,
  ScientSkillInvocationPolicy,
} from "@t3tools/contracts/scientSkills";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ScientSymbol } from "../../components/ScientSymbol";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { scientSkillsInventory, setScientSkillUserActivation } from "./scientSkillsState";
import { matchesQuery } from "../extensions/extensionsView";
import { ManagedSkillCard } from "./ManagedSkillCard";
import { SkillSettingsRow } from "./SkillSettingsRow";
import { skillCategoryCopy, skillCountLabel } from "./skillCategoryCopy";

function groupSkillsByCategory(skills: ReadonlyArray<ScientSkillCatalogItem>) {
  const groups = new Map<
    string,
    { category: string; description: string; skills: ScientSkillCatalogItem[] }
  >();
  for (const skill of skills) {
    const group = groups.get(skill.category);
    if (group) group.skills.push(skill);
    else {
      groups.set(skill.category, {
        category: skill.category,
        description: skill.categoryDescription,
        skills: [skill],
      });
    }
  }
  return [...groups.values()];
}

function SkillCategoryDisclosure(props: {
  readonly title: string;
  readonly description: string;
  readonly skillCount: number;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const messages = useMessages();
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-3 px-3 py-4 text-start outline-none transition-colors hover:bg-foreground/[0.025] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4">
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold tracking-[-0.01em] text-foreground">
            {props.title}
          </span>
          <span className="mt-1 block max-w-xl text-[13.5px] leading-[1.45] text-muted-foreground/80">
            {props.description}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">
          {skillCountLabel(props.skillCount, messages)}
        </span>
        <ChevronDownIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {/* Set apart from the lines between skills: inset slightly from the card's edges. */}
        <div aria-hidden className="mx-2 h-px bg-border" />
        {/* The same faint grey the agent skills panel shows on the page. */}
        <div className="bg-foreground/[0.013] [&>:not(:first-child)]:border-t [&>:not(:first-child)]:border-border/50">
          {props.children}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** "◎ Scient skills": the section title wherever Scient's own skills are listed. */
export function ScientSkillsTitle() {
  return (
    // A block-level flex keeps the heading row at the text's height, like every other section title.
    <span className="flex items-center gap-2.5">
      <ScientSymbol className="size-5" weight="strong" />
      <T>Scient skills</T>
    </span>
  );
}

/**
 * Scient's built-in skills by category, each with its own switch. `onlyActive`
 * lists just the ones turned on; categories without any are left out.
 */
export function ScientSkillsLibrary({
  environmentId,
  providers,
  onlyActive = false,
  query = "",
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onlyActive?: boolean;
  /** Words every listed skill matches; matching categories open. */
  readonly query?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const inventory = useEnvironmentQuery(scientSkillsInventory({ environmentId, input: {} }));
  const setActivation = useAtomCommand(setScientSkillUserActivation, {
    reportFailure: true,
  });
  const [selectedSkill, setSelectedSkill] = useState<ScientSkillCatalogItem | null>(null);
  const [pendingReleaseKey, setPendingReleaseKey] = useState<string | null>(null);

  const updateSkill = async (
    skill: ScientSkillCatalogItem,
    patch: { readonly active?: boolean; readonly invocationPolicy?: ScientSkillInvocationPolicy },
  ) => {
    if (pendingReleaseKey !== null) return;
    setPendingReleaseKey(skill.releaseKey);
    let actionFailure: { readonly cause: unknown } | undefined;
    try {
      await setActivation({
        environmentId,
        input: {
          releaseKey: skill.releaseKey,
          active: patch.active ?? skill.active,
          invocationPolicy: patch.invocationPolicy ?? skill.invocationPolicy,
        },
      });
    } catch (cause) {
      actionFailure = { cause };
    }
    setPendingReleaseKey(null);
    if (actionFailure) throw actionFailure.cause;
  };

  const userSkills = (inventory.data?.skills ?? []).filter(
    (skill) =>
      skill.scope === "user" &&
      // The user's own skills have their own section.
      skill.origin !== "personal" &&
      (!onlyActive || skill.active) &&
      matchesQuery(query, [
        skill.name,
        skill.description,
        skill.category,
        skillCategoryCopy(skill.category, skill.categoryDescription, messages).title,
      ]),
  );

  return (
    <>
      {inventory.error ? (
        <p className="text-sm text-muted-foreground">
          {gt`Skills unavailable: ${{ error: inventory.error }}`}
        </p>
      ) : inventory.data === null ? (
        <p className="text-sm text-muted-foreground">
          <T>Loading…</T>
        </p>
      ) : userSkills.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query
            ? gt`No skills match.`
            : onlyActive
              ? gt`None turned on. Turn them on from Discover.`
              : gt`This Scient build does not publish any skills.`}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40 shadow-xs/5 [&>:not(:first-child)]:border-t [&>:not(:first-child)]:border-border/60">
          {groupSkillsByCategory(userSkills).map((group) => (
            <SkillCategoryDisclosure
              key={`${group.category}:${query === "" ? "browse" : "search"}`}
              defaultOpen={query !== ""}
              title={skillCategoryCopy(group.category, group.description, messages).title}
              description={
                skillCategoryCopy(group.category, group.description, messages).description
              }
              skillCount={group.skills.length}
            >
              {group.skills.map((skill) => {
                const pending = pendingReleaseKey === skill.releaseKey;
                return (
                  <SkillSettingsRow
                    key={skill.releaseKey}
                    skill={skill}
                    pending={pending}
                    disabled={pendingReleaseKey !== null}
                    status={gt`Built into Scient · Personal`}
                    onOpen={() => setSelectedSkill(skill)}
                    onUpdate={(patch) => void updateSkill(skill, patch)}
                  />
                );
              })}
            </SkillCategoryDisclosure>
          ))}
        </div>
      )}
      {userSkills.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Changes apply to the next message.</T>
        </p>
      ) : null}
      {selectedSkill ? (
        <ManagedSkillCard
          key={`${environmentId}:${selectedSkill.releaseKey}`}
          environmentId={environmentId}
          skill={
            inventory.data?.skills.find(
              (skill) => skill.releaseKey === selectedSkill.releaseKey,
            ) ?? { ...selectedSkill, active: false }
          }
          provider={providers.find(
            (provider) =>
              provider.enabled &&
              provider.installed &&
              inventory.data?.supportedProviders.includes(provider.driver) &&
              !provider.skills.some((skill) => skill.name === selectedSkill.name),
          )}
          onClose={() => setSelectedSkill(null)}
        />
      ) : null}
    </>
  );
}

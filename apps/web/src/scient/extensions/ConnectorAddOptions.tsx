import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { NativeSelect } from "../../components/ui/select";
import { useProjects } from "../../state/entities";

export interface AddProject {
  readonly id: ProjectId;
  readonly title: string;
}

/**
 * The projects a new connection can be limited to: this environment's, without scratch ones.
 * Read directly so the add forms work outside the Extensions page too.
 */
export function useAddProjects(environmentId: EnvironmentId): ReadonlyArray<AddProject> {
  return useProjects().filter(
    (project) => project.environmentId === environmentId && project.isScratch !== true,
  );
}

/** One project or every project; nothing to choose while there are no projects. */
export function AvailableInField({
  id,
  projects,
  value,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly projects: ReadonlyArray<AddProject>;
  readonly value: ProjectId | null;
  readonly disabled?: boolean;
  readonly onChange: (projectId: ProjectId | null) => void;
}) {
  const gt = useGT();
  if (projects.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        <T>Available in</T>
      </Label>
      <NativeSelect
        id={id}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) =>
          onChange(projects.find((project) => project.id === event.target.value)?.id ?? null)
        }
      >
        <option value="">{gt`All projects`}</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.title}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Tells this account apart from the service's other accounts, in lists and for agents. */
export function AccountNameField({
  id,
  value,
  error,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  /** Shown under the field; the first invalid field of a form takes focus. */
  readonly error?: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        <T>Account name</T>
      </Label>
      <Input
        id={id}
        value={value}
        maxLength={64}
        autoFocus
        placeholder={gt`Work or personal`}
        {...(error ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {})}
        onChange={(event) => onChange(event.target.value)}
      />
      <p
        id={`${id}-error`}
        aria-live="polite"
        className="text-xs text-destructive-foreground empty:hidden"
      >
        {error}
      </p>
    </div>
  );
}
